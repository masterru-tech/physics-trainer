# -*- coding: utf-8 -*-
"""Загрузчик JSON-банка для сидинга БД (full-stack версия).

Источник данных — статическая часть репозитория:
  docs/tasks.json                    — общий банк ЕГЭ-26 (744 задачи)
  docs/data/variants/index.json      — метаданные 15 пробных вариантов
  docs/data/variants/variant_NN.json — задачи вариантов (15 × 26)

Эти же файлы раньше отдавались на GitHub Pages; теперь при первом запуске
сервера они импортируются в БД (см. server/app.py: seed_if_empty).
"""
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOCS_DIR = os.path.join(ROOT, "docs")
BANK_PATH = os.path.join(DOCS_DIR, "tasks.json")
VAR_DIR = os.path.join(DOCS_DIR, "data", "variants")


def _load_json(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def load_bank_tasks():
    """Общий банк: список словарей задач из docs/tasks.json."""
    data = _load_json(BANK_PATH)
    tasks = data["tasks"] if isinstance(data, dict) else data
    return [dict(t) for t in tasks]


def load_variant_index():
    """Метаданные вариантов: список {id, file, title, difficulty, topics, sections}."""
    data = _load_json(os.path.join(VAR_DIR, "index.json"))
    entries = data["variants"] if isinstance(data, dict) else data
    return [dict(e) for e in entries]


def load_variant_tasks(num):
    """Задачи одного варианта (по номеру) в порядке exam_number."""
    path = os.path.join(VAR_DIR, "variant_%02d.json" % int(num))
    data = _load_json(path)
    tasks = data["tasks"] if isinstance(data, dict) else data
    out = [dict(t) for t in tasks]
    out.sort(key=lambda t: t.get("exam_number") or 0)
    return out


def load_custom_tasks():
    """Пользовательские задачи статической версии (docs/data/custom_tasks.json).

    На статическом сайте они подмешиваются к банку; при пустом/отсутствующем
    файле возвращается пустой список.
    """
    path = os.path.join(DOCS_DIR, "data", "custom_tasks.json")
    if not os.path.exists(path):
        return []
    try:
        data = _load_json(path)
    except Exception:
        return []
    tasks = data["tasks"] if isinstance(data, dict) else data
    if not isinstance(tasks, list):
        return []
    return [dict(t) for t in tasks if isinstance(t, dict)]


def generate_all(seed=42):
    """Совместимость со старым API: общий банк одной картинкой."""
    return load_bank_tasks()


if __name__ == "__main__":
    bank = load_bank_tasks()
    idx = load_variant_index()
    total_var = sum(len(load_variant_tasks(e["id"])) for e in idx)
    print("банк: %d задач; вариантов: %d (задач в вариантах: %d)" % (len(bank), len(idx), total_var))
