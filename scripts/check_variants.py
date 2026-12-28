# -*- coding: utf-8 -*-
"""Валидация 15 полных пробных вариантов ЕГЭ (docs/data/variants/).

Проверяет каждый существующий вариант: валидный JSON, ровно 26 заданий
(exam_number 1..26 по одному), обязательные поля без пустот, корректность
correct_options внутри options (single — ровно 1, multi — ровно 2),
numeric-ответы: парсятся, лежат в физических диапазонах по единицам и
совпадают с числом после «Ответ:» в решении (пересчёт из решения),
критерии для заданий 21–26, уникальность id и сигнатур (вопрос+варианты)
между вариантами и с существующим банком docs/tasks.json.
Индекс index.json должен соответствовать файлам на диске.

Запуск:  python3 scripts/check_variants.py [--partial]
Без --partial требует ровно 15 вариантов.
"""
import argparse
import importlib.util
import json
import os
import re
import sys
from collections import Counter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VAR_DIR = os.path.join(ROOT, "docs", "data", "variants")

_spec = importlib.util.spec_from_file_location(
    "check_tasks", os.path.join(ROOT, "scripts", "check_tasks.py"))
CT = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(CT)

errors = []
def err(msg):
    errors.append(msg)

def norm_q(q):
    return re.sub(r"\s+", " ", str(q or "").strip().lower())

def _first_number(text):
    m = re.search(r"[-+]?\d+(?:[.,]\d+)?(?:[eE][+-]?\d+)?", str(text or ""))
    if not m:
        return None
    try:
        return float(f"{float(m.group(0).replace(',', '.')):.10g}")
    except ValueError:
        return None

def _correct_indexes(t):
    raw = str(t.get("correct_options") if t.get("correct_options") not in (None, "") else (t.get("answer") or "")).strip().upper()
    compact = re.sub(r"[\s,;]+", "", raw)
    if compact and re.fullmatch(r"[A-E]+", compact) and not re.search(r"\d", raw):
        mp = {"A": 1, "B": 2, "C": 3, "D": 4, "E": 5}
        return [mp[ch] for ch in compact]
    out = []
    for part in re.split(r"[,\s;]+", raw):
        if part.isdigit():
            out.append(int(part))
    return out

def _answer_key(t):
    tt = t.get("task_type")
    opts = t.get("options") or []
    if tt == "numeric":
        val = _first_number(t.get("correct_options"))
        return ("num", val) if val is not None else ("raw", str(t.get("correct_options")))
    idxs = _correct_indexes(t)
    texts = []
    for i in idxs:
        if 1 <= i <= len(opts):
            texts.append(re.sub(r"\s+", " ", str(opts[i - 1]).strip().lower()))
    if tt == "single_choice":
        if len(texts) == 1:
            val = _first_number(texts[0])
            return ("num", val) if val is not None else ("text", texts[0])
        return ("idx", tuple(idxs))
    if tt == "multi_choice":
        return ("texts", tuple(sorted(texts))) if texts else ("idx", tuple(idxs))
    return ("raw", str(t.get("correct_options")))

def sig(t):
    """Семантическая сигнатура: вопрос + правильный ответ (значение/тексты),
    без учёта порядка и набора дистракторов."""
    return (norm_q(t.get("question")), _answer_key(t))

def check_task(t, where):
    tid = t.get("id", "?")
    label = f"{where} id={tid} №{t.get('exam_number')}"
    for f in ("question", "topic", "hint", "solution", "answer", "correct_options"):
        v = t.get(f)
        if v is None or (isinstance(v, str) and not v.strip()):
            err(f"{label}: пустое/отсутствующее поле {f}")
    for f, minlen in (("hint", 8), ("solution", 25), ("question", 15)):
        v = t.get(f) or ""
        if isinstance(v, str) and len(v.strip()) < minlen:
            err(f"{label}: поле {f} слишком короткое")
    if "unit" not in t or "tolerance" not in t:
        err(f"{label}: отсутствуют unit/tolerance")
    if t.get("difficulty") not in (1, 2, 3):
        err(f"{label}: difficulty должен быть 1/2/3")
    en = t.get("exam_number")
    if en in CT.EXAM_SECTION and CT.EXAM_SECTION[en] is not None and t.get("section_id") != CT.EXAM_SECTION[en]:
        err(f"{label}: section_id {t.get('section_id')} не соответствует номеру (ожидается {CT.EXAM_SECTION[en]})")
    if isinstance(en, int) and en >= 21 and not str(t.get("criteria") or "").strip():
        err(f"{label}: для задания {en} обязательны критерии оценивания (criteria)")
    tt = t.get("task_type")
    if tt == "numeric":
        ans = CT.parse_number(t.get("correct_options"))
        if ans is None:
            err(f"{label}: numeric-ответ не парсится")
            return
        if ans == 0:
            err(f"{label}: numeric-ответ равен нулю")
        unit = t.get("unit", "")
        if unit not in CT.UNIT_RANGES:
            err(f"{label}: нет диапазона для единицы {unit!r}")
        else:
            lo, hi = CT.UNIT_RANGES[unit]
            if not (lo <= ans <= hi):
                err(f"{label}: ответ {ans} {unit} вне диапазона [{lo}, {hi}]")
        sol = t.get("solution") or ""
        matches = re.findall(r"Ответ:\s*(-?[\d]+(?:[.,][\d]+)?(?:[eE][+-]?\d+)?)", sol)
        if not matches:
            err(f"{label}: в решении нет «Ответ: <число>»")
        else:
            sol_ans = CT.parse_number(matches[-1])
            tol = float(t.get("tolerance") or 0.02)
            if sol_ans is None or abs(sol_ans - ans) > max(abs(ans) * tol * 1.5, 1e-9):
                err(f"{label}: ответ в решении ({matches[-1]}) != сохранённому ({ans})")
    elif tt in ("single_choice", "multi_choice"):
        opts = t.get("options")
        if not isinstance(opts, list) or not (4 <= len(opts) <= 5):
            err(f"{label}: должно быть 4–5 вариантов")
            return
        texts = [str(o).strip() for o in opts]
        if any(not x for x in texts) or len(set(texts)) != len(texts):
            err(f"{label}: пустые/повторяющиеся варианты")
        raw = str(t.get("correct_options") or "")
        try:
            idxs = [int(x) for x in raw.split(",") if x.strip() != ""]
        except ValueError:
            err(f"{label}: correct_options не индексы: {raw!r}")
            return
        if any(i < 1 or i > len(opts) for i in idxs):
            err(f"{label}: correct_options {idxs} вне options")
        if tt == "single_choice" and len(idxs) != 1:
            err(f"{label}: single_choice требует ровно 1 верный вариант")
        if tt == "multi_choice" and len(idxs) < 2:
            err(f"{label}: multi_choice требует не менее 2 верных вариантов, получено {len(idxs)}")
        if str(t.get("answer")) != raw:
            err(f"{label}: answer != correct_options")
    else:
        err(f"{label}: неизвестный task_type {tt!r}")

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--partial", action="store_true", help="допускается меньше 15 вариантов (по ходу генерации)")
    args = ap.parse_args()

    if not os.path.isdir(VAR_DIR):
        print("CHECK VARIANTS ERROR: нет папки docs/data/variants")
        return 1
    index_path = os.path.join(VAR_DIR, "index.json")
    index_entries = []
    if os.path.exists(index_path):
        index_entries = json.load(open(index_path, encoding="utf-8")).get("variants", [])
    else:
        err("отсутствует index.json в docs/data/variants")

    files = {}
    for fn in sorted(os.listdir(VAR_DIR)):
        m = re.match(r"variant_(\d+)\.json", fn)
        if m:
            files[int(m.group(1))] = fn
    if not args.partial and len(files) != 15:
        err(f"ожидалось ровно 15 файлов вариантов, найдено {len(files)}: {sorted(files)}")
    if args.partial and not files:
        err("нет ни одного файла варианта")

    idx_ids = sorted(e.get("id") for e in index_entries)
    if idx_ids != sorted(files):
        err(f"index.json ids {idx_ids} не совпадают с файлами вариантов {sorted(files)}")

    base_sigs, base_ids = set(), set()
    base_path = os.path.join(ROOT, "docs", "tasks.json")
    if os.path.exists(base_path):
        for t in json.load(open(base_path, encoding="utf-8")):
            if t.get("source") == "trial_variant":
                continue
            base_sigs.add(sig(t)); base_ids.add(t.get("id"))

    all_sigs, all_ids = {}, {}
    total_tasks = 0
    for vid in sorted(files):
        path = os.path.join(VAR_DIR, files[vid])
        try:
            data = json.load(open(path, encoding="utf-8"))
        except Exception as e:
            err(f"{files[vid]}: невалидный JSON: {e}")
            continue
        tasks = data.get("tasks") if isinstance(data, dict) else data
        if not isinstance(tasks, list):
            err(f"{files[vid]}: поле tasks должно быть массивом")
            continue
        nums = [t.get("exam_number") for t in tasks]
        if nums != list(range(1, 27)):
            err(f"{files[vid]}: exam_number должны быть ровно 1..26 по порядку, получено {nums}")
        entry = next((e for e in index_entries if e.get("id") == vid), None)
        if entry and entry.get("file") != files[vid]:
            err(f"index.json: вариант {vid} ссылается на {entry.get('file')}, а файл {files[vid]}")
        seen_questions = {}
        for t in tasks:
            total_tasks += 1
            check_task(t, files[vid])
            q_norm = norm_q(t.get("question"))
            if q_norm in seen_questions:
                prev_id, prev_sig, prev_tt = seen_questions[q_norm]
                if t.get("task_type") == "numeric" or prev_tt == "numeric" or sig(t) == prev_sig:
                    err(f"{files[vid]} id={t.get('id')}: содержательный дубль вопроса в этом варианте (id={prev_id})")
            seen_questions[q_norm] = (t.get("id"), sig(t), t.get("task_type"))
            s = sig(t)
            if s in all_sigs:
                err(f"семантический дубль (вопрос+правильный ответ): {files[vid]} id={t.get('id')} и вариант {all_sigs[s]}")
            all_sigs[s] = vid
            if s in base_sigs:
                err(f"{files[vid]} id={t.get('id')}: семантически дублирует существующий банк (docs/tasks.json)")
            if t.get("id") in all_ids:
                err(f"дубль id {t.get('id')}: {files[vid]} и {all_ids[t.get('id')]}")
            all_ids[t.get("id")] = files[vid]
            if t.get("id") in base_ids:
                err(f"{files[vid]} id={t.get('id')}: id пересекается с существующим банком")

    print(f"вариантов: {len(files)} (id: {sorted(files)}), задач: {total_tasks}")
    if errors:
        print(f"\nОШИБОК: {len(errors)}")
        for e in errors[:60]:
            print("ERROR:", e)
        if len(errors) > 60:
            print(f"... и ещё {len(errors)-60}")
        return 1
    print("CHECK VARIANTS OK: все варианты прошли проверку")
    return 0

if __name__ == "__main__":
    sys.exit(main())
