# -*- coding: utf-8 -*-
"""API-тесты full-stack бэкенда (Flask test_client, временная SQLite-БД).

Запуск из корня репозитория:  python3 server/tests/test_api.py
Проверяет: сидинг (744 задачи + 15 вариантов), auth и роли, лимит 10/день,
XP (+10/+20/+5 за серию), bulk-check, серверную проверку варианта
(максимум 45 баллов), лидерборд без роли, админские операции, страницы и 404.
"""
import os
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "server"))
_tmpdir = tempfile.mkdtemp(prefix="pt_test_")
os.environ["DATABASE_URL"] = "sqlite:///" + os.path.join(_tmpdir, "test.db")
os.environ.setdefault("SECRET_KEY", "test-secret")
os.environ["FREE_DAILY_LIMIT"] = "10"

import app as A  # noqa: E402

c = A.app.test_client()
S = A.SessionLocal


def chk(cond, msg):
    print(("OK   " if cond else "FAIL ") + msg)
    if not cond:
        raise SystemExit("FAILED: " + msg)


r = c.get("/api/health"); j = r.get_json()
chk(r.status_code == 200 and j["tasks"] == 744 and j["variants"] == 15,
    "health: 744 задачи, 15 вариантов")

secs = c.get("/api/sections").get_json()
chk(len(secs) == 5 and sum(s["task_count"] for s in secs) == 744, "sections=5, задач=744")

ts = c.get("/api/tasks?limit=3").get_json()
chk(len(ts) == 3 and all("answer" not in t and "solution" not in t
                         and "correct_options" not in t for t in ts),
    "GET /api/tasks без ответов и решений")
chk(ts[0]["section_name"] == "Механика", "section_name у задачи")

# --- auth ---
r = c.post("/api/auth/register", json={"name": "Boss", "password": "secret1"})
chk(r.status_code == 200 and r.get_json()["user"]["role"] == "admin", "первый пользователь = admin")
chk("pt_token" in (r.headers.get("Set-Cookie") or ""), "HttpOnly-cookie выставлена")
r = c.post("/api/auth/register", json={"name": "Boss", "password": "secret1"})
chk(r.status_code == 409 and r.get_json().get("name_taken"), "дубль имени -> 409 name_taken")
r = c.post("/api/auth/login", json={"name": "Boss", "password": "WRONG"})
chk(r.status_code == 401, "неверный пароль -> 401")

r = c.post("/api/auth/register", json={"name": "Stud", "password": "secret1"})
chk(r.get_json()["user"]["role"] == "student", "второй пользователь = student")
stud_token = r.get_json()["token"]
H = {"Authorization": "Bearer " + stud_token}

# --- check / XP ---
r = c.post("/api/check", json={"task_id": 1001, "answer": "3", "user": "Stud", "mode": "training"}, headers=H)
j = r.get_json()
chk(r.status_code == 200 and j["correct"] and j["xp_gain"] == 10 and "solution" in j,
    "check: верный ответ +10 XP, решение в тренировке")
r = c.post("/api/check", json={"task_id": 1002, "answer": "999", "user": "Stud"}, headers=H)
j = r.get_json()
chk(not j["correct"] and j["xp_gain"] == 0, "check: неверный ответ 0 XP")

gains = []
for tid in (1003, 1004):
    t = S.get(A.Task, tid)
    rr = c.post("/api/check", json={"task_id": tid, "answer": t.correct_options, "user": "Stud"}, headers=H)
    gains.append(rr.get_json()["xp_gain"])
chk(gains == [10, 10], "серия из 3 подряд: бонуса ещё нет на 1-2, %s" % gains)

# --- дневной лимит ---
ids = [t["id"] for t in c.get("/api/tasks?section_id=1&limit=20").get_json()
       if t["id"] not in (1001, 1002, 1003, 1004)]
blocked, rr = False, None
for tid in ids[:8]:
    rr = c.post("/api/check", json={"task_id": tid, "answer": "x", "user": "Stud"}, headers=H)
    if rr.status_code == 402:
        blocked = True
        break
chk(blocked, "после 10 свежих задач — 402 daily_limit")
j = rr.get_json()
chk(j.get("error") == "daily_limit" and j.get("limit") == 10 and j.get("pricing_url") == "/pricing",
    "форма ответа 402")
daily_rows = S.query(A.DailyAttempt).filter_by(user_key="stud").count()
chk(daily_rows >= 10, "daily_attempts: дневной учёт пишется (%d записей)" % daily_rows)

r = c.post("/api/premium/demo-activate", json={}, headers=H)
chk(r.status_code == 200 and r.get_json()["user"]["is_premium"], "демо-Premium активируется")
rr = c.post("/api/check", json={"task_id": ids[10], "answer": "x", "user": "Stud"}, headers=H)
chk(rr.status_code == 200, "Premium — без дневного лимита")

# --- bulk-check (экзамен) ---
t = S.get(A.Task, 1500)
chk(t is not None, "задача 1500 существует")
rr = c.post("/api/bulk-check", json={"user": "Stud", "items": [
    {"task_id": 1500, "answer": t.correct_options}, {"task_id": 1501, "answer": "zzz"}]}, headers=H)
res = rr.get_json()["results"]
chk(res[0]["correct"] and res[0]["xp_gain"] >= 20, "bulk-check: экзамен +20 XP")

# --- stats / leaderboard / limits ---
st = c.get("/api/stats?user=Stud", headers=H).get_json()
chk(st["xp"] > 0 and len(st["per_section"]) == 5 and st["total_attempts"] > 0, "stats: xp/per_section/history")
chk(st["history"] and "is_correct" in st["history"][0], "stats history: записи попыток")
lb = c.get("/api/leaderboard").get_json()
chk(any(e["name"] == "Stud" for e in lb["entries"]) and all("role" not in e for e in lb["entries"]),
    "leaderboard: записи есть, колонки role нет")
lim = c.get("/api/limits?user=Stud", headers=H).get_json()
chk(lim["limits"]["unlimited"] is True, "limits: Premium без лимита")

# --- варианты ---
vl = c.get("/api/variants").get_json()
chk(len(vl) == 15 and vl[0]["task_count"] == 26, "варианты: 15 x 26")
v1 = c.get("/api/variants/1").get_json()
chk(len(v1["tasks"]) == 26 and all("correct_options" not in t for t in v1["tasks"]),
    "вариант 1: задачи без ответов")
vtasks = S.query(A.VariantTask).filter_by(variant_id=1).order_by(A.VariantTask.exam_number).all()
answers = [{"task_id": t.id, "answer": (t.correct_options if i % 2 == 0 else "zzz")}
           for i, t in enumerate(vtasks)]
rr = c.post("/api/variants/1/check", json={"user": "Stud", "answers": answers}, headers=H)
j = rr.get_json()
chk(rr.status_code == 200 and len(j["results"]) == 26 and j["max"] == 45,
    "вариант: максимум 45 баллов, primary=%s" % j.get("primary"))
chk(j["correctCount"] == 13, "вариант: верных ровно половина поданных")
chk(j["results"][0]["solution"] and j["xpGain"] > 0, "вариант: результаты с решениями и XP")

# --- админские операции ---
r = c.post("/api/tasks", json={"question": "2+2?", "task_type": "numeric", "section_id": 1,
                                "exam_number": 1, "correct_options": "4"}, headers=H)
chk(r.status_code == 403, "student не может добавлять задачи (403)")
r = c.post("/api/auth/login", json={"name": "Boss", "password": "secret1"})
boss = {"Authorization": "Bearer " + r.get_json()["token"]}
r = c.post("/api/tasks", json={"question": "2+2?", "task_type": "numeric", "section_id": 1,
                                "exam_number": 1, "correct_options": "4"}, headers=boss)
chk(r.status_code == 200 and r.get_json()["ok"], "admin добавляет задачу")
new_id = r.get_json()["id"]
r = c.delete("/api/tasks/%d" % new_id, headers=boss)
chk(r.status_code == 200, "admin удаляет задачу")
r = c.post("/api/admin/tasks", json={"question": "5+5?", "task_type": "numeric", "section_id": 1,
                                     "exam_number": 1, "correct_options": "10"}, headers=H)
chk(r.status_code == 403, "student не может через /api/admin/tasks (403)")
r = c.post("/api/admin/tasks", json={"question": "5+5?", "task_type": "numeric", "section_id": 1,
                                     "exam_number": 1, "correct_options": "10"}, headers=boss)
chk(r.status_code == 200 and r.get_json()["ok"], "admin добавляет через POST /api/admin/tasks")
alias_id = r.get_json()["id"]
lst = c.get("/api/admin/tasks", headers=boss).get_json()
chk(any(t["id"] == alias_id for t in lst), "GET /api/admin/tasks — список пользовательских задач")
r = c.delete("/api/admin/tasks/%d" % alias_id, headers=boss)
chk(r.status_code == 200, "admin удаляет через DELETE /api/admin/tasks/<id>")
r = c.get("/api/tasks/export-package", headers=boss)
chk(r.status_code == 200, "export-package для admin")
r = c.post("/api/tasks/import", json={"tasks": [
    {"question": "3+3?", "task_type": "numeric", "section_id": 1, "exam_number": 2, "correct_options": "6"},
    {"bad": 1}], "hidden_ids": []}, headers=boss)
j = r.get_json()
chk(j["imported"] == 1 and j["skipped"] == 1, "import задач: 1 добавлена, 1 пропущена")

us = c.get("/api/admin/users", headers=boss).get_json()
chk(len(us) == 2 and all("password_hash" not in u for u in us), "admin/users без хэшей паролей")
stud_id = [u for u in us if u["name"] == "Stud"][0]["id"]
r = c.post("/api/admin/users/%d" % stud_id, json={"is_premium": False}, headers=boss)
chk(r.status_code == 200 and not r.get_json()["user"]["is_premium"], "admin тогглит Premium")

# --- logout / me ---
r = c.post("/api/auth/logout", json={})
chk(r.status_code == 200, "logout")
r = c.get("/api/auth/me")
chk(r.status_code == 401, "/api/auth/me после logout — 401")

# --- статика, страницы, 404 ---
r = c.get("/"); chk(r.status_code == 200 and b"<html" in r.data.lower(), "GET / — приложение")
r = c.get("/pricing"); chk(r.status_code == 200, "GET /pricing — SPA")
r = c.get("/app.js"); chk(r.status_code == 200, "GET /app.js — статика")
for page, marker in (("/about", "О проекте"), ("/privacy", "Политика конфиденциальности"),
                     ("/terms", "Пользовательское соглашение"), ("/contacts", "Контакты")):
    r = c.get(page)
    chk(r.status_code == 200 and marker.encode("utf-8") in r.data, "страница %s" % page)
r = c.get("/nope.png")
chk(r.status_code == 404 and "404".encode() in r.data, "неизвестный файл — страница 404")
r = c.get("/api/nope")
chk(r.status_code == 404 and r.get_json(), "неизвестный API — JSON 404")

# --- гость ---
r = c.post("/api/tasks", json={"question": "x", "task_type": "numeric", "section_id": 1,
                                "exam_number": 1, "correct_options": "1"})
chk(r.status_code == 403, "гость не может добавлять задачи")
t = S.get(A.Task, 1001)
r = c.post("/api/check", json={"task_id": 1001, "answer": t.correct_options,
                                "user": "guestname", "mode": "training"})
chk(r.status_code == 200 and r.get_json()["correct"], "гость может решать (под своим именем)")

# --- reset-stats чистит attempts и daily_attempts ---
r = c.post("/api/reset-stats", json={"user": "Stud"}, headers=H)
chk(r.status_code == 200, "reset-stats для своего аккаунта")
chk(S.query(A.Attempt).filter_by(user_key="stud").count() == 0
    and S.query(A.DailyAttempt).filter_by(user_key="stud").count() == 0,
    "после reset-stats обе таблицы пусты")

# --- wsgi.py (точка входа PythonAnywhere) импортируется ---
sys.path.insert(0, ROOT)
import wsgi  # noqa: E402
chk(wsgi.application is not None, "wsgi.py: application готов")

print("ALL API TESTS OK")
