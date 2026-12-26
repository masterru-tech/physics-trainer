# -*- coding: utf-8 -*-
"""Генератор партий расширенного банка задач (docs/data/tasks_batch_XX.json).

Каждая партия — по умолчанию 5 задач на каждый номер ЕГЭ 1–30 (итого 150),
с типами по распределению TYPE_COUNTS из generate_bank.py (выборные номера —
choice, расчётные и 23–30 — numeric). Переиспользует шаблоны и рендеры
scripts/generate_variants.py (широкие диапазоны EXTRA + базовые шаблоны банка).

Уникальность: семантическая сигнатура (вопрос + правильный ответ) из
generate_variants.sig против объединённого банка (docs/tasks.json), всех
пробных вариантов и предыдущих партий; внутри партии вопрос не повторяется,
для numeric также запрещён точный повтор вопроса с любой существующей задачей.

Запуск:  python3 scripts/generate_batch.py --batch 1 [--per-number 5]
Проверка: python3 scripts/check_batch.py
"""
import argparse
import importlib.util
import json
import os
import random
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(ROOT, "docs", "data")
VAR_DIR = os.path.join(DATA_DIR, "variants")
BANK_PATH = os.path.join(ROOT, "docs", "tasks.json")

_spec = importlib.util.spec_from_file_location(
    "generate_variants", os.path.join(ROOT, "scripts", "generate_variants.py"))
GV = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(GV)
GB = GV.GB

N_, S_, M_ = GV.N_, GV.S_, GV.M_

def load_existing_sigs(batch):
    sigs, qs = set(), set()
    def add(t):
        sigs.add(GV.sig(t))
        qs.add(GV.norm_q(t.get("question")))
    if os.path.exists(BANK_PATH):
        for t in json.load(open(BANK_PATH, encoding="utf-8")):
            if t.get("source") != "trial_variant":
                add(t)
    if os.path.isdir(VAR_DIR):
        for fn in sorted(os.listdir(VAR_DIR)):
            if re.match(r"variant_\d+\.json", fn):
                data = json.load(open(os.path.join(VAR_DIR, fn), encoding="utf-8"))
                for t in data.get("tasks", []):
                    add(t)
    for fn in sorted(os.listdir(DATA_DIR)):
        m = re.match(r"tasks_batch_(\d+)\.json", fn)
        if m and int(m.group(1)) != batch:
            data = json.load(open(os.path.join(DATA_DIR, fn), encoding="utf-8"))
            for t in data.get("tasks", []):
                add(t)
    return sigs, qs

def batch_type(number, batch, slot):
    expanded = []
    for t, c in GB.TYPE_COUNTS[number].items():
        expanded.extend([t] * c)
    return expanded[(batch * 31 + slot * 3 + number) % len(expanded)]

def generate_batch(batch, per_number):
    rng = random.Random(920000 + batch * 10000)
    used_sigs, used_qs = load_existing_sigs(batch)
    tasks = []
    local_qs = set()
    base_id = 11000 + (batch - 1) * 1000
    for number in range(1, 31):
        section_id = GV.EXAM_SECTION[number]
        for slot in range(per_number):
            diff = GB.difficulty_plan(number, (number + slot * 3 + batch) % 10)
            ttype = batch_type(number, batch, slot)
            made = None
            for _attempt in range(1500):
                if ttype == M_:
                    cand = GV.render_multi2(rng, section_id, diff)
                    if cand is None:
                        continue
                elif ttype == S_ and (number in GV.STMT_NUMBERS or rng.random() < 0.45):
                    cand = GV.render_single_stmt2(rng, section_id, diff)
                    if cand is None:
                        sp = rng.choice(GV.all_num_templates(number))(rng)
                        cand = GB.render_single_from_spec(sp, rng, diff)
                elif ttype == S_:
                    sp = rng.choice(GV.all_num_templates(number))(rng)
                    cand = GB.render_single_from_spec(sp, rng, diff)
                else:
                    sp = rng.choice(GV.all_num_templates(number))(rng)
                    cand = GB.render_numeric(sp, diff)
                if GV.sig(cand) in used_sigs:
                    continue
                if GV.norm_q(cand["question"]) in local_qs:
                    continue
                if cand["task_type"] == N_ and GV.norm_q(cand["question"]) in used_qs:
                    continue
                made = cand
                break
            assert made is not None, f"партия {batch} номер {number} слот {slot}: не удалось сгенерировать уникальную задачу"
            used_sigs.add(GV.sig(made))
            used_qs.add(GV.norm_q(made["question"]))
            local_qs.add(GV.norm_q(made["question"]))
            tid = base_id + len(tasks) + 1
            tasks.append({
                "id": tid,
                "section_id": section_id,
                "section_name": GV.SECTIONS[section_id][0],
                "exam_number": number,
                "topic": made["topic"],
                "task_type": made["task_type"],
                "type": made["task_type"],
                "question": made["question"],
                "options": made["options"],
                "correct_options": made["correct_options"],
                "answer": made["answer"],
                "unit": made["unit"],
                "tolerance": made["tolerance"],
                "solution": made["solution"],
                "hint": made["hint"],
                "difficulty": made["difficulty"],
                "source": "ege_bank_batch",
            })
    tasks.sort(key=lambda t: (t["exam_number"], t["id"]))
    return tasks

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--batch", type=int, required=True)
    ap.add_argument("--per-number", type=int, default=5)
    args = ap.parse_args()
    assert 1 <= args.batch <= 20 and 1 <= args.per_number <= 10
    tasks = generate_batch(args.batch, args.per_number)
    payload = {"batch": args.batch, "generated": "2026-12-26", "count": len(tasks), "tasks": tasks}
    fname = f"tasks_batch_{args.batch:02d}.json"
    with open(os.path.join(DATA_DIR, fname), "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=1)
    from collections import Counter
    print(f"{fname}: {len(tasks)} задач; по номерам 1–30 равномерно: {args.per_number} на номер")
    print("типы:", dict(Counter(t["task_type"] for t in tasks)))
    print("разделы:", dict(sorted(Counter(t["section_id"] for t in tasks).items())))

if __name__ == "__main__":
    main()
