import time
import os
import requests
from dotenv import load_dotenv

# Load credentials
load_dotenv(os.path.join(os.path.dirname(os.path.dirname(__file__)), '.env'))
email_acc = os.getenv('EMAIL_ACCOUNT')

if not email_acc:
    print("Could not load EMAIL_ACCOUNT from .env")
    exit(1)

try:
    from graph_auth import get_graph_token
except ImportError:
    print("Could not import graph_auth. Ensure it is in the same directory.")
    exit(1)

emails_to_send = [
    # Enquiry
    {"subject": "Inquiry about pricing plans", "body": "Hello, I am interested in your software. Could you please send me the pricing plans for an enterprise setup? Thanks.", "category": "Enquiry"},
    {"subject": "Product Availability", "body": "Hi, I noticed the premium tier is out of stock. When will it be available again?", "category": "Enquiry"},
    {"subject": "Question regarding features", "body": "Good morning, Does your tool support automated reporting?", "category": "Enquiry"},
    
    # Sales
    {"subject": "New order received: #10024", "body": "Dear team, a new order has been placed. Please process it immediately.", "category": "Sales"},
    {"subject": "Quarterly Sales Target Reached", "body": "Great news! We have hit our Q3 sales target. Let's keep the momentum going.", "category": "Sales"},
    {"subject": "Upsell opportunity with Client XYZ", "body": "Client XYZ is interested in upgrading their plan. Let's schedule a call.", "category": "Sales"},
    
    # Advertisement
    {"subject": "Special Offer: 50% Off Everything!", "body": "Don't miss our summer sale! Get 50% off on all products. Shop now!", "category": "Advertisement"},
    {"subject": "Buy 1 Get 1 Free - Limited Time", "body": "Our biggest promotion of the year is here. Grab this BOGO offer before it expires.", "category": "Advertisement"},
    {"subject": "New Product Launch - Be the first to try", "body": "Introducing our newest feature. Click here to learn more and get early access.", "category": "Advertisement"},
    
    # Finance
    {"subject": "Invoice Overdue - Please Remit Payment", "body": "Your invoice #4992 is 5 days overdue. Please submit payment as soon as possible.", "category": "Finance"},
    {"subject": "Q2 Financial Report Available", "body": "The Q2 financial report has been finalized and is attached for your review.", "category": "Finance"},
    {"subject": "Expense Report Approval Required", "body": "Please review and approve the recent travel expenses for the sales team.", "category": "Finance"},
    
    # Marketing
    {"subject": "Draft for new marketing campaign", "body": "Please review the attached draft for the upcoming social media marketing campaign.", "category": "Marketing"},
    {"subject": "Webinar Registration Numbers", "body": "We currently have 500 registrants for next week's webinar. Can we push another email blast?", "category": "Marketing"},
    {"subject": "SEO Optimization Results", "body": "Our recent SEO efforts have increased organic traffic by 25%. See the report for details.", "category": "Marketing"},
    {"subject": "Content strategy meeting", "body": "Let's align on the blog post topics for the next month.", "category": "Marketing"},
    
    # HR
    {"subject": "Candidate Interview Schedule", "body": "Please find the interview schedule for the software engineer candidates.", "category": "HR"},
    {"subject": "Annual Performance Reviews", "body": "A reminder that annual performance reviews are due next Friday. Please complete them.", "category": "HR"},
    {"subject": "Updated Company Policies", "body": "We have updated our work-from-home policies. Please read the attached document.", "category": "HR"},
    {"subject": "Welcome to the team!", "body": "Please join me in welcoming our new designer to the team.", "category": "HR"}
]

print(f"Sending 20 emails to {email_acc}...")
try:
    token = get_graph_token()
    headers = {
        'Authorization': f'Bearer {token}',
        'Content-Type': 'application/json'
    }
    
    for idx, email_data in enumerate(emails_to_send, 1):
        subject = f"[{email_data['category']}] {email_data['subject']}"
        body = email_data['body']
        
        message_payload = {
            "message": {
                "subject": subject,
                "body": {
                    "contentType": "Text",
                    "content": body
                },
                "toRecipients": [{"emailAddress": {"address": email_acc}}]
            },
            "saveToSentItems": "true"
        }
        
        endpoint = f"https://graph.microsoft.com/v1.0/users/{email_acc}/sendMail"
        response = requests.post(endpoint, headers=headers, json=message_payload)
        
        if response.ok:
            print(f"Sent {idx}/20: {subject}")
        else:
            print(f"Failed {idx}/20: {response.status_code} - {response.text}")
            
        time.sleep(1) # Add a small delay to avoid rate limits
        
    print("All emails sent successfully!")
except Exception as e:
    print(f"Error sending emails: {e}")
