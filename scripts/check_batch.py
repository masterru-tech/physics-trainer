# -*- coding: utf-8 -*-
"""Валидация партий расширенного банка (docs/data/tasks_batch_XX.json).

Проверяет каждую партию: валидный JSON, обязательные поля и физ. диапазоны
(check_tasks.check_common со strict_new=True: numeric пересчитывается из
решения по строке «Ответ:», размерыность сверяется с UNIT_RANGES,
correct_options внутри options), распределение по номерам 1–30 и разделам,
уникальность id, а также семантическую уникальность (вопрос + правильный
ответ, сигнатура из check_variants) против объединённого банка
(docs/tasks.json), всех пробных вариантов и других партий. Внутри партии
вопрос не должен повторяться.

Запуск:  python3 scripts/check_batch.py [--per-number 5]
Код возврата 0 — всё в порядке (и суммарно уникальных задач на сайте >= 1000,
если партии в сумме с банком и вариантами уже набирают порог — просто печатает итог).
"""
import argparse
import glob
import importlib.util
import json
import os
import re
import sys
from collections import Counter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(ROOT, "docs", "data")
VAR_DIR = os.path.join(DATA_DIR, "variants")

def _load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod

CT = _load("check_tasks", os.path.join(ROOT, "scripts", "check_tasks.py"))
CV = _load("check_variants", os.path.join(ROOT, "scripts", "check_variants.py"))

errors = []
def err(msg):
    errors.append(msg)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--per-number", type=int, default=5, help="сколько задач на каждый номер ЕГЭ должно быть в каждой партии")
    args = ap.parse_args()

    batch_files = sorted(glob.glob(os.path.join(DATA_DIR, "tasks_batch_*.json")))
    if not batch_files:
        print("CHECK BATCH ERROR: нет файлов docs/data/tasks_batch_*.json")
        return 1

    # существующие сигнатуры: банк + варианты
    base_sigs = {}
    bank_tasks = []
    bank_path = os.path.join(ROOT, "docs", "tasks.json")
    if os.path.exists(bank_path):
        bank_tasks = json.load(open(bank_path, encoding="utf-8"))
        for t in bank_tasks:
            if t.get("source") != "trial_variant":
                base_sigs[CV.sig(t)] = f"банк id={t.get('id')}"
    variant_tasks = []
    if os.path.isdir(VAR_DIR):
        for fn in sorted(os.listdir(VAR_DIR)):
            if re.match(r"variant_\d+\.json", fn):
                data = json.load(open(os.path.join(VAR_DIR, fn), encoding="utf-8"))
                for t in data.get("tasks", []):
                    variant_tasks.append(t)
                    base_sigs[CV.sig(t)] = f"{fn} id={t.get('id')}"
    base_ids = {t.get("id") for t in bank_tasks} | {t.get("id") for t in variant_tasks}

    all_sigs = {}
    all_ids = set(base_ids)
    total_batch = 0
    for path in batch_files:
        fname = os.path.basename(path)
        try:
            data = json.load(open(path, encoding="utf-8"))
        except Exception as e:
            err(f"{fname}: невалидный JSON: {e}")
            continue
        tasks = data.get("tasks") if isinstance(data, dict) else data
        if not isinstance(tasks, list):
            err(f"{fname}: поле tasks должно быть массивом")
            continue
        total_batch += len(tasks)
        per_number = Counter(t.get("exam_number") for t in tasks)
        for n in range(1, 31):
            if per_number.get(n, 0) != args.per_number:
                err(f"{fname}: номер {n}: ожидалось {args.per_number} задач, найдено {per_number.get(n, 0)}")
        seen_q = {}
        for t in tasks:
            CT.check_common(t, fname, strict_new=True)
            if CT.EXAM_SECTION.get(t.get("exam_number")) != t.get("section_id"):
                err(f"{fname} id={t.get('id')}: section_id не соответствует номеру {t.get('exam_number')}")
            q = CV.norm_q(t.get("question"))
            if q in seen_q:
                err(f"{fname} id={t.get('id')}: вопрос повторяется внутри партии (id={seen_q[q]})")
            seen_q[q] = t.get("id")
            s = CV.sig(t)
            if s in base_sigs:
                err(f"{fname} id={t.get('id')}: семантический дубль с существующим банком/вариантом ({base_sigs[s]})")
            if s in all_sigs:
                err(f"{fname} id={t.get('id')}: семантический дубль с {all_sigs[s]}")
            all_sigs[s] = f"{fname} id={t.get('id')}"
            if t.get("id") in all_ids:
                err(f"{fname}: дубль id {t.get('id')} с существующим банком/вариантом/другой партией")
            all_ids.add(t.get("id"))

    # ошибки из check_common лежат в CT.errors
    for e in getattr(CT, "errors", []):
        if e not in errors:
            errors.append(e)

    site_total = len([t for t in bank_tasks if t.get("source") != "trial_variant"]) + len(variant_tasks) + total_batch
    print(f"партий: {len(batch_files)}, задач в партиях: {total_batch}")
    print(f"банк (tasks.json): {len(bank_tasks)}, пробные варианты: {len(variant_tasks)}")
    print(f"ИТОГО уникальных задач на сайте: {site_total}")
    if errors:
        print(f"\nОШИБОК: {len(errors)}")
        for e in errors[:60]:
            print("ERROR:", e)
        if len(errors) > 60:
            print(f"... и ещё {len(errors) - 60}")
        return 1
    print("CHECK BATCH OK: все партии прошли проверку")
    return 0

if __name__ == "__main__":
    sys.exit(main())
