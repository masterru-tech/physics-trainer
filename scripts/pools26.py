# -*- coding: utf-8 -*-
"""Структура ЕГЭ-26 (ФИПИ-2026) — единый реестр пулов заданий.

Перераспределение существующих шаблонов generate_bank/generate_variants по новым
номерам 1–26 и авторские шаблоны из part2_authored.py. Используется генератором
банка (generate_bank.main), генератором вариантов (generate_variants) и
генератором партий (generate_batch).

Структура экзаменa:
  часть 1 (№1–20, краткий ответ):
    №1–4   механика, число          №11–13 электродинамика, число
    №5–6   механика, выбор          №14–15 оптика, выбор
    №7–8   МКТ, число               №16    квантовая физика, число
    №9–10  МКТ, выбор               №17    квантовая физика, выбор
    №18 интегрированное (соответствие), №19 показания приборов, №20 методология
  часть 2 (№21–26, развёрнутый ответ):
    №21 качественная (МКТ/электродинамика), №22 механика (повыш.),
    №23 электродинамика (повыш.), №24 МКТ/термодинамика (выс.),
    №25 геометрическая оптика (выс.), №26 механика с обоснованием модели (выс.)
"""
import importlib.util
import os
import random  # noqa: F401
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))


def _load(name):
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), name + ".py")
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


GB = _load("generate_bank")
GV = _load("generate_variants")
PA = _load("part2_authored")

N_, S_, M_, Q_ = "numeric", "single_choice", "multi_choice", "qualitative"

# Тип задания по номеру (реальная структура ЕГЭ-26).
SLOT_TYPE = {
    1: N_, 2: N_, 3: N_, 4: N_, 5: M_, 6: M_,
    7: N_, 8: N_, 9: M_, 10: M_,
    11: N_, 12: N_, 13: N_, 14: M_, 15: M_,
    16: N_, 17: M_, 18: M_, 19: N_, 20: M_,
    21: Q_, 22: N_, 23: N_, 24: N_, 25: N_, 26: N_,
}

# Раздел по номеру; None — раздел зависит от конкретной задачи (№18, 19, 20, 21).
EXAM_SECTION = {
    1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1,
    7: 2, 8: 2, 9: 2, 10: 2,
    11: 3, 12: 3, 13: 3, 14: 4, 15: 4,
    16: 5, 17: 5,
    18: None, 19: None, 20: None, 21: None,
    22: 1, 23: 3, 24: 2, 25: 4, 26: 1,
}

# Сколько задач каждого номера — в общем банке тренaжёра.
BANK_COUNTS = {n: 30 for n in range(1, 21)}
BANK_COUNTS.update({n: 24 for n in range(21, 27)})

# Максимальный первичный балл части 2 по номерам (структура ЕГЭ-26, всего 45).
PART2_MAX = {21: 3, 22: 2, 23: 2, 24: 3, 25: 3, 26: 4}

CRITERIA_BY_NUMBER = {
    21: ("3 балла — дан верный ответ на поставленный вопрос и приведено объяснение со ссылкой на физические "
         "закономерности (при необходимости выполнен рисунок или схема); 2 балла — ответ верный, но объяснение "
         "неполное или не содержит ссылок на законы; 1 балл — сформулирован лишь фрагмент верного объяснения; "
         "0 баллов — объяснение отсутствует или неверно."),
    22: ("2 балла — записаны необходимые законы и формулы, выполнены преобразования и получен правильный "
         "численный ответ с указанием единиц; 1 балл — ход решения правильный, но допущена вычислительная "
         "ошибка или неточность в единицах; 0 баллов — решение отсутствует или ход решения неверен."),
    23: ("2 балла — записаны необходимые законы и формулы, выполнены преобразования и получен правильный "
         "численный ответ с указанием единиц; 1 балл — ход решения правильный, но допущена вычислительная "
         "ошибка или неточность в единицах; 0 баллов — решение отсутствует или ход решения неверен."),
    24: ("3 балла — записаны все необходимые законы, выполнены преобразования и получен правильный ответ "
         "с единицами; 2 балла — ход решения в целом правильный, но допущена вычислительная ошибка или "
         "неточность в единицах; 1 балл — записаны отдельные необходимые формулы без завершения решения; "
         "0 баллов — решение отсутствует или ход решения неверен."),
    25: ("3 балла — записан верный ход решения с рисунком хода лучей, выполнены преобразования и получен "
         "правильный ответ с единицами; 2 балла — ход решения правильный, но допущена вычислительная ошибка, "
         "неточность в единицах или отсутствует рисунок; 1 балл — записаны отдельные необходимые формулы "
         "без завершения решения; 0 баллов — решение отсутствует или ход решения неверен."),
    26: ("4 балла — обоснована выбранная физическая модель (указаны система отсчёта, модель тел и пренебрежения), "
         "записаны все необходимые законы, выполнены преобразования и получен правильный ответ с единицами; "
         "3 балла — модель обоснована, ход решения правильный, но допущена вычислительная ошибка; 2 балла — "
         "модель выбрана верно, но обоснование или часть преобразований отсутствуют; 1 балл — записаны "
         "отдельные необходимые формулы; 0 баллов — решение отсутствует или модель выбрана неверно."),
}

QUAL21 = PA.QUAL21
SCEN20 = PA.SCEN20
sig = GV.sig


def _g(n, i):
    return GB.NUM[n][i]


def _v(n, i):
    return GV.EXTRA[n][i]


def _with_topic(fn, topic):
    def wrapped(rng):
        sp = dict(fn(rng))
        sp["topic"] = topic
        return sp
    return wrapped


# Пулы числовых шаблонов по новым номерам: список пар (функция, section_id|None).
NEW_NUM = {
    1: [(_g(2, 0), None), (_g(2, 1), None), (_v(2, 0), None), (_v(2, 1), None),
        (_g(4, 0), None), (_g(4, 1), None), (_g(4, 3), None), (_v(4, 0), None), (_v(4, 1), None)],
    2: [(_g(24, i), 1) for i in range(7)] + [(_v(24, i), 1) for i in range(3)] + [(_g(4, 2), 1)],
    3: [(_g(3, i), None) for i in range(5)] + [(_v(3, i), None) for i in range(2)]
       + [(_g(2, 3), None), (_g(4, 4), None)] + [(f, None) for f in PA.PART1_FRESH[3]],
    4: [(_g(5, i), None) for i in range(5)] + [(_v(5, i), None) for i in range(2)]
       + [(f, None) for f in PA.PART1_FRESH[4]],
    7: [(_g(7, i), 2) for i in range(5)] + [(_v(7, i), 2) for i in range(2)]
       + [(_g(9, 2), 2), (_g(9, 3), 2), (_v(9, 0), 2)] + [(f, 2) for f in PA.PART1_FRESH[7]],
    8: [(_g(8, i), 2) for i in range(4)] + [(_v(8, i), 2) for i in range(2)]
       + [(_g(26, 1), 2)] + [(f, 2) for f in PA.PART1_FRESH[8]],
    11: [(_g(12, i), 3) for i in range(5)] + [(_v(12, i), 3) for i in range(2)] + [(f, 3) for f in PA.PART1_FRESH[11]],
    12: [(_g(13, i), 3) for i in range(5)] + [(_v(13, i), 3) for i in range(2)] + [(f, 3) for f in PA.PART1_FRESH[12]],
    13: [(_g(15, i), 3) for i in range(5)] + [(_v(15, i), 3) for i in range(2)] + [(f, 3) for f in PA.PART1_FRESH[13]],
    16: [(_g(21, i), 5) for i in range(5)] + [(_v(21, i), 5) for i in range(2)]
        + [(_g(19, i), 5) for i in range(5)] + [(_v(19, i), 5) for i in range(2)]
        + [(_g(30, 2), 5), (_g(30, 3), 5), (_v(30, 0), 5), (_v(30, 4), 5)],
    19: [(_with_topic(_g(22, i), "Измерения и погрешности"), 1) for i in range(4)]
        + [(_with_topic(_v(22, i), "Измерения и погрешности"), 1) for i in range(2)]
        + [(_with_topic(_g(23, 0), "Измерения и погрешности"), 3),
           (_with_topic(_g(23, 2), "Измерения и погрешности"), 3),
           (_with_topic(_g(23, 3), "Измерения и погрешности"), 3),
           (_with_topic(_v(23, 0), "Измерения и погрешности"), 3)]
        + list(PA.NUM19_FRESH),
    22: [(f, 1) for f in PA.NUM22],
    23: [(f, 3) for f in PA.NUM23_FRESH]
        + [(_g(27, 0), 3), (_v(27, 0), 3),
           (_with_topic(_g(23, 1), "Постоянный ток. Закон Ома для полной цепи"), 3)],
    24: [(f, 2) for f in PA.NUM24_FRESH]
        + [(_g(26, 2), 2), (_g(26, 3), 2), (_g(26, 4), 2), (_v(26, 0), 2)],
    25: [(f, 4) for f in PA.NUM25],
    26: [(f, 1) for f in PA.NUM26],
}


def norm_q(q):
    return re.sub(r"\s+", " ", str(q or "").strip().lower())


_NUM_RE = re.compile(r"[-+]?\d+(?:[.,]\d+)?(?:[eE][+-]?\d+)?")


def skeleton(question):
    """Скелет условия: числа замаскированы — одинаковые скелеты = один шаблон/модель."""
    s = _NUM_RE.sub("#", str(question or "").lower())
    return re.sub(r"\s+", " ", s).strip()


def scen_id_of_question(question, slot):
    """Номер сценария (№20/№21) по тексту вопроса (без учёта вводной формулировки)."""
    items = SCEN20 if slot == 20 else QUAL21
    q = str(question or "")
    for i, it in enumerate(items):
        if slot == 20:
            if q.startswith(it["question"]):
                return i
        else:
            if q.endswith(it["question"]):
                return i
    return None


def render_scen20(rng, diff):
    idx = rng.randrange(len(SCEN20))
    it = SCEN20[idx]
    opts = list(it["options"])
    rng.shuffle(opts)
    correct_texts = set(it["correct"])
    idxs = sorted(i + 1 for i, o in enumerate(opts) if o in correct_texts)
    corr = ",".join(str(i) for i in idxs)
    suffix = rng.choice(["", " Выберите все подходящие варианты ответа.", " Отметьте все верные варианты.",
                             " Укажите все верные варианты.", " Выберите все верные утверждения.",
                             " Отметьте все подходящие варианты."])
    return dict(task_type="multi_choice", topic=it["topic"], question=it["question"] + suffix,
                options=opts, correct_options=corr, answer=corr, unit="", tolerance=0.02,
                solution=it["solution"], hint=it["hint"], difficulty=diff,
                section_id=it["section"], _scen=idx)


def render_qual21(rng, diff):
    idx = rng.randrange(len(QUAL21))
    it = QUAL21[idx]
    opts = [it["correct"]] + list(it["wrongs"])
    rng.shuffle(opts)
    correct_idx = opts.index(it["correct"]) + 1
    prefix = rng.choice(["",
                         "Укажите верное объяснение описанного явления. ",
                         "Выберите объяснение, которое верно объясняет описанное явление. ",
                         "Объясните описанное явление и выберите верное объяснение. ",
                         "Какое объяснение описывает данное явление? "])
    return dict(task_type="single_choice", topic=it["topic"], question=prefix + it["question"],
                options=opts, correct_options=str(correct_idx), answer=str(correct_idx), unit="",
                tolerance=0.02, solution=it["solution"], hint=it["hint"],
                difficulty=diff, section_id=it["section"], _scen=idx)


def make_candidate(slot, rng, diff):
    """Сгенерировать одну задачу для номера slot (без id; section_id проставлен)."""
    t = SLOT_TYPE[slot]
    if t == N_:
        fn, sec = rng.choice(NEW_NUM[slot])
        sp = fn(rng)
        cand = GB.render_numeric(sp, diff)
        cand["section_id"] = sec if sec is not None else EXAM_SECTION[slot]
        return cand
    if t == M_:
        if slot == 20:
            return render_scen20(rng, diff)
        sec = EXAM_SECTION[slot]
        if sec is None:  # №18 — интегрированное задание, раздел выбирается по задаче
            sec = rng.choice([1, 2, 3, 4, 5])
        cand = GB.render_multi(rng, sec, diff)
        cand["section_id"] = sec
        if slot == 18:
            cand["topic"] = "Интегрированное задание: физический смысл величин"
        return cand
    if t == Q_:
        return render_qual21(rng, diff)
    raise AssertionError(slot)
