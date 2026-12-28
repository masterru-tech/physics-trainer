# -*- coding: utf-8 -*-
"""Банк задач для серверного сидинга: docs/tasks.json (структура ЕГЭ-26, 744 задачи).

Источником правды является JSON-банк (scripts/generate_bank.py → docs/tasks.json,
реестр структуры — scripts/pools26.py); тот же банк отдаётся на GitHub Pages
через docs/data.js (scripts/export_tasks.py). Прежний собственный генератор
старой структуры (номера 1–30, 180 задач) удалён.

Интерфейс сохранён: generate_all(seed=...) возвращает список задач с полями,
которые ожидает server/app.py:seed_tasks (section_index 1..5, exam_number,
topic, task_type/type, question, options, answer, correct_options, unit,
tolerance, solution, hint, difficulty, criteria).
"""
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BANK_PATH = os.path.join(ROOT, "docs", "tasks.json")


def load_bank(path=BANK_PATH):
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    tasks = data["tasks"] if isinstance(data, dict) else data
    out = []
    for t in tasks:
        d = dict(t)
        d["section_index"] = d.get("section_id")  # 1..5, как ждёт seed_tasks
        out.append(d)
    return out


def generate_all(seed=42):
    """Совместимость с прежним API: задачи детерминированы файлом банка."""
    return load_bank()
