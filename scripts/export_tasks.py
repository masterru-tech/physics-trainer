# -*- coding: utf-8 -*-
"""Экспорт банка задач из SQLite (server/physics.db) в статическую версию для GitHub Pages.

Генерирует:
  docs/data.js    — window.PHYSICS_SECTIONS + window.PHYSICS_TASKS (загружается обычным <script>)
  docs/tasks.json — тот же массив задач в JSON

Запуск:  python3 scripts/export_tasks.py [path/to/physics.db]
"""
import json
import os
import sqlite3
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB_PATH = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "server", "physics.db")
if not os.path.exists(DB_PATH):
    alt = os.path.join(ROOT, "physics.db")
    DB_PATH = alt if os.path.exists(alt) else DB_PATH
OUT_DIR = os.path.join(ROOT, "docs")

ALIASES = {"single": "single_choice", "multiple": "multi_choice"}


def canonical(raw, fallback="numeric"):
    v = str(raw or "").strip().lower()
    return ALIASES.get(v, v) if v else fallback


def main():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    sections = [dict(r) for r in conn.execute(
        "SELECT id, name, slug, icon, description FROM sections ORDER BY id").fetchall()]
    sec_names = {s["id"]: s["name"] for s in sections}
    cols = {r[1] for r in conn.execute("PRAGMA table_info(tasks)").fetchall()}
    rows = conn.execute("SELECT * FROM tasks ORDER BY section_id, exam_number, id").fetchall()
    tasks = []
    for r in rows:
        d = dict(r)
        try:
            options = json.loads(d["options"]) if d.get("options") else None
        except Exception:
            options = None
        tt = canonical(d.get("task_type") or d.get("type"))
        correct = str(d.get("correct_options") or d.get("answer") or "")
        tasks.append({
            "id": d["id"],
            "section_id": d["section_id"],
            "section_name": sec_names.get(d["section_id"], ""),
            "exam_number": d["exam_number"],
            "topic": d.get("topic") or "",
            "task_type": tt,
            "type": tt,
            "question": d["question"],
            "options": options,
            "correct_options": correct,
            "answer": correct,
            "unit": d.get("unit") or "",
            "tolerance": d.get("tolerance") if d.get("tolerance") is not None else 0.02,
            "solution": d.get("solution") or "",
            "hint": d.get("hint") or "",
            "difficulty": d.get("difficulty") or 1,
            "source": d.get("source") or "bank",
        })
    conn.close()

    os.makedirs(OUT_DIR, exist_ok=True)
    with open(os.path.join(OUT_DIR, "tasks.json"), "w", encoding="utf-8") as f:
        json.dump(tasks, f, ensure_ascii=False, indent=1)
    with open(os.path.join(OUT_DIR, "data.js"), "w", encoding="utf-8") as f:
        f.write("/* Автогенерация: scripts/export_tasks.py — не редактировать вручную. */\n")
        f.write("window.PHYSICS_SECTIONS = " + json.dumps(sections, ensure_ascii=False) + ";\n")
        f.write("window.PHYSICS_TASKS = " + json.dumps(tasks, ensure_ascii=False) + ";\n")

    from collections import Counter
    print(f"Экспортировано задач: {len(tasks)}  по типам: {dict(Counter(t['task_type'] for t in tasks))}")
    print(f"Разделов: {len(sections)}  ->  {OUT_DIR}/data.js, {OUT_DIR}/tasks.json")


if __name__ == "__main__":
    main()
