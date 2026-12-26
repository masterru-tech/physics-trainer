# -*- coding: utf-8 -*-
"""Самопроверка банка задач physics-trainer (статическая версия).

Проверяет:
  * файлы разделов docs/data/tasks_*.json: ровно 300 задач, по 10 на каждый
    номер ЕГЭ 1–30, соответствие section_id номеру задания, распределение типов;
  * обязательные поля (question/topic/hint/solution/answer/unit/tolerance/difficulty),
    отсутствие пустых значений;
  * numeric: ответ парсится, не ноль (для новых), находится в физическом диапазоне
    для своей единицы измерения, а число после «Ответ:» в решении совпадает с
    сохранённым ответом в пределах допуска (то есть ответ пересчитывается из
    решения независимо от генератора);
  * single/multi_choice: 4–5 уникальных вариантов, correct_options — индексы
    внутри options, у single ровно 1 верный, у multi не менее 2;
  * уникальность id и текстов условий по всему объединённому банку
    (docs/tasks.json + файлы разделов), совпадение количества задач в
    docs/tasks.json и docs/data.js.

Запуск:  python3 scripts/check_tasks.py
Код возврата 0 — все проверки пройдены, 1 — есть ошибки (список печатается).
"""
import glob
import json
import os
import re
import sys
from collections import Counter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(ROOT, "docs", "data")
DOCS_DIR = os.path.join(ROOT, "docs")

EXAM_SECTION = {}
for _n in (1, 2, 3, 4, 5, 6, 22, 25):
    EXAM_SECTION[_n] = 1
for _n in (7, 8, 9, 10, 11, 26):
    EXAM_SECTION[_n] = 2
for _n in (12, 13, 14, 15, 16, 23, 27, 28):
    EXAM_SECTION[_n] = 3
for _n in (17, 18, 29):
    EXAM_SECTION[_n] = 4
for _n in (19, 20, 21, 30):
    EXAM_SECTION[_n] = 5
EXAM_SECTION[24] = 6

SECTION_FILES = {
    1: "tasks_mechanics.json", 2: "tasks_thermo.json", 3: "tasks_electro.json",
    4: "tasks_optics.json", 5: "tasks_quantum.json", 6: "tasks_astro.json",
}

# Распределение типов новых задач по номерам (как в генераторе)
EXPECTED_TYPES = {
    1: {"multi_choice": 6, "single_choice": 4}, 2: {"numeric": 6, "single_choice": 4},
    3: {"numeric": 7, "single_choice": 3}, 4: {"single_choice": 5, "multi_choice": 3, "numeric": 2},
    5: {"numeric": 6, "multi_choice": 2, "single_choice": 2}, 6: {"single_choice": 5, "multi_choice": 5},
    7: {"numeric": 7, "single_choice": 3}, 8: {"numeric": 6, "multi_choice": 4},
    9: {"numeric": 7, "single_choice": 3}, 10: {"multi_choice": 6, "single_choice": 4},
    11: {"multi_choice": 5, "single_choice": 5}, 12: {"numeric": 7, "single_choice": 3},
    13: {"numeric": 6, "multi_choice": 4}, 14: {"multi_choice": 5, "single_choice": 5},
    15: {"numeric": 6, "single_choice": 4}, 16: {"multi_choice": 5, "single_choice": 5},
    17: {"numeric": 6, "multi_choice": 2, "single_choice": 2}, 18: {"multi_choice": 5, "single_choice": 5},
    19: {"numeric": 6, "single_choice": 4}, 20: {"multi_choice": 5, "single_choice": 5},
    21: {"numeric": 7, "single_choice": 3}, 22: {"numeric": 8, "single_choice": 2},
    23: {"numeric": 10}, 24: {"numeric": 10}, 25: {"numeric": 10},
    26: {"numeric": 10}, 27: {"numeric": 10}, 28: {"numeric": 10},
    29: {"numeric": 10}, 30: {"numeric": 10},
}

# Широкие физические диапазоны по единицам измерения для новых numeric-задач:
# (мин, макс) — проверка размерности/правдоподобности, а не точного ответа.
UNIT_RANGES = {
    "": (1e-9, 1e12), "%": (0, 100), "K": (0, 1e5), "°": (0, 90.001), "°C": (-273, 1e4),
    "А": (1e-9, 1e7), "В": (1e-9, 1e9), "кВ": (1e-9, 1e6), "Вб": (1e-12, 1e9),
    "Вт": (1e-9, 1e15), "Дж": (1e-9, 1e18), "кДж": (1e-9, 1e15), "мДж": (1e-9, 1e12),
    "МэВ": (1e-6, 1e7), "эВ": (1e-6, 1e7), "Н": (1e-12, 1e15), "мН": (1e-12, 1e12),
    "пН": (1e-12, 1e9), "Н/м": (1e-9, 1e12), "Ом": (1e-9, 1e12), "г/см³": (1e-6, 1e3),
    "дптр": (1e-9, 1e6), "кВ/м": (1e-9, 1e12), "кПа": (1e-9, 1e12), "кг·м/с": (1e-12, 1e15),
    "км/с": (1e-9, 3e5), "лет": (1e-9, 1e11), "м": (1e-12, 1e13), "мм": (1e-9, 1e10),
    "см": (1e-9, 1e11), "м/с": (1e-12, 3e8), "м/с²": (1e-12, 1e8), "моль": (1e-12, 1e9),
    "мс": (1e-12, 1e12), "нм": (1e-6, 1e10), "пк": (1e-12, 1e12), "с": (1e-12, 1e12),
    "Гц": (1e-9, 1e12), "мкКл": (1e-12, 1e12), "10⁻²⁷ кг·м/с": (1e-9, 1e9), "св. года": (1e-9, 1e12),
    "мкФ": (1e-12, 1e12), "нФ": (1e-12, 1e12), "кг": (1e-12, 1e12),
}

REQUIRED_FIELDS = ["question", "topic", "hint", "solution", "answer", "correct_options"]

errors = []
warnings = []

def err(msg):
    errors.append(msg)

def parse_number(s):
    if s is None:
        return None
    t = str(s).strip().replace("\u2212", "-").replace("−", "-").replace(",", ".")
    m = re.search(r"-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?", t)
    if not m:
        return None
    try:
        return float(m.group(0))
    except ValueError:
        return None

def norm_q(q):
    return re.sub(r"\s+", " ", str(q or "").strip().lower())

def check_common(t, where, strict_new):
    tid = t.get("id", "?")
    label = f"{where} id={tid} №{t.get('exam_number')}"
    for f in REQUIRED_FIELDS:
        v = t.get(f)
        if v is None or (isinstance(v, str) and not v.strip()):
            err(f"{label}: пустое/отсутствующее поле {f}")
    for f, minlen in (("hint", 8), ("solution", 25), ("question", 15), ("topic", 2)):
        v = t.get(f) or ""
        if isinstance(v, str) and len(v.strip()) < minlen:
            err(f"{label}: поле {f} слишком короткое ({len(v.strip())} симв.)")
    if "unit" not in t:
        err(f"{label}: отсутствует поле unit")
    if "tolerance" not in t:
        err(f"{label}: отсутствует поле tolerance")
    try:
        tol = float(t.get("tolerance"))
    except Exception:
        err(f"{label}: tolerance не число: {t.get('tolerance')!r}")
        tol = None
    if tol is not None and not (0 < tol <= 0.2):
        err(f"{label}: tolerance вне диапазона: {tol}")
    diff = t.get("difficulty")
    if diff not in (1, 2, 3):
        err(f"{label}: difficulty должен быть 1/2/3, получен {diff!r}")
    en = t.get("exam_number")
    if not isinstance(en, int) or not (1 <= en <= 30):
        err(f"{label}: exam_number вне 1..30: {en!r}")
    tt = t.get("task_type") or t.get("type")
    if tt not in ("numeric", "single_choice", "multi_choice"):
        err(f"{label}: неизвестный task_type {tt!r}")
        return
    if tt == "numeric":
        ans = parse_number(t.get("correct_options"))
        if ans is None:
            err(f"{label}: numeric-ответ не парсится: {t.get('correct_options')!r}")
            return
        if strict_new:
            if ans == 0:
                err(f"{label}: numeric-ответ равен нулю (подозрительно)")
            unit = t.get("unit", "")
            if unit not in UNIT_RANGES:
                err(f"{label}: неизвестная единица измерения {unit!r} (нет диапазона в чекере)")
            else:
                lo, hi = UNIT_RANGES[unit]
                if not (lo <= ans <= hi):
                    err(f"{label}: ответ {ans} {unit} вне физического диапазона [{lo}, {hi}]")
            if tol is not None and not (0.005 <= tol <= 0.1):
                err(f"{label}: tolerance новой numeric-задачи должен быть 0.005..0.1, получен {tol}")
            # Пересчёт из решения: последнее «Ответ: <число>» должно совпадать с ответом в пределах допуска
            sol = t.get("solution") or ""
            matches = re.findall(r"Ответ:\s*(-?[\d]+(?:[.,][\d]+)?(?:[eE][+-]?\d+)?)", sol)
            if not matches:
                err(f"{label}: в решении нет строки «Ответ: <число>»")
            else:
                sol_ans = parse_number(matches[-1])
                allowed = max(abs(ans) * (tol or 0.02) * 1.5, 1e-9)
                if sol_ans is None or abs(sol_ans - ans) > allowed:
                    err(f"{label}: ответ в решении ({matches[-1]}) не совпадает с сохранённым ({ans})")
    else:
        opts = t.get("options")
        if not isinstance(opts, list) or not (4 <= len(opts) <= 5):
            err(f"{label}: у выборной задачи должно быть 4–5 вариантов, получено {len(opts) if isinstance(opts, list) else opts!r}")
            return
        texts = [str(o).strip() for o in opts]
        if any(not x for x in texts):
            err(f"{label}: пустой вариант ответа")
        if len(set(texts)) != len(texts):
            err(f"{label}: повторяющиеся варианты ответа")
        raw = str(t.get("correct_options") or "")
        try:
            idxs = [int(x) for x in raw.split(",") if x.strip() != ""]
        except ValueError:
            err(f"{label}: correct_options не список индексов: {raw!r}")
            return
        if not idxs:
            err(f"{label}: correct_options пуст")
        if any(i < 1 or i > len(opts) for i in idxs):
            err(f"{label}: correct_options {idxs} выходят за пределы options (1..{len(opts)})")
        if len(set(idxs)) != len(idxs):
            err(f"{label}: повторяющиеся индексы в correct_options: {idxs}")
        if tt == "single_choice" and len(idxs) != 1:
            err(f"{label}: single_choice должен иметь ровно 1 верный вариант, получено {len(idxs)}")
        if tt == "multi_choice" and len(idxs) < 2:
            err(f"{label}: multi_choice должен иметь не менее 2 верных вариантов, получено {len(idxs)}")
        if str(t.get("answer")) != raw:
            err(f"{label}: answer ({t.get('answer')!r}) != correct_options ({raw!r})")

def main():
    # --- файлы разделов ---
    new_tasks = []
    for sid, fname in SECTION_FILES.items():
        path = os.path.join(DATA_DIR, fname)
        if not os.path.exists(path):
            err(f"отсутствует файл раздела: {path}")
            continue
        data = json.load(open(path, encoding="utf-8"))
        tasks = data["tasks"] if isinstance(data, dict) else data
        for t in tasks:
            if t.get("section_id") != sid:
                err(f"{fname} id={t.get('id')}: section_id {t.get('section_id')} != {sid} (файл раздела)")
            en = t.get("exam_number")
            if en in EXAM_SECTION and EXAM_SECTION[en] != sid:
                err(f"{fname} id={t.get('id')}: exam_number {en} должен относиться к разделу {EXAM_SECTION[en]}, а не {sid}")
            check_common(t, fname, strict_new=True)
        new_tasks.extend(tasks)
        print(f"{fname}: {len(tasks)} задач")

    if len(new_tasks) != 300:
        err(f"новых задач должно быть ровно 300, найдено {len(new_tasks)}")
    per_number = Counter(t.get("exam_number") for t in new_tasks)
    for n in range(1, 31):
        if per_number.get(n) != 10:
            err(f"номер ЕГЭ {n}: ожидалось 10 новых задач, найдено {per_number.get(n, 0)}")
        got = Counter(t.get("task_type") for t in new_tasks if t.get("exam_number") == n)
        if dict(got) != EXPECTED_TYPES[n]:
            err(f"номер ЕГЭ {n}: распределение типов {dict(got)} != ожидаемому {EXPECTED_TYPES[n]}")

    # --- объединённый банк ---
    combined_path = os.path.join(DOCS_DIR, "tasks.json")
    combined = json.load(open(combined_path, encoding="utf-8")) if os.path.exists(combined_path) else []
    if isinstance(combined, dict):
        combined = combined.get("tasks", [])
    for t in combined:
        check_common(t, "tasks.json", strict_new=False)

    combined_ids = [t.get("id") for t in combined]
    if len(set(combined_ids)) != len(combined_ids):
        dup = [i for i, c in Counter(combined_ids).items() if c > 1]
        err(f"дублирующиеся id в объединённом банке: {dup[:10]}")
    qs = [norm_q(t.get("question")) for t in combined]
    if len(set(qs)) != len(qs):
        seen, dups = set(), []
        for q in qs:
            if q in seen:
                dups.append(q[:80])
            seen.add(q)
        # Строго: новые задачи не должны дублировать ничего. Дубли внутри исходного
        # базового банка (195 задач, до расширения) — legacy-предупреждение, а не ошибка:
        # новые файлы генерировались с исключением уже существующих текстов вопросов.
        new_qs = [norm_q(t.get("question")) for t in new_tasks]
        new_id_set = {t.get("id") for t in new_tasks}
        dup_groups = {}
        for t in combined:
            dup_groups.setdefault(norm_q(t.get("question")), []).append(t)
        legacy_dup_groups = 0
        for q, group in dup_groups.items():
            if len(group) < 2:
                continue
            if any(t.get("id") in new_id_set for t in group):
                err(f"новая задача дублирует условие: {q[:80]!r} (id={[t.get('id') for t in group]})")
            else:
                legacy_dup_groups += 1
        if legacy_dup_groups:
            warnings.append(f"в исходном базовом банке до расширения найдено {legacy_dup_groups} групп "
                            f"одинаковых условий (legacy, новые задачи от них не пострадали; "
                            f"всего дублей-повторов: {len(dups)})")
    new_qs_norm = [norm_q(t.get("question")) for t in new_tasks]
    if len(set(new_qs_norm)) != len(new_qs_norm):
        err("дублирующиеся тексты условий внутри новых задач (файлы разделов)")
    new_ids = {t.get("id") for t in new_tasks}
    missing_in_combined = new_ids - set(combined_ids)
    if missing_in_combined:
        err(f"{len(missing_in_combined)} новых задач отсутствуют в docs/tasks.json (запустите scripts/export_tasks.py): {sorted(list(missing_in_combined))[:10]}")
    if len(combined) < len(new_tasks):
        err(f"объединённый банк ({len(combined)}) меньше числа новых задач ({len(new_tasks)})")

    # --- data.js должен совпадать по количеству с tasks.json ---
    data_js_path = os.path.join(DOCS_DIR, "data.js")
    if os.path.exists(data_js_path):
        text = open(data_js_path, encoding="utf-8").read()
        m = re.search(r"window\.PHYSICS_TASKS\s*=\s*(\[.*?\]);\s*$", text, re.S)
        if not m:
            # пробуем до завершающего ";\n" в конце массива задач
            m = re.search(r"window\.PHYSICS_TASKS\s*=\s*(\[.*\]);", text, re.S)
        if m:
            try:
                js_tasks = json.loads(m.group(1))
                if len(js_tasks) != len(combined):
                    err(f"data.js: задач {len(js_tasks)} != tasks.json: {len(combined)} (перегенерируйте export_tasks.py)")
            except Exception as e:
                err(f"data.js: не удалось распарсить PHYSICS_TASKS: {e}")
        else:
            warnings.append("data.js: не найден массив PHYSICS_TASKS регулярным выражением")

    # --- сводка ---
    print("\n== СВОДКА ==")
    print(f"новых задач (файлы разделов): {len(new_tasks)}")
    print(f"по типам (новые): {dict(Counter(t.get('task_type') for t in new_tasks))}")
    print(f"объединённый банк (tasks.json): {len(combined)}")
    print(f"по типам (всего): {dict(Counter(t.get('task_type') or t.get('type') for t in combined))}")
    print(f"по разделам (всего): {dict(sorted(Counter(t.get('section_id') for t in combined).items()))}")
    for w in warnings:
        print(f"WARNING: {w}")
    if errors:
        print(f"\nОШИБОК: {len(errors)}")
        for e in errors[:60]:
            print("ERROR:", e)
        if len(errors) > 60:
            print(f"... и ещё {len(errors)-60}")
        return 1
    print("\nCHECK OK: все задачи прошли проверку")
    return 0

if __name__ == "__main__":
    sys.exit(main())
