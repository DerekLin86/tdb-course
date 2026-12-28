"""apps/api/tests/test_database_isolation.py
Guards that the application engine used by the test session is a throwaway file.
"""
from pathlib import Path
import tempfile
import database


def test_app_engine_uses_a_temporary_file() -> None:
    """The real engine, which init_db() and reset_db() write to, lives in the system temp folder."""
    db_path = Path(database.engine.url.replace("sqlite:///", "", 1))

    assert db_path.is_absolute()
    assert Path(tempfile.gettempdir()).resolve() in db_path.parents
    assert database.BASE_DIR not in db_path.parents
    assert db_path.parent.name.startswith("tdb-api-tests-")
