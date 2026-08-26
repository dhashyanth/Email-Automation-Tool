import imaplib
import email
from email.header import decode_header
import os
import sys
import uuid
import json
from datetime import datetime
from dotenv import load_dotenv

# Ensure stdout handles UTF-8 (emojis etc.) safely on Windows
if sys.stdout.encoding != 'utf-8':
    try:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    except Exception:
        pass

# Load credentials from .env in the parent directory
load_dotenv(os.path.join(os.path.dirname(os.path.dirname(__file__)), '.env'))

# Placeholder configuration for IMAP
IMAP_SERVER = os.getenv("IMAP_SERVER", "imap.gmail.com")
EMAIL_ACCOUNT = os.getenv("EMAIL_ACCOUNT")
PASSWORD = os.getenv("EMAIL_PASSWORD")

# Import App and Models for DB Access
from app import create_app
from models import db, Email, Classification, ExtractedEntity, DraftReply

# Initialize LLM Client
try:
    from djangoLLM_client import DjangoLLMClient
    llm_client = DjangoLLMClient()
    llm_client.authenticate()
except Exception as e:
    print(f"Warning: Could not initialize DjangoLLMClient: {e}")
    llm_client = None

VALID_CATEGORIES = {'Enquiry', 'Sales', 'Advertisement', 'Finance', 'Marketing', 'HR', 'Other'}

def decode_mime_header(header_value):
    if not header_value:
        return ""
    decoded_parts = []
    try:
        for part, encoding in decode_header(header_value):
            if isinstance(part, bytes):
                try:
                    decoded_parts.append(part.decode(encoding or 'utf-8', errors='replace'))
                except Exception:
                    decoded_parts.append(part.decode('latin1', errors='replace'))
            else:
                decoded_parts.append(str(part))
        return "".join(decoded_parts)
    except Exception:
        return str(header_value)

def classify_email_sync(email_record):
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
        
        # If requires_reply is True, generate an AI draft reply
        if requires_reply:
            generate_draft_reply_sync(email_record)
        
    except Exception as e:
        email_record.processed_status = 'FAILED'
        print(f"Classification failed: {e}")

def generate_draft_reply_sync(email_record):
    if llm_client is None:
        return
        
    try:
        user_name = os.getenv("USER_NAME", "Dhashyanth")
        user_email = email_record.recipient_email or EMAIL_ACCOUNT or "dhashyanthnedumaran@gmail.com"
        user_context_or_role = os.getenv("USER_ROLE_OR_CONTEXT", "Team Administrator")
        
        sender_email = email_record.sender_email
        email_subject = email_record.subject
        email_body = email_record.body_text or ""
        
        reply_prompt = f"""
You are an intelligent executive email assistant. Your task is to draft a professional, context-aware reply to all the requires_reply = Yes emails on behalf of the user.

### Context:
- Current User Name: {user_name}
- Current User Email: {user_email}
- Company / Team Context (Optional): {user_context_or_role}

### Incoming Email:
- From: {sender_email}
- To: {user_email}
- CC: []
- Subject: {email_subject}
- Received Body:
\"\"\"
{email_body[:4000]}
\"\"\"

### Drafting Rules:
1. Routing Fields:
   - "from": Must always be the Current User's email ({user_email}).
   - "to": Must be the original sender's email ({sender_email}).
   - "cc": Include original CCs if the discussion involves multiple active participants; otherwise, keep as an empty array.
   - "subject": Prefix with "Re: " followed by the original subject (avoid duplicating existing "Re: " prefixes).

2. Reply Body Guidelines:
   - Match the tone: Professional, clear, concise, and courteous.
   - Address all specific questions, schedule requests, or action items from the incoming email.
   - If missing specific personal information (e.g., exact meeting availability, private credentials, specific internal figures), insert a clear placeholder in brackets like [Insert preferred date/time] so the user can edit it easily before submitting.
   - Include a natural sign-off using the user's name: {user_name}.

### Output Format:
Return strictly a valid JSON object matching this schema:
{{
  "from": "{user_email}",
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
        
        print(f"Generating AI draft reply for email '{email_record.subject}'...")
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
            from_email=parsed_draft.get("from", user_email),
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

def fetch_emails():
    app = create_app()
    with app.app_context():
        try:
            print("Connecting to IMAP server...")
            mail = imaplib.IMAP4_SSL(IMAP_SERVER)
            mail.login(EMAIL_ACCOUNT, PASSWORD)
            mail.select("inbox")
            
            status, messages = mail.search(None, "UNSEEN")
            if status != "OK" or not messages[0]:
                print("No new emails.")
                return
                
            email_ids = messages[0].split()
            
            # Reverse to process most recent emails first
            email_ids = list(reversed(email_ids))
            
            # Read MAX_EMAILS_PER_FETCH from env, defaulting to 20
            max_emails = int(os.getenv("MAX_EMAILS_PER_FETCH", 20))
            
            # Limit to configured max emails
            email_ids = email_ids[:max_emails]
            
            print(f"Found {len(messages[0].split())} new emails. Processing the first {len(email_ids)}...")
            
            for e_id in email_ids:
                try:
                    status, msg_data = mail.fetch(e_id, "(RFC822)")
                    for response_part in msg_data:
                        if isinstance(response_part, tuple):
                            msg = email.message_from_bytes(response_part[1])
                            subject = decode_mime_header(msg.get("Subject", ""))
                            sender = decode_mime_header(msg.get("From", ""))
                            
                            body_text = ""
                            if msg.is_multipart():
                                for part in msg.walk():
                                    if part.get_content_type() == "text/plain":
                                        payload = part.get_payload(decode=True)
                                        if payload:
                                            try:
                                                charset = part.get_content_charset() or 'utf-8'
                                                body_text = payload.decode(charset, errors='replace')
                                            except Exception:
                                                body_text = payload.decode('utf-8', errors='replace')
                                        break
                            else:
                                payload = msg.get_payload(decode=True)
                                if payload:
                                    try:
                                        charset = msg.get_content_charset() or 'utf-8'
                                        body_text = payload.decode(charset, errors='replace')
                                    except Exception:
                                        body_text = payload.decode('utf-8', errors='replace')
                                
                            print(f"Processing email: {subject}")
                            
                            # Clean up msg_id (sometimes it comes with whitespace/newlines)
                            raw_msg_id = msg.get("Message-ID", "")
                            if raw_msg_id:
                                msg_id = str(raw_msg_id).strip()
                            else:
                                msg_id = str(uuid.uuid4())
                                
                            existing = Email.query.filter_by(message_id=msg_id).first()
                            if existing:
                                print(f"  Email already exists, overriding received_at to surface as recent: {subject}")
                                existing.received_at = datetime.now()
                                db.session.commit()
                                continue
                                
                            # Truncate body_text to fit in MySQL TEXT column (approx 65k bytes max)
                            if len(body_text) > 60000:
                                body_text = body_text[:60000]
                            
                            # Extract actual date from email header to preserve correct order
                            import email.utils
                            date_header = msg.get("Date")
                            email_date = datetime.now()
                            if date_header:
                                try:
                                    email_date = email.utils.parsedate_to_datetime(date_header).replace(tzinfo=None)
                                except Exception:
                                    pass
                            
                            new_email = Email(
                                id=str(uuid.uuid4()),
                                message_id=msg_id,
                                sender_email=sender,
                                recipient_email=EMAIL_ACCOUNT,
                                subject=subject,
                                body_text=body_text,
                                received_at=email_date,
                                processed_status='PROCESSING'
                            )
                            db.session.add(new_email)
                            try:
                                db.session.commit()
                            except Exception as e:
                                db.session.rollback()
                                print(f"  Skipping (duplicate or DB error on insert): {e}")
                                continue
                                
                            # Process LLM classification synchronously
                            classify_email_sync(new_email)
                            db.session.commit()
                except Exception as inner_e:
                    print(f"Error processing email ID {e_id}: {inner_e}")
                    db.session.rollback()
                        
            mail.close()
            mail.logout()
            print(f"Successfully processed {len(email_ids)} emails.")
        except Exception as e:
            print(f"Failed to fetch emails: {e}")

if __name__ == '__main__':
    if not EMAIL_ACCOUNT or not PASSWORD:
        print("Please set EMAIL_ACCOUNT and EMAIL_PASSWORD in environment.")
    else:
        fetch_emails()
