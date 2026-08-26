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
    print("\n[Scheduler] Triggering background email ingestion...")
    try:
        fetch_emails()
    except Exception as e:
        print(f"[Scheduler] Error running fetch_emails: {e}")

def create_app():
    app = Flask(__name__)
    app.config.from_object(Config)
    
    # Scheduler configuration
    app.config['SCHEDULER_API_ENABLED'] = False
    
    # Initialize extensions
    db.init_app(app)
    Migrate(app, db)
    CORS(app, supports_credentials=True)
    
    # Initialize and start the scheduler if not already running
    if not scheduler.running and os.environ.get('WERKZEUG_RUN_MAIN') == 'true':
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
            print("Loop is disabled. Running email fetch ONCE immediately.")
            scheduler.add_job(
                id='fetch_emails_job_once',
                func=scheduled_email_fetch,
                trigger='date', # Runs once at the current time
                run_date=datetime.now()
            )
            
        scheduler.start()
    
    # Register blueprints
    app.register_blueprint(api_bp, url_prefix='/api')
    
    @app.route('/health')
    def health_check():
        return {"status": "healthy"}
        
    return app

if __name__ == '__main__':
    app = create_app()
    app.run(debug=True, port=5000)
