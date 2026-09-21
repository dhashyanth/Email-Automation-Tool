import os
import time
import secrets
import threading
import jwt
from functools import wraps
from datetime import datetime, timedelta, timezone
from flask import request, jsonify, g
import requests
from dotenv import load_dotenv

load_dotenv(os.path.join(os.path.dirname(os.path.dirname(__file__)), '.env'))

JWT_SECRET = os.getenv('JWT_SECRET', 'felamity-email-automation-secure-key-2026')
JWT_ALGORITHM = 'HS256'
JWT_EXPIRATION_HOURS = 24

OTP_EXPIRY_SECONDS = 300     # 5 minutes
OTP_COOLDOWN_SECONDS = 60    # 60 seconds resend cooldown
MAX_ATTEMPTS = 5

# Thread-safe in-memory store for OTPs
# Format: { email: { 'otp': str, 'expires_at': float, 'last_sent_at': float, 'attempts': int } }
_otp_store = {}
_store_lock = threading.Lock()

def generate_otp() -> str:
    """Generate a secure 6-digit numeric OTP."""
    return f"{secrets.randbelow(1000000):06d}"

def extract_name_from_email(email: str) -> str:
    """Derive a friendly name from email (e.g. dhashyanth.n@felamity.com -> Dhashyanth)."""
    try:
        local_part = email.split('@')[0]
        # Clean common delimiters
        parts = local_part.replace('.', ' ').replace('_', ' ').replace('-', ' ').split()
        if parts:
            return ' '.join(p.capitalize() for p in parts)
    except Exception:
        pass
    return email

def store_otp(email: str, otp: str) -> dict:
    """Store OTP with expiration and cooldown timestamps."""
    normalized_email = email.strip().lower()
    now = time.time()
    
    with _store_lock:
        existing = _otp_store.get(normalized_email)
        if existing:
            elapsed_since_last = now - existing.get('last_sent_at', 0)
            if elapsed_since_last < OTP_COOLDOWN_SECONDS:
                remaining_cooldown = int(OTP_COOLDOWN_SECONDS - elapsed_since_last)
                return {
                    'success': False,
                    'error': f'Please wait {remaining_cooldown} seconds before requesting a new OTP.',
                    'cooldown_remaining': remaining_cooldown
                }

        _otp_store[normalized_email] = {
            'otp': otp,
            'expires_at': now + OTP_EXPIRY_SECONDS,
            'last_sent_at': now,
            'attempts': 0
        }

    return {
        'success': True,
        'cooldown_seconds': OTP_COOLDOWN_SECONDS,
        'expires_in_seconds': OTP_EXPIRY_SECONDS
    }

def verify_otp(email: str, submitted_otp: str) -> dict:
    """Verify the submitted OTP against the stored record."""
    normalized_email = email.strip().lower()
    now = time.time()
    
    with _store_lock:
        record = _otp_store.get(normalized_email)
        if not record:
            return {'valid': False, 'error': 'No OTP found for this email. Please request a new code.'}
        
        if now > record['expires_at']:
            del _otp_store[normalized_email]
            return {'valid': False, 'error': 'OTP has expired. Please request a new one.'}
            
        record['attempts'] += 1
        if record['attempts'] > MAX_ATTEMPTS:
            del _otp_store[normalized_email]
            return {'valid': False, 'error': 'Too many failed attempts. Please request a new OTP.'}
            
        if record['otp'] != submitted_otp.strip():
            remaining = MAX_ATTEMPTS - record['attempts']
            return {'valid': False, 'error': f'Invalid OTP code. {remaining} attempt(s) remaining.'}
            
        # OTP successfully verified - clear it to prevent replay
        del _otp_store[normalized_email]
        return {'valid': True}

# Thread-safe store for delegated access tokens (personal Microsoft accounts)
_delegated_tokens = {}
_delegated_lock = threading.Lock()

def store_delegated_token(email: str, access_token: str, expires_in: int = 3600):
    """Store an interactive delegated access token for personal accounts."""
    normalized = email.strip().lower()
    with _delegated_lock:
        _delegated_tokens[normalized] = {
            'token': access_token,
            'expires_at': time.time() + expires_in
        }

def get_delegated_token(email: str):
    """Retrieve active delegated token for an email if available."""
    normalized = email.strip().lower()
    with _delegated_lock:
        record = _delegated_tokens.get(normalized)
        if record and time.time() < record['expires_at']:
            return record['token']
        return None

def create_jwt_token(email: str, name: str = None, account_type: str = 'org') -> str:
    """Create a signed JWT token containing user identity and account type."""
    normalized_email = email.strip().lower()
    user_name = name or extract_name_from_email(normalized_email)
    
    payload = {
        'email': normalized_email,
        'name': user_name,
        'account_type': account_type,
        'iat': datetime.now(timezone.utc),
        'exp': datetime.now(timezone.utc) + timedelta(hours=JWT_EXPIRATION_HOURS)
    }
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGORITHM)

def decode_jwt_token(token: str) -> dict:
    """Decode and validate a signed JWT token."""
    return jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])

def send_otp_email(recipient_email: str, otp: str) -> dict:
    """
    Send OTP to user's email via Microsoft Graph API if possible,
    falling back to logging for development/testing.
    """
    print(f"\n=======================================================", flush=True)
    print(f" [AUTH OTP SERVICE] GENERATED OTP FOR {recipient_email}", flush=True)
    print(f" CODE: {otp} (Valid for 5 minutes)", flush=True)
    print(f"=======================================================\n", flush=True)
    
    # Check if we can send via Graph API
    sender_account = os.getenv('OTP_SENDER_EMAIL') or os.getenv('EMAIL_ACCOUNT')
    if sender_account:
        try:
            from graph_auth import get_graph_token
            token = get_graph_token()
            headers = {
                'Authorization': f'Bearer {token}',
                'Content-Type': 'application/json'
            }
            
            email_payload = {
                "message": {
                    "subject": f"Your Verification Code: {otp}",
                    "body": {
                        "contentType": "HTML",
                        "content": f"""
                        <div style="font-family: Arial, sans-serif; max-width: 500px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 8px;">
                            <h2 style="color: #0f172a; margin-bottom: 16px;">Email Automation Tool</h2>
                            <p style="color: #475569; font-size: 15px;">Your single-use login verification code is:</p>
                            <div style="background-color: #f1f5f9; padding: 18px; text-align: center; border-radius: 6px; margin: 24px 0;">
                                <span style="font-size: 32px; font-weight: bold; letter-spacing: 6px; color: #2563eb;">{otp}</span>
                            </div>
                            <p style="color: #64748b; font-size: 13px;">This code expires in 5 minutes. If you did not request this code, you can safely ignore this email.</p>
                        </div>
                        """
                    },
                    "toRecipients": [{"emailAddress": {"address": recipient_email}}]
                },
                "saveToSentItems": "false"
            }
            
            endpoint = f"https://graph.microsoft.com/v1.0/users/{sender_account}/sendMail"
            res = requests.post(endpoint, headers=headers, json=email_payload, timeout=10)
            if res.ok:
                return {'sent': True, 'method': 'graph_api'}
            else:
                print(f"[AUTH OTP] Graph API sendMail status {res.status_code}: {res.text}")
        except Exception as e:
            print(f"[AUTH OTP] Could not send via Graph API ({e}). OTP printed to console.")
            
    return {'sent': True, 'method': 'console'}

def jwt_required(f):
    """Decorator to require and decode JWT token for protected routes."""
    @wraps(f)
    def decorated(*args, **kwargs):
        auth_header = request.headers.get('Authorization', None)
        if not auth_header:
            return jsonify({'error': 'Authorization header is required'}), 401
            
        parts = auth_header.split()
        if len(parts) != 2 or parts[0].lower() != 'bearer':
            return jsonify({'error': 'Invalid Authorization header format. Format must be: Bearer <token>'}), 401
            
        token = parts[1]
        try:
            payload = decode_jwt_token(token)
            g.current_user = {
                'email': payload.get('email'),
                'name': payload.get('name') or extract_name_from_email(payload.get('email')),
                'account_type': payload.get('account_type', 'org')
            }
        except jwt.ExpiredSignatureError:
            return jsonify({'error': 'Session expired. Please log in again.'}), 401
        except jwt.InvalidTokenError:
            return jsonify({'error': 'Invalid session token. Please log in again.'}), 401
            
        return f(*args, **kwargs)
    return decorated
