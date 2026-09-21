from flask import Flask
import os
from dotenv import load_dotenv

load_dotenv()
from flask_migrate import Migrate
from flask_cors import CORS
from config import Config
from models import db
from routes import api_bp

from flask_apscheduler import APScheduler
from datetime import datetime

# Initialize scheduler globally
scheduler = APScheduler()

def scheduled_email_fetch():
    # Import inside to prevent circular imports
    from ingestion import fetch_emails
    default_email = os.getenv('EMAIL_ACCOUNT')
    if default_email:
        print(f"\n[Scheduler] Triggering background email ingestion for {default_email}...")
        try:
            fetch_emails(user_email=default_email)
        except Exception as e:
            print(f"[Scheduler] Error running fetch_emails: {e}")
    else:
        print("\n[Scheduler] Background loop idle (dynamic multi-user mode: email sync is triggered per authenticated user session).")

def create_app():
    app = Flask(__name__)
    app.config.from_object(Config)
    
    # Scheduler configuration
    app.config['SCHEDULER_API_ENABLED'] = False
    
    # Initialize extensions
    db.init_app(app)
    with app.app_context():
        try:
            db.create_all()
        except Exception as e:
            print(f"[Database] Notice creating tables: {e}")
            
    Migrate(app, db)
    CORS(app, supports_credentials=True)
    
    # Initialize and start the scheduler if not already running
    should_run_scheduler = (
        os.environ.get('WERKZEUG_RUN_MAIN') == 'true' or 
        (not app.debug and os.environ.get('RUN_SCHEDULER', 'true').lower() == 'true')
    )
    if not scheduler.running and should_run_scheduler:
        scheduler.init_app(app)
        
        enable_loop = os.environ.get('ENABLE_LOOP', 'yes').lower() == 'yes'
        poll_interval = int(os.environ.get('POLL_INTERVAL_SECONDS', 30))
        
        if enable_loop:
            print(f"Starting email fetching loop every {poll_interval} seconds.")
            scheduler.add_job(
                id='fetch_emails_job',
                func=scheduled_email_fetch,
                trigger='interval',
                seconds=poll_interval
            )
        else:
            print("[Scheduler] Polling loop is disabled. Email ingestion is triggered on-demand per user session.")
            
        scheduler.start()
    
    # Register blueprints
    app.register_blueprint(api_bp, url_prefix='/api')
    
    @app.route('/health')
    def health_check():
        return {"status": "healthy"}
        
    return app

if __name__ == '__main__':
    app = create_app()
    host = os.environ.get('FLASK_HOST', '0.0.0.0')
    port = int(os.environ.get('FLASK_PORT', 5000))
    app.run(debug=True, host=host, port=port)

