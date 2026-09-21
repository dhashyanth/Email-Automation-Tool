import os
import sys
import uuid
import json
from datetime import datetime
from dotenv import load_dotenv

# Ensure stdout handles UTF-8 safely on Windows
if sys.stdout.encoding != 'utf-8':
    try:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    except Exception:
        pass

# Load credentials from .env in the parent directory
load_dotenv(os.path.join(os.path.dirname(os.path.dirname(__file__)), '.env'))

# Optional default email fallback for CLI scripts
DEFAULT_EMAIL_ACCOUNT = os.getenv("EMAIL_ACCOUNT")

# Import App and Models for DB Access
from app import create_app
from models import db, Email, Classification, ExtractedEntity, DraftReply
from auth import extract_name_from_email

# Initialize LLM Client
try:
    from djangoLLM_client import DjangoLLMClient
    llm_client = DjangoLLMClient()
    llm_client.authenticate()
except Exception as e:
    print(f"Warning: Could not initialize DjangoLLMClient: {e}")
    llm_client = None

VALID_CATEGORIES = {'Enquiry', 'Sales', 'Advertisement', 'Finance', 'Marketing', 'HR', 'Other'}

def classify_email_sync(email_record, user_email=None):
    if llm_client is None:
        print("LLM Client not initialized. Skipping classification.")
        return
        
    try:
        system_prompt = """
You are an expert email triage assistant. Your task is to analyze an incoming email and determine structured triage information, including category, urgency, and whether it requires an explicit reply or follow-up action from the recipient.

### Classification Rules for requires_reply:
- Mark as "requires_reply": true if:
  - The sender asks a direct question or makes a clear request for information/action.
  - The sender proposes a meeting, event, or deadline requiring confirmation.
  - An unresolved inquiry or support ticket is directed specifically to the recipient.
  - An introduction/collaboration outreach expects an answer.
- Mark as "requires_reply": false if:
  - The email is an automated notification, newsletter, marketing campaign, receipt, or spam.
  - The sender explicitly says "No reply needed", "FYI only", or similar.
  - The email is an acknowledgement (e.g., "Thanks!", "Got it", "Understood") where the conversation is closed.
  - The recipient is only CC’d or BCC’d on an informational chain not directed at them.

### Output Format:
Return ONLY a valid JSON object matching this structure:
{
    "primary_category": "Enquiry" | "Sales" | "Advertisement" | "Finance" | "Marketing" | "HR" | "Other",
    "sub_category": "string (e.g. RFQ, Invoice, Job Offer, Newsletter)",
    "urgency_score": int (1-5),
    "requires_reply": boolean,
    "action_required": boolean,
    "summary": "1-2 sentence summary",
    "extracted_entities": [
        {"entity_type": "Product_Code" | "Chemical_Name" | "Quantity", "entity_value": "string", "confidence": float}
    ]
}
"""
        user_prompt = f"""From: {email_record.sender_email}
Subject: {email_record.subject}
Body:
\"\"\"
{email_record.body_text[:4000]}
\"\"\""""
        
        messages = [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt}
        ]
        
        print(f"Sending email '{email_record.subject}' to LLM for classification...")
        result = llm_client.query_llm(provider="Amazon Bedrock", model="qwen3-235b-a22b", messages=messages)
        
        # Parse the result
        raw_text = ""
        if isinstance(result, str):
            raw_text = result
        elif isinstance(result, dict):
            if 'error' in result:
                raise Exception(f"LLM API error: {result['error']}")
            if 'content' in result:
                raw_text = result['content']
            elif 'choices' in result and len(result['choices']) > 0:
                raw_text = result['choices'][0]['message']['content']
            else:
                raw_text = json.dumps(result)
        else:
            raise Exception(f"Unexpected LLM response type: {type(result)}")
            
        # Clean JSON markdown formatting if present
        raw_text = raw_text.strip()
        if "```json" in raw_text:
            raw_text = raw_text.split("```json")[1].split("```")[0].strip()
        elif "```" in raw_text:
            raw_text = raw_text.split("```")[1].split("```")[0].strip()
            
        parsed_result = json.loads(raw_text)
        
        category = parsed_result.get('primary_category', 'Other')
        if category not in VALID_CATEGORIES:
            category = 'Other'
            
        urgency = parsed_result.get('urgency_score', 1)
        try:
            urgency = int(urgency)
        except (ValueError, TypeError):
            urgency = 1
            
        summary = str(parsed_result.get('summary', ''))
        sub_category = str(parsed_result.get('sub_category', ''))
        requires_reply = bool(parsed_result.get('requires_reply', parsed_result.get('action_required', False)))
        action_required = bool(parsed_result.get('action_required', requires_reply))
        
        print(f"  -> Extracted Category: {category} | Requires Reply: {requires_reply} | Urgency: {urgency}")
            
        classification = Classification(
            id=str(uuid.uuid4()),
            email_id=email_record.id,
            primary_category=category,
            sub_category=sub_category,
            urgency_score=urgency,
            action_required=action_required,
            requires_reply=requires_reply,
            summary=summary
        )
        db.session.add(classification)
        
        entities = parsed_result.get('extracted_entities', [])
        if isinstance(entities, list):
            for ent in entities:
                if isinstance(ent, dict):
                    extracted = ExtractedEntity(
                        id=str(uuid.uuid4()),
                        email_id=email_record.id,
                        entity_type=ent.get('entity_type', 'Product_Code'),
                        entity_value=str(ent.get('entity_value', '')),
                        confidence_score=float(ent.get('confidence', 1.0) or 1.0)
                    )
                    db.session.add(extracted)
            
        email_record.processed_status = 'COMPLETED'
        print("Classification complete and saved to DB.")
        
        # If requires_reply is True, generate an AI draft reply dynamically
        if requires_reply:
            generate_draft_reply_sync(email_record, user_email=user_email)
        
    except Exception as e:
        email_record.processed_status = 'FAILED'
        print(f"Classification failed: {e}")

def generate_draft_reply_sync(email_record, user_email=None):
    if llm_client is None:
        return
        
    try:
        active_email = user_email or email_record.recipient_email or DEFAULT_EMAIL_ACCOUNT or "user@company.com"
        active_name = extract_name_from_email(active_email)
        user_context_or_role = os.getenv("USER_ROLE_OR_CONTEXT", "Team Member")
        
        sender_email = email_record.sender_email
        email_subject = email_record.subject
        email_body = email_record.body_text or ""
        
        reply_prompt = f"""
You are an intelligent executive email assistant. Your task is to draft a professional, context-aware reply to all the requires_reply = Yes emails on behalf of the user.

### Context:
- Current User Name: {active_name}
- Current User Email: {active_email}
- Company / Team Context (Optional): {user_context_or_role}

### Incoming Email:
- From: {sender_email}
- To: {active_email}
- CC: []
- Subject: {email_subject}
- Received Body:
\"\"\"
{email_body[:4000]}
\"\"\"

### Drafting Rules:
1. Routing Fields:
   - "from": Must always be the Current User's email ({active_email}).
   - "to": Must be the original sender's email ({sender_email}).
   - "cc": Include original CCs if the discussion involves multiple active participants; otherwise, keep as an empty array.
   - "subject": Prefix with "Re: " followed by the original subject (avoid duplicating existing "Re: " prefixes).

2. Reply Body Guidelines:
   - Match the tone: Professional, clear, concise, and courteous.
   - Address all specific questions, schedule requests, or action items from the incoming email.
   - If missing specific personal information (e.g., exact meeting availability, private credentials, specific internal figures), insert a clear placeholder in brackets like [Insert preferred date/time] so the user can edit it easily before submitting.
   - Include a natural sign-off using the user's name: {active_name}.

### Output Format:
Return strictly a valid JSON object matching this schema:
{{
  "from": "{active_email}",
  "to": "{sender_email}",
  "cc": [],
  "subject": "Re: Subject line",
  "body": "Drafted reply text with standard line breaks.",
  "placeholders_detected": ["List of bracketed placeholders the user needs to fill in before sending, or empty array if none"]
}}
"""
        messages = [
            {"role": "system", "content": "You are an intelligent executive email reply assistant. Output ONLY valid JSON matching the requested schema."},
            {"role": "user", "content": reply_prompt}
        ]
        
        print(f"Generating AI draft reply for email '{email_record.subject}' on behalf of {active_email}...")
        result = llm_client.query_llm(provider="Amazon Bedrock", model="qwen3-235b-a22b", messages=messages)
        
        raw_text = ""
        if isinstance(result, str):
            raw_text = result
        elif isinstance(result, dict):
            if 'error' in result:
                print(f"Draft reply generation error: {result['error']}")
                return
            if 'content' in result:
                raw_text = result['content']
            elif 'choices' in result and len(result['choices']) > 0:
                raw_text = result['choices'][0]['message']['content']
            else:
                raw_text = json.dumps(result)
                
        raw_text = raw_text.strip()
        if "```json" in raw_text:
            raw_text = raw_text.split("```json")[1].split("```")[0].strip()
        elif "```" in raw_text:
            raw_text = raw_text.split("```")[1].split("```")[0].strip()
            
        parsed_draft = json.loads(raw_text)
        
        draft = DraftReply(
            id=str(uuid.uuid4()),
            email_id=email_record.id,
            from_email=parsed_draft.get("from", active_email),
            to_email=parsed_draft.get("to", sender_email),
            cc_emails=parsed_draft.get("cc", []),
            subject=parsed_draft.get("subject", f"Re: {email_subject}"),
            body=parsed_draft.get("body", ""),
            placeholders_detected=parsed_draft.get("placeholders_detected", []),
            status="DRAFT"
        )
        db.session.add(draft)
        print("  -> Draft reply created and saved to DB.")
        
    except Exception as e:
        print(f"Failed to generate draft reply: {e}")

def process_classification_background(app, email_id, user_email=None):
    with app.app_context():
        # Re-fetch email inside this context
        from models import db, Email
        email_record = Email.query.get(email_id)
        if email_record:
            classify_email_sync(email_record, user_email=user_email)
            db.session.commit()

def fetch_emails(user_email=None, start_date=None, end_date=None, delegated_token=None):
    import requests
    from graph_auth import get_graph_token
    from dateutil import parser as date_parser
    import threading
    
    target_account = user_email or DEFAULT_EMAIL_ACCOUNT
    if not target_account:
        print("[Ingestion] No target email account specified for fetching. Skipping.")
        return
        
    app = create_app()
    with app.app_context():
        try:
            if delegated_token:
                print(f"Connecting to Microsoft Graph API via Delegated Token for {target_account}...")
                token = delegated_token
                is_delegated = True
            else:
                print(f"Connecting to Microsoft Graph API via Application Token for {target_account}...")
                token = get_graph_token()
                is_delegated = False

            headers = {
                'Authorization': f'Bearer {token}',
                'Content-Type': 'application/json',
                'Prefer': 'outlook.body-content-type="text"'
            }
            
            # Date filters (fetch all emails whether read or unread)
            def format_graph_datetime(dt_val, is_end=False):
                if not dt_val:
                    return None
                try:
                    parsed = date_parser.parse(str(dt_val))
                    if is_end and parsed.hour == 0 and parsed.minute == 0 and parsed.second == 0:
                        parsed = parsed.replace(hour=23, minute=59, second=59)
                    return parsed.strftime("%Y-%m-%dT%H:%M:%SZ")
                except Exception:
                    return str(dt_val)

            date_filters = []
            if start_date:
                fmt_start = format_graph_datetime(start_date)
                date_filters.append(f"receivedDateTime ge {fmt_start}")
            if end_date:
                fmt_end = format_graph_datetime(end_date, is_end=True)
                date_filters.append(f"receivedDateTime le {fmt_end}")
                
            filter_param = f"$filter={' and '.join(date_filters)}&" if date_filters else ""
                
            if is_delegated:
                endpoint = f"https://graph.microsoft.com/v1.0/me/messages?{filter_param}$top=50&$orderby=receivedDateTime desc"
            else:
                endpoint = f"https://graph.microsoft.com/v1.0/users/{target_account}/messages?{filter_param}$top=50&$orderby=receivedDateTime desc"
            
            total_processed = 0
            page_count = 0
            max_pages = 10  # Process up to 500 emails per sync
            
            while endpoint and page_count < max_pages:
                page_count += 1
                response = requests.get(endpoint, headers=headers)
                if not response.ok:
                    print(f"Failed to fetch emails for {target_account}: {response.status_code} - {response.text}")
                    break
                    
                data = response.json()
                messages = data.get('value', [])
                
                if not messages:
                    break
                    
                print(f"Found {len(messages)} emails for {target_account} (Page {page_count}). Processing...")
                
                for msg in messages:
                    try:
                        subject = msg.get("subject", "")
                        sender = msg.get("from", {}).get("emailAddress", {}).get("address", "")
                        body_text = msg.get("body", {}).get("content", "")
                        msg_id = msg.get("id")
                        conversation_id = msg.get("conversationId")
                        msg_is_read = bool(msg.get("isRead", False))
                        
                        existing = Email.query.filter_by(message_id=msg_id).first()
                        if existing:
                            changed = False
                            # Backfill thread_id if it was not previously recorded
                            if not existing.thread_id and conversation_id:
                                existing.thread_id = conversation_id
                                changed = True
                            if existing.is_read != msg_is_read:
                                existing.is_read = msg_is_read
                                changed = True
                            if changed:
                                try:
                                    db.session.commit()
                                except Exception:
                                    db.session.rollback()
                                    
                            # If previously interrupted during processing, re-trigger classification
                            if existing.processed_status in ('PROCESSING', 'FAILED') and llm_client:
                                class_exists = Classification.query.filter_by(email_id=existing.id).first()
                                if not class_exists:
                                    print(f"  Email exists with incomplete classification, re-queueing: {subject}")
                                    thread = threading.Thread(
                                        target=process_classification_background,
                                        args=(app, existing.id, target_account)
                                    )
                                    thread.start()
                            continue
                            
                        print(f"Processing email: {subject}")
                        
                        # Truncate body_text to fit in MySQL TEXT column (approx 65k bytes max)
                        if len(body_text) > 60000:
                            body_text = body_text[:60000]
                        
                        # Fetch the latest message timestamp (checks receivedDateTime and sentDateTime)
                        dates = []
                        for d_field in ["receivedDateTime", "sentDateTime"]:
                            if msg.get(d_field):
                                try:
                                    dates.append(date_parser.parse(msg[d_field]).replace(tzinfo=None))
                                except Exception:
                                    pass
                        email_date = max(dates) if dates else datetime.now()
                        
                        new_email = Email(
                            id=str(uuid.uuid4()),
                            message_id=msg_id,
                            thread_id=conversation_id,
                            sender_email=sender,
                            recipient_email=target_account,
                            subject=subject,
                            body_text=body_text,
                            received_at=email_date,
                            processed_status='PROCESSING',
                            is_read=msg_is_read
                        )
                        db.session.add(new_email)
                        try:
                            db.session.commit()
                        except Exception as e:
                            db.session.rollback()
                            print(f"  Skipping (duplicate or DB error on insert): {e}")
                            continue
                        
                        # Process LLM classification asynchronously
                        thread = threading.Thread(
                            target=process_classification_background,
                            args=(app, new_email.id, target_account)
                        )
                        thread.start()
                        
                        total_processed += 1
                        
                    except Exception as inner_e:
                        print(f"Error processing email ID {msg.get('id')}: {inner_e}")
                        db.session.rollback()
                        
                endpoint = data.get('@odata.nextLink')
                        
            print(f"Successfully processed {total_processed} emails for {target_account}.")
        except Exception as e:
            print(f"Failed to fetch emails for {target_account}: {e}")

if __name__ == '__main__':
    target = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_EMAIL_ACCOUNT
    if not target:
        print("Usage: python ingestion.py <user_email_address>")
    else:
        fetch_emails(user_email=target)
