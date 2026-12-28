"""apps/api/routers/system.py
System reset and administrative utilities.
"""
import logging
from fastapi import APIRouter, Depends, HTTPException, status
from database import Session, engine, get_db, is_production, reconcile_student_ticket_packs, reset_db
from schemas.system import SystemResetResponse
from services.auth_service import require_admin, require_teacher_or_admin

router = APIRouter(
    prefix="/system",
    tags=["System Utilities"],
    dependencies=[Depends(require_teacher_or_admin)],
)
logger = logging.getLogger(__name__)


@router.post("/reset", response_model=SystemResetResponse, status_code=status.HTTP_200_OK)
def reset_system_data(db: Session = Depends(get_db)):
    """Reset SQLite database and repopulate with initial demo mock datasets."""
    if is_production():
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="系統處於生產模式 (production)，禁止執行重置與示範資料清除作業",
        )
    reset_db()
    return SystemResetResponse(
        message="系統資料已成功重置為初始示範狀態",
        students_count=10,
        ticket_packs_count=10,
        sessions_count=2,
        attendance_count=2,
    )


@router.post(
    "/reconcile-tickets",
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_admin)],
)
def trigger_ticket_reconciliation(db: Session = Depends(get_db)):
    """Admin only: recompute every pack's balance from attendance, overwriting manual adjustments."""
    try:
        result = reconcile_student_ticket_packs(db.engine)
        return {
            "success": True,
            "message": "票卡堂數與出勤記錄對賬完成",
            "details": result,
        }
    except Exception as err:
        logger.exception("ticket reconciliation failed")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="對賬作業執行失敗，請稍後再試",
        ) from err
