# -*- coding: utf-8 -*-
"""Тренажёр по физике ЕГЭ — Flask + SQLite backend.
Запуск: python app.py  (порт 5000, HOST/PORT из окружения)
"""
import os, re, json, sqlite3, math, random
from datetime import datetime, timezone
from flask import Flask, jsonify, request, send_from_directory, abort

BASE = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(BASE, "physics.db")
STATIC = os.path.join(BASE, "static")

app = Flask(__name__, static_folder=STATIC, static_url_path="/static")

SECTIONS_META = [
    # name, slug, icon, color classes keys, description, topics
    ("Механика", "mechanics", "⚙️", "Кинематика, динамика, законы сохранения, колебания и волны, статика."),
    ("Молекулярная физика и термодинамика", "thermo", "🌡️", "МКТ, идеальный газ, тепловые явления, циклы и КПД."),
    ("Электродинамика", "electro", "⚡", "Электростатика, постоянный ток, магнитное поле, индукция."),
    ("Оптика", "optics", "🔦", "Геометрическая и волновая оптика, линзы, интерференция и дифракция."),
    ("Квантовая физика", "quantum", "⚛️", "Фотоэффект, строение атома, ядерная физика."),
    ("Астрофизика", "astro", "🪐", "Небесная механика, звёзды, Солнечная система, масштабы Вселенной."),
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
        question TEXT NOT NULL,
        options TEXT,
        answer TEXT NOT NULL,
        unit TEXT DEFAULT '',
        tolerance REAL DEFAULT 0.02,
        solution TEXT DEFAULT '',
        hint TEXT DEFAULT '',
        difficulty INTEGER DEFAULT 1,
        source TEXT DEFAULT 'bank',
        created_at TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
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
    count = conn.execute("SELECT COUNT(*) FROM tasks").fetchone()[0]
    if count < 150:
        seed_tasks(conn)
    conn.close()

def seed_tasks(conn):
    from seed_data import generate_all, FLAGSHIP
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
        conn.execute("""INSERT INTO tasks(section_id,exam_number,topic,type,question,options,answer,unit,tolerance,solution,hint,difficulty,source,created_at)
                        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                     (sid, t["exam_number"], t.get("topic",""), t.get("type","single"), t["question"], opts,
                      str(t["answer"]), t.get("unit",""), float(t.get("tolerance",0.02)), t.get("solution",""),
                      t.get("hint",""), int(t.get("difficulty",1)), "bank", now))
    # flagship: insert (may duplicate numbers, that's fine — extra rich tasks)
    for t in FLAGSHIP:
        sid = sec_ids.get(t["section"])
        opts = json.dumps(t.get("options"), ensure_ascii=False) if t.get("options") else None
        conn.execute("""INSERT INTO tasks(section_id,exam_number,topic,type,question,options,answer,unit,tolerance,solution,hint,difficulty,source,created_at)
                        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                     (sid, t["exam_number"], t.get("topic",""), t["type"], t["question"], opts,
                      str(t["answer"]), t.get("unit",""), float(t.get("tolerance",0.02)), t.get("solution",""),
                      t.get("hint",""), int(t.get("difficulty",3)), "flagship", now))
    conn.commit()

def row_to_task(r, include_answer=False):
    d = dict(r)
    try:
        d["options"] = json.loads(d["options"]) if d["options"] else None
    except Exception:
        d["options"] = None
    if not include_answer:
        d.pop("answer", None)
        d.pop("solution", None)
    return d

# ---------------------------------------------------------------- answer checking (server is source of truth)
def parse_number(s):
    """Извлечь первое число из ответа пользователя: '5 м/с', '2,5', '= 12' """
    if s is None: return None
    s = str(s).strip().replace("\u2212", "-").replace("−", "-")
    m = re.search(r"-?\d+(?:[.,]\d+)?(?:[eE][+-]?\d+)?", s)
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
    """task: dict with type, answer, tolerance. Returns (bool, normalized_correct_display)"""
    ttype = (task.get("type") or "single").lower()
    correct_raw = str(task.get("answer",""))
    if ttype == "numeric":
        got = parse_number(user_answer)
        exp = parse_number(correct_raw)
        if got is None or exp is None: return False
        tol = float(task.get("tolerance") or 0.02)
        if exp == 0:
            return abs(got) < 1e-9
        return abs(got - exp) <= abs(exp) * tol + 1e-12
    elif ttype == "multiple":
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

# ---------------------------------------------------------------- API
@app.route("/api/health")
def health():
    conn = db()
    n = conn.execute("SELECT COUNT(*) FROM tasks").fetchone()[0]
    conn.close()
    return jsonify(ok=True, tasks=n, time=datetime.now(timezone.utc).isoformat())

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
    limit = min(request.args.get("limit", 200, type=int), 500)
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

@app.route("/api/check", methods=["POST"])
def api_check():
    data = request.get_json(silent=True) or {}
    tid = data.get("task_id")
    user_answer = data.get("answer", "")
    user_name = (data.get("user") or "guest").strip()[:60] or "guest"
    mode = data.get("mode") or "training"
    used_hint = 1 if data.get("used_hint") else 0
    conn = db()
    r = conn.execute("SELECT * FROM tasks WHERE id=?", (tid,)).fetchone()
    if not r:
        conn.close(); return jsonify(error="task not found"), 404
    task = dict(r)
    correct = check_answer(task, user_answer)
    # save attempt (always except pure exam preview? save with mode)
    now = datetime.now(timezone.utc).isoformat()
    conn.execute("INSERT OR IGNORE INTO users(name,created_at) VALUES(?,?)", (user_name, now))
    conn.execute("""INSERT INTO attempts(user_name,task_id,section_id,exam_number,mode,user_answer,is_correct,used_hint,created_at)
                    VALUES(?,?,?,?,?,?,?,?,?)""",
                 (user_name, tid, task.get("section_id"), task.get("exam_number"), mode, str(user_answer)[:200], 1 if correct else 0, used_hint, now))
    conn.commit(); conn.close()
    # reveal solution only in training mode or when correct? Frontend decides; API returns solution for training & exam-results phase flag
    reveal = (mode == "training")
    resp = {"correct": correct, "task_id": tid, "correct_answer": task.get("answer"), "unit": task.get("unit","")}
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
    history = conn.execute("""SELECT a.*, t.question, t.topic FROM attempts a LEFT JOIN tasks t ON t.id=a.task_id
                              WHERE a.user_name=? ORDER BY a.id DESC LIMIT 50""", (user,)).fetchall()
    hist = []
    for h in history:
        d = dict(h)
        d["question"] = (d.get("question") or "")[:160]
        hist.append(d)
    conn.close()
    return jsonify(user=user, total_attempts=total, correct_attempts=corr,
                   percent=round(100*corr/total,1) if total else 0,
                   unique_solved=uniq_solved, mastered=mastered,
                   per_section=per_section, history=hist)

@app.route("/api/tasks", methods=["POST"])
def api_create_task():
    data = request.get_json(silent=True) or {}
    # simple admin token: header X-Admin-Token == env ADMIN_TOKEN if set; default open for local trainer with warning
    admin_token = os.environ.get("ADMIN_TOKEN","")
    if admin_token and request.headers.get("X-Admin-Token","") != admin_token:
        return jsonify(error="admin token required"), 403
    required = ["section_id","exam_number","type","question","answer"]
    for f in required:
        if data.get(f) in (None,""): return jsonify(error=f"missing {f}"), 400
    conn = db()
    sec = conn.execute("SELECT id FROM sections WHERE id=?", (data["section_id"],)).fetchone()
    if not sec: conn.close(); return jsonify(error="bad section_id"), 400
    opts = json.dumps(data.get("options"), ensure_ascii=False) if data.get("options") else None
    now = datetime.now(timezone.utc).isoformat()
    cur = conn.execute("""INSERT INTO tasks(section_id,exam_number,topic,type,question,options,answer,unit,tolerance,solution,hint,difficulty,source,created_at)
                        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                     (int(data["section_id"]), int(data["exam_number"]), data.get("topic","Добавлено вручную"),
                      data["type"], data["question"], opts, str(data["answer"]), data.get("unit",""),
                      float(data.get("tolerance",0.02)), data.get("solution",""), data.get("hint",""),
                      int(data.get("difficulty",1)), "admin", now))
    conn.commit(); tid = cur.lastrowid; conn.close()
    return jsonify(ok=True, id=tid), 201

@app.route("/api/tasks/<int:tid>", methods=["DELETE"])
def api_delete_task(tid):
    admin_token = os.environ.get("ADMIN_TOKEN","")
    if admin_token and request.headers.get("X-Admin-Token","") != admin_token:
        return jsonify(error="admin token required"), 403
    conn = db()
    conn.execute("DELETE FROM attempts WHERE task_id=?", (tid,))
    conn.execute("DELETE FROM tasks WHERE id=?", (tid,))
    conn.commit(); conn.close()
    return jsonify(ok=True)

@app.route("/api/reset-stats", methods=["POST"])
def api_reset():
    data = request.get_json(silent=True) or {}
    user = (data.get("user") or "guest").strip()
    conn = db(); conn.execute("DELETE FROM attempts WHERE user_name=?", (user,)); conn.commit(); conn.close()
    return jsonify(ok=True)

@app.route("/api/bulk-check", methods=["POST"])
def api_bulk_check():
    """Экзамен: массив {task_id, answer} -> результаты без промежуточного показа (сохраняет попытки с mode=exam)."""
    data = request.get_json(silent=True) or {}
    user = (data.get("user") or "guest").strip()[:60] or "guest"
    items = data.get("items") or []
    conn = db()
    now = datetime.now(timezone.utc).isoformat()
    conn.execute("INSERT OR IGNORE INTO users(name,created_at) VALUES(?,?)", (user, now))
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
        results.append({"task_id": tid, "correct": correct, "correct_answer": task.get("answer"),
                        "solution": task.get("solution",""), "hint": task.get("hint",""), "unit": task.get("unit","")})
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
    port = int(os.environ.get("PORT", "5000"))
    host = os.environ.get("HOST", "0.0.0.0")
    print(f"Тренажёр ЕГЭ по физике: http://{host}:{port}  (DB: {DB_PATH})")
    app.run(host=host, port=port, debug=False)
else:
    init_db()
