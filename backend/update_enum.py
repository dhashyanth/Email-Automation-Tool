from app import create_app
from models import db
from sqlalchemy import text

app = create_app()
with app.app_context():
    db.session.execute(text(
        "ALTER TABLE classifications MODIFY COLUMN primary_category "
        "ENUM('Enquiry','Sales','Advertisement','Finance','Marketing','HR','Other') NOT NULL"
    ))
    db.session.commit()
    print("Enum updated successfully!")
