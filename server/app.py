# -*- coding: utf-8 -*-
"""Тренажёр по физике ЕГЭ — Flask + SQLite backend.
Запуск: python app.py  (порт 5000, HOST/PORT из окружения)
"""
import os, re, json, sqlite3, math, random, hashlib, hmac, base64, secrets, time
from datetime import datetime, timezone, timedelta
from flask import Flask, jsonify, request, send_from_directory, abort

BASE = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(BASE, "physics.db")
STATIC = os.path.join(BASE, "static")

app = Flask(__name__, static_folder=STATIC, static_url_path="/static")

@app.after_request
def _security_headers(resp):
    resp.headers.setdefault("X-Content-Type-Options", "nosniff")
    resp.headers.setdefault("Referrer-Policy", "same-origin")
    return resp

# Секрет для подписи auth-токенов (в проде обязательно задайте SECRET_KEY в окружении).
# Если SECRET_KEY не задан — генерируем случайный при старте: токены нельзя подделать
# по публичному коду, ценой сброса сессий при перезапуске.
SECRET_KEY = os.environ.get("SECRET_KEY", "").strip()
if not SECRET_KEY:
    SECRET_KEY = secrets.token_hex(32)
    print("ВНИМАНИЕ: SECRET_KEY не задан в окружении — сгенерирован временный секрет. "
          "Сессии сбросятся при перезапуске; задайте SECRET_KEY в проде!", flush=True)
FREE_DAILY_LIMIT = int(os.environ.get("FREE_DAILY_LIMIT", "10"))  # бесплатных задач в день без подписки

# Канонические типы заданий + легаси-алиасы (старые значения single/multiple в БД)
TYPE_ALIASES = {"single": "single_choice", "single_choice": "single_choice",
                "multiple": "multi_choice", "multi_choice": "multi_choice",
                "numeric": "numeric", "short": "short"}
LEGACY_BY_CANONICAL = {"single_choice": "single", "multi_choice": "multiple",
                       "numeric": "numeric", "short": "short"}

def canonical_type(raw):
    return TYPE_ALIASES.get(str(raw or "").strip().lower(), "numeric")

SECTIONS_META = [
    # name, slug, icon, color classes keys, description, topics
    ("Механика", "mechanics", "⚙️", "Кинематика, динамика, законы сохранения, колебания и волны, статика."),
    ("Молекулярная физика и термодинамика", "thermo", "🌡️", "МКТ, идеальный газ, тепловые явления, циклы и КПД."),
    ("Электродинамика", "electro", "⚡", "Электростатика, постоянный ток, магнитное поле, индукция."),
    ("Оптика", "optics", "🔦", "Геометрическая и волновая оптика, линзы, интерференция и дифракция."),
    ("Квантовая физика", "quantum", "⚛️", "Фотоэффект, строение атома, ядерная физика."),
]

# ---------------------------------------------------------------- DB
def db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    return conn

def init_db():
    conn = db()
    conn.executescript("""
    CREATE TABLE IF NOT EXISTS sections (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        slug TEXT NOT NULL,
        icon TEXT DEFAULT '📘',
        description TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        section_id INTEGER NOT NULL REFERENCES sections(id),
        exam_number INTEGER NOT NULL,
        topic TEXT DEFAULT '',
        type TEXT NOT NULL DEFAULT 'single',
        task_type TEXT NOT NULL DEFAULT 'numeric',
        question TEXT NOT NULL,
        options TEXT,
        answer TEXT NOT NULL,
        correct_options TEXT DEFAULT '',
        unit TEXT DEFAULT '',
        tolerance REAL DEFAULT 0.02,
        solution TEXT DEFAULT '',
        hint TEXT DEFAULT '',
        difficulty INTEGER DEFAULT 1,
        criteria TEXT DEFAULT '',
        source TEXT DEFAULT 'bank',
        created_at TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        password_hash TEXT DEFAULT '',
        role TEXT NOT NULL DEFAULT 'student',
        is_premium INTEGER NOT NULL DEFAULT 0,
        free_tasks_used INTEGER NOT NULL DEFAULT 0,
        free_day TEXT DEFAULT '',
        created_at TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS attempts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_name TEXT NOT NULL DEFAULT 'guest',
        task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
        section_id INTEGER,
        exam_number INTEGER,
        mode TEXT DEFAULT 'training',
        user_answer TEXT DEFAULT '',
        is_correct INTEGER DEFAULT 0,
        used_hint INTEGER DEFAULT 0,
        created_at TEXT DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_tasks_sec_num ON tasks(section_id, exam_number);
    CREATE INDEX IF NOT EXISTS idx_attempts_user ON attempts(user_name, created_at);
    """)
    # sections
    for name, slug, icon, desc in SECTIONS_META:
        conn.execute("INSERT OR IGNORE INTO sections(name,slug,icon,description) VALUES(?,?,?,?)",
                     (name, slug, icon, desc))
    conn.commit()
    migrate(conn)
    count = conn.execute("SELECT COUNT(*) FROM tasks").fetchone()[0]
    if count < 150:
        seed_tasks(conn)
    # Демо-задачи (flagship/choice_example) в базу НЕ сидятся: это только тестовые
    # фикстуры в seed_data.py, на сайте и в админке они не показываются.
    conn.close()

def _table_columns(conn, table):
    return {r[1] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}

def migrate(conn):
    """Миграция старой схемы (без task_type/correct_options и auth-полей users) на месте."""
    tcols = _table_columns(conn, "tasks")
    if "task_type" not in tcols:
        conn.execute("ALTER TABLE tasks ADD COLUMN task_type TEXT NOT NULL DEFAULT 'numeric'")
    if "correct_options" not in tcols:
        conn.execute("ALTER TABLE tasks ADD COLUMN correct_options TEXT DEFAULT ''")
    ucols = _table_columns(conn, "users")
    for col, decl in [("password_hash", "TEXT DEFAULT ''"),
                      ("role", "TEXT NOT NULL DEFAULT 'student'"),
                      ("is_premium", "INTEGER NOT NULL DEFAULT 0"),
                      ("free_tasks_used", "INTEGER NOT NULL DEFAULT 0"),
                      ("free_day", "TEXT DEFAULT ''")]:
        if col not in ucols:
            conn.execute(f"ALTER TABLE users ADD COLUMN {col} {decl}")
    # миграция: критерии части 2 (ЕГЭ-26, задания 21–26)
    _tcols = {r[1] for r in conn.execute("PRAGMA table_info(tasks)").fetchall()}
    if "criteria" not in _tcols:
        conn.execute("ALTER TABLE tasks ADD COLUMN criteria TEXT DEFAULT ''")
        conn.commit()
    # backfill канонических типов и правильных ответов из легаси-полей
    for legacy, canon in [("single", "single_choice"), ("multiple", "multi_choice")]:
        conn.execute("UPDATE tasks SET task_type=? WHERE type=? AND (task_type IS NULL OR task_type='' OR task_type='numeric')",
                     (canon, legacy))
    conn.execute("UPDATE tasks SET correct_options=answer WHERE correct_options IS NULL OR correct_options=''")
    conn.commit()

def seed_tasks(conn):
    from seed_data import generate_all
    conn.execute("DELETE FROM tasks")
    sec_ids = {r[1]: r[0] for r in conn.execute("SELECT id,name FROM sections").fetchall()}
    now = datetime.now(timezone.utc).isoformat()
    tasks = generate_all(seed=42)
    for t in tasks:
        idx = t["section_index"]  # 1..6
        sec_name = SECTIONS_META[idx-1][0]
        sid = sec_ids.get(sec_name)
        if sid is None: continue
        opts = json.dumps(t.get("options"), ensure_ascii=False) if t.get("options") else None
        canon = canonical_type(t.get("task_type") or t.get("type", "single"))
        conn.execute("""INSERT INTO tasks(section_id,exam_number,topic,type,task_type,question,options,answer,correct_options,unit,tolerance,solution,hint,difficulty,criteria,source,created_at)
                        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                     (sid, t["exam_number"], t.get("topic",""), LEGACY_BY_CANONICAL.get(canon, "single"), canon, t["question"], opts,
                      str(t["answer"]), str(t.get("correct_options", t["answer"])), t.get("unit",""), float(t.get("tolerance",0.02)), t.get("solution",""),
                      t.get("hint",""), int(t.get("difficulty",1)), t.get("criteria",""), "bank", now))
    conn.commit()

def row_to_task(r, include_answer=False):
    d = dict(r)
    try:
        d["options"] = json.loads(d["options"]) if d["options"] else None
    except Exception:
        d["options"] = None
    # канонический тип: task_type приоритетнее легаси type
    canon = canonical_type(d.get("task_type") or d.get("type"))
    d["task_type"] = canon
    d["type"] = canon  # фронт работает с каноническими именами (single_choice/multi_choice/numeric)
    if not d.get("correct_options"):
        d["correct_options"] = d.get("answer", "")
    if not include_answer:
        d.pop("answer", None)
        d.pop("correct_options", None)
        d.pop("solution", None)
    return d

def task_correct_raw(task):
    """Правильный ответ задачи: correct_options приоритетнее легаси answer."""
    v = task.get("correct_options")
    if v in (None, ""):
        v = task.get("answer", "")
    return str(v)

def task_type_of(task):
    return canonical_type(task.get("task_type") or task.get("type"))

# ---------------------------------------------------------------- answer checking (server is source of truth)
def parse_number(s):
    """Извлечь первое число из ответа пользователя: '5 м/с', '2,5', '= 12', '1 000', '.5' """
    if s is None: return None
    s = str(s).strip().replace("\u2212", "-").replace("−", "-")
    s = re.sub(r"(\d)[ \u00a0\u202f](?=\d)", r"\1", s)
    s = re.sub(r"(\d)[ \u00a0\u202f](?=\d)", r"\1", s)
    m = re.search(r"[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:[eE][+-]?\d+)?", s)
    if not m: return None
    try:
        return float(m.group(0).replace(",", "."))
    except Exception:
        return None

def parse_index_set(s):
    """'1,3' / '1 3' / '13' (неоднозначно) — поддерживаем запятые/пробелы; буквы A-D тоже."""
    if s is None: return set()
    s = str(s).strip().upper()
    # letters A B C D E -> numbers
    if re.fullmatch(r"[A-E]+", s.replace(" ", "").replace(",", "")) and len(s.replace(" ","").replace(",",""))>0 and not any(c.isdigit() for c in s):
        mp = {"A":1,"B":2,"C":3,"D":4,"E":5}
        return {mp[c] for c in s if c in mp}
    parts = re.split(r"[,\s;]+", s)
    out = set()
    for p in parts:
        if not p: continue
        # single token like "13" for multiple with no separator: treat each digit separately if len>1 and all digits and no other sep? Ambiguous; exam frontend sends comma-joined, so treat "13" as {1,3} only if original had no comma and len==len... we'll treat digit-by-digit when token length>1 and max digit <=5 and len<=5
        if p.isdigit() and len(p) > 1:
            # If user typed "13" meaning options 1 and 3 — interpret digitwise
            for ch in p:
                out.add(int(ch))
        elif p.isdigit():
            out.add(int(p))
        elif len(p)==1 and p in "ABCDE":
            out.add("ABCDE".index(p)+1)
    return out

def check_answer(task, user_answer):
    """task: dict с task_type/type (numeric|single_choice|multi_choice|short; легаси single/multiple тоже принимаются)."""
    ttype = task_type_of(task)
    correct_raw = task_correct_raw(task)
    if ttype == "numeric":
        got = parse_number(user_answer)
        exp = parse_number(correct_raw)
        if got is None or exp is None: return False
        tol = float(task.get("tolerance") or 0.02)
        if exp == 0:
            return abs(got) < 1e-9
        return abs(got - exp) <= abs(exp) * tol + 1e-12
    elif ttype == "multi_choice":
        exp_set = parse_index_set(correct_raw)
        got_set = parse_index_set(user_answer)
        return got_set == exp_set and len(exp_set) > 0
    elif ttype == "short":
        def norm(s): return re.sub(r"\s+", " ", str(s).strip().lower().replace(",", ".")).strip(" .")
        return norm(user_answer) == norm(correct_raw)
    else:  # single
        # accept index "2", letter "B", or full option text (frontend sends index; API tolerant)
        got = parse_index_set(user_answer)
        exp = parse_index_set(correct_raw)
        if got and exp:
            return got == exp
        # letter single
        u = str(user_answer).strip().upper()
        e = correct_raw.strip().upper()
        if len(u)==1 and u in "ABCDE" and len(e)==1 and e in "ABCDE":
            return u==e
        # numeric index compare
        gn = parse_number(u); en = parse_number(e)
        if gn is not None and en is not None:
            return int(gn)==int(en)
        return u == e

# ---------------------------------------------------------------- auth & limits
def today_str():
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")

PBKDF2_ITERATIONS = 600_000  # OWASP-рекомендация для PBKDF2-HMAC-SHA256

def hash_password(password):
    salt = secrets.token_hex(16)
    h = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), PBKDF2_ITERATIONS).hex()
    return f"{salt}${PBKDF2_ITERATIONS}${h}"

def verify_password(password, stored):
    try:
        parts = str(stored).split("$")
        if len(parts) == 3:
            salt, iters, h = parts
            iters = int(iters)
        elif len(parts) == 2:  # легаси-формат без числа итераций (100k)
            salt, h = parts
            iters = 100_000
        else:
            return False
        cand = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), iters).hex()
        return hmac.compare_digest(cand, h)
    except Exception:
        return False

def make_token(user):
    payload = json.dumps({"uid": user["id"], "name": user["name"], "role": user["role"] or "student",
                          "exp": int((datetime.now(timezone.utc) + timedelta(days=30)).timestamp())},
                         separators=(",", ":")).encode()
    body = base64.urlsafe_b64encode(payload).decode().rstrip("=")
    sig = hmac.new(SECRET_KEY.encode(), body.encode(), hashlib.sha256).hexdigest()
    return f"{body}.{sig}"

def verify_token(token):
    try:
        body, sig = token.split(".", 1)
        exp_sig = hmac.new(SECRET_KEY.encode(), body.encode(), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(sig, exp_sig):
            return None
        payload = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
        if payload.get("exp", 0) < int(datetime.now(timezone.utc).timestamp()):
            return None
        return payload
    except Exception:
        return None

def public_user(row):
    if row is None:
        return None
    d = dict(row)
    return {"id": d.get("id"), "name": d.get("name"), "role": d.get("role") or "student",
            "is_premium": bool(d.get("is_premium")), "free_tasks_used": int(d.get("free_tasks_used") or 0),
            "free_day": d.get("free_day") or "", "created_at": d.get("created_at") or ""}

def current_user(conn):
    """Пользователь из Bearer-токена (или None для гостей)."""
    auth = request.headers.get("Authorization", "")
    if auth.lower().startswith("bearer "):
        payload = verify_token(auth[7:].strip())
        if payload:
            row = conn.execute("SELECT * FROM users WHERE id=?", (payload.get("uid"),)).fetchone()
            if row:
                return row
    return None

def get_or_create_user(conn, name):
    now = datetime.now(timezone.utc).isoformat()
    conn.execute("INSERT OR IGNORE INTO users(name,created_at) VALUES(?,?)", (name, now))
    return conn.execute("SELECT * FROM users WHERE name=?", (name,)).fetchone()

def is_unlimited(user_row):
    if user_row is None:
        return False
    return (user_row["role"] or "student") == "admin" or bool(user_row["is_premium"])

def usage_today(conn, user_name):
    today = today_str()
    row = conn.execute("SELECT COUNT(DISTINCT task_id) FROM attempts WHERE lower(user_name)=lower(?) AND substr(created_at,1,10)=?",
                       (user_name, today)).fetchone()
    return int(row[0]) if row else 0

def limits_info(conn, user_name, user_row=None):
    # user_row принимаем ТОЛЬКО от вызывающего кода с доверенным контекстом (сессия/админ);
    # по строке имени роль/Premium никогда не наследуем (гость с ником администратора — обычный гость).
    if user_row is not None and isinstance(user_row, dict):
        user_row = None
    used = usage_today(conn, user_name)
    unlimited = is_unlimited(user_row)
    return {"user": user_name, "used_today": used, "limit": None if unlimited else FREE_DAILY_LIMIT,
            "remaining": None if unlimited else max(0, FREE_DAILY_LIMIT - used),
            "is_premium": bool(user_row["is_premium"]) if user_row else False,
            "role": (user_row["role"] or "student") if user_row else "guest",
            "unlimited": unlimited, "day": today_str()}

def check_daily_limit(conn, user_name, new_task_ids, user_row=None):
    """True если в пределах бесплатного дневного лимита. Новые задачи = ещё не решённые сегодня."""
    # user_row — только строка сессии (auth_user); гость по имени аккаунта не наследует безлимит
    if is_unlimited(user_row):
        return True
    today = today_str()
    done = {r[0] for r in conn.execute(
        "SELECT DISTINCT task_id FROM attempts WHERE lower(user_name)=lower(?) AND substr(created_at,1,10)=?",
        (user_name, today)).fetchall()}
    new_count = len({tid for tid in new_task_ids if tid is not None and tid not in done})
    return len(done) + new_count <= FREE_DAILY_LIMIT

def sync_free_counter(conn, user_name):
    """Синхронизировать free_tasks_used/free_day пользователя с фактическим использованием сегодня."""
    used = usage_today(conn, user_name)
    conn.execute("UPDATE users SET free_tasks_used=?, free_day=? WHERE name=?", (used, today_str(), user_name))

def limit_blocked_response(conn, user_name, user_row=None):
    info = limits_info(conn, user_name, user_row)
    return jsonify(error="daily_limit",
                   message=f"Бесплатный лимит исчерпан: решено {info['used_today']} из {FREE_DAILY_LIMIT} задач на сегодня. Оформите подписку, чтобы продолжить.",
                   used_today=info["used_today"], limit=FREE_DAILY_LIMIT, remaining=0,
                   pricing_url="/pricing"), 402

# ---------------------------------------------------------------- API
@app.route("/api/health")
def health():
    conn = db()
    n = conn.execute("SELECT COUNT(*) FROM tasks").fetchone()[0]
    by_type = {r[0]: r[1] for r in conn.execute(
        "SELECT task_type, COUNT(*) FROM tasks GROUP BY task_type").fetchall()}
    conn.close()
    return jsonify(ok=True, tasks=n, by_type=by_type, free_daily_limit=FREE_DAILY_LIMIT,
                   time=datetime.now(timezone.utc).isoformat())

@app.route("/api/sections")
def api_sections():
    conn = db()
    secs = conn.execute("SELECT * FROM sections ORDER BY id").fetchall()
    out = []
    for s in secs:
        d = dict(s)
        cnt = conn.execute("SELECT COUNT(*) FROM tasks WHERE section_id=?", (s["id"],)).fetchone()[0]
        nums = conn.execute("SELECT COUNT(DISTINCT exam_number) FROM tasks WHERE section_id=?", (s["id"],)).fetchone()[0]
        d["task_count"] = cnt; d["numbers_count"] = nums
        out.append(d)
    conn.close()
    return jsonify(out)

@app.route("/api/tasks")
def api_tasks():
    section_id = request.args.get("section_id", type=int)
    exam_number = request.args.get("exam_number", type=int)
    difficulty = request.args.get("difficulty", type=int)
    q = request.args.get("q", "")
    _lim = request.args.get("limit", 200, type=int) or 200
    limit = max(1, min(_lim, 500))
    shuffle = request.args.get("shuffle") in ("1","true","True")
    where = []; params = []
    if section_id: where.append("section_id=?"); params.append(section_id)
    if exam_number: where.append("exam_number=?"); params.append(exam_number)
    if difficulty: where.append("difficulty=?"); params.append(difficulty)
    if q: where.append("(question LIKE ? OR topic LIKE ?)"); params += [f"%{q}%", f"%{q}%"]
    sql = "SELECT * FROM tasks" + ((" WHERE "+" AND ".join(where)) if where else "") + " ORDER BY section_id, exam_number, id"
    conn = db()
    rows = conn.execute(sql, params).fetchall()
    # attach section name
    secmap = {r["id"]: r["name"] for r in conn.execute("SELECT id,name FROM sections").fetchall()}
    tasks = []
    for r in rows:
        d = row_to_task(r, include_answer=False)
        d["section_name"] = secmap.get(d.get("section_id"), "")
        tasks.append(d)
    conn.close()
    if shuffle:
        random.shuffle(tasks)
    return jsonify(tasks[:limit])

@app.route("/api/tasks/<int:tid>")
def api_task(tid):
    conn = db()
    r = conn.execute("SELECT * FROM tasks WHERE id=?", (tid,)).fetchone()
    conn.close()
    if not r: abort(404)
    return jsonify(row_to_task(r, include_answer=False))

@app.route("/api/auth/register", methods=["POST"])
def api_register():
    data = request.get_json(silent=True) or {}
    name = (data.get("name") or data.get("username") or "").strip()[:60]
    password = data.get("password") or ""
    if len(name) < 2:
        return jsonify(error="Имя пользователя должно быть не короче 2 символов"), 400
    if len(password) < 4:
        return jsonify(error="Пароль должен быть не короче 4 символов"), 400
    conn = db()
    existing = conn.execute("SELECT * FROM users WHERE lower(name)=lower(?)", (name,)).fetchone()
    now = datetime.now(timezone.utc).isoformat()
    if existing and (existing["password_hash"] or ""):
        conn.close()
        return jsonify(error="Имя «%s» уже занято существующим аккаунтом" % existing["name"], name_taken=True, name=existing["name"]), 409
    # первый зарегистрированный пользователь становится администратором (bootstrap для демо/первого запуска)
    has_admin = conn.execute("SELECT COUNT(*) FROM users WHERE role='admin'").fetchone()[0] > 0
    role = "student" if has_admin else "admin"
    pw_hash = hash_password(password)
    if existing:
        # легаси-строка без пароля (создана попытками гостя) — «забираем» аккаунт
        conn.execute("UPDATE users SET password_hash=?, role=? WHERE id=?", (pw_hash, role, existing["id"]))
        uid = existing["id"]
    else:
        cur = conn.execute("INSERT INTO users(name,password_hash,role,created_at) VALUES(?,?,?,?)",
                           (name, pw_hash, role, now))
        uid = cur.lastrowid
    conn.commit()
    user = conn.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
    token = make_token(user)
    pu = public_user(user)
    conn.close()
    return jsonify(token=token, user=pu), 201

_login_fails = {}
def _login_throttled(ip, name):
    rec = _login_fails.get((ip, name.lower()))
    if not rec: return False
    cnt, first = rec
    if time.time() - first > 60:
        _login_fails.pop((ip, name.lower()), None)
        return False
    return cnt >= 5
def _login_register_fail(ip, name):
    k = (ip, name.lower()); now = time.time()
    rec = _login_fails.get(k)
    if rec and now - rec[1] <= 60:
        _login_fails[k] = (rec[0] + 1, rec[1])
    else:
        _login_fails[k] = (1, now)
    if len(_login_fails) > 10000:
        _login_fails.clear()
def _login_forget(ip, name):
    _login_fails.pop((ip, name.lower()), None)

@app.route("/api/auth/login", methods=["POST"])
def api_login():
    data = request.get_json(silent=True) or {}
    name = (data.get("name") or data.get("username") or "").strip()[:60]
    password = data.get("password") or ""
    ip = request.remote_addr or "?"
    if _login_throttled(ip, name):
        return jsonify(error="Слишком много попыток входа. Подождите минуту и повторите."), 429
    conn = db()
    user = conn.execute("SELECT * FROM users WHERE lower(name)=lower(?)", (name,)).fetchone()
    if not user or not (user["password_hash"] or ""):
        conn.close()
        _login_register_fail(ip, name)
        return jsonify(error="Аккаунт «%s» на этом устройстве не найден. Аккаунты хранятся локально и не синхронизируются между устройствами: если аккаунт создан на другом устройстве, его здесь нет. Зарегистрируйтесь под другим именем." % name), 401
    if not verify_password(password, user["password_hash"]):
        conn.close()
        _login_register_fail(ip, name)
        return jsonify(error="Неверный пароль для аккаунта «%s». Аккаунты локальные и не синхронизируются между устройствами — пароль от аккаунта с другого устройства здесь не подойдёт. Можно зарегистрироваться под другим именем." % user["name"]), 401
    _login_forget(ip, name)
    token = make_token(user)
    pu = public_user(user)
    conn.close()
    return jsonify(token=token, user=pu)

@app.route("/api/auth/me")
def api_me():
    conn = db()
    user = current_user(conn)
    if not user:
        conn.close()
        return jsonify(error="not authenticated"), 401
    info = limits_info(conn, user["name"], user)
    pu = public_user(user)
    conn.close()
    return jsonify(user=pu, limits=info)

@app.route("/api/limits")
def api_limits():
    """Дневной лимит для текущего пользователя: по токену или по имени гостя (?user=)."""
    conn = db()
    user = current_user(conn)
    if user:
        info = limits_info(conn, user["name"], user)
        pu = public_user(user)
        conn.close()
        return jsonify(user=pu["name"], limits=info, account=pu)
    name = (request.args.get("user") or "guest").strip()[:60] or "guest"
    info = limits_info(conn, name, None)  # гость: права по имени не выдаём
    conn.close()
    return jsonify(user=name, limits=info, account=None)

@app.route("/api/premium/demo-activate", methods=["POST"])
def api_demo_activate():
    """Заглушка оплаты: демо-активация Premium для залогиненного пользователя (реальный шлюз не подключён)."""
    conn = db()
    user = current_user(conn)
    if not user:
        conn.close()
        return jsonify(error="Войдите в аккаунт, чтобы оформить подписку"), 401
    conn.execute("UPDATE users SET is_premium=1 WHERE id=?", (user["id"],))
    conn.commit()
    row = conn.execute("SELECT * FROM users WHERE id=?", (user["id"],)).fetchone()
    info = limits_info(conn, row["name"], row)
    pu = public_user(row)
    conn.close()
    return jsonify(ok=True, demo=True, user=pu, limits=info)

@app.route("/api/admin/users")
def api_admin_users():
    conn = db()
    admin = current_user(conn)
    if not admin or (admin["role"] or "student") != "admin":
        conn.close()
        return jsonify(error="Требуются права администратора (войдите аккаунтом с ролью admin)"), 403
    rows = conn.execute("SELECT * FROM users ORDER BY id").fetchall()
    out = []
    for r in rows:
        pu = public_user(r)
        pu["limits"] = limits_info(conn, r["name"], r)
        pu["has_password"] = bool(r["password_hash"])
        out.append(pu)
    conn.close()
    return jsonify(out)

@app.route("/api/admin/users/<int:uid>", methods=["POST"])
def api_admin_update_user(uid):
    conn = db()
    admin = current_user(conn)
    if not admin or (admin["role"] or "student") != "admin":
        conn.close()
        return jsonify(error="Требуются права администратора"), 403
    target = conn.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
    if not target:
        conn.close()
        return jsonify(error="user not found"), 404
    data = request.get_json(silent=True) or {}
    if "is_premium" in data:
        conn.execute("UPDATE users SET is_premium=? WHERE id=?", (1 if data["is_premium"] else 0, uid))
    if data.get("role") in ("student", "admin"):
        conn.execute("UPDATE users SET role=? WHERE id=?", (data["role"], uid))
    conn.commit()
    row = conn.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
    conn.close()
    return jsonify(ok=True, user=public_user(row))

def resolve_user_name(data, conn):
    """Имя для попыток/лимитов: приоритет — авторизованный пользователь из токена."""
    u = current_user(conn)
    if u:
        return u["name"], u
    name = ((data or {}).get("user") or "guest")
    name = str(name).strip()[:60] or "guest"
    return name, None

@app.route("/api/check", methods=["POST"])
def api_check():
    data = request.get_json(silent=True) or {}
    tid = data.get("task_id")
    user_answer = data.get("answer", "")
    mode = data.get("mode") or "training"
    used_hint = 1 if data.get("used_hint") else 0
    conn = db()
    user_name, auth_user = resolve_user_name(data, conn)
    # дневной бесплатный лимит (админ и Premium — без ограничений)
    if not check_daily_limit(conn, user_name, [tid], auth_user):
        resp = limit_blocked_response(conn, user_name, auth_user)
        conn.close()
        return resp
    r = conn.execute("SELECT * FROM tasks WHERE id=?", (tid,)).fetchone()
    if not r:
        conn.close(); return jsonify(error="task not found"), 404
    task = dict(r)
    correct = check_answer(task, user_answer)
    now = datetime.now(timezone.utc).isoformat()
    get_or_create_user(conn, user_name)
    conn.execute("""INSERT INTO attempts(user_name,task_id,section_id,exam_number,mode,user_answer,is_correct,used_hint,created_at)
                    VALUES(?,?,?,?,?,?,?,?,?)""",
                 (user_name, tid, task.get("section_id"), task.get("exam_number"), mode, str(user_answer)[:200], 1 if correct else 0, used_hint, now))
    if auth_user: sync_free_counter(conn, user_name)
    conn.commit(); conn.close()
    reveal = (mode == "training")
    corr = task_correct_raw(task)
    resp = {"correct": correct, "task_id": tid, "correct_answer": corr, "correct_options": corr,
            "task_type": task_type_of(task), "unit": task.get("unit","")}
    if reveal:
        resp["solution"] = task.get("solution","")
        resp["hint"] = task.get("hint","")
    return jsonify(resp)

@app.route("/api/stats")
def api_stats():
    user = request.args.get("user","guest")
    conn = db()
    total, corr = conn.execute("SELECT COUNT(*), COALESCE(SUM(is_correct),0) FROM attempts WHERE user_name=?", (user,)).fetchone()
    uniq_solved = conn.execute("SELECT COUNT(DISTINCT task_id) FROM attempts WHERE user_name=? AND is_correct=1", (user,)).fetchone()[0]
    # last correct per task for mastery
    mastered = conn.execute("""SELECT COUNT(*) FROM (SELECT task_id, MAX(is_correct) AS m FROM attempts WHERE user_name=? GROUP BY task_id) WHERE m=1""", (user,)).fetchone()[0]
    secs = conn.execute("SELECT * FROM sections ORDER BY id").fetchall()
    per_section = []
    for s in secs:
        t,c = conn.execute("SELECT COUNT(*), COALESCE(SUM(is_correct),0) FROM attempts WHERE user_name=? AND section_id=?", (user, s["id"])).fetchone()
        per_section.append(dict(section_id=s["id"], name=s["name"], icon=s["icon"], attempts=t, correct=c,
                                percent=round(100*c/t,1) if t else 0))
    urow = conn.execute("SELECT * FROM users WHERE name=?", (user,)).fetchone()
    au = current_user(conn)
    trusted_row = au if (au and au["name"] == user) else None
    # историю отдаём владельцу сессии или чисто гостевому имени (без парольного аккаунта):
    # чужую историю по ?user=<имя админа> без входа не показываем
    show_history = bool(trusted_row) or (urow is None) or not (urow["password_hash"] or "")
    hist = []
    if show_history:
        history = conn.execute("""SELECT a.*, t.question, t.topic FROM attempts a LEFT JOIN tasks t ON t.id=a.task_id
                                  WHERE a.user_name=? ORDER BY a.id DESC LIMIT 50""", (user,)).fetchall()
        for h in history:
            d = dict(h)
            d["question"] = (d.get("question") or "")[:160]
            hist.append(d)
    lim = limits_info(conn, user, trusted_row)
    conn.close()
    return jsonify(user=user, total_attempts=total, correct_attempts=corr,
                   percent=round(100*corr/total,1) if total else 0,
                   unique_solved=uniq_solved, mastered=mastered,
                   per_section=per_section, history=hist,
                   limits=lim, account=public_user(trusted_row) if trusted_row else None)

@app.route("/api/tasks", methods=["POST"])
def api_create_task():
    data = request.get_json(silent=True) or {}
    # доступ: заголовок X-Admin-Token == env ADMIN_TOKEN (если задан) ИЛИ Bearer-токен администратора
    admin_token = os.environ.get("ADMIN_TOKEN","")
    token_ok = bool(admin_token) and request.headers.get("X-Admin-Token","") == admin_token
    conn = db()
    au = current_user(conn)
    is_admin = bool(au) and (au["role"] or "student") == "admin"
    if not token_ok and not is_admin:
        conn.close()
        return jsonify(error="admin token or admin account required"), 403
    # канонические имена типов; легаси single/multiple принимаются как алиасы
    canon = canonical_type(data.get("task_type") or data.get("type"))
    correct = data.get("correct_options")
    if correct in (None, ""):
        correct = data.get("answer")
    if data.get("section_id") in (None, "") or data.get("exam_number") in (None, "") or not (data.get("question") or "") or correct in (None, ""):
        conn.close()
        return jsonify(error="missing required field: section_id / exam_number / question / correct_options (answer)"), 400
    options = data.get("options")
    if canon in ("single_choice", "multi_choice") and (not isinstance(options, list) or len(options) < 2):
        conn.close()
        return jsonify(error="Для тестовых типов нужны options — список из минимум 2 вариантов"), 400
    try:
        exam_number = int(data["exam_number"])
    except Exception:
        conn.close(); return jsonify(error="exam_number должен быть числом от 1 до 26"), 400
    if not (1 <= exam_number <= 26):
        conn.close(); return jsonify(error="exam_number должен быть от 1 до 26"), 400
    try:
        tolerance = float(data.get("tolerance", 0.02))
    except Exception:
        conn.close(); return jsonify(error="bad tolerance"), 400
    if not (0 < tolerance <= 1):
        conn.close(); return jsonify(error="tolerance должен быть в диапазоне (0, 1]"), 400
    try:
        difficulty = int(data.get("difficulty", 1))
    except Exception:
        conn.close(); return jsonify(error="bad difficulty"), 400
    if not (1 <= difficulty <= 3):
        conn.close(); return jsonify(error="difficulty должен быть от 1 до 3"), 400
    question = str(data.get("question") or "")
    if len(question) > 4000:
        conn.close(); return jsonify(error="question слишком длинный (макс. 4000 символов)"), 400
    if isinstance(options, list):
        if len(options) > 8:
            conn.close(); return jsonify(error="Слишком много вариантов ответа (макс. 8)"), 400
        options = [str(o)[:500] for o in options]
        if any(o == "" for o in options):
            conn.close(); return jsonify(error="Пустой вариант ответа"), 400
    sec = conn.execute("SELECT id FROM sections WHERE id=?", (data["section_id"],)).fetchone()
    if not sec: conn.close(); return jsonify(error="bad section_id"), 400
    opts = json.dumps(options, ensure_ascii=False) if options else None
    correct_str = ",".join(str(x) for x in correct) if isinstance(correct, (list, tuple)) else str(correct)
    if canon in ("single_choice", "multi_choice"):
        exp_set = parse_index_set(correct_str)
        if not exp_set or max(exp_set) > len(options or []):
            conn.close(); return jsonify(error="Правильный ответ вне списка вариантов"), 400
        if canon == "single_choice" and len(exp_set) != 1:
            conn.close(); return jsonify(error="Для single_choice нужен ровно один правильный вариант"), 400
    elif canon == "numeric":
        if parse_number(correct_str) is None:
            conn.close(); return jsonify(error="Правильный ответ numeric должен быть числом"), 400
    elif canon == "short":
        if not correct_str.strip() or len(correct_str) > 200:
            conn.close(); return jsonify(error="Некорректный правильный ответ для short"), 400
    now = datetime.now(timezone.utc).isoformat()
    cur = conn.execute("""INSERT INTO tasks(section_id,exam_number,topic,type,task_type,question,options,answer,correct_options,unit,tolerance,solution,hint,difficulty,source,created_at)
                        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                     (int(data["section_id"]), exam_number, str(data.get("topic","Добавлено вручную"))[:200],
                      LEGACY_BY_CANONICAL.get(canon, "numeric"), canon, question, opts, correct_str, correct_str, str(data.get("unit",""))[:100],
                      tolerance, str(data.get("solution",""))[:4000], str(data.get("hint",""))[:4000],
                      difficulty, "admin", now))
    conn.commit(); tid = cur.lastrowid; conn.close()
    return jsonify(ok=True, id=tid, task_type=canon, correct_options=correct_str), 201

@app.route("/api/tasks/<int:tid>", methods=["DELETE"])
def api_delete_task(tid):
    admin_token = os.environ.get("ADMIN_TOKEN","")
    conn = db()
    au = current_user(conn)
    is_admin = bool(au) and (au["role"] or "student") == "admin"
    token_ok = bool(admin_token) and request.headers.get("X-Admin-Token","") == admin_token
    if not token_ok and not is_admin:
        conn.close()
        return jsonify(error="admin token or admin account required"), 403
    conn.execute("DELETE FROM attempts WHERE task_id=?", (tid,))
    conn.execute("DELETE FROM tasks WHERE id=?", (tid,))
    conn.commit(); conn.close()
    return jsonify(ok=True)

@app.route("/api/reset-stats", methods=["POST"])
def api_reset():
    data = request.get_json(silent=True) or {}
    conn = db()
    user, _au = resolve_user_name(data, conn)
    conn.execute("DELETE FROM attempts WHERE user_name=?", (user,))
    get_or_create_user(conn, user)
    sync_free_counter(conn, user)
    conn.commit(); conn.close()
    return jsonify(ok=True)

@app.route("/api/bulk-check", methods=["POST"])
def api_bulk_check():
    """Экзамен: массив {task_id, answer} -> результаты без промежуточного показа (сохраняет попытки с mode=exam)."""
    data = request.get_json(silent=True) or {}
    items = data.get("items") or []
    if not isinstance(items, list): items = []
    items = [it for it in items if isinstance(it, dict)]
    if len(items) > 200:
        return jsonify(error="Слишком много заданий в экзамене (макс. 200)"), 400
    conn = db()
    user, auth_user = resolve_user_name(data, conn)
    # дневной лимит: экзамен целиком должен помещаться в остаток бесплатных задач
    if not check_daily_limit(conn, user, [it.get("task_id") for it in items], auth_user):
        resp = limit_blocked_response(conn, user, auth_user)
        conn.close()
        return resp
    now = datetime.now(timezone.utc).isoformat()
    get_or_create_user(conn, user)
    results = []
    for it in items:
        tid = it.get("task_id"); ua = it.get("answer","")
        r = conn.execute("SELECT * FROM tasks WHERE id=?", (tid,)).fetchone()
        if not r: continue
        task = dict(r)
        correct = check_answer(task, ua)
        conn.execute("""INSERT INTO attempts(user_name,task_id,section_id,exam_number,mode,user_answer,is_correct,used_hint,created_at)
                        VALUES(?,?,?,?,?,?,?,?,?)""",
                     (user, tid, task.get("section_id"), task.get("exam_number"), "exam", str(ua)[:200], 1 if correct else 0, 0, now))
        corr = task_correct_raw(task)
        results.append({"task_id": tid, "correct": correct, "correct_answer": corr, "correct_options": corr,
                        "task_type": task_type_of(task),
                        "solution": task.get("solution",""), "hint": task.get("hint",""), "unit": task.get("unit","")})
    if auth_user: sync_free_counter(conn, user)
    conn.commit(); conn.close()
    return jsonify(results=results)

# ---------------------------------------------------------------- frontend
@app.route("/")
def index():
    return send_from_directory(STATIC, "index.html")

@app.route("/<path:path>")
def spa_fallback(path):
    # API 404s stay JSON; everything else serves SPA
    if path.startswith("api/"):
        abort(404)
    candidate = os.path.join(STATIC, path)
    if os.path.isfile(candidate):
        return send_from_directory(STATIC, path)
    return send_from_directory(STATIC, "index.html")

if __name__ == "__main__":
    init_db()
    PORT = int(os.environ.get("PORT", 5000))
    print(f"Тренажёр ЕГЭ по физике: http://0.0.0.0:{PORT}  (DB: {DB_PATH})")
    app.run(host="0.0.0.0", port=PORT, debug=False)
else:
    # Инициализация БД при первом старте (в т.ч. под gunicorn на Render):
    # если physics.db нет — создаём таблицы, применяем миграции и наполняем банк задач.
    init_db()
