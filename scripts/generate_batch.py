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

# --- дополнительные широкие шаблоны (партии >= 3): квантовая физика, оптика, астрофизика ---
def _spec19a(r):
    lam = r.randint(200, 900)
    val = 1240 / lam
    return GB.spec("Квантовая физика", f"Найдите энергию фотона света с длиной волны {GB.fmt(lam)} нм (hc = 1240 эВ·нм). Ответ дайте в электронвольтах.",
                   val, "эВ", ["Энергия фотона E = hc / λ.", f"Подставляем: E = 1240 / {GB.fmt(lam)} = {GB.fmt(val)} эВ."], "Энергия фотона обратно пропорциональна длине волны.")
def _spec19b(r):
    lam0 = r.randint(300, 900)
    val = 1240 / lam0
    return GB.spec("Квантовая физика", f"Красная граница фотоэффекта соответствует длине волны {GB.fmt(lam0)} нм. Найдите работу выхода электрона в электронвольтах (hc = 1240 эВ·нм).",
                   val, "эВ", ["На красной границе A = hc / λ₀.", f"Подставляем: A = 1240 / {GB.fmt(lam0)} = {GB.fmt(val)} эВ."], "Работа выхода равна энергии порогового фотона.")
def _spec19c(r):
    eph = r.choice([3, 4, 5, 6, 7, 8, 9, 10, 12]); aw = r.choice([1, 1.5, 2, 2.5, 3])
    if aw >= eph: aw = eph / 2
    val = eph - aw
    return GB.spec("Квантовая физика", f"Фотон с энергией {GB.fmt(eph)} эВ выбивает электрон из металла с работой выхода {GB.fmt(aw)} эВ. Найдите максимальную кинетическую энергию фотоэлектрона.",
                   val, "эВ", ["По уравнению Эйнштейна Ek = E − A.", f"Подставляем: Ek = {GB.fmt(eph)} − {GB.fmt(aw)} = {GB.fmt(val)} эВ."], "Энергия фотона уходит на работу выхода и кинетическую энергию.")
def _spec19d(r):
    n_up = r.randint(3, 6); n_dn = r.randint(1, n_up - 1)
    val = 13.6 * (1 / n_dn**2 - 1 / n_up**2)
    return GB.spec("Квантовая физика", f"Электрон в атоме водорода переходит с уровня n = {GB.fmt(n_up)} на уровень n = {GB.fmt(n_dn)}. Найдите энергию излученного фотона (Eₙ = −13,6 / n² эВ).",
                   val, "эВ", [f"Энергия фотона равна разности энергий уровней: ΔE = {GB.fmt(val)} эВ."], "Энергия фотона равна разности энергий уровней.")
def _spec19e(r):
    lam = r.randint(300, 800)
    val = 660 / lam
    return GB.spec("Квантовая физика", f"Найдите импульс фотона света с длиной волны {GB.fmt(lam)} нм в единицах 10⁻²⁷ кг·м/с (h = 6,6·10⁻³⁴ Дж·с).",
                   val, "10⁻²⁷ кг·м/с", ["Импульс фотона p = h / λ.", f"Подставляем: p = {GB.fmt(val)}·10⁻²⁷ кг·м/с."], "Импульс фотона равен h, делённой на длину волны.")
def _spec19f(r):
    n0 = r.choice([400, 800, 1600, 3200, 6400]); k = r.randint(1, 4)
    val = n0 / (2 ** k)
    return GB.spec("Квантовая физика", f"В образце было {GB.fmt(n0)} ядер радионуклида. Сколько ядер останется после {GB.fmt(k)} {GB.period_word(k)} полураспада?",
                   val, "", [f"Остаётся N = N₀ / 2^{GB.fmt(k)}.", f"Подставляем: N = {GB.fmt(n0)} / {GB.fmt(2**k)} = {GB.fmt(val)}."], "Каждые полчаса-распада число ядер делится пополам.")
def _spec20(r):
    dm = r.choice([0.01, 0.02, 0.05, 0.1, 0.2, 0.008, 0.015])
    val = dm * 931.5
    return GB.spec("Квантовая физика", f"Дефект массы ядра равен {GB.fmt(dm)} а.е.м. Найдите энергию связи ядра в мегаэлектронвольтах (1 а.е.м. соответствует 931,5 МэВ).",
                   val, "МэВ", ["Энергия связи E = Δm·c², в ядерных единицах E = Δm · 931,5 МэВ.", f"Подставляем: E = {GB.fmt(dm)} · 931,5 = {GB.fmt(val)} МэВ."], "Один а.е.м. эквивалентен 931,5 МэВ.")
def _spec20b(r):
    e_ = r.randint(2, 20)
    val = e_ * 0.2418
    return GB.spec("Квантовая физика", f"Найдите частоту фотона с энергией {GB.fmt(e_)} эВ. Ответ дайте в единицах 10¹⁵ Гц (h = 4,14·10⁻¹⁵ эВ·с).",
                   val, "10¹⁵ Гц", ["Частота ν = E / h.", f"Подставляем: ν = {GB.fmt(e_)} / 4,14·10⁻¹⁵ Гц = {GB.fmt(val)}·10¹⁵ Гц."], "Энергия фотона равна h, умноженной на частоту.")
def _spec21(r):
    t_half = r.choice([2, 3, 4, 5, 8, 10]); t_el = t_half * r.randint(1, 4)
    n0 = r.choice([800, 1600, 2400, 3200, 4800])
    periods = t_el // t_half
    val = n0 - n0 / (2 ** periods)
    return GB.spec("Квантовая физика", f"Период полураспада радионуклида равен {GB.fmt(t_half)} суткам. Сколько ядер распадётся за {GB.fmt(t_el)} суток, если изначально образец содержал {GB.fmt(n0)} ядер?",
                   val, "", [f"За {GB.fmt(t_el)} суток пройдёт {GB.fmt(periods)} периода полураспада, останется {GB.fmt(n0/(2**periods))} ядер.", f"Распадётся: {GB.fmt(n0)} − {GB.fmt(n0/(2**periods))} = {GB.fmt(val)}."], "Сначала найдите число оставшихся ядер.")
def _spec30(r):
    lam = r.randint(250, 700)
    eph = 1240 / lam
    u = eph - r.choice([1, 2, 3])
    if u <= 0: u = eph / 2
    return GB.spec("Квантовая физика (расчётная)", f"На металл падает свет с длиной волны {GB.fmt(lam)} нм. Работа выхода электрона равна {GB.fmt(eph - u)} эВ (hc = 1240 эВ·нм). Найдите задерживающее напряжение в вольтах.",
                   u, "В", ["Энергия фотона E = hc / λ.", f"E = 1240 / {GB.fmt(lam)} = {GB.fmt(eph)} эВ; из уравнения фотоэффекта Ek = E − A = {GB.fmt(u)} эВ, поэтому U = Ek / e = {GB.fmt(u)} В."], "Задерживающее напряжение численно равно кинетической энергии в электронвольтах.")
def _spec30b(r):
    n_up = r.randint(3, 5); n_dn = r.randint(1, n_up - 1)
    de = 13.6 * (1 / n_dn**2 - 1 / n_up**2)
    lam = 1240 / de
    return GB.spec("Квантовая физика (расчётная)", f"Электрон в атоме водорода переходит с уровня n = {GB.fmt(n_up)} на уровень n = {GB.fmt(n_dn)}. Найдите длину волны излученного фотона в нанометрах (Eₙ = −13,6 / n² эВ, hc = 1240 эВ·нм).",
                   lam, "нм", [f"Энергия перехода ΔE = {GB.fmt(de)} эВ.", f"Длина волны λ = 1240 / {GB.fmt(de)} = {GB.fmt(lam)} нм."], "Сначала энергия перехода, затем длина волны.")
def _spec17(r):
    d = r.choice([10, 15, 20, 30, 40]); f = r.choice([4, 5, 8, 10, 12, 20])
    if f == d: f = d + 5
    val = 1 / abs(1 / f - 1 / d) if d != f else f * 2
    # изображение действительное при d > f; для d < f изображение мнимое — модуль расстояния тот же по формуле линзы
    val = (d * f) / abs(d - f)
    return GB.spec("Оптика", f"Предмет находится на расстоянии {GB.fmt(d)} см от собирающей линзы с фокусным расстоянием {GB.fmt(f)} см. На каком расстоянии от линзы находится изображение предмета?",
                   val, "см", ["По формуле тонкой линзы 1/F = 1/d + 1/f, откуда f = d·F / (d − F).", f"Подставляем: f = {GB.fmt(d)} · {GB.fmt(f)} / |{GB.fmt(d)} − {GB.fmt(f)}| = {GB.fmt(val)} см."], "Расстояние до изображения из формулы линзы.")
def _spec18(r):
    n = r.choice([1.33, 1.5, 1.6, 2.0])
    import math as _m
    val = _m.degrees(_m.asin(1 / n))
    return GB.spec("Оптика", f"Показатель преломления вещества равен {GB.fmt(n)}. Найдите предельный угол полного внутреннего отражения на границе вещество–воздух. Ответ дайте в градусах.",
                   val, "°", [f"Предельный угол: sin α₀ = 1 / n = 1 / {GB.fmt(n)}.", f"Подставляем: α₀ = {GB.fmt(val)}°."], "При предельном угле луч идёт вдоль границы.")
def _spec24(r):
    p_ = r.choice([0.01, 0.02, 0.04, 0.05, 0.1, 0.2, 0.25, 0.5])
    val = 1 / p_
    return GB.spec("Астрофизика", f"Годичный параллакс звезды равен {GB.fmt(p_)} угловой секунды. Найдите расстояние до звезды в парсеках.",
                   val, "пк", ["Расстояние в парсеках d = 1 / p, где p — параллакс в угловых секундах.", f"Подставляем: d = 1 / {GB.fmt(p_)} = {GB.fmt(val)} пк."], "Парсек обратно пропорционален параллаксу.")
def _spec24b(r):
    dm_ = r.randint(1, 5)
    val = 10 ** (0.4 * dm_)
    return GB.spec("Астрофизика", f"Разность видимых звёздных величин двух звёзд равна {GB.fmt(dm_)}. Во сколько раз потоки излучения звёзд различаются?",
                   val, "", ["Отношение потоков для разности величин Δm равно 10^(0,4·Δm).", f"Подставляем: 10^(0,4·{GB.fmt(dm_)}) = {GB.fmt(val)}."], "Каждые 5 величин — ровно в 100 раз.")
def _spec24c(r):
    a = r.choice([4, 9, 16])
    t1 = r.choice([1, 2, 3])
    val = t1 * a ** 1.5
    return GB.spec("Астрофизика", f"Период обращения планеты равен {GB.fmt(t1)} года при большой полуоси орбиты 1 а.е. Найдите период планеты с большой полуосью {GB.fmt(a)} а.е. Ответ дайте в годах.",
                   val, "лет", ["По третьему закону Кеплера T₂ = T₁·(a₂/a₁)^1,5.", f"Подставляем: T₂ = {GB.fmt(t1)} · {GB.fmt(a ** 1.5)} = {GB.fmt(val)} лет."], "Период пропорционален полуоси в степени три вторых.")

def _spec25(r):
    m = r.randint(1, 12); v = r.randint(2, 15)
    kind = r.randint(0, 2)
    if kind == 0:
        val = m * v
        return GB.spec("Механика (расчётная)", f"Найдите импульс тела массой {GB.fmt(m)} кг, движущегося со скоростью {GB.fmt(v)} м/с.",
                       val, "кг·м/с", ["Импульс p = m·v.", f"Подставляем: p = {GB.fmt(m)} · {GB.fmt(v)} = {GB.fmt(val)} кг·м/с."], "Импульс равен произведению массы на скорость.")
    if kind == 1:
        val = m * v * v / 2
        return GB.spec("Механика (расчётная)", f"Найдите кинетическую энергию тела массой {GB.fmt(m)} кг при скорости {GB.fmt(v)} м/с.",
                       val, "Дж", ["Кинетическая энергия Ek = m·v² / 2.", f"Подставляем: Ek = {GB.fmt(m)} · {GB.fmt(v)}² / 2 = {GB.fmt(val)} Дж."], "Кинетическая энергия пропорциональна квадрату скорости.")
    h = r.randint(2, 30); g = 10
    val = m * g * h
    return GB.spec("Механика (расчётная)", f"Тело массой {GB.fmt(m)} кг подняли на высоту {GB.fmt(h)} м. Найдите изменение потенциальной энергии тела (g = 10 м/с²).",
                   val, "Дж", ["Потенциальная энергия Ep = m·g·h.", f"Подставляем: Ep = {GB.fmt(m)} · 10 · {GB.fmt(h)} = {GB.fmt(val)} Дж."], "Работа по подъёму равна изменению потенциальной энергии.")
def _spec26(r):
    kind = r.randint(0, 2)
    if kind == 0:
        c = r.choice([4200, 920, 380, 1400, 2100]); m = r.choice([0.5, 1, 2, 3, 5]); dt = r.randint(5, 80)
        val = c * m * dt / 1000
        return GB.spec("Термодинамика (расчётная)", f"Какое количество теплоты потребуется, чтобы нагреть {GB.fmt(m)} кг вещества с удельной теплоёмкостью {GB.fmt(c)} Дж/(кг·°C) на {GB.fmt(dt)} °C? Ответ дайте в килоджоулях.",
                       val, "кДж", ["Количество теплоты Q = c·m·Δt.", f"Подставляем: Q = {GB.fmt(c)} · {GB.fmt(m)} · {GB.fmt(dt)} = {GB.fmt(val)} кДж."], "Тепло пропорционально массе и изменению температуры.")
    if kind == 1:
        p_ = r.choice([100, 150, 200, 300]); dv = r.randint(1, 8)
        val = p_ * dv
        return GB.spec("Термодинамика (расчётная)", f"Газ при постоянном давлении {GB.fmt(p_)} кПа расширился от объёма 1 м³ до {GB.fmt(1 + dv)} м³. Найдите работу газа в килоджоулях.",
                       val, "кДж", ["Работа при постоянном давлении A = p·ΔV.", f"Подставляем: A = {GB.fmt(p_)} · {GB.fmt(dv)} = {GB.fmt(val)} кДж."], "Работа газа равна давлению на изменение объёма.")
    th = r.choice([400, 500, 600, 800]); tc = r.choice([200, 250, 300])
    if tc >= th: tc = th // 2
    val = (1 - tc / th) * 100
    return GB.spec("Термодинамика (расчётная)", f"Тепловой двигатель работает между нагревателем с температурой {GB.fmt(th)} К и холодильником с температурой {GB.fmt(tc)} К. Найдите максимальный КПД двигателя в процентах.",
                   val, "%", ["КПД Карно η = (1 − Tх / Tн) · 100%.", f"Подставляем: η = (1 − {GB.fmt(tc)} / {GB.fmt(th)}) · 100% = {GB.fmt(val)}%."], "КПД Карно зависит только от температур нагревателя и холодильника.")
def _spec27(r):
    kind = r.randint(0, 2)
    if kind == 0:
        u = r.choice([6, 9, 12, 24, 36, 48]); rr_ = r.choice([2, 3, 4, 6, 8, 12])
        val = u / rr_
        return GB.spec("Электрические цепи (расчётная)", f"К резистору сопротивлением {GB.fmt(rr_)} Ом приложено напряжение {GB.fmt(u)} В. Найдите силу тока в резисторе.",
                       val, "А", ["По закону Ома I = U / R.", f"Подставляем: I = {GB.fmt(u)} / {GB.fmt(rr_)} = {GB.fmt(val)} А."], "Сила тока пропорциональна напряжению и обратно пропорциональна сопротивлению.")
    if kind == 1:
        c = r.choice([1, 2, 4, 5, 10, 20, 50]); u = r.choice([10, 20, 50, 100, 200, 400])
        val = c * u
        return GB.spec("Электрические цепи (расчётная)", f"Конденсатор электроёмкостью {GB.fmt(c)} мкФ заряжен до напряжения {GB.fmt(u)} В. Найдите заряд конденсатора в микрокулонах.",
                       val, "мкКл", ["Заряд конденсатора q = C·U.", f"Подставляем: q = {GB.fmt(c)} · {GB.fmt(u)} = {GB.fmt(val)} мкКл."], "Заряд прямо пропорционален напряжению.")
    eps = r.choice([6, 9, 12, 15, 24]); rr_ = r.choice([1, 2, 3]); rload = r.choice([2, 3, 5, 6, 9, 11])
    val = eps / (rload + rr_)
    return GB.spec("Электрические цепи (расчётная)", f"Источник с ЭДС {GB.fmt(eps)} В и внутренним сопротивлением {GB.fmt(rr_)} Ом замкнут на резистор сопротивлением {GB.fmt(rload)} Ом. Найдите силу тока в цепи.",
                   val, "А", ["По закону Ома для полной цепи I = ЭДС / (R + r).", f"Подставляем: I = {GB.fmt(eps)} / ({GB.fmt(rload)} + {GB.fmt(rr_)}) = {GB.fmt(val)} А."], "В полной цепи учитывается и внутреннее сопротивление.")
def _spec28a(r):
    L = r.randint(1, 8); dI = r.choice([1, 2, 3, 4, 5, 6]); dt = r.choice([0.2, 0.5, 1, 2])
    val = L * dI / dt
    return GB.spec("Самоиндукция (расчётная)", f"Ток в катушке индуктивностью {GB.fmt(L)} Гн изменился на {GB.fmt(dI)} А за {GB.fmt(dt)} с. Чему равна ЭДС самоиндукции?",
                   val, "В", ["ЭДС самоиндукции ε = L·ΔI / Δt.", f"Подставляем: ε = {GB.fmt(L)} · {GB.fmt(dI)} / {GB.fmt(dt)} = {GB.fmt(val)} В."], "ЭДС самоиндукции пропорциональна скорости изменения тока.")
def _spec28b(r):
    C = r.choice([2, 5, 10, 20, 40, 50]); U = r.choice([20, 50, 100, 150, 200, 300])
    val = C * U * U / 2000
    return GB.spec("Энергия колебаний (расчётная)", f"В колебательном контуре конденсатор электроёмкостью {GB.fmt(C)} мкФ заряжен до напряжения {GB.fmt(U)} В. Найдите максимальную энергию конденсатора в миллиджоулях.",
                   val, "мДж", ["Энергия конденсатора W = C·U² / 2.", f"Подставляем: W = {GB.fmt(C)}·10⁻⁶ · {GB.fmt(U)}² / 2 = {GB.fmt(val)} мДж."], "Вся энергия перейдёт в катушку.")
def _spec28c(r):
    import math as _m
    L = r.choice([0.5, 1, 2, 5, 10]); C = r.choice([1, 2, 5, 10, 20, 50])
    val = 2 * _m.pi * _m.sqrt(L * C * 1e-9) * 1000
    return GB.spec("Электромагнитные колебания (расчётная)", f"Индуктивность контура равна {GB.fmt(L)} мГн, электроёмкость — {GB.fmt(C)} мкФ. Найдите период колебаний контура в миллисекундах.",
                   val, "мс", ["Период контура T = 2π√(LC).", f"Подставляем: T = {GB.fmt(val)} мс."], "Период зависит от произведения индуктивности и ёмкости.")
def _spec28d(r):
    U1 = r.choice([12, 24, 100, 220]); k = r.choice([(2, 1), (1, 2), (4, 1), (1, 4), (10, 1), (5, 1)])
    val = U1 * k[1] / k[0]
    return GB.spec("Трансформатор (расчётная)", f"Первичная обмотка трансформатора содержит {GB.fmt(k[0] * 100)} витков, вторичная — {GB.fmt(k[1] * 100)} витков. На первичную обмотку подано напряжение {GB.fmt(U1)} В. Найдите напряжение на вторичной обмотке.",
                   val, "В", ["Напряжения пропорциональны числам витков: U₂ = U₁·N₂ / N₁.", f"Подставляем: U₂ = {GB.fmt(U1)} · {GB.fmt(k[1])} / {GB.fmt(k[0])} = {GB.fmt(val)} В."], "Отношение напряжений равно отношению чисел витков.")
def _spec28e(r):
    L = r.choice([0.2, 0.5, 1, 2, 4]); I = r.randint(1, 8)
    val = L * I * I / 2
    return GB.spec("Энергия колебаний (расчётная)", f"Найдите энергию магнитного поля катушки индуктивностью {GB.fmt(L)} Гн при токе {GB.fmt(I)} А.",
                   val, "Дж", ["Энергия катушки W = L·I² / 2.", f"Подставляем: W = {GB.fmt(L)} · {GB.fmt(I)}² / 2 = {GB.fmt(val)} Дж."], "Энергия катушки пропорциональна квадрату тока.")

def _specN2(r):
    kind = r.randint(0, 2)
    if kind == 0:
        v = r.randint(3, 30); t = r.randint(2, 20); val = v * t
        return GB.spec("Кинематика", f"Автомобиль движется равномерно со скоростью {GB.fmt(v)} м/с. Какой путь он пройдёт за {GB.fmt(t)} с?", val, "м",
                       ["При равномерном движении s = v·t.", f"Подставляем: s = {GB.fmt(v)} · {GB.fmt(t)} = {GB.fmt(val)} м."], "Путь равен скорости на время.")
    if kind == 1:
        a = r.randint(1, 8); t = r.randint(2, 10); val = a * t * t / 2
        return GB.spec("Кинематика", f"Тело движется равноускоренно из состояния покоя с ускорением {GB.fmt(a)} м/с². Какой путь оно пройдёт за {GB.fmt(t)} с?", val, "м",
                       ["Путь из состояния покоя s = a·t² / 2.", f"Подставляем: s = {GB.fmt(a)} · {GB.fmt(t)}² / 2 = {GB.fmt(val)} м."], "Начальная скорость равна нулю.")
    v = r.randint(5, 40); a = r.choice([1, 2, 4, 5, 10]); val = v * v / (2 * a)
    return GB.spec("Кинематика", f"Тормозящий автомобиль имел скорость {GB.fmt(v)} м/с и остановился с ускорением {GB.fmt(a)} м/с². Найдите тормозной путь.", val, "м",
                   ["Тормозной путь s = v² / (2a).", f"Подставляем: s = {GB.fmt(v)}² / (2 · {GB.fmt(a)}) = {GB.fmt(val)} м."], "Кинетическая энергия уходит в работу силы трения.")
def _specN3(r):
    kind = r.randint(0, 1)
    if kind == 0:
        v = r.randint(5, 30); val = v * v / 20
        return GB.spec("Законы сохранения энергии", f"Тело брошено вертикально вверх со скоростью {GB.fmt(v)} м/с. На какую максимальную высоту оно поднимется? Сопротивлением воздуха пренебречь, g = 10 м/с².", val, "м",
                       ["По закону сохранения энергии m·v² / 2 = m·g·h, откуда h = v² / (2g).", f"Подставляем: h = {GB.fmt(v)}² / 20 = {GB.fmt(val)} м."], "В верхней точке скорость равна нулю.")
    m1 = r.randint(1, 6); m2 = r.randint(1, 6); v1 = r.randint(2, 12)
    val = m1 * v1 / (m1 + m2)
    return GB.spec("Законы сохранения импульса", f"Тело массой {GB.fmt(m1)} кг движется со скоростью {GB.fmt(v1)} м/с и неупруго сталкивается с покоящимся телом массой {GB.fmt(m2)} кг. Найдите скорость тел после столкновения.", val, "м/с",
                   ["По закону сохранения импульса m₁v₁ = (m₁ + m₂)·u.", f"Подставляем: u = {GB.fmt(m1)} · {GB.fmt(v1)} / ({GB.fmt(m1)} + {GB.fmt(m2)}) = {GB.fmt(val)} м/с."], "Импульс системы сохраняется.")
def _specN5(r):
    kind = r.randint(0, 1)
    if kind == 0:
        lam = r.choice([0.5, 1, 2, 4, 5]); nu = r.randint(2, 50); val = lam * nu
        return GB.spec("Волны", f"Длина волны равна {GB.fmt(lam)} м, частота колебаний — {GB.fmt(nu)} Гц. Найдите скорость волны.", val, "м/с",
                       ["Скорость волны v = λ·ν.", f"Подставляем: v = {GB.fmt(lam)} · {GB.fmt(nu)} = {GB.fmt(val)} м/с."], "Длина волны на частоту даёт скорость.")
    l_ = r.choice([0.1, 0.4, 1, 2.5, 10])
    import math as _m
    val = 2 * _m.pi * _m.sqrt(l_ / 10)
    return GB.spec("Колебания и волны", f"Маятник длиной {GB.fmt(l_)} м колеблется в поле тяжести, где g = 10 м/с². Найдите период колебаний маятника.", val, "с",
                   ["Период математического маятника T = 2π√(l / g).", f"Подставляем: T = {GB.fmt(val)} с."], "Период растёт с длиной подвеса.")
def _specN7(r):
    kind = r.randint(0, 1)
    if kind == 0:
        nu = r.choice([1, 2, 3, 4, 6]); t_ = r.choice([273, 300, 350, 400]); v_ = r.choice([1, 2, 5, 10])
        val = nu * 8.31 * t_ / v_ / 1000
        return GB.spec("Идеальный газ", f"Найдите давление {GB.fmt(nu)} моль идеального газа при температуре {GB.fmt(t_)} К в объёме {GB.fmt(v_)} м³. Ответ дайте в килопаскалях (R = 8,31 Дж/(моль·К)).", val, "кПа",
                       ["По уравнению Менделеева–Клапейрона p = νRT / V.", f"Подставляем: p = {GB.fmt(val)} кПа."], "Давление из уравнения состояния.")
    rho = r.choice([0.9, 1.2, 1.5, 2, 3]); v_ = r.choice([2, 5, 10, 20]); val = rho * v_
    return GB.spec("МКТ", f"Газ заполняет объём {GB.fmt(v_)} м³, его плотность равна {GB.fmt(rho)} кг/м³. Чему равна масса газа?", val, "кг",
                   ["Масса m = ρ·V.", f"Подставляем: m = {GB.fmt(rho)} · {GB.fmt(v_)} = {GB.fmt(val)} кг."], "Масса равна плотности на объём.")
def _specN8(r):
    kind = r.randint(0, 1)
    if kind == 0:
        lam = r.choice([330, 900, 2300]); m = r.choice([0.5, 1, 2, 4]); val = lam * m / 1000
        return GB.spec("Тепловые явления", f"Какое количество теплоты нужно, чтобы расплавить (или испарить у вещества с удельной теплотой {GB.fmt(lam)} кДж/кг) {GB.fmt(m)} кг вещества? Ответ дайте в килоджоулях.", val, "кДж",
                       ["Количество теплоты при фазовом переходе Q = λ·m.", f"Подставляем: Q = {GB.fmt(lam)} · {GB.fmt(m)} = {GB.fmt(val)} кДж."], "При фазовом переходе температура не меняется.")
    rho_sat = r.choice([10, 15, 20, 30]); rel = r.choice([40, 50, 60, 80]); val = rho_sat * rel / 100
    return GB.spec("Тепловые явления", f"Плотность насыщенного пара при данной температуре равна {GB.fmt(rho_sat)} г/м³. Относительная влажность воздуха {GB.fmt(rel)}%. Найдите абсолютную влажность в г/м³.", val, "г/м³",
                   ["Абсолютная влажность ρ = φ·ρнас / 100%.", f"Подставляем: ρ = {GB.fmt(rel)} · {GB.fmt(rho_sat)} / 100 = {GB.fmt(val)} г/м³."], "Относительная влажность — доля от насыщенного пара.")
def _specN9(r):
    kind = r.randint(0, 1)
    if kind == 0:
        q = r.randint(200, 900); a = r.randint(50, 300)
        if a >= q: a = q // 2
        val = q - a
        return GB.spec("Первый закон термодинамики", f"Газ получил количество теплоты {GB.fmt(q)} Дж и совершил работу {GB.fmt(a)} Дж. На сколько изменилась внутренняя энергия газа?", val, "Дж",
                       ["По первому закону ΔU = Q − A.", f"Подставляем: ΔU = {GB.fmt(q)} − {GB.fmt(a)} = {GB.fmt(val)} Дж."], "Теплота идёт на внутреннюю энергию и работу.")
    p_ = r.choice([100, 200, 300, 400]); dv = r.randint(1, 6); val = 1.5 * p_ * dv
    return GB.spec("Термодинамика", f"Давление одноатомного идеального газа равно {GB.fmt(p_)} кПа, его объём увеличился на {GB.fmt(dv)} м³. На сколько изменилась внутренняя энергия газа в килоджоулях?", val, "кДж",
                   ["Для одноатомного газа ΔU = (3/2)·p·ΔV.", f"Подставляем: ΔU = 1,5 · {GB.fmt(p_)} · {GB.fmt(dv)} = {GB.fmt(val)} кДж."], "Внутренняя энергия одноатомного газа пропорциональна pΔV.")
def _specN12(r):
    kind = r.randint(0, 2)
    if kind == 0:
        q = r.choice([1, 2, 3, 5, 10]); rr_ = r.choice([0.1, 0.2, 0.3, 0.5, 1])
        val = 9 * q / rr_
        return GB.spec("Электростатика", f"Найдите потенциал поля точечного заряда {GB.fmt(q)} мкКл на расстоянии {GB.fmt(rr_)} м от него. Ответ дайте в киловольтах (k = 9·10⁹ Н·м²/Кл²).", val, "кВ",
                       ["Потенциал φ = k·q / r.", f"Подставляем: φ = {GB.fmt(val)} кВ."], "Потенциал убывает обратно пропорционально расстоянию.")
    if kind == 1:
        q = r.choice([10, 20, 40, 50, 100]); uu = r.choice([10, 20, 50, 100, 200])
        val = q / uu * 1000
        return GB.spec("Конденсаторы", f"Конденсатор заряжен до напряжения {GB.fmt(uu)} В, его заряд равен {GB.fmt(q)} мкКл. Чему равна электроёмкость конденсатора? Ответ дайте в нанофарадах.", val, "нФ",
                       ["Электроёмкость C = q / U.", f"Подставляем: C = {GB.fmt(q)} мкКл / {GB.fmt(uu)} В = {GB.fmt(val)} нФ."], "Ёмкость — отношение заряда к напряжению.")
    q1 = r.randint(1, 9); q2 = r.randint(1, 9); rr_ = r.choice([0.1, 0.3, 1])
    val = 9 * q1 * q2 / (rr_ * rr_) / 1000
    return GB.spec("Электростатика", f"Два точечных заряда {GB.fmt(q1)} мкКл и {GB.fmt(q2)} мкКл находятся в вакууме на расстоянии {GB.fmt(rr_)} м. Найдите силу взаимодействия в миллиньютонах (k = 9·10⁹ Н·м²/Кл²).", val, "мН",
                   ["Сила Кулона F = k·q₁q₂ / r².", f"Подставляем: F = {GB.fmt(val)} мН."], "Сила убывает с расстоянием в квадрате.")
def _specN13(r):
    kind = r.randint(0, 2)
    if kind == 0:
        u = r.choice([12, 24, 36, 48]); i_ = r.choice([1, 2, 3, 4, 6]); val = u * i_
        return GB.spec("Постоянный ток", f"Напряжение на резисторе равно {GB.fmt(u)} В, сила тока через него — {GB.fmt(i_)} А. Найдите мощность тока на резисторе.", val, "Вт",
                       ["Мощность P = U·I.", f"Подставляем: P = {GB.fmt(u)} · {GB.fmt(i_)} = {GB.fmt(val)} Вт."], "Мощность равна напряжению на ток.")
    if kind == 1:
        r1 = r.choice([2, 3, 5, 10]); r2 = r.choice([2, 3, 5, 10, 15]); val = r1 * r2 / (r1 + r2)
        return GB.spec("Постоянный ток", f"Резисторы сопротивлением {GB.fmt(r1)} Ом и {GB.fmt(r2)} Ом соединены параллельно. Найдите общее сопротивление.", val, "Ом",
                       ["При параллельном соединении 1/R = 1/R₁ + 1/R₂.", f"Подставляем: R = {GB.fmt(val)} Ом."], "Общее сопротивление параллельной ветви меньше меньшего.")
    q = r.choice([10, 20, 30, 60, 120]); t_ = r.choice([2, 3, 5, 10, 12]); val = q / t_
    return GB.spec("Постоянный ток", f"Через поперечное сечение проводника за {GB.fmt(t_)} с проходит заряд {GB.fmt(q)} Кл. Найдите силу тока в проводнике.", val, "А",
                   ["Сила тока I = q / t.", f"Подставляем: I = {GB.fmt(q)} / {GB.fmt(t_)} = {GB.fmt(val)} А."], "Ток — заряд за единицу времени.")
def _specN15(r):
    kind = r.randint(0, 2)
    if kind == 0:
        b = r.choice([0.2, 0.5, 1, 2]); s = r.choice([0.1, 0.5, 1, 2, 4]); val = b * s
        return GB.spec("Магнитное поле", f"Плоский контур площадью {GB.fmt(s)} м² находится в магнитном поле с индукцией {GB.fmt(b)} Тл. Линии поля перпендикулярны плоскости контура. Найдите магнитный поток.", val, "Вб",
                       ["Поток Ф = B·S при перпендикулярном поле.", f"Подставляем: Ф = {GB.fmt(b)} · {GB.fmt(s)} = {GB.fmt(val)} Вб."], "Поток максимален при перпендикулярном поле.")
    if kind == 1:
        dphi = r.choice([0.5, 1, 2, 4]); dt = r.choice([0.25, 0.5, 1, 2]); val = dphi / dt
        return GB.spec("Электромагнитная индукция", f"За {GB.fmt(dt)} с магнитный поток через катушку изменился на {GB.fmt(dphi)} Вб. Чему равна ЭДС индукции в катушке?", val, "В",
                       ["ЭДС индукции ε = ΔФ / Δt.", f"Подставляем: ε = {GB.fmt(dphi)} / {GB.fmt(dt)} = {GB.fmt(val)} В."], "ЭДС пропорциональна скорости изменения потока.")
    b = r.choice([0.1, 0.5, 1, 2]); i_ = r.choice([1, 2, 5, 10]); l_ = r.choice([0.2, 0.5, 1, 2]); val = b * i_ * l_
    return GB.spec("Магнитное поле", f"Проводник длиной {GB.fmt(l_)} м с током {GB.fmt(i_)} А перпендикулярен линиям поля с индукцией {GB.fmt(b)} Тл. Найдите силу Ампера.", val, "Н",
                   ["Сила Ампера F = B·I·l.", f"Подставляем: F = {GB.fmt(b)} · {GB.fmt(i_)} · {GB.fmt(l_)} = {GB.fmt(val)} Н."], "Сила Ампера пропорциональна току и длине.")
def _specN22(r):
    kind = r.randint(0, 2)
    if kind == 0:
        s = r.choice([8, 18, 32, 50, 72]); t_ = r.choice([2, 3, 4, 6]); val = 2 * s / (t_ * t_)
        return GB.spec("Механический эксперимент", f"Тело, двигаясь равноускоренно из состояния покоя, прошло за {GB.fmt(t_)} с путь {GB.fmt(s)} м. Найдите ускорение тела по этим измерениям.", val, "м/с²",
                       ["Из s = a·t² / 2 следует a = 2s / t².", f"Подставляем: a = {GB.fmt(val)} м/с²."], "Путь из состояния покоя.")
    if kind == 1:
        f = r.choice([10, 20, 30, 40]); nn = r.choice([5, 10, 20, 25, 50]); val = f / nn
        return GB.spec("Механический эксперимент", f"Пружина под действием силы {GB.fmt(f)} Н растянулась на {GB.fmt(nn)} см. Найдите жёсткость пружины в Н/м.", val, "Н/м",
                       ["Жёсткость k = F / x.", f"Подставляем: k = {GB.fmt(val)} Н/м."], "Закон Гука.")
    ff = r.choice([1, 2, 3, 4, 6]); nn = r.choice([10, 20, 40, 50]); val = ff / nn
    return GB.spec("Механический эксперимент", f"При равномерном тянутии бруска по горизонтальной поверхности динамометр показал {GB.fmt(ff)} Н, нормальная реакция опоры равна {GB.fmt(nn)} Н. Найдите коэффициент трения скольжения.", val, "",
                   ["При равномерном движении F = μ·N, откуда μ = F / N.", f"Подставляем: μ = {GB.fmt(val)}."], "Сила трения пропорциональна реакции опоры.")
def _specN23(r):
    kind = r.randint(0, 1)
    if kind == 0:
        eps = r.choice([9, 12, 15, 24]); rr_ = r.choice([1, 2]); i_ = r.choice([0.5, 1, 2, 3])
        val = eps - i_ * rr_
        if val <= 0: val = eps / 2
        return GB.spec("Электродинамический эксперимент", f"Источник с ЭДС {GB.fmt(eps)} В и внутренним сопротивлением {GB.fmt(rr_)} Ом замкнут на резистор; амперметр показал {GB.fmt(i_)} А. Какое напряжение покажет вольтметр на клеммах источника?", val, "В",
                       ["Напряжение на клеммах U = ЭДС − I·r.", f"Подставляем: U = {GB.fmt(val)} В."], "Часть ЭДС падает на внутреннем сопротивлении.")
    uu = r.choice([10, 20, 30]); i_ = r.choice([1, 2, 5]); val = uu / i_
    return GB.spec("Электродинамический эксперимент", f"Вольтметр на резисторе показал {GB.fmt(uu)} В, амперметр — {GB.fmt(i_)} А. Найдите сопротивление резистора по этим измерениям.", val, "Ом",
                   ["По закону Ома R = U / I.", f"Подставляем: R = {GB.fmt(uu)} / {GB.fmt(i_)} = {GB.fmt(val)} Ом."], "Сопротивление из показаний приборов.")
def _specN29(r):
    kind = r.randint(0, 2)
    if kind == 0:
        h = r.choice([2, 5, 10, 20]); d = r.choice([10, 20, 25, 40]); f = r.choice([5, 10, 20])
        if f >= d: f = d / 2
        img = d * f / (d - f); val = img / d * h
        return GB.spec("Оптика (расчётная)", f"Предмет высотой {GB.fmt(h)} см находится на расстоянии {GB.fmt(d)} см от собирающей линзы с фокусным расстоянием {GB.fmt(f)} см. Найдите высоту изображения в сантиметрах.", val, "см",
                       ["Линейное увеличение Γ = f / d, где f — расстояние до изображения.", f"Подставляем: высота изображения = {GB.fmt(val)} см."], "Увеличение равно отношению расстояний.")
    if kind == 1:
        lam = r.choice([400, 500, 600, 700]); k = r.randint(1, 5); val = k * lam
        return GB.spec("Волновая оптика (расчётная)", f"Разность хода двух когерентных волн равна {GB.fmt(k)}-й длине волны света с длиной волны {GB.fmt(lam)} нм. Найдите разность хода в нанометрах.", val, "нм",
                       ["Разность хода Δ = k·λ при максимуме.", f"Подставляем: Δ = {GB.fmt(k)} · {GB.fmt(lam)} = {GB.fmt(val)} нм."], "Максимум при разности хода, кратной длине волны.")
    ang = r.choice([30, 45, 60]); n = r.choice([1.5, 2])
    import math as _m
    val = _m.degrees(_m.asin(_m.sin(_m.radians(ang)) / n))
    return GB.spec("Оптика (расчётная)", f"Луч света падает на границу раздела стекло–воздух из стекла (n = {GB.fmt(n)}) под углом {GB.fmt(ang)}° к нормали внутри стекла и выходит в воздух. Найдите угол преломления в градусах.", val, "°",
                   ["По закону преломления sin α = sin γ / n.", f"Подставляем: α = {GB.fmt(val)}°."], "Угол в воздухе больше угла в стекле.")

EXTRA_BATCH = {
    2: [_specN2], 3: [_specN3], 5: [_specN5], 7: [_specN7], 8: [_specN8], 9: [_specN9],
    12: [_specN12], 13: [_specN13], 15: [_specN15],
    17: [_spec17], 18: [_spec18],
    19: [_spec19a, _spec19b, _spec19c, _spec19d, _spec19e, _spec19f],
    20: [_spec20, _spec20b], 21: [_spec21],
    22: [_specN22], 23: [_specN23],
    24: [_spec24, _spec24b, _spec24c],
    25: [_spec25], 26: [_spec26], 27: [_spec27],
    28: [_spec28a, _spec28b, _spec28c, _spec28d, _spec28e],
    29: [_specN29],
    30: [_spec30, _spec30b],
}

def all_templates(number, batch):
    base = GV.all_num_templates(number)
    if batch >= 3:
        return base + EXTRA_BATCH.get(number, [])
    return base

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
                        sp = rng.choice(all_templates(number, batch))(rng)
                        cand = GB.render_single_from_spec(sp, rng, diff)
                elif ttype == S_:
                    sp = rng.choice(all_templates(number, batch))(rng)
                    cand = GB.render_single_from_spec(sp, rng, diff)
                else:
                    sp = rng.choice(all_templates(number, batch))(rng)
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
