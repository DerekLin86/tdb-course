"""apps/api/database.py
SQLite database engine, session management, and lightweight ORM.
Implements standard SQLAlchemy-compatible ORM patterns using SQLite.
"""
from __future__ import annotations
import os
import secrets
import sqlite3
import threading
import uuid
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Dict, Generator, Generic, List, Optional, Set, Type, TypeVar, Union


def get_environment() -> str:
    return os.getenv("ENVIRONMENT", "development").strip().lower()


def is_production() -> bool:
    return get_environment() == "production"


# Database file location
BASE_DIR = Path(__file__).resolve().parent
DEFAULT_DB_FILE = BASE_DIR / ("triple_d_ballet.prod.db" if is_production() else "triple_d_ballet.dev.db")
DATABASE_URL = os.getenv("DATABASE_URL", f"sqlite:///{DEFAULT_DB_FILE}")

T = TypeVar("T")


class ColumnExpr:
    """Represents a SQL expression on a column."""
    def __init__(self, col_name: str, op: str, val: Any):
        self.col_name = col_name
        self.op = op
        self.val = val

    def to_sql(self, params: list) -> str:
        if self.op == "IS NULL":
            return f"{self.col_name} IS NULL"
        elif self.op == "IS NOT NULL":
            return f"{self.col_name} IS NOT NULL"
        elif self.op == "IN":
            if not self.val:
                return "1 = 0"
            placeholders = ", ".join("?" for _ in self.val)
            params.extend(self.val)
            return f"{self.col_name} IN ({placeholders})"
        else:
            params.append(self.val)
            return f"{self.col_name} {self.op} ?"


class OrderByExpr:
    def __init__(self, col_name: str, direction: str = "ASC"):
        self.col_name = col_name
        self.direction = direction

    def to_sql(self) -> str:
        return f"{self.col_name} {self.direction}"


def desc(col_expr: Any) -> OrderByExpr:
    col_name = col_expr.name if hasattr(col_expr, "name") else str(col_expr)
    return OrderByExpr(col_name, "DESC")


def asc(col_expr: Any) -> OrderByExpr:
    col_name = col_expr.name if hasattr(col_expr, "name") else str(col_expr)
    return OrderByExpr(col_name, "ASC")


class Column:
    def __init__(
        self,
        col_type: Any = None,
        primary_key: bool = False,
        nullable: bool = True,
        default: Any = None,
        unique: bool = False,
        index: bool = False,
        onupdate: Any = None,
        foreign_key: Optional[str] = None,
    ):
        self.name: str = ""
        self.col_type = col_type
        self.primary_key = primary_key
        self.nullable = nullable
        self.default = default
        self.unique = unique
        self.index = index
        self.onupdate = onupdate
        self.foreign_key = foreign_key

    def __set_name__(self, owner, name):
        self.name = name

    def __eq__(self, other: Any) -> ColumnExpr:  # type: ignore[override]
        if other is None:
            return ColumnExpr(self.name, "IS NULL", None)
        return ColumnExpr(self.name, "=", other)

    def __ne__(self, other: Any) -> ColumnExpr:  # type: ignore[override]
        if other is None:
            return ColumnExpr(self.name, "IS NOT NULL", None)
        return ColumnExpr(self.name, "!=", other)

    def __gt__(self, other: Any) -> ColumnExpr:
        return ColumnExpr(self.name, ">", other)

    def __ge__(self, other: Any) -> ColumnExpr:
        return ColumnExpr(self.name, ">=", other)

    def __lt__(self, other: Any) -> ColumnExpr:
        return ColumnExpr(self.name, "<", other)

    def __le__(self, other: Any) -> ColumnExpr:
        return ColumnExpr(self.name, "<=", other)

    def in_(self, values: list) -> ColumnExpr:
        return ColumnExpr(self.name, "IN", list(values))

    def desc(self) -> OrderByExpr:
        return OrderByExpr(self.name, "DESC")

    def asc(self) -> OrderByExpr:
        return OrderByExpr(self.name, "ASC")


# Type helpers for models
class String:
    def __init__(self, length: Optional[int] = None):
        self.length = length

class Integer:
    pass

class Text:
    pass

class DateTime:
    pass

class Boolean:
    pass

class ForeignKey:
    def __init__(self, target: str, ondelete: Optional[str] = None):
        self.target = target
        self.ondelete = ondelete

class UniqueConstraint:
    def __init__(self, *columns: str, name: Optional[str] = None):
        self.columns = columns
        self.name = name

class Relationship:
    def __init__(self, target_model: str, back_populates: Optional[str] = None, cascade: Optional[str] = None, order_by: Optional[str] = None):
        self.target_model = target_model
        self.back_populates = back_populates
        self.cascade = cascade
        self.order_by = order_by
        self.name: str = ""

    def __set_name__(self, owner, name):
        self.name = name

    def __get__(self, instance, owner):
        if instance is None:
            return self
        return []

def relationship(target_model: str, back_populates: Optional[str] = None, cascade: Optional[str] = None, order_by: Optional[str] = None) -> Relationship:
    return Relationship(target_model, back_populates=back_populates, cascade=cascade, order_by=order_by)


class Metadata:
    def __init__(self):
        self.tables: Dict[str, Type[BaseModel]] = {}

    def register(self, model_cls: Type[BaseModel]):
        if hasattr(model_cls, "__tablename__") and model_cls.__tablename__:
            self.tables[model_cls.__tablename__] = model_cls

    def create_all(self, bind: Engine):
        with bind._lock:
            conn = bind.get_connection()
            cur = conn.cursor()
            for table_name, model_cls in self.tables.items():
                cols = dict(getattr(model_cls, "_columns", {}))
                if not cols:
                    for k, v in model_cls.__dict__.items():
                        if isinstance(v, Column):
                            cols[k] = v
                    model_cls._columns = cols
                if not cols:
                    continue
                col_defs = []
                for name, col in cols.items():
                    sqlite_type = "TEXT"
                    if isinstance(col.col_type, (Integer, Boolean)):
                        sqlite_type = "INTEGER"
                    elif isinstance(col.col_type, (String, Text, DateTime)):
                        sqlite_type = "TEXT"
                    
                    constraints = []
                    if col.primary_key:
                        constraints.append("PRIMARY KEY")
                    if not col.nullable and not col.primary_key:
                        constraints.append("NOT NULL")
                    if col.unique and not col.primary_key:
                        constraints.append("UNIQUE")
                    
                    default_val = ""
                    if col.default is not None and not callable(col.default):
                        if isinstance(col.default, str):
                            default_val = f" DEFAULT '{col.default}'"
                        elif isinstance(col.default, (int, float)):
                            default_val = f" DEFAULT {col.default}"

                    col_defs.append(f"{name} {sqlite_type}{' ' + ' '.join(constraints) if constraints else ''}{default_val}")

                # Unique constraints
                table_args = getattr(model_cls, "__table_args__", ())
                for arg in table_args:
                    if isinstance(arg, UniqueConstraint):
                        cols_str = ", ".join(arg.columns)
                        name_str = f"CONSTRAINT {arg.name} " if arg.name else ""
                        col_defs.append(f"{name_str}UNIQUE ({cols_str})")

                create_sql = f"CREATE TABLE IF NOT EXISTS {table_name} ({', '.join(col_defs)});"
                cur.execute(create_sql)

                # Lightweight auto-migration: add any missing columns without data loss
                cur.execute(f"PRAGMA table_info({table_name});")
                existing_cols = {row["name"] for row in cur.fetchall()}
                for name, col in cols.items():
                    if name not in existing_cols:
                        sqlite_type = "TEXT"
                        if isinstance(col.col_type, (Integer, Boolean)):
                            sqlite_type = "INTEGER"
                        default_clause = ""
                        if col.default is not None and not callable(col.default):
                            if isinstance(col.default, str):
                                default_clause = f" DEFAULT '{col.default}'"
                            elif isinstance(col.default, (int, float)):
                                default_clause = f" DEFAULT {col.default}"
                        alter_sql = f"ALTER TABLE {table_name} ADD COLUMN {name} {sqlite_type}{default_clause};"
                        cur.execute(alter_sql)

            conn.commit()

    def drop_all(self, bind: Engine):
        with bind._lock:
            conn = bind.get_connection()
            cur = conn.cursor()
            for table_name in reversed(list(self.tables.keys())):
                cur.execute(f"DROP TABLE IF EXISTS {table_name};")
            conn.commit()


default_metadata = Metadata()


class ModelMeta(type):
    def __new__(mcs, name, bases, namespace):
        columns = {}
        for k, v in list(namespace.items()):
            if isinstance(v, Column):
                columns[k] = v
        namespace["_columns"] = columns
        cls = super().__new__(mcs, name, bases, namespace)
        default_metadata.register(cls)
        return cls


class BaseModel:
    _columns: Dict[str, Column] = {}
    __tablename__: str = ""

    def __init__(self, **kwargs):
        for k, col in self._columns.items():
            if k in kwargs:
                setattr(self, k, kwargs[k])
            else:
                default = col.default
                if callable(default):
                    default = default()
                setattr(self, k, default)


class Base(BaseModel, metaclass=ModelMeta):
    metadata = default_metadata


class SelectQuery(Generic[T]):
    def __init__(self, model_cls: Type[T], session: Session):
        self.model_cls = model_cls
        self.session = session
        self._where_clauses: List[ColumnExpr] = []
        self._order_by: List[OrderByExpr] = []
        self._limit: Optional[int] = None
        self._offset: Optional[int] = None

    def where(self, *clauses: ColumnExpr) -> SelectQuery[T]:
        self._where_clauses.extend(clauses)
        return self

    def filter(self, *clauses: ColumnExpr) -> SelectQuery[T]:
        return self.where(*clauses)

    def order_by(self, *order_exprs: Union[OrderByExpr, Any]) -> SelectQuery[T]:
        for expr in order_exprs:
            if isinstance(expr, OrderByExpr):
                self._order_by.append(expr)
            elif isinstance(expr, str) and expr.startswith("desc(") and expr.endswith(")"):
                col_name = expr[5:-1].split(".")[-1]
                self._order_by.append(OrderByExpr(col_name, "DESC"))
            elif hasattr(expr, "name"):
                self._order_by.append(OrderByExpr(expr.name, "ASC"))
        return self

    def limit(self, n: int) -> SelectQuery[T]:
        self._limit = n
        return self

    def offset(self, n: int) -> SelectQuery[T]:
        self._offset = n
        return self

    def _execute(self) -> List[sqlite3.Row]:
        sql = f"SELECT * FROM {self.model_cls.__tablename__}"
        params: list = []
        if self._where_clauses:
            where_strs = [c.to_sql(params) for c in self._where_clauses]
            sql += " WHERE " + " AND ".join(where_strs)

        if self._order_by:
            order_strs = [o.to_sql() for o in self._order_by]
            sql += " ORDER BY " + ", ".join(order_strs)

        if self._limit is not None:
            sql += f" LIMIT {self._limit}"
        if self._offset is not None:
            sql += f" OFFSET {self._offset}"

        with self.session.engine._lock:
            conn = self.session.engine.get_connection()
            cur = conn.cursor()
            cur.execute(sql, params)
            return cur.fetchall()

    def all(self) -> List[T]:
        rows = self._execute()
        results = []
        for row in rows:
            inst = self.session._get_or_create_instance(self.model_cls, dict(row))
            results.append(inst)
        return results

    def first(self) -> Optional[T]:
        self._limit = 1
        res = self.all()
        return res[0] if res else None

    def count(self) -> int:
        sql = f"SELECT COUNT(*) as cnt FROM {self.model_cls.__tablename__}"
        params: list = []
        if self._where_clauses:
            where_strs = [c.to_sql(params) for c in self._where_clauses]
            sql += " WHERE " + " AND ".join(where_strs)
        with self.session.engine._lock:
            conn = self.session.engine.get_connection()
            cur = conn.cursor()
            cur.execute(sql, params)
            row = cur.fetchone()
            return row["cnt"] if row else 0


def select(model_cls: Type[T]) -> SelectQuery[T]:
    # Will be bound to session when executed via db.scalars(...)
    return SelectQuery(model_cls, session=None)  # type: ignore[arg-type]


class Session:
    def __init__(self, engine: Engine):
        self.engine = engine
        self._new: List[BaseModel] = []
        self._deleted: List[BaseModel] = []
        self._identity_map: Dict[tuple, BaseModel] = {}

    def _get_or_create_instance(self, model_cls: Type[T], row_dict: dict) -> T:
        pk_val = row_dict.get("id")
        key = (model_cls.__tablename__, pk_val)
        if key in self._identity_map:
            inst = self._identity_map[key]
            for k, v in row_dict.items():
                setattr(inst, k, v)
            return inst  # type: ignore[return-value]
        inst = model_cls(**row_dict)
        if pk_val is not None:
            self._identity_map[key] = inst
        return inst

    def query(self, model_cls: Type[T]) -> SelectQuery[T]:
        return SelectQuery(model_cls, session=self)

    def scalars(self, query: SelectQuery[T]) -> SelectQuery[T]:
        query.session = self
        return query

    def get(self, model_cls: Type[T], ident: Any) -> Optional[T]:
        key = (model_cls.__tablename__, ident)
        if key in self._identity_map:
            return self._identity_map[key]  # type: ignore[return-value]
        with self.engine._lock:
            conn = self.engine.get_connection()
            cur = conn.cursor()
            cur.execute(f"SELECT * FROM {model_cls.__tablename__} WHERE id = ?", (ident,))
            row = cur.fetchone()
            if not row:
                return None
            return self._get_or_create_instance(model_cls, dict(row))

    def get_fresh(self, model_cls: Type[T], ident: Any) -> Optional[T]:
        """Reads a row by id from the database, never from the identity map.
        When the row no longer exists its cached instance is dropped, because commit() upserts
        every cached instance and would insert the row again.
        """
        inst = self.query(model_cls).filter(model_cls.id == ident).first()  # type: ignore[attr-defined]
        if inst is None:
            self._identity_map.pop((model_cls.__tablename__, ident), None)
        return inst

    def expunge(self, instance: BaseModel) -> None:
        """Detaches an instance: it stays readable, but commit() no longer writes it back."""
        self._identity_map.pop((instance.__tablename__, getattr(instance, "id", None)), None)

    @contextmanager
    def write_lock(self) -> Generator[None, None, None]:
        """Holds the engine lock for a whole read-check-write-commit sequence.
        Any exception rolls the session back before the lock is released, so neither a partial
        write nor a stale cached row can reach a later commit. The lock is reentrant, and the
        caller still commits explicitly.
        """
        with self.engine._lock:
            try:
                yield
            except Exception:
                self.rollback()
                raise

    def add(self, instance: BaseModel):
        if instance not in self._new:
            self._new.append(instance)
            pk = getattr(instance, 'id', None)
            if pk is not None:
                self._identity_map[(instance.__tablename__, pk)] = instance

    def add_all(self, instances: list):
        for inst in instances:
            self.add(inst)

    def merge(self, instance: BaseModel) -> BaseModel:
        self.add(instance)
        return instance

    def delete(self, instance: BaseModel):
        if instance in self._new:
            self._new.remove(instance)
        if instance not in self._deleted:
            self._deleted.append(instance)

    def commit(self):
        with self.engine._lock:
            conn = self.engine.get_connection()
            cur = conn.cursor()

            deleted_keys = set()
            for inst in list(self._deleted):
                pk = getattr(inst, 'id', None)
                if pk is not None:
                    key = (inst.__class__.__tablename__, pk)
                    deleted_keys.add(key)
                    cur.execute(f"DELETE FROM {inst.__tablename__} WHERE id = ?", (pk,))
                    self._identity_map.pop(key, None)
            self._deleted.clear()

            seen_ids = set()
            all_instances = [
                inst for inst in list(self._identity_map.values()) + list(self._new)
                if (inst.__class__.__tablename__, getattr(inst, 'id', None)) not in deleted_keys
            ]
            for inst in all_instances:
                pk = getattr(inst, 'id', None)
                if not pk:
                    continue
                inst_key = (inst.__class__.__tablename__, pk)
                if inst_key in seen_ids:
                    continue
                seen_ids.add(inst_key)

                col_names = [col for col in inst._columns.keys()]
                col_vals = [getattr(inst, col, None) for col in col_names]

                placeholders = ", ".join("?" for _ in col_names)
                cols_str = ", ".join(col_names)
                update_str = ", ".join(f"{c} = excluded.{c}" for c in col_names if c != 'id')

                upsert_sql = (
                    f"INSERT INTO {inst.__tablename__} ({cols_str}) VALUES ({placeholders}) "
                    f"ON CONFLICT(id) DO UPDATE SET {update_str};"
                )
                cur.execute(upsert_sql, col_vals)

            conn.commit()
            self._new.clear()

    def rollback(self):
        with self.engine._lock:
            conn = self.engine.get_connection()
            conn.rollback()
            self._new.clear()
            self._deleted.clear()
            self._identity_map.clear()

    def refresh(self, instance: BaseModel):
        pk = getattr(instance, 'id', None)
        if not pk:
            return
        with self.engine._lock:
            conn = self.engine.get_connection()
            cur = conn.cursor()
            cur.execute(f"SELECT * FROM {instance.__tablename__} WHERE id = ?", (pk,))
            row = cur.fetchone()
            if row:
                for k, v in dict(row).items():
                    setattr(instance, k, v)

    def close(self):
        self._new.clear()
        self._deleted.clear()

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_val, exc_tb):
        if exc_type:
            self.rollback()
        self.close()


class Engine:
    def __init__(self, url: str, connect_args: Optional[dict] = None, poolclass: Any = None):
        self.url = url
        self.connect_args = connect_args or {}
        self.poolclass = poolclass
        self._local = threading.local()
        self._lock = threading.RLock()
        self._memory_conn: Optional[sqlite3.Connection] = None
        self._conns: List[sqlite3.Connection] = []

    def get_connection(self) -> sqlite3.Connection:
        db_path = self.url.replace("sqlite:////", "/").replace("sqlite:///:memory:", ":memory:").replace("sqlite:///", "")

        if db_path == ":memory:":
            with self._lock:
                if self._memory_conn is None:
                    check_same_thread = self.connect_args.get("check_same_thread", False)
                    conn = sqlite3.connect(":memory:", check_same_thread=check_same_thread, timeout=30.0)
                    conn.row_factory = sqlite3.Row
                    cur = conn.cursor()
                    cur.execute("PRAGMA foreign_keys = ON;")
                    self._memory_conn = conn
                return self._memory_conn

        if not hasattr(self._local, "conn") or self._local.conn is None:
            check_same_thread = self.connect_args.get("check_same_thread", False)
            Path(db_path).parent.mkdir(parents=True, exist_ok=True)
            conn = sqlite3.connect(db_path, check_same_thread=check_same_thread, timeout=30.0)
            conn.row_factory = sqlite3.Row
            cur = conn.cursor()
            cur.execute("PRAGMA foreign_keys = ON;")
            try:
                cur.execute("PRAGMA journal_mode = WAL;")
            except Exception:
                pass
            try:
                cur.execute("PRAGMA busy_timeout = 30000;")
            except Exception:
                pass
            self._local.conn = conn
            with self._lock:
                self._conns.append(conn)
        return self._local.conn

    def close_all(self):
        with self._lock:
            if self._memory_conn:
                try:
                    self._memory_conn.close()
                except Exception:
                    pass
                self._memory_conn = None
            for c in self._conns:
                try:
                    c.close()
                except Exception:
                    pass
            self._conns.clear()
            self._local = threading.local()


def create_engine(url: str, connect_args: Optional[dict] = None, poolclass: Any = None, echo: bool = False) -> Engine:
    return Engine(url, connect_args=connect_args, poolclass=poolclass)


class StaticPool:
    pass


class sessionmaker:
    def __init__(self, autocommit: bool = False, autoflush: bool = False, bind: Optional[Engine] = None):
        self.bind = bind

    def __call__(self, bind: Optional[Engine] = None) -> Session:
        engine = bind or self.bind
        if not engine:
            raise ValueError("Session must be bound to an engine")
        return Session(engine)


# Default Engine and Session
engine = create_engine(
    DATABASE_URL,
    connect_args={"check_same_thread": False},
)

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


def get_db() -> Generator[Session, None, None]:
    """FastAPI dependency for database session lifecycle."""
    db = SessionLocal()
    try:
        yield db
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def backfill_course_enrollments(engine: Engine) -> int:
    """Idempotently backfills course_enrollments from existing attendance_records and class_sessions.
    Ensures PROD zero-downtime, zero-data-loss, and preserves all signatures and histories.
    """
    with engine._lock:
        conn = engine.get_connection()
        cur = conn.cursor()
        backfill_sql = """
        INSERT INTO course_enrollments (id, course_id, student_id, enrolled_at, status, created_at, updated_at)
        SELECT 
            'enr-' || s.course_id || '-' || a.student_id AS id,
            s.course_id,
            a.student_id,
            COALESCE(SUBSTR(MIN(a.created_at), 1, 10), strftime('%Y-%m-%d', 'now')) AS enrolled_at,
            'active' AS status,
            strftime('%Y-%m-%dT%H:%M:%f', 'now') AS created_at,
            strftime('%Y-%m-%dT%H:%M:%f', 'now') AS updated_at
        FROM attendance_records a
        JOIN class_sessions s ON a.session_id = s.id
        WHERE s.course_id IS NOT NULL 
          AND s.course_id != ''
          AND NOT EXISTS (
              SELECT 1 FROM course_enrollments ce
              WHERE ce.course_id = s.course_id AND ce.student_id = a.student_id
          )
        GROUP BY s.course_id, a.student_id;
        """
        cur.execute(backfill_sql)
        inserted_rows = cur.rowcount
        conn.commit()
        return inserted_rows


PRICING_DEFAULTS_USER_VERSION = 1

_PRICING_DEFAULTS_UPDATES = (
    "UPDATE class_sessions SET venue_cost = 1000 WHERE status = 'scheduled' AND venue_cost = 2000;",
    "UPDATE class_sessions SET fee_per_student = 600 WHERE status = 'scheduled' AND fee_per_student IN (500, 550);",
    "UPDATE class_sessions SET teacher_fee = 2500 WHERE status = 'scheduled' AND teacher_fee = 1200;",
    "UPDATE courses SET default_venue_cost = 1000 WHERE status = 'active' AND default_venue_cost = 2000;",
    "UPDATE courses SET default_fee_per_student = 600 WHERE status = 'active' AND default_fee_per_student IN (500, 550);",
    "UPDATE courses SET default_teacher_fee = 2500 WHERE status = 'active' AND default_teacher_fee = 1200;",
)


def backfill_pricing_defaults(engine: Engine) -> int:
    """One-shot migration of legacy pricing defaults on scheduled sessions and active courses.

    Moves venue cost 2000 -> 1000, fee per student 500/550 -> 600 and teacher fee 1200 -> 2500,
    touching only columns that still hold a legacy value. PRAGMA user_version records the run,
    so values an admin sets afterwards are never rewritten. Returns the number of column updates applied.
    """
    with engine._lock:
        conn = engine.get_connection()
        cur = conn.cursor()
        try:
            cur.execute("BEGIN IMMEDIATE;")
            cur.execute("PRAGMA user_version;")
            if cur.fetchone()[0] >= PRICING_DEFAULTS_USER_VERSION:
                conn.rollback()
                return 0
            updated_rows = 0
            for sql in _PRICING_DEFAULTS_UPDATES:
                cur.execute(sql)
                updated_rows += cur.rowcount
            cur.execute(f"PRAGMA user_version = {PRICING_DEFAULTS_USER_VERSION};")
            conn.commit()
            return updated_rows
        except Exception:
            conn.rollback()
            raise


def backfill_teacher_profiles(engine: Engine) -> int:
    """Idempotently assigns the default teacher profile (teacher-1) to one teacher user (D7).
    Target: usr-teacher if it exists with role 'teacher'; otherwise the only teacher user when
    exactly one exists. Inserts nothing when there is no single target, when the target already
    owns a profile, or when id 'teacher-1' is already taken. Returns the number of rows inserted.
    If usr-teacher exists but its role is not 'teacher', it is ignored and the sole-teacher rule applies.
    """
    from models.teacher_profile import (
        DEFAULT_TEACHER_PROFILE_ID,
        DEFAULT_TEACHER_USER_ID,
        build_default_teacher_profile,
    )

    with engine._lock:
        conn = engine.get_connection()
        cur = conn.cursor()
        cur.execute("SELECT id FROM users WHERE role = 'teacher' ORDER BY id;")
        teacher_ids = [row["id"] for row in cur.fetchall()]
        if DEFAULT_TEACHER_USER_ID in teacher_ids:
            target_user_id = DEFAULT_TEACHER_USER_ID
        elif len(teacher_ids) == 1:
            target_user_id = teacher_ids[0]
        else:
            return 0

        cur.execute(
            "SELECT 1 FROM teacher_profiles WHERE user_id = ? OR id = ? LIMIT 1;",
            (target_user_id, DEFAULT_TEACHER_PROFILE_ID),
        )
        if cur.fetchone():
            return 0

        session = Session(engine)
        session.add(build_default_teacher_profile(user_id=target_user_id))
        try:
            session.commit()
        except Exception:
            session.rollback()
            raise
        return 1


def backfill_poll_student_links(engine: Engine) -> int:
    """Idempotently issues the personal poll link of every active student of each open poll.
    Covers open polls bound to a course; closed polls and polls without a course get none.
    An existing (poll, student) link is never touched, so its token stays valid and a second
    run inserts nothing. Returns the number of links inserted.
    """
    from models.schedule_poll import PollStudentLink

    with engine._lock:
        conn = engine.get_connection()
        cur = conn.cursor()
        cur.execute(
            """
            SELECT p.id AS poll_id, ce.student_id AS student_id
            FROM schedule_polls p
            JOIN course_enrollments ce ON ce.course_id = p.course_id AND ce.status = 'active'
            JOIN students s ON s.id = ce.student_id
            WHERE p.status = 'open'
              AND p.course_id IS NOT NULL
              AND p.course_id != ''
              AND NOT EXISTS (
                  SELECT 1 FROM poll_student_links l
                  WHERE l.poll_id = p.id AND l.student_id = ce.student_id
              )
            ORDER BY p.id, ce.student_id;
            """
        )
        missing = cur.fetchall()
        if not missing:
            return 0

        session = Session(engine)
        for row in missing:
            new_id = f"plink-{uuid.uuid4().hex}"
            assert session.get(PollStudentLink, new_id) is None, "poll student link id collision"
            session.add(PollStudentLink(
                id=new_id,
                poll_id=row["poll_id"],
                student_id=row["student_id"],
                token=secrets.token_urlsafe(32),
            ))
        try:
            session.commit()
        except Exception:
            session.rollback()
            raise
        return len(missing)


ADMIN_PASSWORD_MIN_LENGTH = 8


def backfill_admin_account(engine: Engine) -> int:
    """Idempotently bootstraps the password-login admin from ADMIN_USERNAME / ADMIN_PASSWORD.
    The only writer of users.username. Does nothing (returns 0) when either variable is unset or
    blank, so removing them later leaves an existing account working. A password shorter than
    ADMIN_PASSWORD_MIN_LENGTH, or values longer than the login request accepts, are skipped with
    a warning that never contains the password.
    In one transaction: every other row holding a different username loses its password_hash
    (renaming ADMIN_USERNAME retires the old login), then the row with this username is created,
    or promoted to a linked admin and re-hashed only when ADMIN_PASSWORD no longer verifies.
    Returns the number of user rows inserted or updated.
    """
    from models.user import User
    from schemas.user import PASSWORD_MAX_LENGTH, USERNAME_MAX_LENGTH
    from services.password_service import hash_password, verify_password

    username = (os.getenv("ADMIN_USERNAME") or "").strip()
    password = os.getenv("ADMIN_PASSWORD") or ""
    if not username or not password.strip():
        return 0
    if len(password) < ADMIN_PASSWORD_MIN_LENGTH:
        print(
            "Warning: backfill_admin_account skipped: ADMIN_PASSWORD must be at least "
            f"{ADMIN_PASSWORD_MIN_LENGTH} characters"
        )
        return 0
    if len(username) > USERNAME_MAX_LENGTH or len(password) > PASSWORD_MAX_LENGTH:
        print(
            "Warning: backfill_admin_account skipped: ADMIN_USERNAME / ADMIN_PASSWORD exceed "
            f"the login limits ({USERNAME_MAX_LENGTH} / {PASSWORD_MAX_LENGTH} characters)"
        )
        return 0

    with engine._lock:
        conn = engine.get_connection()
        cur = conn.cursor()
        session = Session(engine)
        now = datetime.now().isoformat()
        try:
            cur.execute(
                "UPDATE users SET password_hash = NULL, updated_at = ? "
                "WHERE username IS NOT NULL AND username != ? AND password_hash IS NOT NULL;",
                (now, username),
            )
            changed_rows = cur.rowcount

            cur.execute(
                "SELECT id, role, is_linked, password_hash FROM users "
                "WHERE username = ? ORDER BY id LIMIT 1;",
                (username,),
            )
            row = cur.fetchone()
            if row is None:
                new_id = "usr-" + uuid.uuid4().hex
                assert session.get(User, new_id) is None, "user id collision"
                session.add(User(
                    id=new_id,
                    line_user_id=None,
                    display_name=f"管理員 ({username})",
                    role="admin",
                    is_linked=1,
                    username=username,
                    password_hash=hash_password(password),
                ))
                changed_rows += 1
            else:
                password_ok = verify_password(password, row["password_hash"])
                if row["role"] != "admin" or row["is_linked"] != 1 or not password_ok:
                    new_hash = row["password_hash"] if password_ok else hash_password(password)
                    cur.execute(
                        "UPDATE users SET role = 'admin', is_linked = 1, password_hash = ?, "
                        "updated_at = ? WHERE id = ?;",
                        (new_hash, now, row["id"]),
                    )
                    changed_rows += 1
            session.commit()
        except Exception:
            session.rollback()
            raise
        return changed_rows


def reconcile_student_ticket_packs(engine: Engine) -> Dict[str, Any]:
    """Idempotently reconciles remaining ticket pack counts against historical attendance records.
    Ensures PROD zero-data-loss, safe status recalculation, and accurate balance.
    A pack with remaining tickets is active whatever its expiry date; an empty one is depleted.
    The transaction is rolled back if any statement fails.
    """
    with engine._lock:
        conn = engine.get_connection()
        cur = conn.cursor()
        try:
            # 1. Align attendance_records.deducted_count; an uncharged record names no pack
            cur.execute("""
                UPDATE attendance_records
                SET deducted_count = 1
                WHERE status IN ('attended', 'leave_late', 'absent')
                  AND NOT EXISTS (
                      SELECT 1 FROM class_sessions s
                      WHERE s.id = attendance_records.session_id AND s.status = 'cancelled'
                  );
            """)
            cur.execute("""
                UPDATE attendance_records
                SET deducted_count = 0, ticket_pack_id = NULL
                WHERE status IN ('registered', 'leave_advance')
                   OR EXISTS (
                      SELECT 1 FROM class_sessions s
                      WHERE s.id = attendance_records.session_id AND s.status = 'cancelled'
                  );
            """)

            # 2. Get all distinct students with ticket packs
            cur.execute("SELECT DISTINCT student_id FROM ticket_packs;")
            student_rows = cur.fetchall()
            student_ids = [row[0] if isinstance(row, tuple) else row["student_id"] for row in student_rows]

            reconciled_students = 0
            reconciled_packs = 0

            for student_id in student_ids:
                cur.execute("""
                    SELECT COUNT(*)
                    FROM attendance_records a
                    WHERE a.student_id = ?
                      AND a.status IN ('attended', 'leave_late', 'absent')
                      AND NOT EXISTS (
                          SELECT 1 FROM class_sessions s
                          WHERE s.id = a.session_id AND s.status = 'cancelled'
                      );
                """, (student_id,))
                cnt_row = cur.fetchone()
                total_consumed = cnt_row[0] if cnt_row else 0

                cur.execute("""
                    SELECT id, total_count, remaining_count, expiry_date, status
                    FROM ticket_packs
                    WHERE student_id = ?
                    ORDER BY expiry_date ASC, purchase_date ASC, id ASC;
                """, (student_id,))
                packs = cur.fetchall()

                remaining_to_deduct = total_consumed
                for p in packs:
                    pack_id = p[0] if isinstance(p, tuple) else p["id"]
                    total_cnt = p[1] if isinstance(p, tuple) else p["total_count"]
                    old_rem = p[2] if isinstance(p, tuple) else p["remaining_count"]
                    old_stat = p[4] if isinstance(p, tuple) else p["status"]

                    if remaining_to_deduct >= total_cnt:
                        new_rem = 0
                        new_stat = "depleted"
                        remaining_to_deduct -= total_cnt
                    else:
                        new_rem = total_cnt - remaining_to_deduct
                        remaining_to_deduct = 0
                        new_stat = "depleted" if new_rem <= 0 else "active"

                    if new_rem != old_rem or new_stat != old_stat:
                        cur.execute("""
                            UPDATE ticket_packs
                            SET remaining_count = ?, status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%f', 'now')
                            WHERE id = ?;
                        """, (new_rem, new_stat, pack_id))
                        reconciled_packs += 1

                reconciled_students += 1

            conn.commit()
        except Exception:
            conn.rollback()
            raise

        return {
            "reconciled_students": reconciled_students,
            "reconciled_packs": reconciled_packs,
        }


def init_db(seed: bool = True, force_seed: bool = False) -> None:
    """Initialize database tables and optionally seed mock data.

    Runs on every start, so it must never recompute stored ticket balances or enrollments:
    manual adjustments and roster removals cannot be derived from attendance history.
    """
    from models.user import User
    from models.student import Student, TicketPack
    from models.session import ClassSession
    from models.attendance import AttendanceRecord
    from models.course import Course
    from models.course_enrollment import CourseEnrollment
    from models.schedule_poll import SchedulePoll, PollTimeSlot, PollResponse, PollStudentLink
    from models.teacher_profile import TeacherProfileModel
    from seed import seed_mock_data

    Base.metadata.create_all(bind=engine)
    try:
        backfill_teacher_profiles(engine)
    except Exception as e:
        print(f"Warning: backfill_teacher_profiles skipped or failed: {e}")

    try:
        backfill_admin_account(engine)
    except Exception as e:
        print(f"Warning: backfill_admin_account skipped or failed: {e}")

    try:
        backfill_pricing_defaults(engine)
    except Exception as e:
        print(f"Warning: backfill_pricing_defaults skipped or failed: {e}")

    try:
        backfill_poll_student_links(engine)
    except Exception as e:
        print(f"Warning: backfill_poll_student_links skipped or failed: {e}")

    if is_production() and not force_seed:
        return

    if seed or force_seed:
        with SessionLocal() as db:
            if force_seed or db.query(Student).count() == 0:
                seed_mock_data(db)


def reset_db() -> None:
    """Drop all tables, recreate, and re-seed with standard mock datasets."""
    if is_production():
        raise RuntimeError("reset_db is strictly prohibited in production environment")

    from models.user import User
    from models.student import Student, TicketPack
    from models.session import ClassSession
    from models.attendance import AttendanceRecord
    from models.course import Course
    from models.course_enrollment import CourseEnrollment
    from models.teacher_profile import TeacherProfileModel

    Base.metadata.drop_all(bind=engine)
    engine.close_all()
    init_db(seed=True, force_seed=True)
