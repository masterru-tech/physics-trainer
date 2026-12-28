"""Генератор 15 полных пробных вариантов ЕГЭ по физике (структура ЕГЭ-26:
15 × 26 = 390 задач; часть 1 — задания 1–20, часть 2 — задания 21–26).

Каждый вариант — файл docs/data/variants/variant_NN.json с заданиями 1–26 строго
по структуре ФИПИ-2026 (раздел и тип ответа по номеру — scripts/pools26.py),
плюс общий docs/data/variants/index.json. Задания 21–26 содержат критерии
оценивания (CRITERIA_BY_NUMBER из pools26).

Уникальность: задачи не повторяются с общим банком (docs/tasks.json) и между
вариантами — по сигнатуре (вопрос+варианты), по точному тексту числовых задач
и по скелету условия (≤2 повторов одной модели на номер во всех вариантах
и ≤6 суммарно с банком).

Запуск:  python3 scripts/generate_variants.py [--start 1 --end 15]
Проверка: python3 scripts/check_variants.py
"""
import argparse
import importlib.util
import json
import math
import os
import re
import random
from collections import Counter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VAR_DIR = os.path.join(ROOT, "docs", "data", "variants")
BASE_PATH = os.path.join(ROOT, "docs", "tasks.json")

_spec = importlib.util.spec_from_file_location(
    "generate_bank", os.path.join(ROOT, "scripts", "generate_bank.py"))
GB = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(GB)

spec = GB.spec
fmt = GB.fmt
SECTIONS = GB.SECTIONS
EXAM_SECTION = GB.EXAM_SECTION
TYPE_COUNTS = GB.TYPE_COUNTS
STATEMENTS = GB.STATEMENTS
N_, S_, M_ = GB.N_, GB.S_, GB.M_

CRITERIA = ("2 балла — верно записан ход решения и получен верный численный ответ; "
            "1 балл — ход решения правильный, но допущена вычислительная ошибка либо огрехи в единицах; "
            "0 баллов — решение отсутствует или ход решения неверен.")

# ---------------- дополнительные шаблоны с широкими диапазонами ----------------
EXTRA = {}
def extrareg(n):
    def deco(f):
        EXTRA.setdefault(n, []).append(f)
        return f
    return deco

@extrareg(2)
def _(r):
    v = r.randint(4, 30); t = r.randint(2, 12); s = v * t
    return spec("Кинематика", f"Автомобиль движется равномерно со скоростью {fmt(v)} м/с. За какое время он пройдёт путь {fmt(s)} м?",
                t, "с", [f"При равномерном движении t = s / v.", f"Подставляем: t = {fmt(s)} / {fmt(v)} = {fmt(t)} с."], "Время равно пути, делённому на скорость.")

@extrareg(2)
def _(r):
    a = r.randint(1, 6); t = r.randint(2, 9); s = a * t * t / 2
    return spec("Кинематика", f"Тело движется прямолинейно равноускоренно из состояния покоя с ускорением {fmt(a)} м/с². Какой путь оно пройдёт за {fmt(t)} с?",
                s, "м", [f"Путь при равноускоренном движении из состояния покоя: s = a·t² / 2.", f"Подставляем: s = {fmt(a)} · {fmt(t)}² / 2 = {fmt(s)} м."], "Начальная скорость равна нулю.")

@extrareg(3)
def _(r):
    m = r.randint(1, 12); v1 = r.randint(2, 12); v2 = v1 + r.randint(3, 15)
    return spec("Динамика", f"Тело массой {fmt(m)} кг увеличило скорость с {fmt(v1)} м/с до {fmt(v2)} м/с. На сколько изменился импульс тела?",
                m * (v2 - v1), "кг·м/с", [f"Изменение импульса: Δp = m·(v₂ − v₁).", f"Подставляем: Δp = {fmt(m)} · ({fmt(v2)} − {fmt(v1)}) = {fmt(m*(v2-v1))} кг·м/с."], "Импульс зависит и от массы, и от скорости.")

@extrareg(3)
def _(r):
    f = r.randint(5, 60); s = r.randint(2, 20)
    return spec("Работа и энергия", f"Сила {fmt(f)} Н перемещает тело по горизонтальной поверхности на {fmt(s)} м в направлении силы. Чему равна работа этой силы?",
                f * s, "Дж", [f"Работа при действии силы вдоль перемещения: A = F·s.", f"Подставляем: A = {fmt(f)} · {fmt(s)} = {fmt(f*s)} Дж."], "Работа равна силе на перемещение при совпадении направлений.")

@extrareg(4)
def _(r):
    x_mm = r.choice([20, 25, 40, 50, 80, 100]); k = r.choice([100, 200, 250, 400])
    f = k * x_mm / 1000
    return spec("Динамика", f"Пружина растянулась на {fmt(x_mm)} мм под действием приложенной силы. Жёсткость пружины {fmt(k)} Н/м. Найдите эту силу.",
                f, "Н", [f"По закону Гука F = k·x, где x = {fmt(x_mm/1000)} м.", f"Подставляем: F = {fmt(k)} · {fmt(x_mm/1000)} = {fmt(f)} Н."], "Миллиметры переведите в метры.")

@extrareg(4)
def _(r):
    m = r.randint(2, 20); a = r.randint(1, 8)
    return spec("Динамика", f"Под действием постоянной равнодействующей силы тело массой {fmt(m)} кг движется с ускорением {fmt(a)} м/с². Найдите модуль равнодействующей силы.",
                m * a, "Н", [f"Второй закон Ньютона: F = m·a.", f"Подставляем: F = {fmt(m)} · {fmt(a)} = {fmt(m*a)} Н."], "Сила равна произведению массы на ускорение.")

@extrareg(5)
def _(r):
    period = r.choice([0.25, 0.5, 1, 2, 4])
    return spec("Колебания и волны", f"Период колебаний равен {fmt(period)} с. Чему равна частота этих колебаний?",
                1 / period, "Гц", [f"Частота и период связаны соотношением: ν = 1 / T.", f"Подставляем: ν = 1 / {fmt(period)} = {fmt(1/period)} Гц."], "Частота — величина, обратная периоду.")

@extrareg(5)
def _(r):
    amp = r.choice([0.05, 0.1, 0.2, 0.5]); period = r.choice([1, 2, 0.5])
    vmax = 2 * 3.14 * amp / period
    return spec("Колебания", f"Точка совершает гармонические колебания с амплитудой {fmt(amp)} м и периодом {fmt(period)} с. Найдите максимальную скорость точки. Принять π = 3,14.",
                vmax, "м/с", [f"Максимальная скорость при гармонических колебаниях: v_max = 2π·A / T.", f"Подставляем: v_max = 2 · 3,14 · {fmt(amp)} / {fmt(period)} = {fmt(vmax)} м/с."], "Максимум скорости достигается в положении равновесия.")

@extrareg(7)
def _(r):
    rho = r.choice([0.5, 1.2, 2, 0.8]); vol = r.choice([2, 5, 10, 20])
    return spec("МКТ", f"Газ заполняет объём {fmt(vol)} м³, его плотность равна {fmt(rho)} кг/м³. Чему равна масса газа в сосуде?",
                rho * vol, "кг", [f"Масса газа: m = ρ·V.", f"Подставляем: m = {fmt(rho)} · {fmt(vol)} = {fmt(rho*vol)} кг."], "Плотность — масса единицы объёма.")

@extrareg(7)
def _(r):
    temp_k = r.choice([250, 300, 350, 400])
    return spec("МКТ", f"Чему равна температура {fmt(temp_k)} K в градусах Цельсия?",
                temp_k - 273, "°C", [f"Температура в градусах Цельсия: t = T − 273.", f"Подставляем: t = {fmt(temp_k)} − 273 = {fmt(temp_k-273)} °C."], "Нуль Цельсия — это 273 K.")

@extrareg(8)
def _(r):
    m = r.choice([1, 2]); dt = r.choice([10, 20, 30, 40, 50])
    q_kj = 4200 * m * dt / 1000
    return spec("Теплообмен", f"Какое количество теплоты выделится при охлаждении {fmt(m)} кг воды на {fmt(dt)} K? Ответ дайте в килоджоулях.",
                q_kj, "кДж", [f"Выделяется теплота Q = c·m·Δt.", f"Подставляем: Q = 4200 · {fmt(m)} · {fmt(dt)} = {fmt(q_kj)} кДж."], "Охлаждение и нагревание требуют одинакового по модулю количества теплоты.")

@extrareg(8)
def _(r):
    m = r.choice([0.5, 1, 2])
    return spec("Теплообмен", f"Какое количество теплоты нужно затратить, чтобы испарить {fmt(m)} кг воды при температуре кипения? Удельная теплота парообразования воды равна 2300 кДж/кг.",
                m * 2300, "кДж", [f"Теплота парообразования: Q = r·m.", f"Подставляем: Q = 2300 · {fmt(m)} = {fmt(m*2300)} кДж."], "При кипении температура не изменяется.")

@extrareg(9)
def _(r):
    du = r.choice([300, 450, 700, 900]); a = r.choice([100, 200, 350, 500])
    return spec("Первый закон термодинамики", f"Внутренняя энергия газа увеличилась на {fmt(du)} Дж, при этом газ совершил работу {fmt(a)} Дж. Какое количество теплоты получил газ?",
                du + a, "Дж", [f"По первому закону: Q = ΔU + A.", f"Подставляем: Q = {fmt(du)} + {fmt(a)} = {fmt(du+a)} Дж."], "Полученная теплота распределяется между ΔU и работой.")

@extrareg(9)
def _(r):
    q1, a = r.choice([(400, 100), (1000, 250), (2000, 500), (500, 125), (1000, 100), (400, 200)])
    eta = a / q1 * 100
    return spec("Термодинамика", f"Тепловая машина за цикл совершает работу {fmt(a)} Дж, получая от нагревателя {fmt(q1)} Дж теплоты. Найдите КПД машины.",
                eta, "%", [f"Коэффициент полезного действия: η = A / Q₁.", f"Подставляем: η = {fmt(a)} / {fmt(q1)} = {fmt(eta)}%."], "КПД равен работе, делённой на полученную теплоту.")

@extrareg(12)
def _(r):
    c_mk = r.randint(1, 20); u = r.choice([10, 20, 50, 100, 200])
    return spec("Конденсаторы", f"Конденсатор электроёмкостью {fmt(c_mk)} мкФ заряжен до напряжения {fmt(u)} В. Найдите заряд конденсатора. Ответ дайте в микрокулонах.",
                c_mk * u, "мкКл", [f"Заряд конденсатора: q = C·U.", f"Подставляем: q = {fmt(c_mk)}·10⁻⁶ · {fmt(u)} = {fmt(c_mk*u)}·10⁻⁶ Кл = {fmt(c_mk*u)} мкКл."], "Заряд пропорционален ёмкости и напряжению.")

@extrareg(12)
def _(r):
    q_mk = r.randint(1, 10); e_kv_m = r.choice([1, 2, 5, 10])
    f_mn = q_mk * e_kv_m
    return spec("Электростатика", f"Заряд {fmt(q_mk)} мкКл находится в однородном электрическом поле с напряжённостью {fmt(e_kv_m)} кВ/м. Найдите силу, действующую на заряд. Ответ дайте в миллиньютонах.",
                f_mn, "мН", [f"Сила на заряд в поле: F = q·E.", f"Подставляем: F = {fmt(q_mk)}·10⁻⁶ · {fmt(e_kv_m*1000)} = {fmt(f_mn)}·10⁻³ Н = {fmt(f_mn)} мН."], "Сила в поле пропорциональна заряду и напряжённости.")

@extrareg(13)
def _(r):
    rho = 0.017; length = r.choice([50, 100, 170, 200]); s_mm2 = r.choice([1, 2])
    resistance = rho * length / s_mm2
    return spec("Постоянный ток", f"Медный провод длиной {fmt(length)} м имеет площадь поперечного сечения {fmt(s_mm2)} мм². Удельное сопротивление меди равно 0,017 Ом·мм²/м. Чему равно сопротивление провода?",
                resistance, "Ом", [f"Сопротивление проводника: R = ρ·L / S.", f"Подставляем: R = 0,017 · {fmt(length)} / {fmt(s_mm2)} = {fmt(resistance)} Ом."], "Удельное сопротивление дано в удобных единицах — переводить не нужно.")

@extrareg(13)
def _(r):
    a1 = r.randint(2, 8); a2 = a1 + r.randint(3, 10); resistance = r.choice([2, 4, 5])
    du = resistance * (a2 - a1)
    return spec("Графики цепей", f"На графике зависимости напряжения на резисторе от силы тока при токе {fmt(a1)} А напряжение равно 10 В, а при токе {fmt(a2)} А — {fmt(10+du)} В. Чему равно сопротивление резистора?",
                resistance, "Ом", [f"Сопротивление равно отношению приращений: R = ΔU / ΔI.", f"Подставляем: R = ({fmt(10+du)} − 10) / ({fmt(a2)} − {fmt(a1)}) = {fmt(resistance)} Ом."], "Наклон прямой на графике U(I) равен сопротивлению.")

@extrareg(15)
def _(r):
    n_turns = r.choice([10, 20, 50, 100]); dphi = r.choice([0.04, 0.08, 0.1]); dt = r.choice([0.2, 0.4, 0.5])
    emf = n_turns * dphi / dt
    return spec("Электромагнитная индукция", f"Магнитный поток через каждый виток катушки из {fmt(n_turns)} витков изменился на {fmt(dphi)} Вб за {fmt(dt)} с. Чему равна ЭДС индукции в катушке?",
                emf, "В", [f"ЭДС в катушке: ЭДС = N·ΔΦ / Δt.", f"Подставляем: ЭДС = {fmt(n_turns)} · {fmt(dphi)} / {fmt(dt)} = {fmt(emf)} В."], "Каждый виток даёт одинаковую ЭДС — они складываются.")

@extrareg(15)
def _(r):
    ln_ = r.choice([0.2, 0.5, 1, 2]); i = r.choice([2, 3, 4, 5])
    return spec("Индуктивность", f"Найдите потокосцепление катушки индуктивностью {fmt(ln_)} Гн при токе {fmt(i)} А.",
                ln_ * i, "Вб", [f"Потокосцепление: Ψ = L·I.", f"Подставляем: Ψ = {fmt(ln_)} · {fmt(i)} = {fmt(ln_*i)} Вб."], "Потокосцепление пропорционально току.")

@extrareg(17)
def _(r):
    gamma = r.choice([2, 3, 4, 5]); h = r.choice([1, 2, 3])
    return spec("Геометрическая оптика", f"Линза даёт увеличение {fmt(gamma)}. Высота предмета равна {fmt(h)} см. Чему равна высота изображения?",
                gamma * h, "см", [f"Высота изображения: H = Γ·h.", f"Подставляем: H = {fmt(gamma)} · {fmt(h)} = {fmt(gamma*h)} см."], "Увеличение показывает, во сколько раз изображение больше предмета.")

@extrareg(17)
def _(r):
    f_cm = r.choice([10, 20, 25, 50])
    return spec("Геометрическая оптика", f"Фокусное расстояние собирающей линзы равно {fmt(f_cm)} см. Найдите оптическую силу линзы в диоптриях.",
                100 / f_cm, "дптр", [f"Фокусное расстояние в метрах: {fmt(f_cm/100)} м. Оптическая сила D = 1 / F.", f"Подставляем: D = 1 / {fmt(f_cm/100)} = {fmt(100/f_cm)} дптр."], "Сантиметры нужно перевести в метры.")

@extrareg(19)
def _(r):
    e_ev = r.choice([1.24, 2.48, 3.1, 4.13, 6.2])
    lam = 1240 / e_ev
    return spec("Фотоэффект", f"Энергия фотона равна {fmt(e_ev)} эВ. Найдите длину волны этого света (hc = 1240 эВ·нм). Ответ дайте в нанометрах.",
                lam, "нм", [f"Длина волны связана с энергией: λ = hc / E.", f"Подставляем: λ = 1240 / {fmt(e_ev)} = {fmt(lam)} нм."], "Чем больше энергия фотона, тем короче его длина волны.")

@extrareg(19)
def _(r):
    ek = r.choice([1, 2, 3, 4, 5])
    return spec("Фотоэффект", f"Максимальная кинетическая энергия фотоэлектронов равна {fmt(ek)} эВ. Найдите задерживающее напряжение, тормозящее эти электроны.",
                ek, "В", [f"Задерживающее напряжение уравновешивается кинетической энергией: e·U = Eк.", f"При Eк = {fmt(ek)} эВ получаем U = {fmt(ek)} В."], "Один электронвольт соответствует разности потенциалов в один вольт.")

@extrareg(21)
def _(r):
    eb_per = r.choice([5, 6, 7, 8]); a_mass = r.choice([12, 16, 20, 28])
    return spec("Ядерная физика", f"Средняя энергия связи нуклона в ядре равна {fmt(eb_per)} МэВ, массовое число ядра равно {fmt(a_mass)}. Чему равна полная энергия связи ядра?",
                eb_per * a_mass, "МэВ", [f"Полная энергия связи: Eсв = (Eсв / A) · A.", f"Подставляем: Eсв = {fmt(eb_per)} · {fmt(a_mass)} = {fmt(eb_per*a_mass)} МэВ."], "Энергия связи масштабируется с числом нуклонов.")

@extrareg(21)
def _(r):
    n0 = r.choice([400, 800, 1600]); k = r.choice([2, 3, 4])
    return spec("Радиоактивность", f"В образце {fmt(n0)} ядер радионуклида. Сколько ядер распадётся за {fmt(k)} {GB.period_word(k)} полураспада?",
                n0 - n0 / (2 ** k), "", [f"Останется N = N₀ / 2^{fmt(k)} = {fmt(n0/(2**k))} ядер.", f"Распадётся: {fmt(n0)} − {fmt(n0/(2**k))} = {fmt(n0 - n0/(2**k))} ядер."], "Число распавшихся равно начальному минус оставшееся.")

@extrareg(22)
def _(r):
    length = r.choice([0.25, 1, 2.25]); period = r.choice([1, 2, 3])
    g = 4 * 9.87 * length / (period * period)
    return spec("Механический эксперимент", f"Маятник длиной {fmt(length)} м совершает одно колебание за {fmt(period)} с. Оцените ускорение свободного падения по этим измерениям (π² ≈ 9,87).",
                g, "м/с²", [f"Из T = 2π√(L / g) следует g = 4π²L / T².", f"Подставляем: g = 4 · 9,87 · {fmt(length)} / {fmt(period*period)} = {fmt(g)} м/с²."], "Выразите g из формулы периода маятника.")

@extrareg(23)
def _(r):
    u = r.choice([6, 12, 18, 24]); i = r.choice([0.5, 1, 2])
    return spec("Электродинамический эксперимент", f"Вольтметр показал {fmt(u)} В, амперметр — {fmt(i)} А. Чему равна мощность, потребляемая резистором, по этим измерениям?",
                u * i, "Вт", [f"Мощность тока: P = U·I.", f"Подставляем: P = {fmt(u)} · {fmt(i)} = {fmt(u*i)} Вт."], "По показаниям приборов мощность находится напрямую.")

@extrareg(24)
def _(r):
    p = r.choice([0.5, 0.25, 0.2])
    d_pc = 1 / p; d_ly = d_pc * 3.26
    return spec("Астрофизика", f"Годичный параллакс звезды равен {fmt(p)} угловой секунды. Чему равно расстояние до звезды в световых годах (1 пк = 3,26 св. года)?",
                d_ly, "св. года", [f"Расстояние в парсеках: d = 1 / p = {fmt(d_pc)} пк.", f"В световых годах: {fmt(d_pc)} · 3,26 = {fmt(d_ly)} св. года."], "Сначала парсеки, затем перевод в световые годы.")

@extrareg(25)
def _(r):
    v = r.randint(10, 50)
    h = v * v / 20
    return spec("Механика (расчётная)", f"Тело брошено вертикально вверх со скоростью {fmt(v)} м/с. На какую высоту оно поднимется? Сопротивлением воздуха пренебречь, g = 10 м/с².",
                h, "м", [f"Из закона сохранения энергии: h = v² / (2g).", f"Подставляем: h = {fmt(v)}² / 20 = {fmt(h)} м."], "В высшей точке скорость равна нулю.")

@extrareg(25)
def _(r):
    v = r.choice([10, 20, 30]); a = r.choice([1, 2, 5])
    s = v * v / (2 * a)
    return spec("Механика (расчётная)", f"Автомобиль движется со скоростью {fmt(v)} м/с и начинает тормозить с ускорением {fmt(a)} м/с². Найдите тормозной путь автомобиля.",
                s, "м", [f"Тормозной путь: s = v² / (2a).", f"Подставляем: s = {fmt(v)}² / (2 · {fmt(a)}) = {fmt(s)} м."], "Конечная скорость при торможении равна нулю.")

@extrareg(26)
def _(r):
    m = r.choice([0.5, 1, 2]); dt = r.choice([10, 20, 30])
    q_kj = 330 * m + 4.2 * m * dt
    return spec("Теплообмен (расчётная)", f"Лёд массой {fmt(m)} кг при 0 °C расплавили и нагрели образовавшуюся воду на {fmt(dt)} K. Какое количество теплоты потребовалось? Ответ дайте в килоджоулях.",
                q_kj, "кДж", [f"Плавление: Q₁ = 330 · {fmt(m)} = {fmt(330*m)} кДж.", f"Нагрев воды: Q₂ = 4200 · {fmt(m)} · {fmt(dt)} / 1000 = {fmt(4.2*m*dt)} кДж.", f"Итого: Q = {fmt(q_kj)} кДж."], "Сначала плавление при 0 °C, затем нагрев воды.")

@extrareg(26)
def _(r):
    eta_pct = r.choice([10, 20, 25, 40, 50]); q1 = r.choice([200, 400, 1000, 2000])
    a = eta_pct / 100 * q1
    return spec("Термодинамика (расчётная)", f"КПД тепловой машины равен {fmt(eta_pct)}%. За цикл машина получает от нагревателя {fmt(q1)} Дж теплоты. Какую работу совершает машина за цикл?",
                a, "Дж", [f"Работа цикла: A = η·Q₁.", f"Подставляем: A = {fmt(eta_pct/100)} · {fmt(q1)} = {fmt(a)} Дж."], "КПД — доля полученной теплоты, превращённая в работу.")

@extrareg(27)
def _(r):
    u = r.choice([12, 24, 36]); r1 = r.choice([2, 4, 6]); r2 = r.choice([3, 6, 12])
    i_total = u / r1 + u / r2
    return spec("Электрические цепи (расчётная)", f"Два резистора сопротивлением {fmt(r1)} Ом и {fmt(r2)} Ом соединены параллельно и подключены к источнику напряжением {fmt(u)} В. Найдите суммарную силу тока от источника.",
                i_total, "А", [f"Токи в ветвях: I₁ = U / R₁ = {fmt(u/r1)} А, I₂ = U / R₂ = {fmt(u/r2)} А.", f"Суммарный ток: I = {fmt(u/r1)} + {fmt(u/r2)} = {fmt(i_total)} А."], "При параллельном соединении напряжение на ветвях одинаково.")

@extrareg(27)
def _(r):
    eps = r.choice([10, 12, 24]); rr_ = r.choice([1, 2]); i = r.choice([1, 2, 4])
    u_term = eps - i * rr_
    return spec("Электрические цепи (расчётная)", f"Источник с ЭДС {fmt(eps)} В и внутренним сопротивлением {fmt(rr_)} Ом замкнут на нагрузку, ток в цепи равен {fmt(i)} А. Найдите напряжение на клеммах источника.",
                u_term, "В", [f"Напряжение на клеммах: U = ЭДС − I·r.", f"Подставляем: U = {fmt(eps)} − {fmt(i)} · {fmt(rr_)} = {fmt(u_term)} В."], "Часть ЭДС теряется на внутреннем сопротивлении.")

@extrareg(28)
def _(r):
    ln_, c = r.choice([(0.01, 0.0001), (0.04, 0.000025), (0.0025, 0.0004)])
    nu = 1 / (2 * 3.14 * math.sqrt(ln_ * c))
    return spec("Электромагнитные колебания (расчётная)", f"В колебательном контуре индуктивность катушки равна {fmt(ln_*1000)} мГн, электроёмкость — {fmt(c*1e6)} мкФ. Найдите частоту колебаний. Принять π = 3,14. Ответ дайте в герцах.",
                nu, "Гц", [f"Циклическая частота контура связана с периодом: ν = 1 / (2π√(L·C)).", f"Подставляем: ν = 1 / (2 · 3,14 · {fmt(math.sqrt(ln_*c))}) = {fmt(nu)} Гц."], "Сначала найдите период, затем частоту.")

@extrareg(28)
def _(r):
    ln_ = r.choice([0.1, 0.2, 0.5, 1]); i = r.choice([3, 4, 5, 10])
    return spec("Самоиндукция (расчётная)", f"Найдите магнитный поток через катушку индуктивностью {fmt(ln_)} Гн при токе {fmt(i)} А, если потокосцепление равно L·I.",
                ln_ * i, "Вб", [f"Потокосцепление катушки: Ψ = L·I.", f"Подставляем: Ψ = {fmt(ln_)} · {fmt(i)} = {fmt(ln_*i)} Вб."], "Поток, сцепленный с катушкой, пропорционален току.")

@extrareg(29)
def _(r):
    rad = r.choice([40, 80, 100, 60]); d = rad / 2 + r.choice([10, 20, 40])
    f_focus = rad / 2
    f_img = 1 / (1 / f_focus - 1 / d)
    return spec("Оптика (расчётная)", f"Вогнутое зеркало с радиусом кривизны {fmt(rad)} см. Предмет находится на расстоянии {fmt(d)} см от зеркала. На каком расстоянии от зеркала находится изображение? Ответ дайте в сантиметрах.",
                f_img, "см", [f"Фокусное расстояние зеркала: F = R / 2 = {fmt(f_focus)} см.", f"По формуле зеркала: 1/f = 1/F − 1/d = {fmt(1/f_focus - 1/d)} см⁻¹, откуда f = {fmt(f_img)} см."], "Сначала фокус из радиуса, затем расстояние до изображения.")

@extrareg(29)
def _(r):
    d_nm = r.choice([2000, 3000, 4000]); stheta = r.choice([0.2, 0.3, 0.4]); m_order = r.choice([1, 2])
    lam = d_nm * stheta / m_order
    return spec("Волновая оптика (расчётная)", f"Период дифракционной решётки равен {fmt(d_nm)} нм. Максимум порядка m = {fmt(m_order)} наблюдается под углом, синус которого равен {fmt(stheta)}. Найдите длину волны света. Ответ дайте в нанометрах.",
                lam, "нм", [f"Условие главных максимумов: d·sinθ = m·λ, откуда λ = d·sinθ / m.", f"Подставляем: λ = {fmt(d_nm)} · {fmt(stheta)} / {fmt(m_order)} = {fmt(lam)} нм."], "Не забудьте порядок максимума m.")

@extrareg(30)
def _(r):
    lam_nm = r.choice([400, 500, 600, 800])
    p_val = 6.6e-34 / (lam_nm * 1e-9) / 1e-27
    return spec("Квантовая физика (расчётная)", f"Найдите импульс фотона света с длиной волны {fmt(lam_nm)} нм (h = 6,6·10⁻³⁴ Дж·с). Ответ дайте в единицах 10⁻²⁷ кг·м/с.",
                p_val, "10⁻²⁷ кг·м/с", [f"Импульс фотона: p = h / λ.", f"Подставляем: p = 6,6·10⁻³⁴ / {fmt(lam_nm*1e-9)} = {fmt(p_val)}·10⁻²⁷ кг·м/с."], "Фотон не имеет массы, но его импульс равен h/λ.")

@extrareg(22)
def _(r):
    dist = r.choice([8, 18, 32, 50, 72]); t = r.choice([2, 3, 4, 6])
    a = 2 * dist / (t * t)
    return spec("Механический эксперимент", f"Тело, двигаясь равноускоренно из состояния покоя, прошло за {fmt(t)} с путь {fmt(dist)} м (по секундомеру и линейке). Найдите ускорение тела по этим измерениям.",
                a, "м/с²", [f"При движении из состояния покоя s = a·t² / 2, откуда a = 2s / t².", f"Подставляем: a = 2 · {fmt(dist)} / {fmt(t)}² = {fmt(a)} м/с²."], "Выразите ускорение из формулы пути.")

@extrareg(23)
def _(r):
    eps = r.choice([9, 12, 15]); rr_ = r.choice([1, 2]); i = r.choice([0.5, 1, 2])
    u_term = eps - i * rr_
    return spec("Электродинамический эксперимент", f"В опыте источник с ЭДС {fmt(eps)} В и внутренним сопротивлением {fmt(rr_)} Ом замкнут на резистор; амперметр показал {fmt(i)} А. Какое напряжение покажет вольтметр на клеммах источника?",
                u_term, "В", [f"Напряжение на клеммах: U = ЭДС − I·r.", f"Подставляем: U = {fmt(eps)} − {fmt(i)} · {fmt(rr_)} = {fmt(u_term)} В."], "Вольтметр на клеммах измеряет напряжение на нагрузке.")

@extrareg(24)
def _(r):
    t1 = r.choice([1, 2, 3, 5]); ratio = r.choice([4, 9])
    t2 = t1 * ratio ** 1.5
    gw = "год" if t1 == 1 else ("года" if t1 <= 4 else "лет")
    return spec("Астрофизика", f"Планета обращается вокруг звезды с периодом {fmt(t1)} {gw}. Вторая планета той же системы имеет большую полуось орбиты в {fmt(ratio)} {GB.plural_raz(ratio)} больше. Найдите период обращения второй планеты. Ответ дайте в годах.",
                t2, "лет", [f"По третьему закону Кеплера T₂ = T₁·({fmt(ratio)})^1,5.", f"Подставляем: T₂ = {fmt(t1)} · {fmt(ratio**1.5)} = {fmt(t2)} лет."], "Период пропорционален полуоси в степени три вторых.")

@extrareg(24)
def _(r):
    pa = r.choice([0.02, 0.05, 0.1, 0.25])
    return spec("Астрофизика", f"Параллакс звезды А равен {fmt(pa)} угловой секунды, а звезды Б — вдвое больше. Во сколько раз звезда А дальше звезды Б?",
                2, "", [f"Расстояние обратно пропорционально параллаксу: d = 1 / p.", f"Параллакс звезды Б вдвое больше, значит расстояние до неё вдвое меньше: звезда А дальше в 2 раза."], "Больший параллакс — меньшее расстояние.")

@extrareg(30)
def _(r):
    n_up, n_dn = r.choice([(4, 1), (5, 1), (5, 2), (6, 2), (4, 3), (6, 3), (5, 3)])
    de = abs(-13.6 / n_up**2 - (-13.6 / n_dn**2))
    lam = 1240 / de
    return spec("Квантовая физика (расчётная)", f"Электрон в атоме водорода переходит с уровня n = {fmt(n_up)} на уровень n = {fmt(n_dn)}. Найдите длину волны излученного фотона (Eₙ = −13,6 / n² эВ, hc = 1240 эВ·нм). Ответ дайте в нанометрах.",
                lam, "нм", [f"Энергия фотона равна разности энергий уровней: ΔE = {fmt(de)} эВ.", f"Длина волны: λ = 1240 / {fmt(de)} = {fmt(lam)} нм."], "Сначала энергия перехода, затем длина волны.")

@extrareg(30)
def _(r):
    nu0 = r.choice([5, 6.2, 7.5, 10])
    e_ev = 6.6 * nu0 / 1.6
    return spec("Квантовая физика (расчётная)", f"Красная граница фотоэффекта для некоторого металла соответствует частоте {fmt(nu0)}·10¹⁴ Гц. Найдите работу выхода электрона из этого металла в электронвольтах (h = 6,6·10⁻³⁴ Дж·с, 1 эВ = 1,6·10⁻¹⁹ Дж).",
                e_ev, "эВ", [f"Работа выхода равна энергии порогового фотона: A = h·ν₀.", f"Подставляем: A = 6,6·10⁻³⁴ · {fmt(nu0*1e14)} = {fmt(e_ev)} эВ."], "На красной границе кинетическая энергия электронов равна нулю.")

@extrareg(30)
def _(r):
    n0 = r.choice([800, 1600, 3000, 5000]); k = r.choice([2, 3])
    decayed = n0 - n0 / (2 ** k)
    return spec("Квантовая физика (расчётная)", f"Образец содержит {fmt(n0)} ядер радионуклида. Сколько ядер распадётся за {fmt(k)} {GB.period_word(k)} полураспада?",
                decayed, "", [f"Останется N = N₀ / 2^{fmt(k)} = {fmt(n0/(2**k))} ядер.", f"Распадётся: {fmt(n0)} − {fmt(n0/(2**k))} = {fmt(decayed)} ядер."], "Число распавшихся равно начальному минус оставшееся.")

@extrareg(30)
def _(r):
    p_ = r.choice([2.2e-27, 3.3e-27, 6.6e-27, 1.32e-26])
    lam_nm = 6.6e-34 / p_ * 1e9
    return spec("Квантовая физика (расчётная)", f"Найдите длину волны де Бройля частицы с импульсом {fmt(p_/1e-27)}·10⁻²⁷ кг·м/с (h = 6,6·10⁻³⁴ Дж·с). Ответ дайте в нанометрах.",
                lam_nm, "нм", [f"Длина волны де Бройля: λ = h / p.", f"Подставляем: λ = 6,6·10⁻³⁴ / {fmt(p_)} = {fmt(lam_nm)} нм."], "Длина волны обратно пропорциональна импульсу.")

def all_num_templates(number):
    return list(GB.NUM.get(number, [])) + list(EXTRA.get(number, []))

# ---------------- выборные задания с расширенными интро ----------------
MULTI_STARTERS = ["Выберите все верные утверждения", "Отметьте два верных утверждения", "Какие два утверждения верны",
                  "Выберите два верных утверждения", "Отметьте верные утверждения", "Найдите два верных утверждения"]
SINGLE_STARTERS = ["Выберите одно верное утверждение", "Какое утверждение верно", "Отметьте одно верное утверждение",
                   "Укажите верное утверждение", "Какое из утверждений верно", "Выберите верное утверждение"]
def _ending(r, ctx):
    return r.choice([f"о явлениях из раздела «{ctx}».", f"(раздел: {ctx}).", f"Тема: {ctx}.",
                     f"Относящиеся к разделу «{ctx}».", f"из области «{ctx}»."])

def render_multi2(r, section_id, difficulty):
    pool = STATEMENTS.get(section_id)
    if not pool:
        return None
    true_pool, false_pool, contexts = pool
    trues = r.sample(true_pool, 2)
    falses = r.sample(false_pool, r.choice([2, 3, 3]))
    items = [(t, True) for t in trues] + [(f, False) for f in falses]
    r.shuffle(items)
    opts = [t for t, _ in items]
    idxs = sorted(i + 1 for i, (_, ok) in enumerate(items) if ok)
    ctx = r.choice(contexts)
    question = f"{r.choice(MULTI_STARTERS)} {_ending(r, ctx)}"
    sol = (f"Верны утверждения {idxs[0]} и {idxs[1]}: «{trues[0]}»; «{trues[1]}». "
           f"Остальные утверждения не соответствуют законам физики.")
    return dict(task_type=M_, topic=f"Выбор утверждений ({ctx})", question=question, options=opts,
                correct_options=",".join(map(str, idxs)), answer=",".join(map(str, idxs)),
                unit="", tolerance=0.02, solution=sol, difficulty=difficulty,
                hint="Проверьте каждое утверждение по его определению и основной формуле раздела.")

def render_single_stmt2(r, section_id, difficulty):
    pool = STATEMENTS.get(section_id)
    if not pool:
        return None
    true_pool, false_pool, contexts = pool
    t_true = r.choice(true_pool)
    falses = r.sample(false_pool, 3)
    items = [(t_true, True)] + [(f, False) for f in falses]
    r.shuffle(items)
    opts = [t for t, _ in items]
    idx = [i + 1 for i, (_, ok) in enumerate(items) if ok][0]
    ctx = r.choice(contexts)
    question = f"{r.choice(SINGLE_STARTERS)} {_ending(r, ctx)}"
    sol = f"Верно утверждение {idx}: «{t_true}». Остальные утверждения не соответствуют законам физики."
    return dict(task_type=S_, topic=f"Выбор утверждения ({ctx})", question=question, options=opts,
                correct_options=str(idx), answer=str(idx), unit="", tolerance=0.02, solution=sol,
                difficulty=difficulty, hint="Вспомните определение явления и проверьте каждое утверждение.")

STMT_NUMBERS = {1, 6, 10, 11, 14, 16, 18, 20}

def variant_type(number, v):
    """Тип задания по номеру в структуре ЕГЭ-26 (v не используется)."""
    import pools26
    return {"numeric": N_, "multi_choice": M_, "qualitative": S_, "single_choice": S_}[pools26.SLOT_TYPE[number]]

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
    """Семантический ключ ответа: одна и та же расчётная задача не пройдёт
    повторно в виде numeric или single_choice с переставленными дистракторами."""
    tt = t.get("task_type")
    opts = t.get("options") or []
    if tt == N_:
        val = _first_number(t.get("correct_options"))
        return ("num", val) if val is not None else ("raw", str(t.get("correct_options")))
    idxs = _correct_indexes(t)
    texts = []
    for i in idxs:
        if 1 <= i <= len(opts):
            texts.append(re.sub(r"\s+", " ", str(opts[i - 1]).strip().lower()))
    if tt == S_:
        if len(texts) == 1:
            val = _first_number(texts[0])
            # для расчётных single_choice ключ — числовое значение правильного варианта;
            # для утверждений с числами это тоже отсекает полные смысловые повторы
            return ("num", val) if val is not None else ("text", texts[0])
        return ("idx", tuple(idxs))
    if tt == M_:
        return ("texts", tuple(sorted(texts))) if texts else ("idx", tuple(idxs))
    return ("raw", str(t.get("correct_options")))

def sig(t):
    return (norm_q(t.get("question")), _answer_key(t))

def load_existing():
    """Существующие банк и варианты: сигнатуры, тексты, скелеты числовых задач,
    счётчики сценариев качественной задачи №21 в банке."""
    import pools26
    base_sigs, base_qs = set(), set()
    bank_skel = Counter()
    bank21 = Counter()
    bank20 = Counter()
    if os.path.exists(BASE_PATH):
        data = json.load(open(BASE_PATH, encoding="utf-8"))
        bank = data if isinstance(data, list) else data.get("tasks", [])
        for t in bank:
            base_sigs.add(sig(t))
            base_qs.add(norm_q(t.get("question")))
            if t.get("task_type") == N_:
                bank_skel[pools26.skeleton(t.get("question"))] += 1
            if t.get("exam_number") == 21:
                bank21[pools26.scen_id_of_question(t.get("question"), 21)] += 1
            if t.get("exam_number") == 20:
                bank20[pools26.scen_id_of_question(t.get("question"), 20)] += 1
    by_variant = {}
    if os.path.isdir(VAR_DIR):
        for fn in sorted(os.listdir(VAR_DIR)):
            m = re.match(r"variant_(\d+)\.json$", fn)
            if m:
                data = json.load(open(os.path.join(VAR_DIR, fn), encoding="utf-8"))
                by_variant[int(m.group(1))] = data.get("tasks", [])
    return base_sigs, base_qs, by_variant, bank_skel, bank21, bank20


def _skel_key(t):
    import pools26
    en = t.get("exam_number")
    if en is None:
        return None
    if t.get("task_type") == N_:
        return (en, pools26.skeleton(t.get("question")))
    if en == 21:
        return (21, pools26.scen_id_of_question(t.get("question"), 21))
    if en == 20:
        return (20, pools26.scen_id_of_question(t.get("question"), 20))
    return None


def generate_variant(v, used_sigs, used_qs, bank_skel, bank21, bank20, var_skel):
    """v — 1-based. used_* содержат чужие задачи (не этот вариант)."""
    import pools26
    rng = random.Random(910000 + v * 1000)
    tasks = []
    local_qs = set()
    for number in range(1, 27):
        slot_type = pools26.SLOT_TYPE[number]
        diff = GB.difficulty_plan(number, (number + v) % 10)
        made = None
        for _attempt in range(2500):
            cand = pools26.make_candidate(number, rng, diff)
            if sig(cand) in used_sigs:
                continue
            nq = norm_q(cand["question"])
            if cand["task_type"] == N_ and (nq in used_qs or nq in local_qs):
                continue
            if cand["task_type"] == N_:
                sk = pools26.skeleton(cand["question"])
                if var_skel.get((number, sk), 0) >= 2:
                    continue
                if bank_skel.get(sk, 0) + var_skel.get((number, sk), 0) >= 6:
                    continue
            if slot_type == pools26.Q_:
                sc = cand.get("_scen")
                if var_skel.get((21, sc), 0) >= 2:
                    continue
                if bank21.get(sc, 0) + var_skel.get((21, sc), 0) >= 4:
                    continue
            if number == 20:
                sc = cand.get("_scen")
                if var_skel.get((20, sc), 0) >= 2:
                    continue
                if bank20.get(sc, 0) + var_skel.get((20, sc), 0) >= 6:
                    continue
            made = cand
            break
        assert made is not None, f"вариант {v} задание {number}: не удалось сгенерировать уникальную задачу"
        used_sigs.add(sig(made))
        used_qs.add(norm_q(made["question"]))
        local_qs.add(norm_q(made["question"]))
        k = _skel_key({**made, "exam_number": number})
        if k is not None:
            var_skel[k] = var_skel.get(k, 0) + 1
        made["exam_number"] = number
        tasks.append(made)
    return tasks


def main():
    import pools26
    ap = argparse.ArgumentParser()
    ap.add_argument("--start", type=int, default=1)
    ap.add_argument("--end", type=int, default=15)
    args = ap.parse_args()
    assert 1 <= args.start <= args.end <= 15
    os.makedirs(VAR_DIR, exist_ok=True)
    base_sigs, base_qs, by_variant, bank_skel, bank21, bank20 = load_existing()

    var_skel = {}
    for vn, ts in by_variant.items():
        for t in ts:
            k = _skel_key(t)
            if k is not None:
                var_skel[k] = var_skel.get(k, 0) + 1

    index_path = os.path.join(VAR_DIR, "index.json")
    index_entries = {}
    if os.path.exists(index_path):
        for e in json.load(open(index_path, encoding="utf-8")).get("variants", []):
            index_entries[e["id"]] = e

    next_id = 20000
    for vn in sorted(by_variant):
        next_id = max(next_id, max((t["id"] for t in by_variant[vn]), default=next_id))

    for v in range(args.start, args.end + 1):
        for t in by_variant.get(v, []):
            k = _skel_key(t)
            if k is not None and k in var_skel:
                var_skel[k] -= 1
                if var_skel[k] <= 0:
                    del var_skel[k]
        used_sigs = set(base_sigs)
        used_qs = set(base_qs)
        for vn, ts in by_variant.items():
            if vn == v:
                continue
            for t in ts:
                used_sigs.add(sig(t))
                used_qs.add(norm_q(t.get("question")))
        old_ids = {t["exam_number"]: t["id"] for t in by_variant.get(v, [])}
        tasks = generate_variant(v, used_sigs, used_qs, bank_skel, bank21, bank20, var_skel)
        full = []
        for cand in tasks:
            number = cand.pop("exam_number")
            tid = old_ids.get(number)
            if tid is None and 21 <= number <= 26:
                tid = old_ids.get(number + 4)
            if tid is None:
                next_id += 1
                tid = next_id
            sid = cand["section_id"]
            full.append({
                "id": tid,
                "section_id": sid,
                "section_name": SECTIONS[sid][0],
                "exam_number": number,
                "topic": cand["topic"],
                "task_type": cand["task_type"],
                "type": cand["task_type"],
                "question": cand["question"],
                "options": cand["options"],
                "correct_options": cand["correct_options"],
                "answer": cand["answer"],
                "unit": cand["unit"],
                "tolerance": cand["tolerance"],
                "solution": cand["solution"],
                "hint": cand.get("hint", ""),
                "difficulty": cand["difficulty"],
                "source": "trial_variant",
                **({"criteria": pools26.CRITERIA_BY_NUMBER[number]} if number >= 21 else {}),
            })
        full.sort(key=lambda t: t["exam_number"])
        avg_diff = sum(t["difficulty"] for t in full) / len(full)
        label = "Базовый" if avg_diff < 1.7 else ("Повышенный" if avg_diff < 2.3 else "Высокий")
        focus = []
        for t in full:
            if t["exam_number"] >= 21 and t["topic"] not in focus:
                focus.append(t["topic"])
        payload = {"variant": v, "title": f"Вариант {v}", "tasks": full}
        fname = f"variant_{v:02d}.json"
        with open(os.path.join(VAR_DIR, fname), "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=1)
        by_variant[v] = full
        index_entries[v] = {"id": v, "file": fname, "title": f"Вариант {v}",
                            "difficulty": label, "topics": focus,
                            "sections": sorted({t["section_name"] for t in full})}
        print(f"{fname}: 26 задач, сложность {label} (средняя {avg_diff:.2f}), темы части 2: {focus}")

    index = {"variants": [index_entries[k] for k in sorted(index_entries)]}
    with open(index_path, "w", encoding="utf-8") as f:
        json.dump(index, f, ensure_ascii=False, indent=1)
    print(f"index.json обновлён: записей {len(index['variants'])}")


if __name__ == "__main__":
    main()
