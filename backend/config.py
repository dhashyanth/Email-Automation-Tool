import os
from dotenv import load_dotenv

# Try to load .env from parent directory
load_dotenv(os.path.join(os.path.dirname(os.path.dirname(__file__)), '.env'))

class Config:
    # MySQL Database Configuration
    DB_HOST = os.getenv('HOST_NAME', 'localhost')
    DB_USER = os.getenv('MAIN_DB_USER', 'root')
    DB_PASSWORD = os.getenv('MAIN_DB_PASSWORD', '')
    DB_PORT = os.getenv('PORT', '3306')
    DB_NAME = 'Email_Automation'
    
    SQLALCHEMY_DATABASE_URI = f"mysql+mysqlconnector://{DB_USER}:{DB_PASSWORD}@{DB_HOST}:{DB_PORT}/{DB_NAME}"
    SQLALCHEMY_TRACK_MODIFICATIONS = False
    
