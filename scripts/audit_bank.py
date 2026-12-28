# -*- coding: utf-8 -*-
"""Глубокий аудит банка задач physics-trainer (docs/): структура ЕГЭ, дубли, качество.

Загружает: docs/tasks.json (ядро, оно же data.js), docs/data/tasks_batch_*.json,
docs/data/tasks_*.json (секционные файлы ядра), docs/data/variants/variant_*.json.

Проверяет:
  * распределение по exam_number / разделам / типам / сложности;
  * пустые обязательные поля (solution/hint/unit/options/correct_options);
  * точные дубли условия; шаблонные семьи (текст с замаскированными числами);
  * почти-дубли (Jaccard токенов нормализованного текста > 0.75);
  * группы (topic + answer + masked-структура);
  * пересечения банк <-> варианты (сигнатуры вопрос+варианты);
  * «шаговость» решений для части 2 (число формульных строк в solution);
  * покрытие критериями заданий 21–30 в вариантах.

Запуск:  python3 scripts/audit_bank.py [--near-limit 40]
"""
import argparse
import json
import os
import re
import sys
from collections import Counter, defaultdict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "docs", "data")

NUM_RE = re.compile(r"[-+]?\d+(?:[.,]\d+)?(?:[eE][-+]?\d+)?")

def load_json(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)

def as_list(d):
    if isinstance(d, list): return d
    if isinstance(d, dict) and isinstance(d.get("tasks"), list): return d["tasks"]
    return []

def norm_text(s):
    return re.sub(r"\s+", " ", str(s or "")).strip().lower().replace("−", "-").replace("\u2212", "-")

def masked_q(s):
    """Текст условия с замаскированными числами — скелет шаблона."""
    return NUM_RE.sub("#", norm_text(s))

def tokens(s):
    return set(re.findall(r"[a-zа-яё0-9#]+", masked_q(s)))

def solution_steps(t):
    """Грубая оценка числа шагов решения: строк с '=' кроме «Подставляем…»/«Ответ:…»."""
    sol = str(t.get("solution") or "")
    lines = [ln.strip() for ln in re.split(r"[\n]+", sol) if ln.strip()]
    if len(lines) <= 1 and len(sol) > 160:
        lines = [p.strip() for p in re.split(r"(?<=[.!?])\s+", sol) if p.strip()]
    steps = 0
    for ln in lines:
        if ln.lower().startswith("подставляем") or ln.lower().startswith("ответ"):
            continue
        if "=" in ln:
            steps += 1
    return steps

def sig(t):
    q = norm_text(t.get("question"))
    opts = t.get("options") or []
    o = "|".join(norm_text(x) for x in opts)
    return q + "||" + o

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--near-limit", type=int, default=30)
    args = ap.parse_args()

    core = load_json(os.path.join(ROOT, "docs", "tasks.json"))
    core = as_list(core)
    batches = []
    for fn in sorted(os.listdir(DATA)):
        if fn.startswith("tasks_batch_") and fn.endswith(".json"):
            batches += as_list(load_json(os.path.join(DATA, fn)))
    section_files = []
    for sec in ("mechanics", "thermo", "electro", "optics", "quantum"):
        section_files += as_list(load_json(os.path.join(DATA, f"tasks_{sec}.json")))
    variants = []
    for i in range(1, 16):
        p = os.path.join(DATA, "variants", f"variant_{i:02d}.json")
        if os.path.exists(p):
            for t in as_list(load_json(p)):
                t["_variant"] = i
                variants.append(t)
    bank = core + batches
    all_tasks = bank + variants

    print("=" * 78)
    print("ОБЪЁМЫ")
    print("=" * 78)
    core_ids = {t.get("id") for t in core}
    sec_ids = {t.get("id") for t in section_files}
    print(f"ядро tasks.json: {len(core)} (уникальных id: {len(core_ids)})")
    print(f"секционные файлы: {len(section_files)} (все id в ядре: {sec_ids <= core_ids}, пересечение: {len(core_ids & sec_ids)})")
    print(f"партии batch_*: {len(batches)}")
    print(f"банк (ядро+партии): {len(bank)}")
    print(f"варианты: {len(variants)} (по {len(variants)//15}, файлов: {len(set(t['_variant'] for t in variants))})")
    print(f"ВСЕГО с вариантами: {len(all_tasks)}")

    print()
    print("=" * 78)
    print("РАСПРЕДЕЛЕНИЕ БАНКА ПО НОМЕРАМ 1–30")
    print("=" * 78)
    by_num = Counter(t.get("exam_number") for t in bank)
    for n in range(1, 31):
        row = [t for t in bank if t.get("exam_number") == n]
        secs = Counter(t.get("section_name") for t in row)
        types = Counter(t.get("task_type") or t.get("type") for t in row)
        diffs = Counter(t.get("difficulty") for t in row)
        print(f"№{n:>2}: всего {by_num.get(n,0):>3} | типы {dict(types)} | сложн {dict(sorted(diffs.items(), key=lambda x: str(x[0])))} | разделы {dict(secs)}")

    print()
    print("РАСПРЕДЕЛЕНИЕ БАНКА ПО РАЗДЕЛАМ:", dict(Counter(t.get("section_name") for t in bank)))
    print("ТИПЫ (банк):", dict(Counter(t.get("task_type") or t.get("type") for t in bank)))
    print("СЛОЖНОСТЬ (банк):", dict(Counter(t.get("difficulty") for t in bank)))

    print()
    print("=" * 78)
    print("ПУСТЫЕ ПОЛЯ")
    print("=" * 78)
    for label, pool in (("банк", bank), ("варианты", variants)):
        for field in ("solution", "hint", "unit", "answer"):
            miss = sum(1 for t in pool if not str(t.get(field) or "").strip())
            print(f"{label}: нет {field}: {miss}")
        miss_num_unit = sum(1 for t in pool if (t.get("task_type") or t.get("type")) == "numeric" and not str(t.get("unit") or "").strip())
        miss_opt = sum(1 for t in pool if (t.get("task_type") or t.get("type")) in ("single_choice", "multi_choice") and not t.get("options"))
        print(f"{label}: numeric без unit: {miss_num_unit}; choice без options: {miss_opt}")

    print()
    print("=" * 78)
    print("ТОЧНЫЕ ДУБЛИ УСЛОВИЯ (нормализованный текст)")
    print("=" * 78)
    by_q = defaultdict(list)
    for t in all_tasks:
        by_q[norm_text(t.get("question"))].append(t)
    exact = {q: v for q, v in by_q.items() if len(v) > 1}
    print(f"групп точных дублей: {len(exact)}, задач в них: {sum(len(v) for v in exact.values())}")
    for q, v in list(exact.items())[:10]:
        print("  ", [(t.get('id'), t.get('exam_number'), t.get('_variant', 'банк')) for t in v], q[:90])

    print()
    print("=" * 78)
    print("ШАБЛОННЫЕ СЕМЬИ (текст с замаскированными числами)")
    print("=" * 78)
    fam = defaultdict(list)
    for t in all_tasks:
        fam[masked_q(t.get("question"))].append(t)
    multi = {k: v for k, v in fam.items() if len(v) > 1}
    sizes = Counter(len(v) for v in multi.values())
    print(f"семей с повторами: {len(multi)}; задач в них: {sum(len(v) for v in multi.values())}")
    print("распределение размеров семей:", dict(sorted(sizes.items())))
    print(f"уникальных скелетов: {len(fam)} из {len(all_tasks)} задач")
    top = sorted(multi.values(), key=len, reverse=True)[:15]
    for v in top:
        t0 = v[0]
        print(f"  x{len(v)} №{t0.get('exam_number')} [{t0.get('task_type') or t0.get('type')}] ids={[t.get('id') for t in v][:8]} :: {str(t0.get('question'))[:110]}")

    print()
    print("=" * 78)
    print("ПОЧТИ-ДУБЛИ (Jaccard > 0.75 на токенах маскированного текста)")
    print("=" * 78)
    toks = [tokens(t.get("question")) for t in all_tasks]
    df = Counter()
    for tk in toks:
        for w in tk: df[w] += 1
    index = defaultdict(list)
    for i, tk in enumerate(toks):
        for w in tk:
            if df[w] <= 25:
                index[w].append(i)
    cand = set()
    for lst in index.values():
        if len(lst) > 60: continue
        for a in range(len(lst)):
            for b in range(a + 1, len(lst)):
                cand.add((lst[a], lst[b]))
    near = []
    for i, j in cand:
        if masked_q(all_tasks[i].get("question")) == masked_q(all_tasks[j].get("question")):
            continue  # уже учтено как шаблонная семья
        a, b = toks[i], toks[j]
        if not a or not b: continue
        jac = len(a & b) / len(a | b)
        if jac > 0.75:
            near.append((jac, i, j))
    near.sort(reverse=True)
    print(f"пар почти-дублей (вне точных семей): {len(near)}")
    for jac, i, j in near[:args.near_limit]:
        ti, tj = all_tasks[i], all_tasks[j]
        print(f"  {jac:.2f} id={ti.get('id')} №{ti.get('exam_number')} <-> id={tj.get('id')} №{tj.get('exam_number')}")
        print(f"      A: {str(ti.get('question'))[:120]}")
        print(f"      B: {str(tj.get('question'))[:120]}")

    print()
    print("=" * 78)
    print("ГРУППЫ (topic + answer + masked-структура)")
    print("=" * 78)
    grp = defaultdict(list)
    for t in all_tasks:
        key = (str(t.get("topic") or "").strip().lower(),
               str(t.get("correct_options") if t.get("correct_options") not in (None, "") else (t.get("answer") or "")).strip().lower(),
               masked_q(t.get("question"))[:60])
        grp[key].append(t)
    gg = {k: v for k, v in grp.items() if len(v) > 1}
    print(f"групп same topic+answer+skel60: {len(gg)}, задач: {sum(len(v) for v in gg.values())}")

    print()
    print("=" * 78)
    print("ПЕРЕСЕЧЕНИЯ БАНК <-> ВАРИАНТЫ (сигнатура вопрос+варианты)")
    print("=" * 78)
    bank_sigs = {sig(t): t for t in bank}
    overlaps = []
    for t in variants:
        s = sig(t)
        if s in bank_sigs:
            overlaps.append((bank_sigs[s].get("id"), t.get("id"), t.get("_variant")))
    print(f"пересечений банк∩варианты: {len(overlaps)}")
    for o in overlaps[:10]:
        print("  ", o)
    var_sigs = Counter(sig(t) for t in variants)
    vdups = {k: c for k, c in var_sigs.items() if c > 1}
    print(f"дубли сигнатур внутри вариантов: {len(vdups)}")

    print()
    print("=" * 78)
    print("ШАГОВОСТЬ РЕШЕНИЙ (формульных строк) ПО ДИАПАЗОНАМ НОМЕРОВ")
    print("=" * 78)
    def band_stats(pool, label):
        for lo, hi in ((1, 20), (21, 26), (27, 30)):
            sub = [t for t in pool if lo <= (t.get("exam_number") or 0) <= hi]
            if not sub: continue
            steps = Counter(min(solution_steps(t), 4) for t in sub)
            print(f"{label} №{lo}–{hi}: n={len(sub)} steps {dict(sorted(steps.items()))}")
    band_stats(bank, "банк")
    band_stats(variants, "варианты")

    print()
    print("КРИТЕРИИ В ВАРИАНТАХ ПО НОМЕРАМ:")
    crit = Counter(t.get("exam_number") for t in variants if t.get("criteria"))
    print(" ", dict(sorted(crit.items())))

    print()
    print("ТЕМЫ ПО НОМЕРАМ 21–30 (банк, топ-3 на номер):")
    for n in range(21, 31):
        tc = Counter(t.get("topic") for t in bank if t.get("exam_number") == n)
        print(f"  №{n}: {tc.most_common(3)}")

    print()
    print("АУДИТ ЗАВЕРШЁН")

if __name__ == "__main__":
    main()
