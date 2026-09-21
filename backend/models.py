from flask_sqlalchemy import SQLAlchemy
from datetime import datetime

db = SQLAlchemy()

class Email(db.Model):
    __tablename__ = 'emails'
    id = db.Column(db.String(36), primary_key=True)
    message_id = db.Column(db.String(255), unique=True, nullable=False)
    thread_id = db.Column(db.String(255))
    sender_email = db.Column(db.String(255), nullable=False)
    recipient_email = db.Column(db.String(255), nullable=False)
    subject = db.Column(db.String(512))
    body_text = db.Column(db.Text)
    body_html = db.Column(db.Text)
    received_at = db.Column(db.DateTime, nullable=False)
    ingested_at = db.Column(db.DateTime, default=datetime.utcnow)
    processed_status = db.Column(db.Enum('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED'), default='PENDING')
    is_read = db.Column(db.Boolean, default=False, nullable=False)

class Attachment(db.Model):
    __tablename__ = 'attachments'
    id = db.Column(db.String(36), primary_key=True)
    email_id = db.Column(db.String(36), db.ForeignKey('emails.id', ondelete='CASCADE'), nullable=False)
    filename = db.Column(db.String(255), nullable=False)
    content_type = db.Column(db.String(100))
    file_size_bytes = db.Column(db.Integer)
    storage_path = db.Column(db.String(512), nullable=False)
    extracted_text = db.Column(db.Text)

class Classification(db.Model):
    __tablename__ = 'classifications'
    id = db.Column(db.String(36), primary_key=True)
    email_id = db.Column(db.String(36), db.ForeignKey('emails.id', ondelete='CASCADE'), nullable=False, unique=True)
    primary_category = db.Column(db.Enum('Enquiry', 'Sales', 'Advertisement', 'Finance', 'Marketing', 'HR', 'Other'), nullable=False)
    sub_category = db.Column(db.String(100))
    urgency_score = db.Column(db.Integer, nullable=False, default=1)
    action_required = db.Column(db.Boolean, default=False)
    requires_reply = db.Column(db.Boolean, default=False)
    summary = db.Column(db.String(1000))
    llm_processing_time_ms = db.Column(db.Integer)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)

class ExtractedEntity(db.Model):
    __tablename__ = 'extracted_entities'
    id = db.Column(db.String(36), primary_key=True)
    email_id = db.Column(db.String(36), db.ForeignKey('emails.id', ondelete='CASCADE'), nullable=False)
    entity_type = db.Column(db.String(100), nullable=False)
    entity_value = db.Column(db.String(255), nullable=False)
    confidence_score = db.Column(db.Numeric(3,2))

class DraftReply(db.Model):
    __tablename__ = 'draft_replies'
    id = db.Column(db.String(36), primary_key=True)
    email_id = db.Column(db.String(36), db.ForeignKey('emails.id', ondelete='CASCADE'), nullable=False, unique=True)
    from_email = db.Column(db.String(255), nullable=False)
    to_email = db.Column(db.String(255), nullable=False)
    cc_emails = db.Column(db.JSON, default=list)
    subject = db.Column(db.String(512), nullable=False)
    body = db.Column(db.Text, nullable=False)
    placeholders_detected = db.Column(db.JSON, default=list)
    status = db.Column(db.Enum('DRAFT', 'SENT', 'DISCARDED'), default='DRAFT')
    created_at = db.Column(db.DateTime, default=datetime.utcnow)
