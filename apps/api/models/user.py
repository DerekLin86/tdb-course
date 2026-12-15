"""apps/api/models/user.py
User ORM model for RBAC and LINE OAuth account linking.
"""
from datetime import datetime
from database import Base, Column, String, Integer, DateTime, ForeignKey, relationship


class User(Base):
    __tablename__ = "users"

    id = Column(String(), primary_key=True, index=True)
    line_user_id = Column(String(), unique=True, index=True, nullable=True)
    display_name = Column(String(), nullable=False)
    avatar_url = Column(String(), nullable=True)
    role = Column(String(), nullable=False, default="student")  # 'admin', 'teacher', 'student'
    is_linked = Column(Integer(), nullable=False, default=0)    # 0 = False, 1 = True
    student_id = Column(String(), foreign_key=ForeignKey("students.id", ondelete="SET NULL"), nullable=True, unique=True)
    # Password login (admin bootstrap). Written only by database.backfill_admin_account; never serialized.
    username = Column(String(), nullable=True)
    password_hash = Column(String(), nullable=True)
    created_at = Column(DateTime(), default=lambda: datetime.now().isoformat(), nullable=False)
    updated_at = Column(DateTime(), default=lambda: datetime.now().isoformat(), nullable=False)

    student = relationship("Student", back_populates="user")
