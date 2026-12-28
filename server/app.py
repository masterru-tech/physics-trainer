# -*- coding: utf-8 -*-
"""Physics Trainer — full-stack backend (Flask + SQLAlchemy).

Совместимость с фронтендом сохранена: контракты /api/* те же, что реализовывал
локальный эмулятор в docs/app.js (источник правды — .arena/work/app_src.jsx).
Дополнительно: серверные варианты с частичными баллами, лидерборд, logout,
import/export задач и страницы-раздел (about/privacy/terms/contacts).

Запуск:  gunicorn app:app   (из каталога server/) или  python app.py
Окружение: SECRET_KEY, DATABASE_URL (postgresql://... или sqlite:///...),
           FREE_DAILY_LIMIT (по умолчанию 10), ADMIN_USERNAME, PORT.
"""
import base64
import hashlib
import hmac
import json
import os
import random
import re
import secrets
import time
from datetime import datetime, timedelta, timezone
from functools import wraps

from flask import Flask, g, jsonify, request, send_from_directory
from sqlalchemy import (Boolean, Column, DateTime, Float, ForeignKey, Integer,
                        JSON, String, Text, create_engine, inspect, text)
from sqlalchemy.orm import declarative_base, relationship, scoped_session, sessionmaker
from sqlalchemy.pool import NullPool
from werkzeug.security import check_password_hash, generate_password_hash

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(BASE_DIR)
DOCS_DIR = os.path.join(ROOT_DIR, "docs")

SECRET_KEY = os.environ.get("SECRET_KEY") or secrets.token_hex(32)
FREE_DAILY_LIMIT = int(os.environ.get("FREE_DAILY_LIMIT", "10") or "10")
ADMIN_USERNAME = (os.environ.get("ADMIN_USERNAME") or "").strip()
TOKEN_TTL_SEC = 30 * 24 * 3600
XP_RULES = {"correct_training": 10, "correct_exam": 20, "streak_from": 3, "streak_bonus": 5}
PART2_MAX = {21: 3, 22: 2, 23: 2, 24: 3, 25: 3, 26: 4}
SECTIONS_META = [
    {"id": 1, "name": "Механика", "slug": "mechanics", "icon": "⚙️",
     "description": "Кинематика, динамика, законы сохранения, колебания и волны, статика."},
    {"id": 2, "name": "Молекулярная физика и термодинамика", "slug": "thermo", "icon": "🌡️",
     "description": "МКТ, идеальный газ, тепловые явления, циклы и КПД."},
    {"id": 3, "name": "Электродинамика", "slug": "electro", "icon": "⚡",
     "description": "Электростатика, постоянный ток, магнитное поле, индукция."},
    {"id": 4, "name": "Оптика", "slug": "optics", "icon": "🔦",
     "description": "Геометрическая и волновая оптика, линзы, интерференция и дифракция."},
    {"id": 5, "name": "Квантовая физика", "slug": "quantum", "icon": "⚛️",
     "description": "Фотоэффект, строение атома, ядерная физика."},
]
SECTION_NAMES = {s["id"]: s["name"] for s in SECTIONS_META}

# ---------------------------------------------------------------- БД

def _database_url():
    url = os.environ.get("DATABASE_URL", "").strip()
    if url.startswith("postgres://"):
        url = "postgresql://" + url[len("postgres://"):]
    if not url:
        url = "sqlite:///" + os.path.join(BASE_DIR, "physics.db")
    return url


DATABASE_URL = _database_url()
_engine_kwargs = {}
if DATABASE_URL.startswith("sqlite"):
    _engine_kwargs = {"connect_args": {"check_same_thread": False}, "poolclass": NullPool}
engine = create_engine(DATABASE_URL, future=True, **_engine_kwargs)
SessionLocal = scoped_session(sessionmaker(bind=engine, autoflush=False, expire_on_commit=False))
Base = declarative_base()


def utcnow():
    return datetime.now(timezone.utc).replace(tzinfo=None)


class Section(Base):
    __tablename__ = "sections"
    id = Column(Integer, primary_key=True)
    name = Column(String(200), nullable=False)
    slug = Column(String(60), default="")
    icon = Column(String(20), default="")
    description = Column(Text, default="")
    sort_order = Column(Integer, default=0)


class User(Base):
    __tablename__ = "users"
    id = Column(Integer, primary_key=True)
    username = Column(String(60), nullable=False)
    username_lower = Column(String(60), nullable=False, unique=True, index=True)
    password_hash = Column(String(300), nullable=False)
    role = Column(String(20), nullable=False, default="student")  # admin | student
    is_premium = Column(Boolean, nullable=False, default=False)
    subscription_until = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=utcnow)


class Task(Base):
    __tablename__ = "tasks"
    id = Column(Integer, primary_key=True)
    section_id = Column(Integer, ForeignKey("sections.id"), nullable=False, index=True)
    exam_number = Column(Integer, nullable=False, index=True)
    difficulty = Column(Integer, default=1)
    topic = Column(String(300), default="")
    type = Column(String(30), default="numeric")  # task_type
    question = Column(Text, default="")
    options = Column(JSON, nullable=True)
    correct_options = Column(Text, default="")
    answer = Column(Text, default="")
    unit = Column(String(100), default="")
    tolerance = Column(Float, default=0.02)
    hint = Column(Text, default="")
    solution = Column(Text, default="")
    criteria = Column(Text, default="")
    source = Column(String(100), default="")
    is_custom = Column(Boolean, nullable=False, default=False)
    created_at = Column(DateTime, default=utcnow)


class Variant(Base):
    __tablename__ = "variants"
    id = Column(Integer, primary_key=True)
    title = Column(String(200), default="")
    difficulty = Column(String(100), default="")
    topics = Column(JSON, nullable=True)
    sections = Column(JSON, nullable=True)
    created_at = Column(DateTime, default=utcnow)
    tasks = relationship("VariantTask", backref="variant", cascade="all, delete-orphan",
                         order_by="VariantTask.exam_number")


class VariantTask(Base):
    __tablename__ = "variant_tasks"
    id = Column(Integer, primary_key=True)
    variant_id = Column(Integer, ForeignKey("variants.id"), nullable=False, index=True)
    orig_id = Column(String(80), default="")
    exam_number = Column(Integer, nullable=False)
    section_id = Column(Integer, nullable=False)
    difficulty = Column(Integer, default=1)
    topic = Column(String(300), default="")
    type = Column(String(30), default="numeric")
    question = Column(Text, default="")
    options = Column(JSON, nullable=True)
    correct_options = Column(Text, default="")
    answer = Column(Text, default="")
    unit = Column(String(100), default="")
    tolerance = Column(Float, default=0.02)
    hint = Column(Text, default="")
    solution = Column(Text, default="")
    criteria = Column(Text, default="")
    source = Column(String(100), default="trial_variant")


class Attempt(Base):
    __tablename__ = "attempts"
    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=True, index=True)
    user_name = Column(String(120), default="guest")
    user_key = Column(String(120), nullable=False, index=True)  # lower(strip(name))
    task_id = Column(Integer, nullable=True, index=True)
    variant_id = Column(Integer, nullable=True)
    section_id = Column(Integer, nullable=True)
    exam_number = Column(Integer, nullable=True)
    topic = Column(String(300), default="")
    question = Column(Text, default="")
    mode = Column(String(20), default="training")  # training | exam
    user_answer = Column(String(200), default="")
    is_correct = Column(Boolean, nullable=False, default=False)
    used_hint = Column(Boolean, nullable=False, default=False)
    over_limit = Column(Boolean, nullable=False, default=False)
    created_at = Column(DateTime, default=utcnow, index=True)


class DailyAttempt(Base):
    """Дневной учёт попыток для лимита (materialized из attempts при записи)."""
    __tablename__ = "daily_attempts"
    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=True, index=True)
    user_key = Column(String(120), nullable=False, index=True)
    task_id = Column(Integer, nullable=False, index=True)
    day = Column(String(10), nullable=False, index=True)  # YYYY-MM-DD (UTC)
    created_at = Column(DateTime, default=utcnow)


class DeletedTaskId(Base):
    __tablename__ = "deleted_task_ids"
    task_id = Column(Integer, primary_key=True)


def _backfill_daily_attempts():
    """Разовый перенос дневного учёта из attempts в daily_attempts (апгрейд старых БД)."""
    s = SessionLocal()
    try:
        if s.query(DailyAttempt).count() == 0 and s.query(Attempt).count() > 0:
            for a in s.query(Attempt).all():
                if a.task_id is None:
                    continue
                day = a.created_at.strftime("%Y-%m-%d") if a.created_at else _today_str()
                s.add(DailyAttempt(user_id=a.user_id, user_key=a.user_key,
                                   task_id=a.task_id, day=day))
            s.commit()
    finally:
        SessionLocal.remove()


def init_db():
    insp = inspect(engine)
    tables = insp.get_table_names()
    if "tasks" in tables and "users" in tables:
        cols = {c["name"] for c in insp.get_columns("tasks")}
        ucols = {c["name"] for c in insp.get_columns("users")}
        if "is_custom" not in cols or "username_lower" not in ucols:
            # старая локальная sqlite-база до full-stack схемы — пересоздаём
            Base.metadata.drop_all(bind=engine)
    Base.metadata.create_all(bind=engine)
    _backfill_daily_attempts()


def _task_kwargs(raw, custom=False):
    tt = _norm_type(raw.get("task_type") or raw.get("type"))
    return {
        "section_id": int(raw.get("section_id") or 1),
        "exam_number": int(raw.get("exam_number") or 1),
        "difficulty": int(raw.get("difficulty") or 1),
        "topic": str(raw.get("topic") or ""),
        "type": tt,
        "question": str(raw.get("question") or ""),
        "options": raw.get("options") if isinstance(raw.get("options"), list) else None,
        "correct_options": _corr_str(raw),
        "answer": _corr_str(raw),
        "unit": str(raw.get("unit") or ""),
        "tolerance": float(raw.get("tolerance") or 0.02),
        "hint": str(raw.get("hint") or ""),
        "solution": str(raw.get("solution") or ""),
        "criteria": str(raw.get("criteria") or ""),
        "source": str(raw.get("source") or ""),
        "is_custom": custom,
    }


def _corr_str(raw):
    c = raw.get("correct_options", "")
    if c in (None, ""):
        c = raw.get("answer", "")
    if isinstance(c, list):
        return ",".join(str(x) for x in c)
    return str(c or "")


def seed_if_empty():
    """Сидинг: разделы, общий банк (744), 15 вариантов — из JSON в docs/."""
    s = SessionLocal()
    try:
        if s.query(Section).count() == 0:
            for i, meta in enumerate(SECTIONS_META):
                s.add(Section(id=meta["id"], name=meta["name"], slug=meta["slug"],
                              icon=meta["icon"], description=meta["description"], sort_order=i))
            s.commit()
        if s.query(Task).count() == 0:
            try:
                from seed_data import (load_bank_tasks, load_custom_tasks,
                                       load_variant_index, load_variant_tasks)
            except ImportError:
                from server.seed_data import (load_bank_tasks, load_custom_tasks,
                                              load_variant_index, load_variant_tasks)
            for raw in load_bank_tasks():
                kw = _task_kwargs(raw)
                s.add(Task(id=int(raw["id"]), **kw))
            s.commit()
            # PostgreSQL: подтянуть последовательность id после явных id банка
            if engine.dialect.name == "postgresql":
                try:
                    s.execute(text("SELECT setval('tasks_id_seq', (SELECT MAX(id) FROM tasks))"))
                    s.commit()
                except Exception:
                    s.rollback()
            # Пользовательские задачи статической версии (если файл непуст)
            for raw in load_custom_tasks():
                kw = _task_kwargs(raw, custom=True)
                if not kw.get("source"):
                    kw["source"] = "admin"
                s.add(Task(**kw))
            s.commit()
            if s.query(Variant).count() == 0:
                used_vt_ids = set()
                for entry in load_variant_index():
                    vid = int(entry["id"])
                    var = Variant(id=vid, title=str(entry.get("title") or ("Вариант %d" % vid)),
                                  difficulty=str(entry.get("difficulty") or ""),
                                  topics=entry.get("topics") or [], sections=entry.get("sections") or [])
                    s.add(var)
                    s.flush()
                    for raw in load_variant_tasks(vid):
                        kw = _task_kwargs(raw)
                        kw.pop("is_custom", None)
                        orig = str(raw.get("id") or "")
                        try:
                            vt_id = int(orig)
                        except ValueError:
                            vt_id = 100000 + vid * 100 + int(kw.get("exam_number") or 0)
                        if vt_id < 10000 or vt_id in used_vt_ids:
                            vt_id = 100000 + vid * 100 + int(kw.get("exam_number") or 0)
                        used_vt_ids.add(vt_id)
                        s.add(VariantTask(id=vt_id, variant_id=vid, orig_id=orig, **kw))
                s.commit()
    finally:
        SessionLocal.remove()


# ---------------------------------------------------------------- утилиты

def name_key(name):
    return str(name or "").strip().lower()


def _today_str():
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def _norm_type(tt):
    t = str(tt or "numeric").strip().lower()
    aliases = {"choice": "single_choice", "single": "single_choice", "one": "single_choice",
               "multiple": "multi_choice", "multichoice": "multi_choice", "multi": "multi_choice",
               "text": "short", "string": "short", "number": "numeric", "num": "numeric"}
    return aliases.get(t, t)


_NUM_RE = re.compile(r"[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:[eE][+-]?\d+)?")


def parse_number(s):
    if s is None:
        return None
    txt = str(s).strip().replace("−", "-").replace("\u2212", "-")
    txt = re.sub(r"(\d)[ \u00A0\u202F\u2009](?=\d)", r"\1", txt)
    txt = re.sub(r"(\d)[ \u00A0\u202F\u2009](?=\d)", r"\1", txt)
    m = _NUM_RE.search(txt)
    if not m:
        return None
    try:
        return float(m.group(0).replace(",", "."))
    except ValueError:
        return None


def parse_index_set(s):
    out = set()
    if s is None:
        return out
    txt = str(s).strip().upper()
    compact = re.sub(r"[\s,;]+", "", txt)
    if re.fullmatch(r"[A-E]+", compact) and not re.search(r"\d", txt):
        for c in compact:
            out.add("ABCDE".index(c) + 1)
        return out
    for p in re.split(r"[,\s;]+", txt):
        if not p:
            continue
        if re.fullmatch(r"\d+", p) and len(p) > 1:
            for ch in p:
                out.add(int(ch))
        elif re.fullmatch(r"\d+", p):
            out.add(int(p))
        elif len(p) == 1 and p in "ABCDE":
            out.add("ABCDE".index(p) + 1)
    return out


def _correct_raw(task):
    c = getattr(task, "correct_options", "") or ""
    if c == "":
        c = getattr(task, "answer", "") or ""
    return str(c)


def check_answer(task, user_answer):
    """Порт ptCheckAnswer с фронта (единая семантика проверки)."""
    tt = _norm_type(getattr(task, "type", "numeric"))
    raw = _correct_raw(task)
    if tt == "numeric":
        got, exp = parse_number(user_answer), parse_number(raw)
        if got is None or exp is None:
            return False
        tol = float(getattr(task, "tolerance", None) or 0.02)
        if exp == 0:
            return abs(got) < 1e-9
        return abs(got - exp) <= abs(exp) * tol + 1e-12
    if tt == "multi_choice":
        exp, got = parse_index_set(raw), parse_index_set(user_answer)
        return bool(exp) and exp == got
    if tt == "short":
        def norm(x):
            return re.sub(r"\s+", " ", str(x).strip().lower().replace(",", ".")).strip(" .")
        return norm(user_answer) == norm(raw)
    got, exp = parse_index_set(user_answer), parse_index_set(raw)
    if got and exp:
        return got == exp
    u, e = str(user_answer or "").strip().upper(), raw.strip().upper()
    if len(u) == 1 and len(e) == 1 and u in "ABCDE" and e in "ABCDE":
        return u == e
    gn, en = parse_number(u), parse_number(e)
    if gn is not None and en is not None:
        return int(gn) == int(en)  # trunc к нулю ближе для положительных индексов
    return u == e


def variant_task_max(task):
    en = int(getattr(task, "exam_number", 0) or 0)
    if en >= 21:
        return PART2_MAX.get(en, 2)
    if en in (19, 20):
        return 1
    return 2 if _norm_type(getattr(task, "type", "")) == "multi_choice" else 1


def variant_task_score(task, user_answer):
    mx = variant_task_max(task)
    if check_answer(task, user_answer):
        return mx
    en = int(getattr(task, "exam_number", 0) or 0)
    if en < 21 and en != 20 and _norm_type(getattr(task, "type", "")) == "multi_choice":
        exp = parse_index_set(_correct_raw(task))
        got = parse_index_set(user_answer)
        good = sum(1 for x in got if x in exp)
        if 0 < len(got) <= 2 and good == 1:
            return 1
    return 0


def score100(primary, mx):
    if not mx or mx <= 0:
        return 0
    return max(0, min(100, round(100 * float(primary or 0) / float(mx))))


def xp_replay(attempts):
    """Канонический XP по истории (порядок — по id): +10/+20, +5 с 3-й подряд верной."""
    xp, streak, gains = 0, 0, {}
    for a in attempts:
        gain = 0
        if a.is_correct:
            if not a.over_limit:
                gain = XP_RULES["correct_exam"] if a.mode == "exam" else XP_RULES["correct_training"]
                streak += 1
                if streak >= XP_RULES["streak_from"]:
                    gain += XP_RULES["streak_bonus"]
                xp += gain
        elif not a.over_limit:
            streak = 0
        gains[a.id] = gain
    return xp, gains


def user_attempts(key):
    return (SessionLocal.query(Attempt).filter(Attempt.user_key == key)
            .order_by(Attempt.id.asc()).all())


def used_today_set(key):
    """Свежие задачи сегодня — из таблицы daily_attempts (дневной учёт лимита)."""
    today = _today_str()
    out = set()
    for (tid,) in SessionLocal.query(DailyAttempt.task_id).filter(
            DailyAttempt.user_key == key, DailyAttempt.day == today).all():
        if tid is not None:
            out.add(tid)
    return out


def is_premium_active(user):
    if not user or not user.is_premium:
        return False
    if user.subscription_until is None:
        return True
    return user.subscription_until > utcnow()


def is_unlimited(user):
    return bool(user) and (user.role == "admin" or is_premium_active(user))


def limits_info(display_name, key, account):
    """account — доверенная строка сессии (или None для гостя)."""
    used = len(used_today_set(key))
    unlimited = is_unlimited(account)
    limit = None if unlimited else FREE_DAILY_LIMIT
    return {
        "user": display_name,
        "used_today": used,
        "limit": limit,
        "remaining": None if unlimited else max(0, FREE_DAILY_LIMIT - used),
        "is_premium": bool(account and is_premium_active(account)),
        "role": (account.role or "student") if account else "guest",
        "guest": account is None,
        "unlimited": unlimited,
        "day": _today_str(),
    }


def stats_for(key, attempts):
    total = len(attempts)
    correct = sum(1 for a in attempts if a.is_correct)
    solved_ids = {a.task_id for a in attempts if a.is_correct and a.task_id is not None}
    xp, _gains = xp_replay(attempts)
    acc = round(1000 * correct / total) / 10 if total else 0
    return {"xp": xp, "correct": correct, "solved": len(solved_ids),
            "unique_solved": len(solved_ids), "mastered": len(solved_ids),
            "total": total, "accuracy": acc}


def pub_user(user, key=None):
    if user is None:
        return None
    key = key or name_key(user.username)
    st = stats_for(key, user_attempts(key))
    return {
        "id": user.id, "name": user.username, "username": user.username,
        "role": user.role or "student", "is_premium": is_premium_active(user),
        "subscription_until": user.subscription_until.isoformat() if user.subscription_until else None,
        "free_tasks_used": len(used_today_set(key)), "free_day": _today_str(),
        "created_at": user.created_at.isoformat() if user.created_at else "",
        "xp": st["xp"], "solved": st["solved"], "correct": st["correct"],
        "total_attempts": st["total"], "accuracy": st["accuracy"],
    }


def pub_task(t, with_answers=False):
    d = {
        "id": t.id, "section_id": t.section_id,
        "section_name": SECTION_NAMES.get(t.section_id, ""),
        "exam_number": t.exam_number, "difficulty": t.difficulty,
        "topic": t.topic or "", "task_type": _norm_type(t.type), "type": _norm_type(t.type),
        "question": t.question or "", "options": t.options,
        "unit": t.unit or "", "tolerance": t.tolerance if t.tolerance is not None else 0.02,
        "hint": t.hint or "", "criteria": t.criteria or "",
        "source": t.source or "", "is_custom": bool(getattr(t, "is_custom", False)),
    }
    if with_answers:
        d["correct_options"] = _correct_raw(t)
        d["answer"] = _correct_raw(t)
        d["solution"] = t.solution or ""
    return d


# ---------------------------------------------------------------- токены / auth

def make_token(uid):
    payload = {"uid": uid, "exp": int(time.time()) + TOKEN_TTL_SEC}
    body = base64.urlsafe_b64encode(json.dumps(payload).encode()).decode().rstrip("=")
    sig = hmac.new(SECRET_KEY.encode(), body.encode(), hashlib.sha256).hexdigest()
    return body + "." + sig


def verify_token(token):
    try:
        body, sig = str(token).split(".", 1)
        expect = hmac.new(SECRET_KEY.encode(), body.encode(), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(sig, expect):
            return None
        payload = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
        if int(payload.get("exp", 0)) < int(time.time()):
            return None
        return int(payload["uid"])
    except Exception:
        return None


def _set_auth_cookie(resp, token):
    resp.set_cookie("pt_token", token, max_age=TOKEN_TTL_SEC, httponly=True,
                    samesite="Lax", path="/", secure=_cookie_secure())
    return resp


def _cookie_secure():
    return os.environ.get("COOKIE_SECURE", "").strip() in ("1", "true", "True")


def current_user():
    if hasattr(g, "_current_user"):
        return g._current_user
    user = None
    token = ""
    auth = request.headers.get("Authorization", "")
    if auth.startswith("Bearer "):
        token = auth[7:].strip()
    if not token:
        token = request.cookies.get("pt_token") or ""
    uid = verify_token(token) if token else None
    if uid is not None:
        user = SessionLocal.get(User, uid)
    g._current_user = user
    return user


def find_user_by_name(name):
    return SessionLocal.query(User).filter(User.username_lower == name_key(name)).first()


def resolve_identity(body_user=None, query_user=None):
    """Имя для учёта попыток: аккаунт сессии > переданное имя > 'guest'."""
    me = current_user()
    if me:
        return me.username, name_key(me.username), me
    raw = str(body_user if body_user is not None else (query_user or "guest")).strip()[:60] or "guest"
    return raw, name_key(raw), None


def trusted_account(display, key):
    me = current_user()
    if me and name_key(me.username) == key:
        return me
    return None


def fail(status, error, **extra):
    data = {"error": error}
    data.update(extra)
    return jsonify(data), status


def limit_blocked(display, key):
    used = len(used_today_set(key))
    return jsonify({
        "error": "daily_limit",
        "message": "Бесплатный лимит исчерпан: решено %d из %d задач на сегодня. "
                   "Оформите подписку, чтобы продолжить." % (used, FREE_DAILY_LIMIT),
        "used_today": used, "limit": FREE_DAILY_LIMIT, "remaining": 0,
        "pricing_url": "/pricing",
    }), 402


def check_limit(key, account, new_ids):
    if is_unlimited(account):
        return True
    done = used_today_set(key)
    fresh = {i for i in (new_ids or []) if i is not None and i not in done}
    return len(done) + len(fresh) <= FREE_DAILY_LIMIT


def record_attempt(account, display, key, task, answer, mode, used_hint=False,
                   over_limit=False, variant_id=None):
    s = SessionLocal
    att = Attempt(
        user_id=account.id if account else None,
        user_name=display, user_key=key,
        task_id=task.id, variant_id=variant_id,
        section_id=getattr(task, "section_id", None),
        exam_number=getattr(task, "exam_number", None),
        topic=(getattr(task, "topic", "") or "")[:300],
        question=str(getattr(task, "question", "") or "")[:500],
        mode=mode or "training",
        user_answer=str("" if answer is None else answer)[:200],
        is_correct=bool(check_answer(task, answer)),
        used_hint=bool(used_hint), over_limit=bool(over_limit),
    )
    s.add(att)
    s.add(DailyAttempt(user_id=account.id if account else None, user_key=key,
                       task_id=task.id, day=_today_str()))
    s.commit()
    xp_total, gains = xp_replay(user_attempts(key))
    return att, gains.get(att.id, 0), xp_total


def validate_task_fields(raw):
    """Серверная валидация задачи (та же семантика, что ptValidateTaskFields)."""
    if not isinstance(raw, dict):
        return None, "Задача должна быть объектом"
    tt = _norm_type(raw.get("task_type") or raw.get("type"))
    question = str(raw.get("question") or "").strip()
    if not question:
        return None, "missing required field: question"
    if len(question) > 4000:
        return None, "question слишком длинный (макс. 4000 символов)"
    correct = raw.get("correct_options", "")
    if correct in (None, ""):
        correct = raw.get("answer", "")
    if correct in (None, ""):
        return None, "missing required field: correct_options (answer)"
    try:
        section_id = int(raw.get("section_id"))
    except (TypeError, ValueError):
        return None, "bad section_id"
    if section_id not in SECTION_NAMES:
        return None, "bad section_id"
    try:
        exam_number = int(raw.get("exam_number"))
    except (TypeError, ValueError):
        return None, "exam_number должен быть от 1 до 26"
    if not (1 <= exam_number <= 26):
        return None, "exam_number должен быть от 1 до 26"
    difficulty = min(3, max(1, round(float(raw.get("difficulty") or 1))))
    options = raw.get("options")
    if options is not None:
        if not isinstance(options, list) or len(options) > 8:
            return None, "Слишком много вариантов ответа (макс. 8)"
        options = [str(o or "")[:500] for o in options]
        if any(o == "" for o in options):
            return None, "Пустой вариант ответа"
    corr_str = ",".join(str(x) for x in correct) if isinstance(correct, list) else str(correct)
    if tt in ("single_choice", "multi_choice"):
        if not options or len(options) < 2:
            return None, "Для тестовых типов нужны options — список из минимум 2 вариантов"
        idx = parse_index_set(corr_str)
        if not idx:
            return None, "Некорректный правильный ответ для тестового типа"
        if any(i < 1 or i > len(options) for i in idx):
            return None, "Правильный ответ вне списка вариантов"
        if tt == "single_choice" and len(idx) != 1:
            return None, "Для single_choice нужен ровно один правильный вариант"
    elif tt == "numeric":
        if parse_number(corr_str) is None:
            return None, "Правильный ответ numeric должен быть числом"
    elif tt == "short":
        if not corr_str.strip() or len(corr_str) > 200:
            return None, "Некорректный правильный ответ для short"
    tol_raw = str(raw.get("tolerance", 0.02)).replace(",", ".")
    try:
        tolerance = float(tol_raw)
    except ValueError:
        tolerance = 0.02
    if not (0 < tolerance <= 1):
        tolerance = 0.02
    return {
        "section_id": section_id, "exam_number": exam_number, "difficulty": difficulty,
        "type": tt, "question": question, "options": options,
        "correct_options": corr_str, "answer": corr_str,
        "topic": (str(raw.get("topic") or "")[:200] or "Добавлено вручную"),
        "unit": str(raw.get("unit") or "")[:100], "tolerance": tolerance,
        "solution": str(raw.get("solution") or "")[:4000],
        "hint": str(raw.get("hint") or "")[:4000],
        "criteria": str(raw.get("criteria") or "")[:2000],
    }, None


def admin_required(fn):
    @wraps(fn)
    def wrapper(*a, **kw):
        me = current_user()
        if not me or me.role != "admin":
            return fail(403, "Требуются права администратора (войдите аккаунтом с ролью admin)")
        return fn(*a, **kw)
    return wrapper


# ---------------------------------------------------------------- приложение

app = Flask(__name__)
app.json.ensure_ascii = False
try:
    app.json.sort_keys = False
except Exception:
    pass


@app.after_request
def _security_headers(resp):
    resp.headers.setdefault("X-Content-Type-Options", "nosniff")
    resp.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
    resp.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    return resp


@app.teardown_appcontext
def _remove_session(exc=None):
    SessionLocal.remove()


# ---- health / sections ----

@app.route("/api/health", methods=["GET"])
def health():
    s = SessionLocal
    by_type = {}
    for t, in s.query(Task.type).all():
        k = _norm_type(t)
        by_type[k] = by_type.get(k, 0) + 1
    return jsonify({"ok": True, "tasks": s.query(Task).count(),
                    "variants": s.query(Variant).count(),
                    "by_type": by_type, "free_daily_limit": FREE_DAILY_LIMIT,
                    "time": datetime.now(timezone.utc).isoformat()})


@app.route("/api/sections", methods=["GET"])
def sections_list():
    s = SessionLocal
    out = []
    for sec in s.query(Section).order_by(Section.sort_order, Section.id).all():
        tasks = s.query(Task.exam_number).filter(Task.section_id == sec.id).all()
        out.append({"id": sec.id, "name": sec.name, "slug": sec.slug or "",
                    "icon": sec.icon or "", "description": sec.description or "",
                    "task_count": len(tasks), "numbers_count": len({t[0] for t in tasks})})
    return jsonify(out)


# ---- tasks ----

@app.route("/api/tasks", methods=["GET"])
def tasks_list():
    s = SessionLocal
    q = request.args
    query = s.query(Task)
    if q.get("section_id"):
        try:
            query = query.filter(Task.section_id == int(q.get("section_id")))
        except ValueError:
            pass
    if q.get("exam_number"):
        try:
            query = query.filter(Task.exam_number == int(q.get("exam_number")))
        except ValueError:
            pass
    if q.get("difficulty"):
        try:
            query = query.filter(Task.difficulty == int(q.get("difficulty")))
        except ValueError:
            pass
    if q.get("q"):
        needle = q.get("q").strip().lower()
        rows = [t for t in query.all()
                if needle in (t.question or "").lower() or needle in (t.topic or "").lower()]
    else:
        rows = query.all()
    rows.sort(key=lambda t: (t.section_id, t.exam_number, t.id))
    if q.get("shuffle") in ("1", "true"):
        random.shuffle(rows)
    lim = q.get("limit") or "200"
    try:
        lim = max(1, min(int(lim), 500))
    except ValueError:
        lim = 200
    return jsonify([pub_task(t) for t in rows[:lim]])


@app.route("/api/tasks/<int:tid>", methods=["GET"])
def task_get(tid):
    t = SessionLocal.get(Task, tid)
    if not t:
        return fail(404, "task not found")
    return jsonify(pub_task(t))


@app.route("/api/tasks", methods=["POST"])
@admin_required
def task_create():
    body = request.get_json(silent=True) or {}
    fields, err = validate_task_fields(body)
    if err:
        return fail(400, err)
    t = Task(source="admin", is_custom=True, **fields)
    SessionLocal.add(t)
    SessionLocal.commit()
    return jsonify({"ok": True, "id": t.id, "task_type": t.type,
                    "correct_options": t.correct_options,
                    "synced": "server", "syncMessage": "Сохранено на сервере"})


@app.route("/api/tasks/<int:tid>", methods=["DELETE"])
@admin_required
def task_delete(tid):
    s = SessionLocal
    t = s.get(Task, tid)
    if not t:
        return fail(404, "task not found")
    s.delete(t)
    if not s.get(DeletedTaskId, tid):
        s.add(DeletedTaskId(task_id=tid))
    s.commit()
    return jsonify({"ok": True, "synced": "server", "syncMessage": "Удалено на сервере"})


@app.route("/api/admin/tasks", methods=["GET"])
@admin_required
def admin_tasks_list():
    rows = SessionLocal.query(Task).filter(Task.is_custom == True).order_by(Task.id).all()  # noqa: E712
    return jsonify([pub_task(t, with_answers=True) for t in rows])


@app.route("/api/admin/tasks", methods=["POST"])
@admin_required
def admin_tasks_create():
    return task_create()


@app.route("/api/admin/tasks/<int:tid>", methods=["DELETE"])
@admin_required
def admin_tasks_delete(tid):
    return task_delete(tid)


@app.route("/api/tasks/export-package", methods=["GET"])
@admin_required
def tasks_export():
    s = SessionLocal
    custom = s.query(Task).filter(Task.is_custom == True).order_by(Task.id).all()  # noqa: E712
    return jsonify({
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "tasks": [pub_task(t, with_answers=True) for t in custom],
        "hidden_ids": [r[0] for r in s.query(DeletedTaskId.task_id).all()],
    })


@app.route("/api/tasks/import", methods=["POST"])
@admin_required
def tasks_import():
    body = request.get_json(silent=True) or {}
    incoming = body.get("tasks") if isinstance(body, dict) else None
    if not isinstance(incoming, list):
        incoming = body if isinstance(body, list) else []
    to_process = incoming[:1000]
    skipped = len(incoming) - len(to_process)
    imported = 0
    s = SessionLocal
    for raw in to_process:
        fields, err = validate_task_fields(raw)
        if err:
            skipped += 1
            continue
        s.add(Task(source="admin", is_custom=True, **fields))
        imported += 1
    hidden = body.get("hidden_ids") if isinstance(body, dict) else None
    if isinstance(hidden, list):
        for hid in hidden[:5000]:
            try:
                hid = int(hid)
            except (TypeError, ValueError):
                continue
            t = s.get(Task, hid)
            if t:
                s.delete(t)
            if not s.get(DeletedTaskId, hid):
                s.add(DeletedTaskId(task_id=hid))
    s.commit()
    return jsonify({"ok": True, "imported": imported, "skipped": skipped,
                    "synced": "server",
                    "syncMessage": "Импортировано на сервере: %d задач" % imported})


# ---- check / bulk-check ----

@app.route("/api/check", methods=["POST"])
def api_check():
    body = request.get_json(silent=True) or {}
    display, key, me = resolve_identity(body.get("user"))
    account = trusted_account(display, key)
    tid = body.get("task_id")
    try:
        tid = int(tid)
    except (TypeError, ValueError):
        return fail(404, "task not found")
    task = SessionLocal.get(Task, tid)
    if not task:
        return fail(404, "task not found")
    if not check_limit(key, account, [tid]):
        return limit_blocked(display, key)
    mode = body.get("mode") or "training"
    att, gain, xp_total = record_attempt(account, display, key, task, body.get("answer"),
                                         mode, used_hint=body.get("used_hint"))
    resp = {"correct": bool(att.is_correct), "task_id": task.id,
            "correct_answer": _correct_raw(task), "correct_options": _correct_raw(task),
            "task_type": _norm_type(task.type), "unit": task.unit or "",
            "xp_gain": gain, "xp": xp_total, "xp_total": xp_total}
    if mode == "training":
        resp["solution"] = task.solution or ""
        resp["hint"] = task.hint or ""
    return jsonify(resp)


@app.route("/api/bulk-check", methods=["POST"])
def api_bulk_check():
    body = request.get_json(silent=True) or {}
    display, key, me = resolve_identity(body.get("user"))
    account = trusted_account(display, key)
    items = body.get("items") if isinstance(body.get("items"), list) else []
    ids = []
    for it in items:
        try:
            ids.append(int(it.get("task_id")))
        except (TypeError, ValueError, AttributeError):
            continue
    if not check_limit(key, account, ids):
        return limit_blocked(display, key)
    s = SessionLocal
    results = []
    for it in items:
        try:
            tid = int(it.get("task_id"))
        except (TypeError, ValueError, AttributeError):
            continue
        task = s.get(Task, tid)
        if not task:
            continue
        att, gain, xp_total = record_attempt(account, display, key, task, it.get("answer"), "exam")
        results.append({"task_id": task.id, "correct": bool(att.is_correct),
                        "correct_answer": _correct_raw(task), "correct_options": _correct_raw(task),
                        "task_type": _norm_type(task.type), "solution": task.solution or "",
                        "hint": task.hint or "", "unit": task.unit or "",
                        "xp_gain": gain, "xp": xp_total, "xp_total": xp_total})
    return jsonify({"results": results})


# ---- stats / limits / reset ----

def _attempt_public(a):
    return {"id": a.id, "user_name": a.user_name, "task_id": a.task_id,
            "section_id": a.section_id, "exam_number": a.exam_number,
            "topic": a.topic or "", "question": a.question or "",
            "mode": a.mode, "user_answer": a.user_answer or "",
            "is_correct": 1 if a.is_correct else 0,
            "used_hint": 1 if a.used_hint else 0,
            "over_limit": 1 if a.over_limit else 0,
            "variant_id": a.variant_id,
            "created_at": a.created_at.isoformat() + "Z" if a.created_at else ""}


@app.route("/api/stats", methods=["GET"])
def api_stats():
    display, key, me = resolve_identity(query_user=request.args.get("user"))
    account = trusted_account(display, key)
    attempts = user_attempts(key)
    st = stats_for(key, attempts)
    total, corr = st["total"], st["correct"]
    per = []
    for sec in SessionLocal.query(Section).order_by(Section.sort_order, Section.id).all():
        mine = [a for a in attempts if a.section_id == sec.id]
        c = sum(1 for a in mine if a.is_correct)
        per.append({"section_id": sec.id, "name": sec.name, "icon": sec.icon or "",
                    "attempts": len(mine), "correct": c,
                    "percent": round(1000 * c / len(mine)) / 10 if mine else 0})
    hist = [_attempt_public(a) for a in attempts[-50:][::-1]]
    return jsonify({
        "user": display, "total_attempts": total, "correct_attempts": corr,
        "percent": round(1000 * corr / total) / 10 if total else 0,
        "unique_solved": st["unique_solved"], "mastered": st["mastered"],
        "solved": st["solved"], "correct": corr, "total": total,
        "accuracy": st["accuracy"], "xp": st["xp"],
        "per_section": per, "history": hist,
        "limits": limits_info(display, key, account),
        "account": pub_user(account, key) if account else None,
    })


@app.route("/api/limits", methods=["GET"])
def api_limits():
    display, key, me = resolve_identity(query_user=request.args.get("user"))
    account = trusted_account(display, key)
    return jsonify({"user": display, "limits": limits_info(display, key, account),
                    "account": pub_user(account, key) if account else None})


@app.route("/api/reset-stats", methods=["POST"])
def api_reset_stats():
    body = request.get_json(silent=True) or {}
    display, key, me = resolve_identity(body.get("user"))
    if me:
        key = name_key(me.username)
    elif find_user_by_name(display):
        return fail(403, "Сбросить статистику можно только для своего аккаунта")
    SessionLocal.query(Attempt).filter(Attempt.user_key == key).delete()
    SessionLocal.query(DailyAttempt).filter(DailyAttempt.user_key == key).delete()
    SessionLocal.commit()
    return jsonify({"ok": True})


# ---- auth ----

_login_fails = {}


def _login_throttled(ip, key):
    now = time.time()
    bucket = [t for t in _login_fails.get((ip, key), []) if now - t < 60]
    _login_fails[(ip, key)] = bucket
    return len(bucket) >= 5


@app.route("/api/auth/register", methods=["POST"])
def auth_register():
    body = request.get_json(silent=True) or {}
    name = str(body.get("name") or body.get("username") or "").strip()[:60]
    password = str(body.get("password") or "")
    if len(name) < 2:
        return fail(400, "Имя пользователя должно быть не короче 2 символов")
    if len(password) < 4:
        return fail(400, "Пароль должен быть не короче 4 символов")
    s = SessionLocal
    existing = find_user_by_name(name)
    if existing:
        return fail(409, "Имя «%s» уже занято существующим аккаунтом" % existing.username,
                    name_taken=True, name=existing.username)
    has_admin = s.query(User).filter(User.role == "admin").count() > 0
    role = "student"
    if not has_admin or (ADMIN_USERNAME and name_key(name) == name_key(ADMIN_USERNAME)):
        role = "admin"
    user = User(username=name, username_lower=name_key(name),
                password_hash=generate_password_hash(password),
                role=role, is_premium=False)
    s.add(user)
    s.commit()
    token = make_token(user.id)
    resp = jsonify({"token": token, "user": pub_user(user)})
    _set_auth_cookie(resp, token)
    return resp


@app.route("/api/auth/login", methods=["POST"])
def auth_login():
    body = request.get_json(silent=True) or {}
    name = str(body.get("name") or body.get("username") or "").strip()[:60]
    password = str(body.get("password") or "")
    ip = request.headers.get("X-Forwarded-For", request.remote_addr or "").split(",")[0].strip()
    throttle_key = name_key(name)
    if _login_throttled(ip, throttle_key):
        return fail(429, "Слишком много попыток входа. Повторите через минуту.")
    user = find_user_by_name(name)
    if not user:
        _login_fails.setdefault((ip, throttle_key), []).append(time.time())
        return fail(401, "Пользователь «%s» не найден. Проверьте имя или зарегистрируйтесь." % name)
    if not check_password_hash(user.password_hash, password):
        _login_fails.setdefault((ip, throttle_key), []).append(time.time())
        return fail(401, "Неверный пароль для аккаунта «%s»." % user.username)
    _login_fails.pop((ip, throttle_key), None)
    token = make_token(user.id)
    resp = jsonify({"token": token, "user": pub_user(user)})
    _set_auth_cookie(resp, token)
    return resp


@app.route("/api/auth/logout", methods=["POST"])
def auth_logout():
    resp = jsonify({"ok": True})
    resp.delete_cookie("pt_token", path="/")
    return resp


@app.route("/api/auth/me", methods=["GET"])
def auth_me():
    me = current_user()
    if not me:
        return fail(401, "not authenticated")
    key = name_key(me.username)
    return jsonify({"user": pub_user(me, key), "limits": limits_info(me.username, key, me)})


@app.route("/api/premium/demo-activate", methods=["POST"])
def demo_activate():
    me = current_user()
    if not me:
        return fail(401, "Войдите в аккаунт, чтобы оформить подписку")
    me.is_premium = True
    me.subscription_until = utcnow() + timedelta(days=30)
    SessionLocal.commit()
    key = name_key(me.username)
    return jsonify({"ok": True, "demo": True, "user": pub_user(me, key),
                    "limits": limits_info(me.username, key, me)})


# ---- admin users ----

@app.route("/api/admin/users", methods=["GET"])
@admin_required
def admin_users_list():
    s = SessionLocal
    out = []
    for u in s.query(User).order_by(User.id).all():
        p = pub_user(u)
        p["limits"] = limits_info(u.username, name_key(u.username), u)
        p["has_password"] = bool(u.password_hash)
        out.append(p)
    return jsonify(out)


@app.route("/api/admin/users/<int:uid>", methods=["POST"])
@admin_required
def admin_user_update(uid):
    s = SessionLocal
    u = s.get(User, uid)
    if not u:
        return fail(404, "user not found")
    body = request.get_json(silent=True) or {}
    if "is_premium" in body:
        u.is_premium = bool(body["is_premium"])
        if u.is_premium and not u.subscription_until:
            u.subscription_until = utcnow() + timedelta(days=365)
        if not u.is_premium:
            u.subscription_until = None
    if body.get("role") in ("student", "admin"):
        if body["role"] == "student" and u.role == "admin":
            admins = s.query(User).filter(User.role == "admin").count()
            if admins <= 1:
                return fail(400, "Нельзя снять роль admin с единственного администратора")
        u.role = body["role"]
    s.commit()
    return jsonify({"ok": True, "user": pub_user(u)})


# ---- leaderboard ----

@app.route("/api/leaderboard", methods=["GET"])
def leaderboard():
    s = SessionLocal
    entries = []
    for u in s.query(User).order_by(User.id).all():
        key = name_key(u.username)
        st = stats_for(key, user_attempts(key))
        if st["total"] <= 0:
            continue
        entries.append({"name": u.username, "solved": st["solved"],
                        "correct": st["correct"], "total": st["total"],
                        "xp": st["xp"], "accuracy": st["accuracy"],
                        "is_premium": is_premium_active(u)})
    entries.sort(key=lambda e: (-e["xp"], e["name"].lower()))
    return jsonify({"mode": "server", "can_push": False, "entries": entries, "xp_rules": XP_RULES})


@app.route("/api/leaderboard/push", methods=["POST"])
def leaderboard_push():
    # На сервере лидерборд считается автоматически из attempts; push — no-op для совместимости.
    data = leaderboard().get_json()
    return jsonify({"ok": True, "message": "Лидерборд обновляется автоматически на сервере",
                    "entries": data["entries"], "xp_rules": XP_RULES})


# ---- variants ----

@app.route("/api/variants", methods=["GET"])
def variants_list():
    s = SessionLocal
    out = []
    for v in s.query(Variant).order_by(Variant.id).all():
        out.append({"id": v.id, "title": v.title, "difficulty": v.difficulty or "",
                    "topics": v.topics or [], "sections": v.sections or [],
                    "task_count": len(v.tasks)})
    return jsonify(out)


@app.route("/api/variants/<int:vid>", methods=["GET"])
def variant_get(vid):
    v = SessionLocal.get(Variant, vid)
    if not v:
        return fail(404, "variant not found")
    tasks = sorted(v.tasks, key=lambda t: t.exam_number)
    return jsonify({"variant": v.id, "id": v.id, "title": v.title,
                    "difficulty": v.difficulty or "", "topics": v.topics or [],
                    "sections": v.sections or [],
                    "tasks": [pub_task(t) for t in tasks]})


@app.route("/api/variants/<int:vid>/check", methods=["POST"])
def variant_check(vid):
    v = SessionLocal.get(Variant, vid)
    if not v:
        return fail(404, "variant not found")
    body = request.get_json(silent=True) or {}
    display, key, me = resolve_identity(body.get("user"))
    account = trusted_account(display, key)
    answers = {}
    raw_answers = body.get("answers")
    if isinstance(raw_answers, dict):
        answers = {str(k): v_ for k, v_ in raw_answers.items()}
    elif isinstance(raw_answers, list):
        for it in raw_answers:
            if isinstance(it, dict) and it.get("task_id") is not None:
                answers[str(it["task_id"])] = it.get("answer", "")
    tasks = sorted(v.tasks, key=lambda t: t.exam_number)
    done_today = used_today_set(key)
    unlimited = is_unlimited(account)
    fresh_left = float("inf") if unlimited else max(0, FREE_DAILY_LIMIT - len(done_today))
    seen_fresh = set()
    results = []
    xp_gain_total = 0
    for t in tasks:
        ans = answers.get(str(t.id), "")
        is_fresh = t.id not in done_today and t.id not in seen_fresh
        seen_fresh.add(t.id)
        over_limit = False
        if is_fresh and not unlimited:
            if fresh_left > 0:
                fresh_left -= 1
            else:
                over_limit = True
        att, gain, xp_total = record_attempt(account, display, key, t, ans, "exam",
                                             over_limit=over_limit, variant_id=vid)
        xp_gain_total += gain
        sc = variant_task_score(t, ans)
        results.append({
            "task_id": t.id, "exam_number": t.exam_number, "section_id": t.section_id,
            "section_name": SECTION_NAMES.get(t.section_id, ""), "topic": t.topic or "",
            "answer": "" if ans is None else str(ans),
            "correct": bool(att.is_correct), "score": sc, "max": variant_task_max(t),
            "correct_answer": _correct_raw(t),
            "solution": t.solution or "", "hint": t.hint or "", "criteria": t.criteria or "",
            "xp_gain": gain, "xp": xp_total, "xp_total": xp_total,
        })
    primary = sum(r["score"] for r in results)
    mx = sum(r["max"] for r in results)
    xp_total = stats_for(key, user_attempts(key))["xp"] if tasks else 0
    return jsonify({
        "variant": vid, "primary": primary, "max": mx, "score100": score100(primary, mx),
        "correctCount": sum(1 for r in results if r["correct"]),
        "partialCount": sum(1 for r in results if not r["correct"] and r["score"] > 0),
        "total": len(results), "xpGain": xp_gain_total, "xp": xp_total, "xp_total": xp_total,
        "results": results,
    })


# ---- статика / SPA / 404 ----

FRIENDLY_PAGES = {
    "about": "about.html", "privacy": "privacy.html",
    "terms": "terms.html", "contacts": "contacts.html",
}


@app.route("/", defaults={"path": ""}, methods=["GET"])
@app.route("/<path:path>", methods=["GET"])
def serve_frontend(path):
    if path.startswith("api/") or path == "api":
        return fail(404, "not found: GET /" + path)
    if path in FRIENDLY_PAGES:
        return send_from_directory(DOCS_DIR, FRIENDLY_PAGES[path])
    # существующий файл из docs/ (app.js, style.css, data.js, ...)
    if path:
        candidate = os.path.join(DOCS_DIR, path)
        if os.path.isfile(candidate):
            return send_from_directory(DOCS_DIR, path)
        base = path.rsplit("/", 1)[-1]
        if "." in base:
            return send_from_directory(DOCS_DIR, "404.html"), 404
    # SPA-fallback (например, /pricing)
    return send_from_directory(DOCS_DIR, "index.html")


@app.errorhandler(404)
def _404(e):
    if request.path.startswith("/api/"):
        return fail(404, "not found: " + request.method + " " + request.path)
    return send_from_directory(DOCS_DIR, "404.html"), 404


@app.errorhandler(405)
def _405(e):
    if request.path.startswith("/api/"):
        return fail(405, "method not allowed: " + request.method + " " + request.path)
    return send_from_directory(DOCS_DIR, "404.html"), 405


init_db()
try:
    seed_if_empty()
except Exception as exc:  # сидинг не должен валить импорт приложения
    app.logger.warning("seed_if_empty failed: %s", exc)

if __name__ == "__main__":
    port = int(os.environ.get("PORT", "5000"))
    app.run(host="0.0.0.0", port=port)
