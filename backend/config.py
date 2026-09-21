import os
import socket
from dotenv import load_dotenv

# Try to load .env from parent directory
load_dotenv(os.path.join(os.path.dirname(os.path.dirname(__file__)), '.env'))

def is_db_reachable(host, port, timeout=1.5):
    """Check if the target database host/port is accepting connections."""
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sock.settimeout(timeout)
        result = sock.connect_ex((host, int(port)))
        sock.close()
        return result == 0
    except Exception:
        return False

class Config:
    # MySQL Database Configuration
    DB_HOST = os.getenv('HOST_NAME', 'localhost')
    DB_USER = os.getenv('MAIN_DB_USER', 'root')
    DB_PASSWORD = os.getenv('MAIN_DB_PASSWORD', '')
    DB_PORT = os.getenv('PORT', '3306')
    DB_NAME = 'Email_Automation'
    
    use_sqlite_forced = os.getenv('USE_SQLITE', '').lower() in ('true', '1', 'yes')
    sqlite_db_path = os.path.join(os.path.dirname(__file__), 'email_automation.db')
    
    if use_sqlite_forced:
        print(f"\n[Database] USE_SQLITE is active. Using local SQLite: {sqlite_db_path}\n", flush=True)
        SQLALCHEMY_DATABASE_URI = f"sqlite:///{sqlite_db_path}"
    elif not is_db_reachable(DB_HOST, DB_PORT, timeout=1.5):
        print(f"\n=======================================================", flush=True)
        print(f" [DATABASE NOTICE] MySQL at {DB_HOST}:{DB_PORT} is unreachable.", flush=True)
        print(f" (Tailscale node appears to be offline / connection timed out).", flush=True)
        print(f" Automatically falling back to local SQLite: {sqlite_db_path}", flush=True)
        print(f"=======================================================\n", flush=True)
        SQLALCHEMY_DATABASE_URI = f"sqlite:///{sqlite_db_path}"
    else:
        print(f"\n[Database] Successfully connected to MySQL at {DB_HOST}:{DB_PORT}.\n", flush=True)
        SQLALCHEMY_DATABASE_URI = f"mysql+mysqlconnector://{DB_USER}:{DB_PASSWORD}@{DB_HOST}:{DB_PORT}/{DB_NAME}"
        
    SQLALCHEMY_TRACK_MODIFICATIONS = False
