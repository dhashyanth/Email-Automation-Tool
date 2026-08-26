from flask import Blueprint, jsonify, request
from models import db, Email, Classification, ExtractedEntity, DraftReply

api_bp = Blueprint('api', __name__)

@api_bp.route('/emails', methods=['GET'])
def get_emails():
    # Simple pagination and filtering route for the React dashboard
    page = request.args.get('page', 1, type=int)
    per_page = request.args.get('per_page', 20, type=int)
    
    query = (
        db.session.query(Email, Classification, DraftReply)
        .outerjoin(Classification, Email.id == Classification.email_id)
        .outerjoin(DraftReply, Email.id == DraftReply.email_id)
    )
    
    # Example filter
    category = request.args.get('category')
    if category:
        query = query.filter(Classification.primary_category == category)
        
    pagination = query.order_by(Email.received_at.desc()).paginate(page=page, per_page=per_page)
    
    results = []
    for email, classification, draft_reply in pagination.items:
        results.append({
            'id': email.id,
            'subject': email.subject,
            'sender': email.sender_email,
            'recipient': email.recipient_email,
            'body_text': email.body_text,
            'received_at': email.received_at.isoformat() if email.received_at else None,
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
        'total': pagination.total,
        'pages': pagination.pages,
        'current_page': page,
        'data': results
    })

@api_bp.route('/emails/<email_id>/draft-reply', methods=['GET'])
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
def send_reply(email_id):
    import smtplib
    import os
    from email.mime.text import MIMEText
    from email.mime.multipart import MIMEMultipart
    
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
    
    # SMTP credentials
    smtp_server = os.getenv('SMTP_SERVER', 'smtp.gmail.com')
    smtp_port = int(os.getenv('SMTP_PORT', '587'))
    email_account = os.getenv('EMAIL_ACCOUNT')
    email_password = os.getenv('EMAIL_PASSWORD')
    
    if not email_account or not email_password:
        return jsonify({'error': 'SMTP credentials not configured in environment.'}), 500
        
    try:
        msg = MIMEMultipart()
        msg['From'] = email_account
        msg['To'] = to_email
        if cc_emails:
            if isinstance(cc_emails, list):
                msg['Cc'] = ", ".join(cc_emails)
            else:
                msg['Cc'] = str(cc_emails)
        msg['Subject'] = subject
        
        msg.attach(MIMEText(body, 'plain', 'utf-8'))
        
        # Determine all recipient addresses
        recipients = [to_email]
        if cc_emails:
            if isinstance(cc_emails, list):
                recipients.extend(cc_emails)
            else:
                recipients.append(str(cc_emails))
                
        # Send via SMTP with TLS
        server = smtplib.SMTP(smtp_server, smtp_port)
        server.ehlo()
        server.starttls()
        server.login(email_account, email_password)
        server.sendmail(email_account, recipients, msg.as_string())
        server.quit()
        
        # Mark as SENT in DB
        draft.status = 'SENT'
        
        # Update email record status
        email = Email.query.get(email_id)
        if email:
            email.processed_status = 'COMPLETED'
            
        db.session.commit()
        return jsonify({'message': 'Email sent successfully!', 'status': 'SENT'})
        
    except Exception as e:
        db.session.rollback()
        return jsonify({'error': f'Failed to send email: {str(e)}'}), 500
