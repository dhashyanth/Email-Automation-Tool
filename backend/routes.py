import os
import re
from flask import Blueprint, jsonify, request, g
from models import db, Email, Classification, ExtractedEntity, DraftReply
from auth import (
    generate_otp,
    store_otp,
    verify_otp,
    create_jwt_token,
    send_otp_email,
    jwt_required,
    extract_name_from_email,
    store_delegated_token,
    get_delegated_token
)

api_bp = Blueprint('api', __name__)

EMAIL_REGEX = r'^[a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+\.[a-zA-Z0-9-.]+$'

# =========================================================================
# AUTHENTICATION & OTP ENDPOINTS
# =========================================================================

@api_bp.route('/auth/send-otp', methods=['POST'])
def send_otp():
    data = request.json or {}
    email = data.get('email', '').strip().lower()
    
    if not email or not re.match(EMAIL_REGEX, email):
        return jsonify({'error': 'A valid email address is required.'}), 400
        
    otp = generate_otp()
    store_result = store_otp(email, otp)
    
    if not store_result['success']:
        return jsonify({
            'error': store_result['error'],
            'cooldown_remaining': store_result.get('cooldown_remaining', 60)
        }), 429
        
    delivery_info = send_otp_email(email, otp)
    
    response_payload = {
        'message': f'Verification code sent successfully to {email}.',
        'cooldown_seconds': store_result.get('cooldown_seconds', 60),
        'expires_in_seconds': store_result.get('expires_in_seconds', 300)
    }
    
    from flask import current_app
    if delivery_info.get('method') == 'console' or current_app.debug:
        response_payload['dev_notice'] = f'Development Notice: Your OTP code is {otp}'
        
    return jsonify(response_payload), 200

@api_bp.route('/auth/verify-otp', methods=['POST'])
def verify_user_otp():
    data = request.json or {}
    email = data.get('email', '').strip().lower()
    otp = str(data.get('otp', '')).strip()
    
    if not email:
        return jsonify({'error': 'Email is required.'}), 400
    if not otp or len(otp) != 6:
        return jsonify({'error': 'A valid 6-digit OTP code is required.'}), 400
        
    result = verify_otp(email, otp)
    if not result.get('valid'):
        return jsonify({'error': result.get('error', 'Invalid OTP')}), 400
        
    name = extract_name_from_email(email)
    token = create_jwt_token(email, name=name, account_type='org')
    
    return jsonify({
        'message': 'Login successful.',
        'token': token,
        'user': {
            'email': email,
            'name': name,
            'account_type': 'org'
        }
    }), 200

@api_bp.route('/auth/microsoft-login', methods=['POST'])
def microsoft_login():
    """
    Authenticate a user who signed in interactively via Microsoft (MSAL),
    granting delegated permissions for personal or organization accounts.
    """
    import requests
    data = request.json or {}
    access_token = data.get('access_token')
    
    if not access_token:
        return jsonify({'error': 'Microsoft access token is required.'}), 400
        
    try:
        # Validate the delegated access token directly with Microsoft Graph /me
        headers = {'Authorization': f'Bearer {access_token}'}
        me_res = requests.get('https://graph.microsoft.com/v1.0/me', headers=headers, timeout=10)
        if not me_res.ok:
            return jsonify({'error': 'Failed to validate Microsoft token.', 'details': me_res.text}), 401
            
        me_data = me_res.json()
        verified_email = (me_data.get('mail') or me_data.get('userPrincipalName') or '').strip().lower()
        if not verified_email:
            return jsonify({'error': 'Could not determine email address from Microsoft profile.'}), 400
            
        display_name = me_data.get('displayName') or extract_name_from_email(verified_email)
        
        # Store delegated access token for subsequent mailbox queries (/me/messages)
        store_delegated_token(verified_email, access_token)
        
        # Issue an application JWT marked as personal delegated account
        app_jwt = create_jwt_token(verified_email, name=display_name, account_type='personal')
        
        return jsonify({
            'message': 'Microsoft login successful.',
            'token': app_jwt,
            'user': {
                'email': verified_email,
                'name': display_name,
                'account_type': 'personal'
            }
        }), 200
    except Exception as e:
        return jsonify({'error': f'Microsoft authentication error: {str(e)}'}), 500

@api_bp.route('/auth/me', methods=['GET'])
@jwt_required
def get_current_user_profile():
    return jsonify({
        'user': g.current_user
    }), 200


# =========================================================================
# EMAIL ENDPOINTS (SCOPED TO AUTHENTICATED USER)
# =========================================================================

def normalize_subject_for_thread(subj):
    if not subj:
        return ""
    import re
    cleaned = re.sub(r'^(?:re|fwd|fw|aw|antw|wg)\s*:\s*', '', subj.strip(), flags=re.IGNORECASE)
    while re.match(r'^(?:re|fwd|fw|aw|antw|wg)\s*:\s*', cleaned, flags=re.IGNORECASE):
        cleaned = re.sub(r'^(?:re|fwd|fw|aw|antw|wg)\s*:\s*', '', cleaned, flags=re.IGNORECASE)
    return cleaned.strip().lower()

@api_bp.route('/emails', methods=['GET'])
@jwt_required
def get_emails():
    current_email = g.current_user['email'].lower()
    
    query = (
        db.session.query(Email, Classification, DraftReply)
        .outerjoin(Classification, Email.id == Classification.email_id)
        .outerjoin(DraftReply, Email.id == DraftReply.email_id)
    )
    
    # Dynamically scope to the currently authenticated user's mailbox
    # (Matches user's exact recipient email or lowercase equivalent)
    query = query.filter(db.func.lower(Email.recipient_email) == current_email)
    
    # Category filter
    category = request.args.get('category')
    if category and category != 'All':
        query = query.filter(Classification.primary_category == category)
        
    # Date filters
    start_date = request.args.get('start_date')
    if start_date:
        query = query.filter(Email.received_at >= start_date)
        
    end_date = request.args.get('end_date')
    if end_date:
        query = query.filter(Email.received_at <= end_date)
        
    results_raw = query.order_by(Email.received_at.desc()).all()

    # Precompute the latest communication date for each conversation thread
    thread_latest_map = {}
    for email, _, _ in results_raw:
        thread_key = email.thread_id or normalize_subject_for_thread(email.subject)
        if thread_key and email.received_at:
            if thread_key not in thread_latest_map or email.received_at > thread_latest_map[thread_key]:
                thread_latest_map[thread_key] = email.received_at

    def to_utc_iso(dt):
        if not dt:
            return None
        iso = dt.isoformat()
        return iso if (iso.endswith('Z') or '+' in iso or '-' in iso[10:]) else f"{iso}Z"

    results = []
    for email, classification, draft_reply in results_raw:
        thread_key = email.thread_id or normalize_subject_for_thread(email.subject)
        latest_thread_dt = thread_latest_map.get(thread_key, email.received_at)
        
        results.append({
            'id': email.id,
            'thread_id': email.thread_id,
            'subject': email.subject,
            'sender': email.sender_email,
            'recipient': email.recipient_email,
            'body_text': email.body_text,
            'received_at': to_utc_iso(email.received_at),
            'latest_thread_date': to_utc_iso(latest_thread_dt or email.received_at),
            'is_read': bool(email.is_read) if email.is_read is not None else False,
            'status': email.processed_status,
            'category': classification.primary_category if classification else None,
            'urgency': classification.urgency_score if classification else None,
            'action_required': classification.action_required if classification else False,
            'requires_reply': classification.requires_reply if (classification and classification.requires_reply is not None) else (classification.action_required if classification else False),
            'summary': classification.summary if classification else '',
            'draft_reply': {
                'id': draft_reply.id,
                'from': draft_reply.from_email,
                'to': draft_reply.to_email,
                'cc': draft_reply.cc_emails or [],
                'subject': draft_reply.subject,
                'body': draft_reply.body,
                'placeholders_detected': draft_reply.placeholders_detected or [],
                'status': draft_reply.status
            } if draft_reply else None
        })
        
    return jsonify({
        'data': results,
        'user': g.current_user
    })

@api_bp.route('/emails/<email_id>/read', methods=['POST', 'PATCH'])
@jwt_required
def mark_email_as_read(email_id):
    current_email = g.current_user['email'].lower()
    email = Email.query.get(email_id)
    if not email:
        return jsonify({'error': 'Email not found'}), 404
        
    email.is_read = True
    db.session.commit()
    
    # Best-effort sync to Microsoft Graph
    if email.message_id and not email.message_id.startswith('mock-'):
        try:
            import requests
            delegated_token = get_delegated_token(current_email)
            if delegated_token:
                graph_endpoint = f"https://graph.microsoft.com/v1.0/me/messages/{email.message_id}"
                headers = {'Authorization': f'Bearer {delegated_token}', 'Content-Type': 'application/json'}
            else:
                from graph_auth import get_graph_token
                token = get_graph_token()
                graph_endpoint = f"https://graph.microsoft.com/v1.0/users/{email.recipient_email}/messages/{email.message_id}"
                headers = {'Authorization': f'Bearer {token}', 'Content-Type': 'application/json'}
            requests.patch(graph_endpoint, headers=headers, json={'isRead': True}, timeout=3)
        except Exception as ge:
            print(f"[Graph] Could not mark read remotely: {ge}")
            
    return jsonify({
        'message': 'Email marked as read',
        'id': email.id,
        'is_read': True
    }), 200

@api_bp.route('/emails/sync', methods=['POST'])
@jwt_required
def sync_emails():
    from ingestion import fetch_emails
    from datetime import datetime, timedelta
    from dateutil import parser as dt_parser

    data = request.json or {}
    start_date = data.get('start_date')
    end_date = data.get('end_date')
    user_email = g.current_user['email']
    delegated_token = get_delegated_token(user_email)
    
    # Validation: Enforce up to past 30 days limit
    now = datetime.utcnow()
    min_allowed = now - timedelta(days=31)
    if start_date:
        try:
            parsed_start = dt_parser.parse(str(start_date)).replace(tzinfo=None)
            if parsed_start < min_allowed:
                start_date = (now - timedelta(days=30)).strftime('%Y-%m-%dT00:00:00Z')
        except Exception:
            pass
            
    if end_date:
        try:
            parsed_end = dt_parser.parse(str(end_date)).replace(tzinfo=None)
            if parsed_end > (now + timedelta(days=1)):
                end_date = now.strftime('%Y-%m-%dT23:59:59Z')
        except Exception:
            pass

    # If a specific interval start date is requested, purge older cached emails for this user
    if start_date:
        try:
            from models import Attachment, Classification, ExtractedEntity, DraftReply
            parsed_start_clean = dt_parser.parse(str(start_date)).replace(tzinfo=None)
            old_emails = Email.query.filter(
                db.func.lower(Email.recipient_email) == user_email.lower(),
                Email.received_at < parsed_start_clean
            ).all()
            if old_emails:
                old_ids = [e.id for e in old_emails]
                Classification.query.filter(Classification.email_id.in_(old_ids)).delete(synchronize_session=False)
                ExtractedEntity.query.filter(ExtractedEntity.email_id.in_(old_ids)).delete(synchronize_session=False)
                DraftReply.query.filter(DraftReply.email_id.in_(old_ids)).delete(synchronize_session=False)
                Attachment.query.filter(Attachment.email_id.in_(old_ids)).delete(synchronize_session=False)
                Email.query.filter(Email.id.in_(old_ids)).delete(synchronize_session=False)
                db.session.commit()
                print(f"[Sync] Purged {len(old_ids)} older cached emails outside requested interval for {user_email}.")
        except Exception as pe:
            print(f"[Sync] Note on older email purge: {pe}")
    
    try:
        import threading
        t = threading.Thread(
            target=fetch_emails,
            kwargs={
                'user_email': user_email,
                'start_date': start_date,
                'end_date': end_date,
                'delegated_token': delegated_token
            },
            daemon=True
        )
        t.start()
        return jsonify({'message': f'Sync started successfully for {user_email}'})
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@api_bp.route('/emails/<email_id>/draft-reply', methods=['GET'])
@jwt_required
def get_draft_reply(email_id):
    draft = DraftReply.query.filter_by(email_id=email_id).first()
    if not draft:
        return jsonify({'error': 'No draft reply found'}), 404
        
    return jsonify({
        'id': draft.id,
        'email_id': draft.email_id,
        'from': draft.from_email,
        'to': draft.to_email,
        'cc': draft.cc_emails or [],
        'subject': draft.subject,
        'body': draft.body,
        'placeholders_detected': draft.placeholders_detected or [],
        'status': draft.status
    })

@api_bp.route('/emails/<email_id>/draft-reply', methods=['PUT'])
@jwt_required
def update_draft_reply(email_id):
    draft = DraftReply.query.filter_by(email_id=email_id).first()
    if not draft:
        return jsonify({'error': 'No draft reply found'}), 404
        
    data = request.json or {}
    if 'body' in data:
        draft.body = data['body']
    if 'to' in data:
        draft.to_email = data['to']
    if 'subject' in data:
        draft.subject = data['subject']
    if 'cc' in data:
        draft.cc_emails = data['cc']
        
    db.session.commit()
    return jsonify({'message': 'Draft reply updated successfully', 'draft': {
        'id': draft.id,
        'from': draft.from_email,
        'to': draft.to_email,
        'cc': draft.cc_emails or [],
        'subject': draft.subject,
        'body': draft.body,
        'status': draft.status
    }})

@api_bp.route('/emails/<email_id>/send-reply', methods=['POST'])
@jwt_required
def send_reply(email_id):
    import requests
    from graph_auth import get_graph_token
    
    draft = DraftReply.query.filter_by(email_id=email_id).first()
    if not draft:
        return jsonify({'error': 'No draft reply found for this email'}), 404
        
    data = request.json or {}
    to_email = data.get('to', draft.to_email)
    subject = data.get('subject', draft.subject)
    body = data.get('body', draft.body)
    cc_emails = data.get('cc', draft.cc_emails or [])
    
    # Save the latest edited content to the draft record
    draft.to_email = to_email
    draft.subject = subject
    draft.body = body
    draft.cc_emails = cc_emails
    
    # Dynamically bind sender to currently authenticated user
    sender_account = g.current_user['email']
    draft.from_email = sender_account
    
    try:
        # Check if user has a delegated token (personal Microsoft account)
        delegated_token = get_delegated_token(sender_account)
        if delegated_token:
            token = delegated_token
            endpoint = "https://graph.microsoft.com/v1.0/me/sendMail"
        else:
            token = get_graph_token()
            endpoint = f"https://graph.microsoft.com/v1.0/users/{sender_account}/sendMail"
            
        headers = {
            'Authorization': f'Bearer {token}',
            'Content-Type': 'application/json'
        }
        
        # Build the message payload
        to_recipients = [{'emailAddress': {'address': to_email}}]
        cc_recipients = []
        if cc_emails:
            if isinstance(cc_emails, list):
                cc_recipients = [{'emailAddress': {'address': addr}} for addr in cc_emails]
            else:
                cc_recipients = [{'emailAddress': {'address': str(cc_emails)}}]
                
        message_payload = {
            "message": {
                "subject": subject,
                "body": {
                    "contentType": "Text",
                    "content": body
                },
                "toRecipients": to_recipients,
                "ccRecipients": cc_recipients
            },
            "saveToSentItems": "true"
        }
        
        # Send via Microsoft Graph API dynamically using the active user's mailbox
        response = requests.post(endpoint, headers=headers, json=message_payload)
        
        if not response.ok:
            error_msg = f"{response.status_code} - {response.text}"
            raise Exception(error_msg)
        
        # Mark as SENT in DB
        draft.status = 'SENT'
        
        # Update email record status
        email = Email.query.get(email_id)
        if email:
            email.processed_status = 'COMPLETED'
            
        db.session.commit()
        return jsonify({'message': f'Email sent successfully via Graph API from {sender_account}!', 'status': 'SENT'})
        
    except Exception as e:
        db.session.rollback()
        return jsonify({'error': f'Failed to send email: {str(e)}'}), 500
