# -*- coding: utf-8 -*-
"""Экспорт банка задач в статическую версию для GitHub Pages.

Источник правды — docs/tasks.json (744 задачи структуры ЕГЭ-26; генерация:
scripts/generate_bank.py, реестр структуры: scripts/pools26.py).
SQLite-база (server/physics.db) банком больше не является и в экспорте
не участвует.

Генерирует:
  docs/data.js — window.PHYSICS_SECTIONS + window.PHYSICS_TASKS
                 (загружается обычным <script> в docs/index.html)

Запуск:  python3 scripts/export_tasks.py
"""
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOCS_DIR = os.path.join(ROOT, "docs")
SRC_PATH = os.path.join(DOCS_DIR, "tasks.json")
OUT_PATH = os.path.join(DOCS_DIR, "data.js")

SECTIONS = [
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


def main():
    data = json.load(open(SRC_PATH, encoding="utf-8"))
    tasks = data["tasks"] if isinstance(data, dict) else data
    sec_names = {s["id"]: s["name"] for s in SECTIONS}
    out = []
    for t in tasks:
        d = dict(t)
        if not d.get("type"):
            d["type"] = d.get("task_type")
        if not d.get("section_name"):
            d["section_name"] = sec_names.get(d.get("section_id"), "")
        out.append(d)
    out.sort(key=lambda t: (t.get("section_id") or 0, t.get("exam_number") or 0, t.get("id") or 0))
    with open(OUT_PATH, "w", encoding="utf-8") as f:
        f.write("/* Автогенерация: scripts/export_tasks.py — не редактировать вручную. */\n")
        f.write("window.PHYSICS_SECTIONS = " + json.dumps(SECTIONS, ensure_ascii=False) + ";\n")
        f.write("window.PHYSICS_TASKS = " + json.dumps(out, ensure_ascii=False) + ";\n")
    print(f"data.js: разделов={len(SECTIONS)}, задач={len(out)} (источник: docs/tasks.json)")


if __name__ == "__main__":
    main()
