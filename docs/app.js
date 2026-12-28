const {
  useState,
  useEffect,
  useMemo,
  useRef,
  useCallback
} = React;

/* ---------------- utils ---------------- */
/* ============ Статический движок (localStorage) вместо Flask API ============
   Сохраняет контракты прежнего API: api(path, opts) с теми же формами ответов,
   ошибками .status/.data (в т.ч. 402 daily_limit). Данные: window.PHYSICS_TASKS/SECTIONS. */
const FREE_DAILY_LIMIT_STATIC = 10;
const LS = {
  get(k, def) {
    try {
      const v = localStorage.getItem(k);
      return v === null ? def : JSON.parse(v);
    } catch (e) {
      return def;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch (e) {}
  }
};
function ptToday() {
  return new Date().toISOString().slice(0, 10);
}
function ptRand(n) {
  let s = '';
  const c = 'abcdefghijklmnopqrstuvwxyz0123456789';
  for (let i = 0; i < n; i++) s += c[Math.floor(Math.random() * c.length)];
  return s;
}
function ptHash(s) {
  /* ДЕМО-хеш только для статической версии, не для настоящих паролей */
  s = String(s);
  let h1 = 0xdeadbeef,
    h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ h1 >>> 16, 2246822507) ^ Math.imul(h2 ^ h2 >>> 13, 3266489909);
  h2 = Math.imul(h2 ^ h2 >>> 16, 2246822507) ^ Math.imul(h1 ^ h1 >>> 13, 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}
function ptBaseTasks() {
  return typeof window !== 'undefined' && window.PHYSICS_TASKS ? window.PHYSICS_TASKS : [];
}
function ptBaseSections() {
  return typeof window !== 'undefined' && window.PHYSICS_SECTIONS ? window.PHYSICS_SECTIONS : [];
}
/* ---- общий банк задач (GitHub Contents API, docs/data/custom_tasks.json) ---- */
let ptRemoteBank = {
  tasks: [],
  hidden_ids: [],
  fetched: false,
  promise: null
};
function ptSyncConfig() {
  try {
    return window.LEADERBOARD_SYNC_CONFIG || {};
  } catch (e) {
    return {};
  }
}
function ptGithubCfg() {
  const g = ptSyncConfig().github || {};
  return {
    owner: g.owner || 'masterru-tech',
    repo: g.repo || 'physics-trainer',
    branch: g.branch || 'main',
    leaderboardPath: g.leaderboardPath || 'docs/data/leaderboard.json',
    customTasksPath: g.customTasksPath || 'docs/data/custom_tasks.json'
  };
}
/* PAT администратора: канонический ключ pt_github_pat (сырая строка, НЕ весь localStorage).
   Старый ключ pt_admin_token поддерживается для совместимости и мигрируется в pt_github_pat.
   Выход из аккаунта этот ключ НЕ трогает (см. logout). */
const PT_GITHUB_PAT_KEY = 'pt_github_pat';
const PT_GITHUB_PAT_LEGACY_KEY = 'pt_admin_token';
function ptParseStoredPat(raw) {
  if (raw === null || raw === undefined) return '';
  const s = String(raw).trim();
  if (!s) return '';
  try {
    const parsed = JSON.parse(s);
    if (typeof parsed === 'string') return parsed.trim();
    if (parsed) return String(parsed).trim();
  } catch (e) {}
  return s;
}
function ptReadGithubPat() {
  try {
    let pat = ptParseStoredPat(localStorage.getItem(PT_GITHUB_PAT_KEY));
    if (!pat) {
      pat = ptParseStoredPat(localStorage.getItem(PT_GITHUB_PAT_LEGACY_KEY));
      if (pat) {
        // миграция старого ключа в новый при первой загрузке
        try {
          localStorage.setItem(PT_GITHUB_PAT_KEY, pat);
        } catch (e) {}
      }
    }
    if (pat) return pat;
  } catch (e) {}
  try {
    const v = LS.get(PT_GITHUB_PAT_KEY, '') || LS.get(PT_GITHUB_PAT_LEGACY_KEY, '');
    if (v) return ptParseStoredPat(v);
  } catch (e) {}
  return '';
}
/* алиас для читаемости в местах загрузки при инициализации */
function ptLoadGithubPat() {
  return ptReadGithubPat();
}
function ptSaveGithubPat(value) {
  const v = value === null || value === undefined ? '' : String(value);
  try {
    if (v) {
      localStorage.setItem(PT_GITHUB_PAT_KEY, v);
      localStorage.setItem(PT_GITHUB_PAT_LEGACY_KEY, v);
    } else {
      localStorage.removeItem(PT_GITHUB_PAT_KEY);
      localStorage.removeItem(PT_GITHUB_PAT_LEGACY_KEY);
    }
  } catch (e) {}
  return v;
}
function ptClearSessionPreservingPat() {
  /* удаляем только сессию/пользователя — pt_github_pat специально сохраняем */
  try {
    localStorage.removeItem('pt_token');
  } catch (e) {}
}
function ptGithubToken() {
  return ptReadGithubPat();
}
function ptB64Encode(str) {
  return btoa(unescape(encodeURIComponent(str)));
}
function ptB64Decode(b64) {
  const bin = atob(String(b64).replace(/\n/g, ''));
  const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}
function ptGhError(status, remoteMsg) {
  let msg = 'GitHub API ' + status + (remoteMsg ? ': ' + remoteMsg : '');
  if (status === 401) msg = 'GitHub отклонил запрос (401): PAT недействителен или отозван — проверьте токен в админке';else if (status === 403 && /rate limit/i.test(remoteMsg || '')) msg = 'Превышен лимит запросов GitHub API (403 rate limit) — подождите минуту и повторите';else if (status === 403) msg = 'GitHub запретил доступ (403): у PAT может не быть прав Contents: Read and write на этот репозиторий';else if (status === 404) msg = 'Файл не найден в репозитории (404)';else if (status === 409) msg = 'Конфликт записи на GitHub (409): файл уже изменился — запись повторяется с актуальной версией';
  const e = new Error(msg);
  e.status = status;
  e.ghMessage = remoteMsg || '';
  return e;
}
async function ptGhGetFile(path) {
  const cfg = ptGithubCfg();
  const token = ptGithubToken();
  const headers = {
    'Accept': 'application/vnd.github+json'
  };
  if (token) headers['Authorization'] = 'Bearer ' + token;
  const resp = await fetch('https://api.github.com/repos/' + cfg.owner + '/' + cfg.repo + '/contents/' + path + '?ref=' + encodeURIComponent(cfg.branch), {
    headers: headers
  });
  if (resp.status === 404) return null;
  if (!resp.ok) {
    let m = '';
    try {
      const j = await resp.clone().json();
      m = j && j.message || '';
    } catch (e) {}
    throw ptGhError(resp.status, m);
  }
  const meta = await resp.json();
  let data = null;
  if (meta.content) {
    try {
      data = JSON.parse(ptB64Decode(meta.content));
    } catch (e) {}
    if (data === null) throw new Error('Повреждённый JSON в файле на GitHub (' + path + ') — запись остановлена, чтобы не затереть данные');
  } else if (meta.download_url) {
    /* файлы >~1 МБ Contents API отдаёт без content — читаем raw, а не считаем файл пустым */
    try {
      const r2 = await fetch(meta.download_url, {
        headers: headers
      });
      if (r2.ok) {
        data = await r2.json();
      }
    } catch (e) {}
    if (data === null) throw new Error('Не удалось прочитать большой файл с GitHub (' + path + ') — запись остановлена, чтобы не затереть данные');
  }
  return {
    sha: meta.sha,
    data: data
  };
}
async function ptGhPutFile(path, obj, message, shaOverride) {
  const cfg = ptGithubCfg();
  const token = ptGithubToken();
  if (!token) throw new Error('Нужен GitHub PAT администратора');
  let sha = shaOverride;
  if (sha === undefined) {
    sha = null;
    try {
      const cur = await ptGhGetFile(path);
      if (cur) sha = cur.sha;
    } catch (e) {
      if (e && e.status) throw e;
    }
  }
  const payload = {
    message: message,
    content: ptB64Encode(JSON.stringify(obj, null, 2)),
    branch: cfg.branch
  };
  if (sha) payload.sha = sha;
  const resp = await fetch('https://api.github.com/repos/' + cfg.owner + '/' + cfg.repo + '/contents/' + path, {
    method: 'PUT',
    headers: {
      'Accept': 'application/vnd.github+json',
      'Authorization': 'Bearer ' + token,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload)
  });
  if (!resp.ok) {
    let m = '';
    try {
      const j = await resp.json();
      m = j && j.message || '';
    } catch (e) {}
    throw ptGhError(resp.status, m);
  }
  return await resp.json();
}
/* Атомарное «прочитал актуальное → пересобрал объект → записал с тем же SHA» с ретраями при 409:
   защита от потерянных обновлений при параллельной записи двух клиентов. */
async function ptGhWriteWithRetry(path, build, message) {
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const cur = await ptGhGetFile(path);
    const obj = await build(cur ? cur.data : null);
    try {
      return await ptGhPutFile(path, obj, message, cur ? cur.sha : null);
    } catch (e) {
      lastErr = e;
      if (e && e.status === 409 && attempt < 2) continue;
      throw e;
    }
  }
  throw lastErr || new Error('GitHub: не удалось записать файл ' + path);
}
/* ---- банк задач по разделам (docs/data/tasks_*.json; тот же банк встроен в data.js) ---- */
const PT_BANK_FILES = ['tasks_mechanics.json', 'tasks_thermo.json', 'tasks_electro.json', 'tasks_optics.json', 'tasks_quantum.json'];
let ptBankFiles = {
  tasks: [],
  loaded: false,
  promise: null
};
async function ptEnsureBankFiles(force) {
  if (ptBankFiles.loaded && !force) return ptBankFiles.tasks;
  if (ptBankFiles.promise && !force) return ptBankFiles.promise;
  ptBankFiles.promise = (async () => {
    const perFile = await Promise.all(PT_BANK_FILES.map(async file => {
      const urls = ['data/' + file, '/physics-trainer/data/' + file, '/data/' + file];
      for (const u of urls) {
        try {
          const r = await fetch(u);
          if (r.ok) {
            const j = await r.json();
            const arr = Array.isArray(j) ? j : j && Array.isArray(j.tasks) ? j.tasks : null;
            if (arr && arr.length) return arr;
          }
        } catch (e) {}
      }
      return [];
    }));
    const loaded = [];
    perFile.forEach(arr => arr.forEach(t => loaded.push(t)));
    if (loaded.length) {
      ptBankFiles.tasks = loaded;
      try {
        LS.set('pt_bank_files_cache', {
          tasks: loaded,
          at: Date.now()
        });
      } catch (e) {}
    } else {
      const cache = LS.get('pt_bank_files_cache', null);
      if (cache && Array.isArray(cache.tasks) && cache.tasks.length) ptBankFiles.tasks = cache.tasks;
    }
    ptBankFiles.loaded = true;
    return ptBankFiles.tasks;
  })();
  try {
    return await ptBankFiles.promise;
  } finally {
    ptBankFiles.promise = null;
  }
}
async function ptEnsureRemoteBank(force) {
  try {
    await ptEnsureBankFiles(force);
  } catch (e) {}
  if (ptRemoteBank.fetched && !force) return ptRemoteBank;
  if (ptRemoteBank.promise && !force) return ptRemoteBank.promise;
  ptRemoteBank.promise = (async () => {
    const urls = ['data/custom_tasks.json', '/physics-trainer/data/custom_tasks.json', '/data/custom_tasks.json'];
    let loaded = null;
    for (const u of urls) {
      try {
        const r = await fetch(u);
        if (r.ok) {
          const j = await r.json();
          if (j && (Array.isArray(j.tasks) || Array.isArray(j.hidden_ids))) {
            loaded = j;
            break;
          }
        }
      } catch (e) {}
    }
    if (loaded) {
      ptRemoteBank.tasks = Array.isArray(loaded.tasks) ? loaded.tasks : [];
      ptRemoteBank.hidden_ids = Array.isArray(loaded.hidden_ids) ? loaded.hidden_ids : [];
      LS.set('pt_remote_bank_cache', {
        tasks: ptRemoteBank.tasks,
        hidden_ids: ptRemoteBank.hidden_ids,
        at: Date.now()
      });
    } else {
      const cache = LS.get('pt_remote_bank_cache', null);
      if (cache) {
        ptRemoteBank.tasks = cache.tasks || [];
        ptRemoteBank.hidden_ids = cache.hidden_ids || [];
      }
    }
    ptRemoteBank.fetched = true;
    return ptRemoteBank;
  })();
  try {
    return await ptRemoteBank.promise;
  } finally {
    ptRemoteBank.promise = null;
  }
}
async function ptSyncCustomBankToGithub(message) {
  if (!ptGithubToken()) return {
    ok: false,
    reason: 'no_token'
  };
  const cfg = ptGithubCfg();
  const localCustom = LS.get('pt_custom_tasks', []);
  const deletedLocal = LS.get('pt_deleted_tasks', []).map(String);
  let mergedTasks = [],
    mergedHidden = [];
  await ptGhWriteWithRetry(cfg.customTasksPath, remoteData => {
    const remoteTasks = remoteData && Array.isArray(remoteData.tasks) ? remoteData.tasks : [];
    const remoteHidden = remoteData && Array.isArray(remoteData.hidden_ids) ? remoteData.hidden_ids : [];
    const byId = new Map();
    const put = t => {
      if (t && t.id !== undefined && t.id !== null) byId.set(String(t.id), t);
    };
    remoteTasks.forEach(put);
    localCustom.forEach(put);
    const hiddenSet = new Set([].concat(remoteHidden.map(String), deletedLocal));
    mergedTasks = [...byId.values()].filter(t => !hiddenSet.has(String(t.id)));
    mergedHidden = [...hiddenSet].map(id => {
      const n = Number(id);
      return String(n) === id && isFinite(n) ? n : id;
    });
    return {
      updated_at: new Date().toISOString(),
      tasks: mergedTasks,
      hidden_ids: mergedHidden
    };
  }, message || 'Update shared task bank via Physics Trainer');
  ptRemoteBank.tasks = mergedTasks;
  ptRemoteBank.hidden_ids = mergedHidden;
  ptRemoteBank.fetched = true;
  LS.set('pt_remote_bank_cache', {
    tasks: mergedTasks,
    hidden_ids: mergedHidden,
    at: Date.now()
  });
  return {
    ok: true
  };
}
/* Демо-задачи (choice_example/flagship) исключены из публичного банка:
     они остаются только тестовыми фикстурами в server/seed_data.py и не показываются на сайте. */
const PT_DEMO_TASK_SOURCES = new Set(['choice_example', 'flagship']);
function ptAllTasks() {
  const custom = LS.get('pt_custom_tasks', []);
  const deleted = new Set([].concat(LS.get('pt_deleted_tasks', []).map(String), (ptRemoteBank.hidden_ids || []).map(String)));
  const byId = new Map();
  const put = t => {
    byId.set(String(t.id), t);
  };
  ptBaseTasks().forEach(put);
  (ptBankFiles.tasks || []).forEach(put);
  (ptRemoteBank.tasks || []).forEach(put);
  custom.forEach(put);
  return [...byId.values()].filter(t => !deleted.has(String(t.id)) && !PT_DEMO_TASK_SOURCES.has(t.source));
}
function ptSectionsWithCounts() {
  const tasks = ptAllTasks();
  return ptBaseSections().map(s => {
    const mine = tasks.filter(t => t.section_id === s.id);
    const nums = new Set(mine.map(t => t.exam_number));
    return {
      ...s,
      task_count: mine.length,
      numbers_count: nums.size
    };
  });
}
/* ---- Пробные ЕГЭ: ленивая загрузка вариантов, прогресс и скоринг ---- */
const PT_TRIAL_PROGRESS_KEY = 'pt_trial_variant_progress_v1';
const PT_TRIAL_ACTIVE_KEY = 'pt_trial_active_v1';
const PT_TRIAL_DURATION_SEC = 235 * 60;
let ptTrialIndexCache = null;
let ptTrialVariantCache = {};
async function ptFetchJsonFromVariants(relPath) {
  const urls = ['data/variants/' + relPath, '/physics-trainer/data/variants/' + relPath, '/data/variants/' + relPath];
  let lastErr = null;
  for (const u of urls) {
    try {
      const r = await fetch(u);
      if (r.ok) return await r.json();
      lastErr = new Error('HTTP ' + r.status + ' ' + u);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('Не удалось загрузить ' + relPath);
}
async function ptEnsureTrialIndex(force) {
  if (ptTrialIndexCache && !force) return ptTrialIndexCache;
  try {
    const arr = await api('/api/variants');
    if (Array.isArray(arr) && arr.length) {
      ptTrialIndexCache = arr.slice().sort((a, b) => Number(a.id) - Number(b.id));
      return ptTrialIndexCache;
    }
  } catch (e) {/* сервер недоступен — статичный индекс ниже */}
  const j = await ptFetchJsonFromVariants('index.json');
  const arr = Array.isArray(j) ? j : j && Array.isArray(j.variants) ? j.variants : [];
  ptTrialIndexCache = arr.slice().sort((a, b) => Number(a.id) - Number(b.id));
  return ptTrialIndexCache;
}
async function ptFetchTrialVariant(entryOrId) {
  const id = entryOrId && typeof entryOrId === 'object' ? Number(entryOrId.id) : Number(entryOrId);
  if (!id) throw new Error('Не указан номер варианта');
  if (ptTrialVariantCache[id]) return ptTrialVariantCache[id];
  try {
    const data = await api('/api/variants/' + id);
    const tasksRaw = Array.isArray(data) ? data : data && Array.isArray(data.tasks) ? data.tasks : [];
    if (tasksRaw.length) {
      const out = {
        variant: data && !Array.isArray(data) && data.variant !== undefined ? data.variant : id,
        title: data && !Array.isArray(data) && data.title ? data.title : 'Вариант ' + id,
        tasks: tasksRaw.slice().sort((a, b) => Number(a.exam_number) - Number(b.exam_number))
      };
      ptTrialVariantCache[id] = out;
      return out;
    }
  } catch (e) {/* сервер недоступен — статичный JSON ниже */}
  const file = entryOrId && typeof entryOrId === 'object' && entryOrId.file || 'variant_' + String(id).padStart(2, '0') + '.json';
  const data = await ptFetchJsonFromVariants(file);
  const tasksRaw = Array.isArray(data) ? data : data && Array.isArray(data.tasks) ? data.tasks : [];
  const out = {
    variant: data && !Array.isArray(data) && data.variant !== undefined ? data.variant : id,
    title: data && !Array.isArray(data) && data.title ? data.title : 'Вариант ' + id,
    tasks: tasksRaw.slice().sort((a, b) => Number(a.exam_number) - Number(b.exam_number))
  };
  ptTrialVariantCache[id] = out;
  return out;
}
function ptTrialProgressMap() {
  try {
    const v = LS.get(PT_TRIAL_PROGRESS_KEY, {});
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch (e) {
    return {};
  }
}
function ptTrialProgressKey(user, variantId) {
  return String(user || 'guest') + ':' + Number(variantId);
}
function ptGetTrialProgress(user, variantId) {
  try {
    return ptTrialProgressMap()[ptTrialProgressKey(user, variantId)] || null;
  } catch (e) {
    return null;
  }
}
function ptSaveTrialProgress(user, variantId, value) {
  try {
    const map = ptTrialProgressMap();
    const key = ptTrialProgressKey(user, variantId);
    if (value) map[key] = value;else delete map[key];
    LS.set(PT_TRIAL_PROGRESS_KEY, map);
  } catch (e) {}
}
function ptSetActiveTrial(variantId, user) {
  try {
    if (variantId) LS.set(PT_TRIAL_ACTIVE_KEY, {
      variantId: Number(variantId),
      user: String(user || 'guest'),
      at: Date.now()
    });else localStorage.removeItem(PT_TRIAL_ACTIVE_KEY);
  } catch (e) {}
}
function ptClearActiveTrial(variantId) {
  try {
    const a = LS.get(PT_TRIAL_ACTIVE_KEY, null);
    if (!variantId || !a || Number(a.variantId) === Number(variantId)) localStorage.removeItem(PT_TRIAL_ACTIVE_KEY);
  } catch (e) {}
}
function ptIsoWeekNumber(date) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
}
function ptTrialWeekVariantId(date) {
  const week = ptIsoWeekNumber(date || new Date());
  return week % 15 || 15;
}
function ptNextTrialRotation(date) {
  const d = new Date(date || new Date());
  d.setHours(0, 0, 0, 0);
  const sinceMonday = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() + (sinceMonday === 0 ? 7 : 7 - sinceMonday));
  return d;
}
function ptFormatCountdown(ms) {
  let total = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(total / 86400);
  total -= days * 86400;
  const hours = Math.floor(total / 3600);
  total -= hours * 3600;
  const mins = Math.floor(total / 60);
  const secs = total - mins * 60;
  const pad = n => String(n).padStart(2, '0');
  return days + ' дн. ' + pad(hours) + ':' + pad(mins) + ':' + pad(secs);
}
function fmtTrialTime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600),
    m = Math.floor(s % 3600 / 60),
    ss = s % 60;
  const pad = n => String(n).padStart(2, '0');
  return h > 0 ? h + ':' + pad(m) + ':' + pad(ss) : pad(m) + ':' + pad(ss);
}
const PT_PART2_MAX = {
  21: 3,
  22: 2,
  23: 2,
  24: 3,
  25: 3,
  26: 4
}; /* максимумы части 2 по ФИПИ-2026 */
function ptVariantTaskMax(t) {
  if (!t) return 0;
  const en = Number(t.exam_number);
  if (en >= 21) return PT_PART2_MAX[en] || 2;
  if (en === 19 || en === 20) return 1; /* №19 и №20 части 1 оцениваются в 1 балл (ФИПИ-2026) */
  return taskTypeOf(t) === 'multi_choice' ? 2 : 1;
}
function ptVariantTaskScore(t, userAnswer) {
  if (!t) return 0;
  const max = ptVariantTaskMax(t);
  if (ptCheckAnswer(t, userAnswer)) return max;
  if (Number(t.exam_number) < 21 && Number(t.exam_number) !== 20 && taskTypeOf(t) === 'multi_choice') {
    const correctRaw = String(t.correct_options !== undefined && t.correct_options !== '' ? t.correct_options : t.answer || '');
    const exp = ptParseIndexSet(correctRaw);
    const got = ptParseIndexSet(userAnswer);
    let good = 0;
    got.forEach(x => {
      if (exp.has(x)) good++;
    });
    if (got.size > 0 && got.size <= 2 && good === 1) return 1;
  }
  return 0;
}
function ptVariantScore100(primary, max) {
  if (!max || max <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round(100 * Number(primary || 0) / Number(max))));
}

/* Рендер текста с формулами KaTeX ($...$, $$...$$, \(...\)) — условия и решения.
   Если KaTeX не загрузился, сегменты остаются обычным текстом. */
function ptKatexHtml(tex, display) {
  try {
    if (typeof window !== 'undefined' && window.katex && window.katex.renderToString) {
      return window.katex.renderToString(String(tex), {
        throwOnError: false,
        displayMode: !!display
      });
    }
  } catch (e) {}
  return null;
}
function RichText({
  text,
  className
}) {
  const str = text === null || text === undefined ? '' : String(text);
  const parts = [];
  const re = /\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$|\\\(([\s\S]+?)\\\)/g;
  let last = 0,
    m,
    guard = 0;
  while ((m = re.exec(str)) !== null && guard++ < 200) {
    if (m.index > last) parts.push({
      k: 't',
      v: str.slice(last, m.index)
    });
    parts.push({
      k: 'm',
      v: m[1] || m[2] || m[3] || '',
      d: m[1] !== undefined
    });
    last = m.index + m[0].length;
  }
  if (last < str.length) parts.push({
    k: 't',
    v: str.slice(last)
  });
  if (!parts.length) return null;
  return /*#__PURE__*/React.createElement("span", {
    className: className
  }, parts.map((pt, i) => {
    if (pt.k !== 'm') return /*#__PURE__*/React.createElement("span", {
      key: i
    }, pt.v);
    const html = ptKatexHtml(pt.v, pt.d);
    if (html === null) return /*#__PURE__*/React.createElement("span", {
      key: i
    }, pt.d ? '$$' + pt.v + '$$' : '$' + pt.v + '$');
    return /*#__PURE__*/React.createElement("span", {
      key: i,
      dangerouslySetInnerHTML: {
        __html: html
      }
    });
  }));
}
function ptUsers() {
  return LS.get('pt_users_db', []);
}
function ptSaveUsers(u) {
  LS.set('pt_users_db', u);
}
function ptPublicUser(u) {
  if (!u) return null;
  /* актуальные значения из попыток (не нули по умолчанию), fallback — поля профиля */
  let st = null;
  try {
    st = ptComputeXpForAttempts(ptUserAttemptsByKey(ptLbNameKey(u.name)));
  } catch (e) {}
  const mx = (stored, computed) => Math.max(+stored || 0, +computed || 0);
  return {
    id: u.id,
    name: u.name,
    role: u.role || 'student',
    is_premium: !!u.is_premium,
    free_tasks_used: u.free_tasks_used || 0,
    free_day: u.free_day || '',
    created_at: u.created_at || '',
    xp: st ? mx(u.xp, st.xp) : +u.xp || 0,
    solved: st ? mx(u.solved, st.solved) : +u.solved || 0,
    correct: st ? mx(u.correct, st.correct) : +u.correct || 0,
    total_attempts: st ? mx(u.total_attempts, st.total) : +u.total_attempts || 0,
    accuracy: st && st.total ? st.accuracy : +u.accuracy || 0
  };
}
function ptSessions() {
  return LS.get('pt_sessions', {});
}
function ptCurrentUser() {
  const token = LS.get('pt_token', '');
  if (!token) return null;
  const uid = ptSessions()[token];
  if (uid === undefined || uid === null) return null;
  return ptUsers().find(u => u.id === uid) || null;
}
function ptMakeSession(userId) {
  const token = 'tok_' + ptRand(24);
  const all = ptSessions();
  all[token] = userId;
  LS.set('pt_sessions', all);
  return token;
}
function ptAttemptsMap() {
  return LS.get('pt_attempts', {});
}
function ptUserAttempts(name) {
  const m = ptAttemptsMap();
  return Array.isArray(m[name]) ? m[name] : [];
}
function ptUsedTodaySet(name) {
  const today = ptToday();
  const set = new Set();
  ptUserAttemptsByKey(ptLbNameKey(name)).forEach(a => {
    if (String(a.created_at || '').slice(0, 10) === today && a.task_id !== null && a.task_id !== undefined) set.add(a.task_id);
  });
  return set;
}
function ptFindUserByName(name) {
  return ptUsers().find(u => u.name === name) || ptUsers().find(u => ptLbNameKey(u.name) === ptLbNameKey(name)) || null;
}
/* Аккаунт по имени доверяем ТОЛЬКО если это текущая сессия: роль/Premium/лимит никогда
   не наследуются по совпадению гостевого никнейма с именем зарегистрированного пользователя. */
function ptSessionUserForName(name) {
  const me = ptCurrentUser();
  if (!me) return null;
  return ptLbNameKey(me.name) === ptLbNameKey(name) ? me : null;
}
function ptIsUnlimited(row) {
  return !!row && (row.role === 'admin' || !!row.is_premium);
}
function ptLimitsInfo(name, trusted) {
  const row = ptFindUserByName(name);
  const accountRow = trusted || ptSessionUserForName(name) ? row : null;
  const used = ptUsedTodaySet(name).size;
  const unlimited = ptIsUnlimited(accountRow);
  return {
    user: name,
    used_today: used,
    limit: unlimited ? null : FREE_DAILY_LIMIT_STATIC,
    remaining: unlimited ? null : Math.max(0, FREE_DAILY_LIMIT_STATIC - used),
    is_premium: accountRow ? !!accountRow.is_premium : false,
    role: accountRow ? accountRow.role || 'student' : 'guest',
    guest: !accountRow,
    unlimited: unlimited,
    day: ptToday()
  };
}
function ptSyncFreeCounter(name) {
  if (!ptSessionUserForName(name)) return;
  const row = ptFindUserByName(name);
  if (!row) return;
  const users = ptUsers();
  const i = users.findIndex(u => String(u.name || '').trim().toLowerCase() === String(name || '').trim().toLowerCase());
  if (i >= 0) {
    users[i].free_tasks_used = ptUsedTodaySet(name).size;
    users[i].free_day = ptToday();
    ptSaveUsers(users);
  }
}
function ptResolveUserName(bodyUser) {
  const me = ptCurrentUser();
  if (me) return me.name;
  const n = String(bodyUser || 'guest').trim().slice(0, 60);
  return n || 'guest';
}
function ptCheckLimit(name, newIds) {
  const su = ptSessionUserForName(name);
  if (su && ptIsUnlimited(su)) return true;
  const done = ptUsedTodaySet(name);
  const fresh = new Set((newIds || []).filter(id => id !== null && id !== undefined && !done.has(id)));
  return done.size + fresh.size <= FREE_DAILY_LIMIT_STATIC;
}
function ptParseNumber(s) {
  if (s === null || s === undefined) return null;
  let str = String(s).trim().replace(/\u2212/g, '-').replace(/−/g, '-');
  /* разряды через пробелы: «1 000» → «1000» (пробел только между цифрами) */
  str = str.replace(/(\d)[ \u00A0\u202F\u2009](?=\d)/g, '$1').replace(/(\d)[ \u00A0\u202F\u2009](?=\d)/g, '$1');
  const m = str.match(/[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:[eE][+-]?\d+)?/);
  if (!m) return null;
  const v = parseFloat(m[0].replace(',', '.'));
  return isNaN(v) ? null : v;
}
function ptParseIndexSet(s) {
  if (s === null || s === undefined) return new Set();
  const str = String(s).trim().toUpperCase();
  const compact = str.replace(/[\s,;]+/g, '');
  if (/^[A-E]+$/.test(compact) && compact.length > 0 && !/\d/.test(str)) {
    const mp = {
      A: 1,
      B: 2,
      C: 3,
      D: 4,
      E: 5
    };
    const out = new Set();
    compact.split('').forEach(c => out.add(mp[c]));
    return out;
  }
  const out = new Set();
  str.split(/[,\s;]+/).forEach(p => {
    if (!p) return;
    if (/^\d+$/.test(p) && p.length > 1) {
      p.split('').forEach(ch => out.add(parseInt(ch, 10)));
    } else if (/^\d+$/.test(p)) {
      out.add(parseInt(p, 10));
    } else if (p.length === 1 && 'ABCDE'.indexOf(p) >= 0) {
      out.add('ABCDE'.indexOf(p) + 1);
    }
  });
  return out;
}
function ptCheckAnswer(task, userAnswer) {
  const tt = taskTypeOf(task);
  const correctRaw = String(task.correct_options !== undefined && task.correct_options !== '' ? task.correct_options : task.answer || '');
  if (tt === 'numeric') {
    const got = ptParseNumber(userAnswer),
      exp = ptParseNumber(correctRaw);
    if (got === null || exp === null) return false;
    const tol = Number(task.tolerance || 0.02);
    if (exp === 0) return Math.abs(got) < 1e-9;
    return Math.abs(got - exp) <= Math.abs(exp) * tol + 1e-12;
  }
  if (tt === 'multi_choice') {
    const exp = ptParseIndexSet(correctRaw),
      got = ptParseIndexSet(userAnswer);
    return exp.size > 0 && exp.size === got.size && [...exp].every(x => got.has(x));
  }
  if (tt === 'short') {
    const norm = x => String(x).trim().toLowerCase().replace(/\s+/g, ' ').replace(/,/g, '.').replace(/^[\s.]+|[\s.]+$/g, '');
    return norm(userAnswer) === norm(correctRaw);
  }
  /* single_choice */
  const got = ptParseIndexSet(userAnswer),
    exp = ptParseIndexSet(correctRaw);
  if (got.size && exp.size) return got.size === exp.size && [...exp].every(x => got.has(x));
  const u = String(userAnswer).trim().toUpperCase(),
    e = correctRaw.trim().toUpperCase();
  if (u.length === 1 && e.length === 1 && 'ABCDE'.indexOf(u) >= 0 && 'ABCDE'.indexOf(e) >= 0) return u === e;
  const gn = ptParseNumber(u),
    en = ptParseNumber(e);
  if (gn !== null && en !== null) return Math.trunc(gn) === Math.trunc(en);
  return u === e;
}
/* Единая валидация задачи (POST /api/tasks и импорт JSON): диапазоны, размеры, корректность ответа.
   Битые/вредоносные записи отклоняются, а не ломают банк и рендер. */
function ptValidateTaskFields(raw) {
  const bad = m => ({
    ok: false,
    error: m
  });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return bad('Задача должна быть объектом');
  const tt = taskTypeOf({
    task_type: raw.task_type || raw.type
  });
  const question = String(raw.question === null || raw.question === undefined ? '' : raw.question).trim();
  if (!question) return bad('missing required field: question');
  if (question.length > 4000) return bad('question слишком длинный (макс. 4000 символов)');
  let correct = raw.correct_options !== undefined && raw.correct_options !== null && raw.correct_options !== '' ? raw.correct_options : raw.answer;
  if (correct === undefined || correct === null || correct === '') return bad('missing required field: correct_options (answer)');
  const sectionId = +raw.section_id;
  if (!ptBaseSections().some(x => x.id === sectionId)) return bad('bad section_id');
  const examNumber = +raw.exam_number;
  if (!Number.isInteger(examNumber) || examNumber < 1 || examNumber > 26) return bad('exam_number должен быть от 1 до 26');
  const difficulty = Math.min(3, Math.max(1, Math.round(+raw.difficulty || 1)));
  let options = null;
  if (raw.options !== undefined && raw.options !== null) {
    if (!Array.isArray(raw.options)) return bad('options должен быть массивом строк');
    if (raw.options.length > 8) return bad('Слишком много вариантов ответа (макс. 8)');
    options = raw.options.map(o => String(o === null || o === undefined ? '' : o).slice(0, 500));
    if (options.some(o => o === '')) return bad('Пустой вариант ответа');
  }
  const corrStr = Array.isArray(correct) ? correct.join(',') : String(correct);
  if (tt === 'single_choice' || tt === 'multi_choice') {
    if (!options || options.length < 2) return bad('Для тестовых типов нужны options — список из минимум 2 вариантов');
    const set = ptParseIndexSet(corrStr);
    if (!set.size) return bad('Некорректный правильный ответ для тестового типа');
    if ([...set].some(i => i < 1 || i > options.length)) return bad('Правильный ответ вне списка вариантов');
    if (tt === 'single_choice' && set.size !== 1) return bad('Для single_choice нужен ровно один правильный вариант');
  } else if (tt === 'numeric') {
    if (ptParseNumber(corrStr) === null) return bad('Правильный ответ numeric должен быть числом');
  } else if (tt === 'short') {
    if (!String(corrStr).trim() || String(corrStr).length > 200) return bad('Некорректный правильный ответ для short');
  }
  let tolerance = parseFloat(String(raw.tolerance !== undefined ? raw.tolerance : 0.02).replace(',', '.'));
  if (!(tolerance > 0) || tolerance > 1 || !isFinite(tolerance)) tolerance = 0.02;
  return {
    ok: true,
    fields: {
      section_id: sectionId,
      exam_number: examNumber,
      difficulty: difficulty,
      task_type: tt,
      type: tt,
      question: question,
      options: options,
      correct_options: corrStr,
      answer: corrStr,
      topic: String(raw.topic || '').slice(0, 200) || 'Добавлено вручную',
      unit: String(raw.unit || '').slice(0, 100),
      tolerance: tolerance,
      solution: String(raw.solution || '').slice(0, 4000),
      hint: String(raw.hint || '').slice(0, 4000),
      criteria: String(raw.criteria || '').slice(0, 2000)
    }
  };
}
function ptRecordAttempt(name, task, userAnswer, mode, usedHint, opts) {
  const rec = {
    id: Date.now() + '-' + ptRand(6),
    user_name: name,
    task_id: task.id,
    section_id: task.section_id,
    exam_number: task.exam_number,
    topic: task.topic || '',
    question: String(task.question || '').slice(0, 500),
    mode: mode || 'training',
    user_answer: String(userAnswer !== null && userAnswer !== undefined ? userAnswer : '').slice(0, 200),
    is_correct: ptCheckAnswer(task, userAnswer) ? 1 : 0,
    used_hint: usedHint ? 1 : 0,
    created_at: new Date().toISOString()
  };
  if (opts && opts.overLimit) rec.over_limit = 1;
  /* XP до этого ответа — чтобы вернуть gain; после записи профиль пересчитывается из всей истории */
  let xpBefore = 0;
  try {
    xpBefore = ptComputeXpForAttempts(ptUserAttemptsByKey(ptLbNameKey(name))).xp;
  } catch (e) {}
  const map = ptAttemptsMap();
  if (!Array.isArray(map[name])) map[name] = [];
  map[name].push(rec);
  LS.set('pt_attempts', map);
  try {
    const st = ptSyncUserProfileStats(name); /* сразу сохраняем xp/solved/correct/total в профиль pt_users_db */
    rec.xp_total = st ? st.xp : xpBefore;
    rec.xp_gain = Math.max(0, (st ? st.xp : xpBefore) - xpBefore);
  } catch (e) {
    rec.xp_gain = 0;
    rec.xp_total = xpBefore;
  }
  ptSyncFreeCounter(name);
  return rec;
}
/* ---- лидерборд: локальный расчёт + синхронизация (GitHub / Supabase / внешнее JSON-хранилище) ---- */
const PT_XP_RULES = {
  correct_training: 10,
  correct_exam: 20,
  streak_from: 3,
  streak_bonus: 5
};
const PT_DEMO_LEADERBOARD = [{
  name: 'Анна Ковалёва',
  role: 'student',
  solved: 142,
  correct: 168,
  total: 195,
  xp: 2140,
  is_premium: true,
  demo: true
}, {
  name: 'Дмитрий Орлов',
  role: 'student',
  solved: 131,
  correct: 152,
  total: 181,
  xp: 1895,
  is_premium: false,
  demo: true
}, {
  name: 'Мария Соколова',
  role: 'student',
  solved: 118,
  correct: 139,
  total: 160,
  xp: 1710,
  is_premium: true,
  demo: true
}, {
  name: 'Игорь Лебедев',
  role: 'student',
  solved: 104,
  correct: 121,
  total: 150,
  xp: 1465,
  is_premium: false,
  demo: true
}, {
  name: 'Софья Миронова',
  role: 'student',
  solved: 97,
  correct: 110,
  total: 138,
  xp: 1320,
  is_premium: true,
  demo: true
}];
function ptLbNameKey(name) {
  return String(name === null || name === undefined ? '' : name).trim().toLowerCase();
}
function ptAttemptCorrect(a) {
  return !!(a && (a.is_correct === 1 || a.is_correct === true || a.is_correct === '1' || a.is_correct === 'true'));
}
function ptSortAttempts(attempts) {
  return (attempts || []).map((a, i) => ({
    a: a,
    i: i
  })).sort((x, y) => {
    const c = String(x.a.created_at || '').localeCompare(String(y.a.created_at || ''));
    return c || x.i - y.i;
  }).map(x => x.a);
}
/* Канонический расчёт XP и счётчиков по истории попыток (единый источник правды):
   +10 верная в тренировке, +20 верная на экзамене, +5 за серию из 3+ верных подряд. */
function ptComputeXpForAttempts(attempts) {
  const sorted = ptSortAttempts(attempts || []);
  let xp = 0,
    streak = 0,
    correct = 0;
  const solvedSet = new Set();
  sorted.forEach(a => {
    if (ptAttemptCorrect(a)) {
      correct++;
      if (a.task_id !== null && a.task_id !== undefined) solvedSet.add(String(a.task_id));
      if (!a.over_limit) {
        xp += a.mode === 'exam' ? PT_XP_RULES.correct_exam : PT_XP_RULES.correct_training;
        streak++;
        if (streak >= PT_XP_RULES.streak_from) xp += PT_XP_RULES.streak_bonus;
      }
      /* over_limit (сверх дневного лимита) — попытка в статистике есть, XP нет, серия не прерывается */
    } else if (!a.over_limit) streak = 0;
  });
  const total = sorted.length;
  return {
    xp: xp,
    correct: correct,
    solved: solvedSet.size,
    total: total,
    accuracy: total ? Math.round(1000 * correct / total) / 10 : 0,
    streak: streak
  };
}
/* Попытки пользователя из всех ключей хранилища, совпадающих без учёта регистра/пробелов */
function ptUserAttemptsByKey(key) {
  const map = ptAttemptsMap();
  const out = [];
  Object.keys(map).forEach(name => {
    if (ptLbNameKey(name) === key && Array.isArray(map[name])) map[name].forEach(a => out.push(a));
  });
  return out;
}
/* Пересчёт и сохранение статистики/XP в профиль пользователя (pt_users_db) — используется и как миграция */
function ptSyncUserProfileStats(name, force) {
  const users = ptUsers();
  const i = users.findIndex(u => ptLbNameKey(u.name) === ptLbNameKey(name));
  if (i < 0) return null;
  if (!force && !ptSessionUserForName(name)) return null; /* гость с чужим ником не пишет в чужой профиль */
  const st = ptComputeXpForAttempts(ptUserAttemptsByKey(ptLbNameKey(name)));
  users[i].xp = st.xp;
  users[i].solved = st.solved;
  users[i].correct = st.correct;
  users[i].total_attempts = st.total;
  users[i].accuracy = st.accuracy;
  ptSaveUsers(users);
  return st;
}
/* Миграция при загрузке: XP уже решённых задач начисляется из истории попыток (у 5 верных тренировочных — минимум 50 XP) */
function ptMigrateUserXp() {
  ptUsers().forEach(u => {
    try {
      ptSyncUserProfileStats(u.name, true);
    } catch (e) {}
  });
}
function ptExportProfileCode(name) {
  const row = ptFindUserByName(name);
  if (!row) throw new Error('Аккаунт не найден на этом устройстве');
  const payload = {
    v: 1,
    type: 'pt-profile',
    name: row.name,
    role: row.role === 'admin' ? 'admin' : 'student',
    is_premium: !!row.is_premium,
    attempts: ptUserAttemptsByKey(ptLbNameKey(row.name))
  };
  return ptB64Encode(JSON.stringify(payload));
}
function ptImportProfileCode(code, password) {
  const failLocal = (status, data) => {
    const e = new Error(data.message || data.error || 'HTTP ' + status);
    e.status = status;
    e.data = data;
    throw e;
  };
  if (!password || String(password).length < 4) failLocal(400, {
    error: 'Задайте пароль не короче 4 символов — он будет использоваться для входа на этом устройстве'
  });
  let data = null;
  try {
    data = JSON.parse(ptB64Decode(String(code || '').replace(/\s+/g, '')));
  } catch (e) {}
  if (!data || data.type !== 'pt-profile' || !data.name) failLocal(400, {
    error: 'Код переноса не читается. Проверьте, что код скопирован целиком, без лишних символов.'
  });
  const name = String(data.name).trim().slice(0, 60);
  if (name.length < 2) failLocal(400, {
    error: 'В коде переноса некорректное имя пользователя'
  });
  const existing = ptFindUserByName(name);
  if (existing && existing.password_hash) failLocal(409, {
    error: 'Аккаунт «' + name + '» уже существует на этом устройстве. Войдите по паролю.',
    name_taken: true,
    name: existing.name
  });
  const users = ptUsers();
  let user;
  if (existing) {
    existing.password_hash = ptHash(String(password));
    user = existing;
  } else {
    user = {
      id: Date.now(),
      name: name,
      password_hash: ptHash(String(password)),
      role: data.role === 'admin' ? 'admin' : 'student',
      is_premium: !!data.is_premium,
      free_tasks_used: 0,
      free_day: '',
      created_at: new Date().toISOString()
    };
    users.push(user);
  }
  ptSaveUsers(users);
  const map = ptAttemptsMap();
  const cur = Array.isArray(map[name]) ? map[name] : [];
  const seen = new Set(cur.map(a => String(a.id)));
  (Array.isArray(data.attempts) ? data.attempts : []).forEach(a => {
    if (a && !seen.has(String(a.id))) {
      cur.push(a);
      seen.add(String(a.id));
    }
  });
  map[name] = cur;
  LS.set('pt_attempts', map);
  try {
    ptSyncUserProfileStats(user.name, true);
  } catch (e) {}
  return {
    token: ptMakeSession(user.id),
    user: ptPublicUser(user)
  };
}
function ptNormalizeLbEntry(row, source) {
  row = row || {};
  const num = (...vals) => {
    for (const v of vals) {
      if (v !== undefined && v !== null && v !== '') {
        const n = +v;
        if (isFinite(n)) return n;
      }
    }
    return 0;
  };
  const correct = num(row.correct, row.correct_attempts, row.correct_count, row.correctAnswers);
  const total = num(row.total, row.total_attempts, row.attempts, row.totalAttempts);
  let solved = num(row.solved, row.unique_solved, row.solved_count, row.mastered, row.uniqueSolved);
  if (row.solved === undefined && row.unique_solved === undefined && row.solved_count === undefined && row.mastered === undefined && correct) solved = correct;
  const xp = num(row.xp, row.points, row.score, row.XP);
  let accuracy = num(row.accuracy, row.percent);
  if (total) accuracy = Math.round(1000 * correct / total) / 10;else if (!accuracy && correct) accuracy = 0;
  return {
    name: String(row.name || row.username || row.user || 'Пользователь'),
    role: row.role || 'student',
    solved: solved,
    correct: correct,
    total: total,
    accuracy: accuracy,
    xp: xp,
    is_premium: !!(row.is_premium || row.isPremium || row.premium),
    source: source || 'remote',
    demo: !!row.demo
  };
}
/* Строка лидерборда из объекта статистики формата /api/stats
   (unique_solved/mastered, correct_attempts, total_attempts, percent) или алиасов solved/correct/total/accuracy */
function ptLbEntryFromStats(name, stats, userRow) {
  stats = stats || {};
  const row = {
    name: name,
    role: (userRow ? userRow.role : '') || stats.role || 'student',
    solved: stats.unique_solved !== undefined ? stats.unique_solved : stats.solved !== undefined ? stats.solved : stats.mastered,
    correct: stats.correct_attempts !== undefined ? stats.correct_attempts : stats.correct,
    total: stats.total_attempts !== undefined ? stats.total_attempts : stats.total,
    accuracy: stats.percent !== undefined ? stats.percent : stats.accuracy,
    xp: stats.xp !== undefined ? stats.xp : userRow && userRow.xp !== undefined ? userRow.xp : 0,
    is_premium: userRow ? !!userRow.is_premium : !!stats.is_premium
  };
  return ptNormalizeLbEntry(row, 'local');
}
function ptLbSort(entries) {
  return (entries || []).slice().sort((a, b) => b.xp - a.xp || b.accuracy - a.accuracy || b.correct - a.correct || String(a.name).localeCompare(String(b.name)));
}
/* Объединение remote + local: локальная свежая статистика НЕ теряется из-за устаревшей remote-строки
   (раньше побеждал remote, из-за чего у Леонида показывались нули при верной локальной статистике) */
function ptMergeLbEntry(remoteEntry, localEntry) {
  if (!remoteEntry) return {
    ...localEntry
  };
  if (!localEntry) return {
    ...remoteEntry
  };
  const solved = Math.max(+remoteEntry.solved || 0, +localEntry.solved || 0);
  const correct = Math.max(+remoteEntry.correct || 0, +localEntry.correct || 0);
  const total = Math.max(+remoteEntry.total || 0, +localEntry.total || 0);
  const xp = Math.max(+remoteEntry.xp || 0, +localEntry.xp || 0);
  const accuracy = total ? Math.round(1000 * correct / total) / 10 : Math.max(+remoteEntry.accuracy || 0, +localEntry.accuracy || 0);
  return {
    ...remoteEntry,
    name: localEntry.name || remoteEntry.name,
    role: remoteEntry.role === 'admin' || localEntry.role === 'admin' ? 'admin' : localEntry.role || remoteEntry.role || 'student',
    solved: solved,
    correct: correct,
    total: total,
    xp: xp,
    accuracy: accuracy,
    is_premium: !!(remoteEntry.is_premium || localEntry.is_premium),
    source: 'merged',
    demo: false,
    _key: localEntry._key || remoteEntry._key
  };
}
function ptMergeLbEntries(remoteEntries, localEntries) {
  const byKey = new Map();
  (remoteEntries || []).forEach(e => {
    const k = ptLbNameKey(e.name);
    if (k) byKey.set(k, ptNormalizeLbEntry(e, 'remote'));
  });
  (localEntries || []).forEach(e => {
    const k = ptLbNameKey(e.name);
    if (!k) return;
    const norm = ptNormalizeLbEntry(e, 'local');
    norm._key = e._key;
    byKey.set(k, byKey.has(k) ? ptMergeLbEntry(byKey.get(k), norm) : norm);
  });
  return ptLbSort([...byKey.values()]);
}
function ptComputeLocalLeaderboard() {
  const users = ptUsers();
  const attemptsMap = ptAttemptsMap();
  const groups = new Map(); // нормализованный ключ -> {name,_key,attempts}
  const ensure = (key, display) => {
    if (!groups.has(key)) groups.set(key, {
      _key: key,
      name: display,
      attempts: []
    });
    return groups.get(key);
  };
  const userByKey = new Map();
  users.forEach(u => {
    userByKey.set(ptLbNameKey(u.name), u);
    ensure(ptLbNameKey(u.name), u.name);
  });
  Object.keys(attemptsMap).forEach(name => {
    const nk = ptLbNameKey(name);
    const registered = userByKey.get(nk) || null;
    const isGuestKey = nk.startsWith('anon-') || nk === 'guest';
    const key = !registered && isGuestKey ? '__guest' : nk;
    const g = ensure(key, key === '__guest' ? 'Гость' : registered ? registered.name : String(name).trim());
    if (registered) g.name = registered.name;
    (attemptsMap[name] || []).forEach(a => g.attempts.push(a));
  });
  const out = [];
  groups.forEach(g => {
    const userRow = g._key === '__guest' ? null : userByKey.get(g._key) || null;
    const st = ptComputeXpForAttempts(g.attempts);
    const entry = ptLbEntryFromStats(g.name, {
      unique_solved: st.solved,
      correct_attempts: st.correct,
      total_attempts: st.total,
      percent: st.accuracy,
      xp: st.xp
    }, userRow);
    entry._key = g._key;
    entry.source = 'local';
    entry.demo = false;
    out.push(entry);
  });
  return out;
}
/* миграция XP при загрузке страницы: доначисляем из уже сохранённых попыток */
try {
  ptMigrateUserXp();
} catch (e) {}
let ptLbRemoteCache = {
  at: 0,
  result: null
};
async function ptFetchRemoteLeaderboardFresh() {
  const cfg = ptSyncConfig();
  const mode = cfg.mode || 'local';
  if (mode === 'local') return {
    ok: false,
    attempted: false,
    mode: mode,
    entries: [],
    message: 'Локальный режим: синхронизация не настроена (см. docs/config.js)'
  };
  if (mode === 'github') {
    const gh = ptGithubCfg();
    const cur = await ptGhGetFile(gh.leaderboardPath);
    const rows = cur && cur.data && Array.isArray(cur.data.entries) ? cur.data.entries : [];
    return {
      ok: true,
      attempted: true,
      mode: mode,
      entries: rows.map(r => ptNormalizeLbEntry(r, 'remote')),
      updated_at: cur && cur.data && cur.data.updated_at || null,
      message: 'Общий лидерборд загружен с GitHub'
    };
  }
  if (mode === 'supabase') {
    const sb = cfg.supabase || {};
    if (!sb.url || !sb.anonKey) return {
      ok: false,
      attempted: true,
      mode: mode,
      entries: [],
      message: 'Supabase не настроен: задайте url и anonKey в docs/config.js'
    };
    const table = sb.table || 'leaderboard';
    const resp = await fetch(sb.url.replace(/\/+$/, '') + '/rest/v1/' + table + '?select=*&order=xp.desc&limit=100', {
      headers: {
        'apikey': sb.anonKey,
        'Authorization': 'Bearer ' + sb.anonKey
      }
    });
    if (!resp.ok) throw new Error('Supabase HTTP ' + resp.status);
    const rows = await resp.json();
    return {
      ok: true,
      attempted: true,
      mode: mode,
      entries: (Array.isArray(rows) ? rows : []).map(r => ptNormalizeLbEntry(r, 'remote')),
      message: 'Общий лидерборд загружен из Supabase'
    };
  }
  if (mode === 'external') {
    const ext = cfg.external || {};
    if (!ext.endpoint) return {
      ok: false,
      attempted: true,
      mode: mode,
      entries: [],
      message: 'Внешнее хранилище не настроено: задайте external.endpoint в docs/config.js'
    };
    const headers = {};
    if (ext.apiKey) headers['X-Master-Key'] = ext.apiKey;
    const resp = await fetch(ext.endpoint, {
      headers: headers
    });
    if (!resp.ok) throw new Error('Внешнее хранилище HTTP ' + resp.status);
    const j = await resp.json();
    const rows = Array.isArray(j) ? j : Array.isArray(j.entries) ? j.entries : j.record && Array.isArray(j.record.entries) ? j.record.entries : [];
    return {
      ok: true,
      attempted: true,
      mode: mode,
      entries: rows.map(r => ptNormalizeLbEntry(r, 'remote')),
      message: 'Общий лидерборд загружен из внешнего хранилища'
    };
  }
  return {
    ok: false,
    attempted: false,
    mode: mode,
    entries: [],
    message: 'Неизвестный режим синхронизации: ' + mode
  };
}
async function ptFetchRemoteLeaderboard(force) {
  if (!force && ptLbRemoteCache.result && Date.now() - ptLbRemoteCache.at < 60000) return ptLbRemoteCache.result;
  let res;
  try {
    res = await ptFetchRemoteLeaderboardFresh();
  } catch (e) {
    res = {
      ok: false,
      attempted: true,
      mode: ptSyncConfig().mode || 'local',
      entries: [],
      message: 'Не удалось связаться с общим лидербордом: ' + e.message
    };
  }
  ptLbRemoteCache = {
    at: Date.now(),
    result: res
  };
  return res;
}
function ptLbCanPush(mode) {
  const cfg = ptSyncConfig();
  if (mode === 'github') return !!ptGithubToken();
  if (mode === 'supabase') return !!(cfg.supabase && cfg.supabase.url && cfg.supabase.anonKey);
  if (mode === 'external') return !!(cfg.external && cfg.external.endpoint);
  return false;
}
async function ptPushLeaderboardEntries(entries) {
  const cfg = ptSyncConfig();
  const mode = cfg.mode || 'local';
  const rows = (entries || []).filter(e => !e.demo).map(e => ptNormalizeLbEntry(e, 'local')).filter(e => e.total > 0 || e.xp > 0 || e.correct > 0).map(e => ({
    name: e.name,
    role: e.role || 'student',
    solved: +e.solved || 0,
    correct: +e.correct || 0,
    total: +e.total || 0,
    accuracy: +e.accuracy || 0,
    xp: +e.xp || 0,
    is_premium: !!e.is_premium
  }));
  if (mode === 'github') {
    if (!ptGithubToken()) throw new Error('Нужен GitHub PAT администратора (поле в админке), чтобы отправить лидерборд');
    const gh = ptGithubCfg();
    await ptGhWriteWithRetry(gh.leaderboardPath, remoteData => {
      const remoteRows = remoteData && Array.isArray(remoteData.entries) ? remoteData.entries.map(r => ptNormalizeLbEntry(r, 'remote')) : [];
      const merged = ptMergeLbEntries(remoteRows, rows);
      return {
        updated_at: new Date().toISOString(),
        entries: merged.filter(e => !e.demo).map(e => ({
          name: e.name,
          role: e.role || 'student',
          solved: +e.solved || 0,
          correct: +e.correct || 0,
          total: +e.total || 0,
          accuracy: +e.accuracy || 0,
          xp: +e.xp || 0,
          is_premium: !!e.is_premium
        }))
      };
    }, 'Update leaderboard via Physics Trainer');
    return {
      ok: true,
      message: 'Лидерборд отправлен в общий банк (GitHub)'
    };
  }
  if (mode === 'supabase') {
    const sb = cfg.supabase || {};
    if (!sb.url || !sb.anonKey) throw new Error('Supabase не настроен в docs/config.js');
    const table = sb.table || 'leaderboard';
    const resp = await fetch(sb.url.replace(/\/+$/, '') + '/rest/v1/' + table, {
      method: 'POST',
      headers: {
        'apikey': sb.anonKey,
        'Authorization': 'Bearer ' + sb.anonKey,
        'Content-Type': 'application/json',
        'Prefer': 'resolution=merge-duplicates,return=minimal'
      },
      body: JSON.stringify(rows)
    });
    if (!resp.ok) throw new Error('Supabase HTTP ' + resp.status);
    return {
      ok: true,
      message: 'Лидерборд отправлен в Supabase'
    };
  }
  if (mode === 'external') {
    const ext = cfg.external || {};
    if (!ext.endpoint) throw new Error('Внешнее хранилище не настроено в docs/config.js');
    const headers = {
      'Content-Type': 'application/json'
    };
    if (ext.apiKey) headers['X-Master-Key'] = ext.apiKey;
    const resp = await fetch(ext.endpoint, {
      method: ext.method || 'PUT',
      headers: headers,
      body: JSON.stringify({
        updated_at: new Date().toISOString(),
        entries: rows
      })
    });
    if (!resp.ok) throw new Error('Внешнее хранилище HTTP ' + resp.status);
    return {
      ok: true,
      message: 'Лидерборд отправлен во внешнее хранилище'
    };
  }
  throw new Error('Синхронизация выключена: режим local (см. docs/config.js)');
}
async function ptGetLeaderboard(force) {
  try {
    ptMigrateUserXp();
  } catch (e) {}
  const local = ptComputeLocalLeaderboard();
  const remoteRes = await ptFetchRemoteLeaderboard(force);
  const mode = remoteRes.mode || ptSyncConfig().mode || 'local';
  const remote = remoteRes.ok ? remoteRes.entries || [] : [];
  let entries = ptMergeLbEntries(remote, local);
  if (!remoteRes.ok) {
    const have = new Set(entries.map(e => ptLbNameKey(e.name)));
    PT_DEMO_LEADERBOARD.forEach(d => {
      const k = ptLbNameKey(d.name);
      if (!have.has(k)) {
        entries.push({
          ...ptNormalizeLbEntry(d, 'demo'),
          demo: true
        });
        have.add(k);
      }
    });
    entries = ptLbSort(entries);
  }
  return {
    mode: mode,
    status: remoteRes.ok ? 'online' : remoteRes.attempted ? 'error' : 'local',
    message: remoteRes.message || '',
    synced_at: remoteRes.updated_at || null,
    can_push: ptLbCanPush(mode),
    entries: entries,
    xp_rules: PT_XP_RULES
  };
}
const ptLocalApi = async (path, opts = {}) => {
  const method = (opts.method || 'GET').toUpperCase();
  let body = {};
  if (opts.body) {
    try {
      body = JSON.parse(opts.body);
    } catch (e) {
      body = {};
    }
  }
  const parts = String(path).split('?');
  const pathname = parts[0];
  const q = new URLSearchParams(parts[1] || '');
  const fail = (status, data) => {
    const err = new Error(data.message || data.error || 'HTTP ' + status);
    err.status = status;
    err.data = data;
    throw err;
  };
  const limitBlocked = name => {
    const info = ptLimitsInfo(name);
    fail(402, {
      error: 'daily_limit',
      message: 'Бесплатный лимит исчерпан: решено ' + info.used_today + ' из ' + FREE_DAILY_LIMIT_STATIC + ' задач на сегодня. Оформите подписку, чтобы продолжить.',
      used_today: info.used_today,
      limit: FREE_DAILY_LIMIT_STATIC,
      remaining: 0,
      pricing_url: '/pricing'
    });
  };

  /* sections */
  if (pathname === '/api/sections' && method === 'GET') {
    await ptEnsureRemoteBank();
    return ptSectionsWithCounts();
  }
  if (pathname === '/api/health' && method === 'GET') {
    const by = {};
    ptAllTasks().forEach(t => {
      const k = taskTypeOf(t);
      by[k] = (by[k] || 0) + 1;
    });
    return {
      ok: true,
      tasks: ptAllTasks().length,
      by_type: by,
      free_daily_limit: FREE_DAILY_LIMIT_STATIC,
      time: new Date().toISOString(),
      static: true
    };
  }
  /* экспорт / импорт пользовательских задач (резервный способ общего банка) */
  if (pathname === '/api/tasks/export-package' && method === 'GET') {
    await ptEnsureRemoteBank();
    const all = ptAllTasks();
    const customTasks = all.filter(t => t.source === 'admin' || String(t.id).startsWith('custom-'));
    return {
      exported_at: new Date().toISOString(),
      tasks: customTasks,
      hidden_ids: LS.get('pt_deleted_tasks', [])
    };
  }
  if (pathname === '/api/tasks/import' && method === 'POST') {
    await ptEnsureRemoteBank();
    const incoming = Array.isArray(body.tasks) ? body.tasks : Array.isArray(body) ? body : [];
    const custom = LS.get('pt_custom_tasks', []);
    let imported = 0,
      skipped = 0;
    const toProcess = incoming.slice(0, 1000);
    skipped += incoming.length - toProcess.length;
    toProcess.forEach((raw, idx) => {
      const v = ptValidateTaskFields(raw);
      if (!v.ok) {
        skipped++;
        return;
      }
      let id = raw.id !== undefined && raw.id !== null && raw.id !== '' ? String(raw.id).slice(0, 80) : 'custom-import-' + Date.now() + '-' + idx;
      if (ptBaseTasks().some(b => String(b.id) === id) || custom.some(c => String(c.id) === id) || ptAllTasks().some(t => String(t.id) === id)) {
        id = 'custom-import-' + Date.now() + '-' + idx + '-' + ptRand(4);
      }
      custom.push(Object.assign({
        id: id
      }, v.fields, {
        source: 'admin'
      }));
      imported++;
    });
    LS.set('pt_custom_tasks', custom);
    if (Array.isArray(body.hidden_ids) && body.hidden_ids.length) {
      const deleted = LS.get('pt_deleted_tasks', []);
      body.hidden_ids.slice(0, 5000).forEach(id => {
        if (typeof id !== 'string' && typeof id !== 'number') return;
        if (!deleted.map(String).includes(String(id))) deleted.push(isNaN(+id) ? id : +id);
      });
      LS.set('pt_deleted_tasks', deleted);
    }
    let synced = 'local',
      syncMsg = 'Импортировано локально';
    try {
      const r = await ptSyncCustomBankToGithub('Import tasks via Physics Trainer admin');
      if (r.ok) {
        synced = 'github';
        syncMsg = 'Импорт отправлен в общий банк (GitHub Pages обновится через 1–2 мин)';
      }
    } catch (e) {
      syncMsg = 'Импортировано локально (GitHub: ' + e.message + ')';
    }
    return {
      ok: true,
      imported: imported,
      skipped: skipped,
      synced: synced,
      syncMessage: syncMsg
    };
  }
  /* tasks list / single */
  const taskMatch = pathname.match(/^\/api\/tasks\/([^/]+)$/);
  if (pathname === '/api/tasks' && method === 'GET') {
    await ptEnsureRemoteBank();
    let list = ptAllTasks().slice();
    const sid = q.get('section_id'),
      num = q.get('exam_number'),
      dif = q.get('difficulty'),
      qq = (q.get('q') || '').toLowerCase();
    if (sid) list = list.filter(t => String(t.section_id) === String(sid));
    if (num) list = list.filter(t => String(t.exam_number) === String(num));
    if (dif) list = list.filter(t => String(t.difficulty) === String(dif));
    if (qq) list = list.filter(t => String(t.question).toLowerCase().includes(qq) || String(t.topic || '').toLowerCase().includes(qq));
    list.sort((a, b) => a.section_id - b.section_id || a.exam_number - b.exam_number || (a.id > b.id ? 1 : -1));
    if (q.get('shuffle') === '1' || q.get('shuffle') === 'true') {
      for (let i = list.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = list[i];
        list[i] = list[j];
        list[j] = tmp;
      }
    }
    const lim = Math.max(1, Math.min(parseInt(q.get('limit') || '200', 10) || 200, 500));
    const secNames = {};
    ptBaseSections().forEach(s => secNames[s.id] = s.name);
    return list.slice(0, lim).map(t => {
      const d = {
        ...t
      };
      d.section_name = d.section_name || secNames[t.section_id] || '';
      d.task_type = taskTypeOf(t);
      d.type = d.task_type;
      delete d.answer;
      delete d.correct_options;
      delete d.solution;
      return d;
    });
  }
  if (taskMatch && method === 'GET') {
    await ptEnsureRemoteBank();
    const t = ptAllTasks().find(x => String(x.id) === String(taskMatch[1]));
    if (!t) fail(404, {
      error: 'task not found'
    });
    const d = {
      ...t
    };
    d.task_type = taskTypeOf(t);
    d.type = d.task_type;
    delete d.answer;
    delete d.correct_options;
    delete d.solution;
    return d;
  }
  if (pathname === '/api/tasks' && method === 'POST') {
    const meCreate = ptCurrentUser();
    if (!meCreate || meCreate.role !== 'admin') fail(403, {
      error: 'Добавление задач доступно только администратору (войдите аккаунтом с ролью admin)'
    });
    const v = ptValidateTaskFields(body);
    if (!v.ok) fail(400, {
      error: v.error
    });
    const existingIds = new Set(ptAllTasks().map(t => String(t.id)));
    let nid = 'custom-' + Date.now() + '-' + ptRand(4);
    while (existingIds.has(nid)) nid = 'custom-' + Date.now() + '-' + ptRand(6);
    const task = Object.assign({
      id: nid
    }, v.fields, {
      source: 'admin'
    });
    const custom = LS.get('pt_custom_tasks', []);
    custom.push(task);
    LS.set('pt_custom_tasks', custom);
    let synced = 'local',
      syncMsg = 'Сохранено локально';
    try {
      const r = await ptSyncCustomBankToGithub('Add task via Physics Trainer admin');
      if (r.ok) {
        synced = 'github';
        syncMsg = 'Отправлено в общий банк (GitHub Pages обновится через 1–2 мин)';
      }
    } catch (e) {
      syncMsg = 'Сохранено локально (GitHub: ' + e.message + ')';
    }
    return {
      ok: true,
      id: task.id,
      task_type: v.fields.task_type,
      correct_options: v.fields.correct_options,
      synced: synced,
      syncMessage: syncMsg
    };
  }
  if (taskMatch && method === 'DELETE') {
    const meDel = ptCurrentUser();
    if (!meDel || meDel.role !== 'admin') fail(403, {
      error: 'Удаление задач доступно только администратору'
    });
    await ptEnsureRemoteBank();
    const id = taskMatch[1];
    const custom = LS.get('pt_custom_tasks', []);
    const kept = custom.filter(t => String(t.id) !== String(id));
    LS.set('pt_custom_tasks', kept);
    ptRemoteBank.tasks = (ptRemoteBank.tasks || []).filter(t => String(t.id) !== String(id));
    const deleted = LS.get('pt_deleted_tasks', []);
    if (!deleted.map(String).includes(String(id))) {
      deleted.push(isNaN(+id) ? id : +id);
      LS.set('pt_deleted_tasks', deleted);
    }
    let synced = 'local',
      syncMsg = 'Удалено локально';
    try {
      const r = await ptSyncCustomBankToGithub('Delete task via Physics Trainer admin');
      if (r.ok) {
        synced = 'github';
        syncMsg = 'Удаление отправлено в общий банк (GitHub Pages обновится через 1–2 мин)';
      }
    } catch (e) {
      syncMsg = 'Удалено локально (GitHub: ' + e.message + ')';
    }
    return {
      ok: true,
      synced: synced,
      syncMessage: syncMsg
    };
  }
  /* check / bulk-check */
  if (pathname === '/api/check' && method === 'POST') {
    const name = ptResolveUserName(body.user);
    await ptEnsureRemoteBank();
    const task = ptAllTasks().find(t => String(t.id) === String(body.task_id));
    if (!task) fail(404, {
      error: 'task not found'
    });
    if (!ptCheckLimit(name, [task.id])) limitBlocked(name);
    const rec = ptRecordAttempt(name, task, body.answer, body.mode || 'training', body.used_hint);
    const corr = String(task.correct_options !== undefined && task.correct_options !== '' ? task.correct_options : task.answer || '');
    const resp = {
      correct: !!rec.is_correct,
      task_id: task.id,
      correct_answer: corr,
      correct_options: corr,
      task_type: taskTypeOf(task),
      unit: task.unit || '',
      xp_gain: rec.xp_gain || 0,
      xp: rec.xp_total || 0,
      xp_total: rec.xp_total || 0
    };
    if ((body.mode || 'training') === 'training') {
      resp.solution = task.solution || '';
      resp.hint = task.hint || '';
    }
    return resp;
  }
  if (pathname === '/api/bulk-check' && method === 'POST') {
    const name = ptResolveUserName(body.user);
    await ptEnsureRemoteBank();
    const items = Array.isArray(body.items) ? body.items : [];
    if (!ptCheckLimit(name, items.map(i => i.task_id))) limitBlocked(name);
    const results = [];
    items.forEach(it => {
      const task = ptAllTasks().find(t => String(t.id) === String(it.task_id));
      if (!task) return;
      const rec = ptRecordAttempt(name, task, it.answer, 'exam', false);
      const corr = String(task.correct_options !== undefined && task.correct_options !== '' ? task.correct_options : task.answer || '');
      results.push({
        task_id: task.id,
        correct: !!rec.is_correct,
        correct_answer: corr,
        correct_options: corr,
        task_type: taskTypeOf(task),
        solution: task.solution || '',
        hint: task.hint || '',
        unit: task.unit || '',
        xp_gain: rec.xp_gain || 0,
        xp: rec.xp_total || 0,
        xp_total: rec.xp_total || 0
      });
    });
    return {
      results: results
    };
  }
  /* stats / limits / reset */
  if (pathname === '/api/stats' && method === 'GET') {
    const name = ptResolveUserName(q.get('user'));
    const attempts = ptUserAttemptsByKey(ptLbNameKey(name));
    const total = attempts.length;
    const corrN = attempts.filter(a => ptAttemptCorrect(a)).length;
    const uniq = new Set(attempts.filter(a => ptAttemptCorrect(a)).map(a => a.task_id)).size;
    const byTask = {};
    attempts.forEach(a => {
      byTask[a.task_id] = Math.max(byTask[a.task_id] || 0, ptAttemptCorrect(a) ? 1 : 0);
    });
    const mastered = Object.values(byTask).filter(v => v === 1).length;
    const per = ptBaseSections().map(s => {
      const mine = attempts.filter(a => a.section_id === s.id);
      const c = mine.filter(a => ptAttemptCorrect(a)).length;
      return {
        section_id: s.id,
        name: s.name,
        icon: s.icon,
        attempts: mine.length,
        correct: c,
        percent: mine.length ? Math.round(1000 * c / mine.length) / 10 : 0
      };
    });
    const hist = attempts.slice().reverse().slice(0, 50).map(a => ({
      ...a
    }));
    const row = ptFindUserByName(name);
    const xpStats = ptComputeXpForAttempts(attempts);
    return {
      user: name,
      total_attempts: total,
      correct_attempts: corrN,
      percent: total ? Math.round(1000 * corrN / total) / 10 : 0,
      unique_solved: uniq,
      mastered: mastered,
      solved: uniq,
      correct: corrN,
      total: total,
      accuracy: total ? Math.round(1000 * corrN / total) / 10 : 0,
      xp: xpStats.xp,
      per_section: per,
      history: hist,
      limits: ptLimitsInfo(name),
      account: ptSessionUserForName(name) ? ptPublicUser(row) : null
    };
  }
  if (pathname === '/api/reset-stats' && method === 'POST') {
    const name = ptResolveUserName(body.user);
    const map = ptAttemptsMap();
    const nameKey = ptLbNameKey(name);
    Object.keys(map).forEach(k => {
      if (ptLbNameKey(k) === nameKey) map[k] = [];
    });
    LS.set('pt_attempts', map);
    try {
      ptSyncUserProfileStats(name);
    } catch (e) {}
    ptSyncFreeCounter(name);
    return {
      ok: true
    };
  }
  if (pathname === '/api/limits' && method === 'GET') {
    const name = ptResolveUserName(q.get('user'));
    return {
      user: name,
      limits: ptLimitsInfo(name),
      account: ptSessionUserForName(name) ? ptPublicUser(ptFindUserByName(name)) : null
    };
  }
  /* auth */
  if (pathname === '/api/auth/register' && method === 'POST') {
    const name = String(body.name || body.username || '').trim().slice(0, 60);
    const password = String(body.password || '');
    if (name.length < 2) fail(400, {
      error: 'Имя пользователя должно быть не короче 2 символов'
    });
    if (password.length < 4) fail(400, {
      error: 'Пароль должен быть не короче 4 символов'
    });
    const users = ptUsers();
    const existing = users.find(u => ptLbNameKey(u.name) === ptLbNameKey(name));
    if (existing && existing.password_hash) fail(409, {
      error: 'Имя «' + existing.name + '» уже занято существующим аккаунтом',
      name_taken: true,
      name: existing.name
    });
    if (!existing) {
      let takenInLb = false;
      try {
        const takenNames = new Set();
        try {
          const rr = await ptFetchRemoteLeaderboard(false);
          if (rr && Array.isArray(rr.entries)) rr.entries.forEach(e => {
            if (e && e.name) takenNames.add(ptLbNameKey(e.name));
          });
        } catch (e) {}
        try {
          (ptComputeLocalLeaderboard() || []).forEach(e => {
            if (e && e.name && e.demo) takenNames.add(ptLbNameKey(e.name));
          });
        } catch (e) {}
        if (takenNames.has(ptLbNameKey(name))) takenInLb = true;
      } catch (e) {}
      if (takenInLb) fail(409, {
        error: 'Имя «' + name + '» уже есть в общем списке лидеров. Возможно, этот аккаунт создан на другом устройстве: в этом браузере его нет, аккаунты локальные и не синхронизируются. Войдите, если пароль подходит здесь, выберите другое имя или импортируйте профиль по коду переноса.',
        name_taken: true,
        name: name
      });
    }
    const hasAdmin = users.some(u => u.role === 'admin');
    const role = hasAdmin ? 'student' : 'admin';
    let user;
    if (existing) {
      existing.password_hash = ptHash(password);
      existing.role = role;
      user = existing;
    } else {
      user = {
        id: Date.now(),
        name: name,
        password_hash: ptHash(password),
        role: role,
        is_premium: false,
        free_tasks_used: 0,
        free_day: '',
        created_at: new Date().toISOString()
      };
      users.push(user);
    }
    ptSaveUsers(users);
    return {
      token: ptMakeSession(user.id),
      user: ptPublicUser(user)
    };
  }
  if (pathname === '/api/auth/login' && method === 'POST') {
    const name = String(body.name || body.username || '').trim().slice(0, 60);
    const user = ptFindUserByName(name);
    if (!user || !user.password_hash) fail(401, {
      error: 'Аккаунт «' + name + '» на этом устройстве не найден. Аккаунты хранятся локально в браузере и не синхронизируются между устройствами: если аккаунт был создан на другом телефоне или компьютере, его здесь нет. Зарегистрируйтесь под другим именем или импортируйте профиль по коду переноса (вкладка «Перенос»).'
    });
    if (ptHash(String(body.password || '')) !== user.password_hash) fail(401, {
      error: 'Неверный пароль для аккаунта «' + user.name + '». Учтите: аккаунты локальные и не синхронизируются между устройствами — пароль от аккаунта с другого устройства здесь не подойдёт. Можно зарегистрироваться под другим именем или перенести профиль кодом переноса (вкладка «Перенос»).'
    });
    return {
      token: ptMakeSession(user.id),
      user: ptPublicUser(user)
    };
  }
  if (pathname === '/api/auth/me' && method === 'GET') {
    const me = ptCurrentUser();
    if (!me) fail(401, {
      error: 'not authenticated'
    });
    return {
      user: ptPublicUser(me),
      limits: ptLimitsInfo(me.name)
    };
  }
  if (pathname === '/api/premium/demo-activate' && method === 'POST') {
    const me = ptCurrentUser();
    if (!me) fail(401, {
      error: 'Войдите в аккаунт, чтобы оформить подписку'
    });
    const users = ptUsers();
    const i = users.findIndex(u => u.id === me.id);
    if (i >= 0) users[i].is_premium = true;
    ptSaveUsers(users);
    const fresh = users[i] || me;
    return {
      ok: true,
      demo: true,
      user: ptPublicUser(fresh),
      limits: ptLimitsInfo(fresh.name)
    };
  }
  /* admin users */
  if (pathname === '/api/admin/users' && method === 'GET') {
    const me = ptCurrentUser();
    if (!me || me.role !== 'admin') fail(403, {
      error: 'Требуются права администратора (войдите аккаунтом с ролью admin)'
    });
    return ptUsers().map(u => {
      const p = ptPublicUser(u);
      p.limits = ptLimitsInfo(u.name, true);
      p.has_password = !!u.password_hash;
      return p;
    });
  }
  const adminUserMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)$/);
  if (adminUserMatch && method === 'POST') {
    const me = ptCurrentUser();
    if (!me || me.role !== 'admin') fail(403, {
      error: 'Требуются права администратора'
    });
    const users = ptUsers();
    const i = users.findIndex(u => String(u.id) === String(adminUserMatch[1]));
    if (i < 0) fail(404, {
      error: 'user not found'
    });
    if ('is_premium' in body) users[i].is_premium = !!body.is_premium;
    if (body.role === 'student' || body.role === 'admin') users[i].role = body.role;
    ptSaveUsers(users);
    return {
      ok: true,
      user: ptPublicUser(users[i])
    };
  }
  /* leaderboard */
  if (pathname === '/api/leaderboard' && method === 'GET') {
    return await ptGetLeaderboard(q.get('force') === '1');
  }
  if (pathname === '/api/leaderboard/push' && method === 'POST') {
    try {
      ptMigrateUserXp();
    } catch (e) {}
    const remoteRes = await ptFetchRemoteLeaderboard(true);
    const remoteEntries = remoteRes.ok ? remoteRes.entries || [] : [];
    const merged = ptMergeLbEntries(remoteEntries, ptComputeLocalLeaderboard());
    try {
      const r = await ptPushLeaderboardEntries(merged);
      ptLbRemoteCache = {
        at: 0,
        result: null
      };
      return {
        ok: true,
        message: r.message,
        entries: merged.filter(e => !e.demo),
        xp_rules: PT_XP_RULES
      };
    } catch (e) {
      fail(502, {
        error: e.message,
        message: e.message
      });
    }
  }
  fail(404, {
    error: 'not found: ' + method + ' ' + pathname
  });
};

/* Full-stack: сначала относительный fetch на Flask-бэкенд (cookie-сессия +
   Bearer из pt_token). JSON-ошибка сервера авторитетна (пробрасываем как есть);
   если сервера нет (GitHub Pages / офлайн) — локальная демо-реализация ptLocalApi. */
const ptServerFetch = async (path, opts = {}) => {
  const method = (opts.method || 'GET').toUpperCase();
  const headers = Object.assign({
    Accept: 'application/json'
  }, opts.headers || {});
  const tok = LS.get('pt_token', '');
  if (tok && !headers.Authorization) headers.Authorization = 'Bearer ' + tok;
  const init = {
    method: method,
    credentials: 'include',
    headers: headers
  };
  if (opts.body && method !== 'GET' && method !== 'HEAD') init.body = opts.body;
  const resp = await fetch(path, init);
  const ct = resp.headers.get('content-type') || '';
  if (ct.indexOf('application/json') < 0) throw new Error('not a server response');
  let data = null;
  try {
    data = await resp.json();
  } catch (e) {
    throw new Error('bad json from server');
  }
  if (!resp.ok) {
    const err = new Error(data && (data.message || data.error) || 'HTTP ' + resp.status);
    err.status = resp.status;
    err.data = data;
    throw err;
  }
  return data;
};
const api = async (path, opts = {}) => {
  try {
    return await ptServerFetch(path, opts);
  } catch (e) {
    if (e && e.status) throw e;
    return ptLocalApi(path, opts);
  }
};
const authHeaders = token => token ? {
  Authorization: `Bearer ${token}`
} : {};
const fmtTime = s => {
  s = Math.max(0, Math.floor(s));
  const m = Math.floor(s / 60),
    ss = s % 60;
  return `${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
};
const DIFF_LABEL = {
  1: 'Базовый',
  2: 'Повышенный',
  3: 'Высокий'
};
const TYPE_LABEL = {
  single: 'Выбор ответа',
  single_choice: 'Выбор одного ответа',
  multiple: 'Несколько ответов',
  multi_choice: 'Несколько ответов',
  numeric: 'Числовой ответ',
  short: 'Краткий ответ'
};
/* канонический тип задачи (task_type в приоритете; легаси single/multiple тоже понимаем) */
const taskTypeOf = t => {
  const v = String(t && (t.task_type || t.type) || 'numeric');
  return v === 'single' ? 'single_choice' : v === 'multiple' ? 'multi_choice' : v;
};
function useLocal(key, init) {
  const [v, setV] = useState(() => {
    try {
      const x = localStorage.getItem(key);
      return x !== null ? JSON.parse(x) : init;
    } catch (e) {
      return init;
    }
  });
  const set = useCallback(nv => {
    setV(prev => {
      const val = typeof nv === 'function' ? nv(prev) : nv;
      try {
        if (val === '' || val === null || val === undefined) {
          localStorage.removeItem(key);
        } else {
          localStorage.setItem(key, JSON.stringify(val));
        }
      } catch (e) {}
      return val;
    });
  }, [key]);
  return [v, set];
}

/* ---------------- small components ---------------- */
function Stars({
  n
}) {
  return /*#__PURE__*/React.createElement("span", {
    title: DIFF_LABEL[n] || '',
    className: "tracking-wide"
  }, [1, 2, 3].map(i => /*#__PURE__*/React.createElement("span", {
    key: i,
    className: i <= n ? 'text-amber-500' : 'text-slate-300 dark:text-slate-600'
  }, "\u2605")));
}
function SectionBadge({
  task,
  sections
}) {
  const sec = (sections || []).find(s => s.id === task.section_id);
  return /*#__PURE__*/React.createElement("span", {
    className: "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 text-xs font-bold"
  }, sec ? `${sec.icon} ${sec.name}` : '');
}

/* ---------------- App ---------------- */
function App() {
  const [dark, setDark] = useLocal('pt_theme', false);
  const [user, setUser] = useLocal('pt_user', 'guest');
  const [token, setToken] = useLocal('pt_token', '');
  const [me, setMe] = useState(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [view, setView] = useState(() => {
    if (typeof location !== 'undefined' && location.pathname.includes('/pricing')) return 'pricing';
    try {
      const a = LS.get(PT_TRIAL_ACTIVE_KEY, null);
      if (a && a.variantId) return 'variant-runner';
    } catch (e) {}
    return 'home';
  });
  const [sections, setSections] = useState([]);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState('');
  const [runnerCfg, setRunnerCfg] = useState(null);
  const [runnerNonce, setRunnerNonce] = useState(0);
  const [trialVariantId, setTrialVariantId] = useState(() => {
    try {
      const a = LS.get(PT_TRIAL_ACTIVE_KEY, null);
      return a && a.variantId ? Number(a.variantId) : null;
    } catch (e) {
      return null;
    }
  });
  const [trialNonce, setTrialNonce] = useState(0);
  const [anonId] = useState(() => {
    try {
      let a = localStorage.getItem('pt_anon');
      if (!a) {
        a = 'anon-' + Math.random().toString(36).slice(2, 12);
        localStorage.setItem('pt_anon', a);
      }
      return a;
    } catch (e) {
      return 'guest';
    }
  });
  /* ключ статистики/лимитов: аккаунт > заданное имя > анонимный id этого браузера */
  const effKey = me?.name || (user && user !== 'guest' ? user : anonId);
  useEffect(() => {
    document.documentElement.classList.toggle('dark', !!dark);
  }, [dark]);
  useEffect(() => {
    try {
      ptLoadGithubPat();
    } catch (e) {}
    try {
      ptMigrateUserXp();
    } catch (e) {}
  }, []); /* при инициализации: PAT + миграция XP из попыток */
  useEffect(() => {
    loadAll();
  }, []);
  useEffect(() => {
    refreshMe();
  }, [token]);
  useEffect(() => {
    if (effKey) loadStats();
  }, [effKey, view]);
  useEffect(() => {
    const onPop = () => {
      if (location.pathname.includes('/pricing')) {
        setView('pricing');
        return;
      }
      try {
        const a = LS.get(PT_TRIAL_ACTIVE_KEY, null);
        if (a && a.variantId) {
          setTrialVariantId(Number(a.variantId));
          setView('variant-runner');
          return;
        }
      } catch (e) {}
      setView('home');
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const showToast = m => {
    setToast(m);
    setTimeout(() => setToast(''), 3200);
  };
  const go = v => {
    setView(v);
    try {
      const base = location.pathname.indexOf('/physics-trainer/') >= 0 ? '/physics-trainer' : '';
      history.pushState({}, '', v === 'pricing' ? base + '/pricing' : base + '/');
    } catch (e) {}
    window.scrollTo({
      top: 0,
      behavior: 'smooth'
    });
  };
  const openTrialVariant = id => {
    const vid = Number(id);
    if (!vid) return;
    setTrialVariantId(vid);
    setTrialNonce(Date.now());
    ptSetActiveTrial(vid, effKey);
    setView('variant-runner');
    window.scrollTo({
      top: 0,
      behavior: 'smooth'
    });
  };
  const restartTrialVariant = id => {
    const vid = Number(id);
    if (!vid) return;
    ptSaveTrialProgress(effKey, vid, null);
    setTrialVariantId(vid);
    setTrialNonce(Date.now());
    ptSetActiveTrial(vid, effKey);
    setView('variant-runner');
    window.scrollTo({
      top: 0,
      behavior: 'smooth'
    });
  };
  async function loadAll() {
    setLoading(true);
    try {
      const secs = await api('/api/sections');
      setSections(secs);
      await loadStats();
    } catch (e) {
      showToast('Сервер недоступен: ' + e.message);
    }
    setLoading(false);
  }
  async function loadStats() {
    try {
      const s = await api(`/api/stats?user=${encodeURIComponent(effKey || 'guest')}`, {
        headers: authHeaders(token)
      });
      setStats(s);
    } catch (e) {}
  }
  async function refreshMe() {
    if (!token) {
      setMe(null);
      return null;
    }
    try {
      const d = await api('/api/auth/me', {
        headers: authHeaders(token)
      });
      setMe(d.user);
      return d.user;
    } catch (e) {
      setMe(null);
      setToken('');
      return null;
    }
  }
  const onAuthSuccess = (tok, usr) => {
    setToken(tok);
    setMe(usr);
    setUser(usr.name);
    setAuthOpen(false);
    showToast(`С возвращением, ${usr.name}!${usr.role === 'admin' ? ' (вы администратор)' : ''}`);
  };
  const [logoutOpen, setLogoutOpen] = useState(false);
  const logout = () => {
    /* Серверная cookie-сессия (HttpOnly) завершается запросом на бэкенд; локально
       удаляем ТОЛЬКО ключ сессии pt_token, pt_github_pat намеренно НЕ очищаем. */
    try {
      api('/api/auth/logout', {
        method: 'POST',
        body: '{}'
      }).catch(() => {});
    } catch (e) {}
    ptClearSessionPreservingPat();
    setToken('');
    setMe(null);
    showToast('Вы вышли из аккаунта');
  };
  const confirmLogout = () => {
    logout();
    setLogoutOpen(false);
    go('home');
  };
  const totalTasks = sections.reduce((a, s) => a + (s.task_count || 0), 0);
  return /*#__PURE__*/React.createElement("div", {
    className: "min-h-screen flex flex-col"
  }, /*#__PURE__*/React.createElement("header", {
    className: "sticky top-0 z-40 backdrop-blur bg-white/80 dark:bg-slate-950/80 border-b border-slate-200 dark:border-slate-800"
  }, /*#__PURE__*/React.createElement("div", {
    className: "max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center gap-3"
  }, /*#__PURE__*/React.createElement("button", {
    onClick: () => setView('home'),
    className: "flex items-center gap-2.5 font-display font-bold text-[15px] sm:text-base"
  }, /*#__PURE__*/React.createElement("span", {
    className: "w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-600 to-violet-600 text-white grid place-items-center text-lg shadow-soft"
  }, "\u269B"), /*#__PURE__*/React.createElement("span", {
    className: "leading-tight text-left"
  }, "\u0422\u0440\u0435\u043D\u0430\u0436\u0451\u0440", /*#__PURE__*/React.createElement("br", {
    className: "sm:hidden"
  }), " ", /*#__PURE__*/React.createElement("span", {
    className: "text-indigo-600 dark:text-indigo-400"
  }, "\u043F\u043E \u0444\u0438\u0437\u0438\u043A\u0435 \u0415\u0413\u042D"))), /*#__PURE__*/React.createElement("nav", {
    className: "ml-auto flex items-center gap-1 sm:gap-2 text-xs sm:text-sm font-bold overflow-x-auto"
  }, [['home', 'Задания'], ['variants', '🧪 Пробные ЕГЭ'], ['stats', 'Статистика'], ['leaders', '🏆 Лидеры'], ['pricing', '👑 Тарифы']].concat(me && me.role === 'admin' ? [['admin', 'Админка']] : []).map(([v, l]) => /*#__PURE__*/React.createElement("button", {
    key: v,
    onClick: () => go(v),
    className: `px-2.5 sm:px-3 py-2 rounded-xl whitespace-nowrap transition ${view === v || v === 'variants' && view === 'variant-runner' || v === 'home' && view === 'runner' ? 'bg-indigo-600 text-white shadow-soft' : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300'}`
  }, l)), me ? /*#__PURE__*/React.createElement("span", {
    className: "flex items-center gap-1.5"
  }, /*#__PURE__*/React.createElement("span", {
    className: `hidden md:inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-xs font-extrabold ${me.is_premium ? 'bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300' : 'bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300'}`,
    title: me.role === 'admin' ? 'Администратор' : me.is_premium ? 'Premium подписка' : 'Бесплатный аккаунт'
  }, me.is_premium ? '👑 ' : '', me.name, me.role === 'admin' ? ' · admin' : ''), /*#__PURE__*/React.createElement("button", {
    onClick: () => setLogoutOpen(true),
    title: "\u0412\u044B\u0439\u0442\u0438",
    className: "px-2.5 py-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500"
  }, "\u0412\u044B\u0439\u0442\u0438")) : /*#__PURE__*/React.createElement("button", {
    onClick: () => setAuthOpen(true),
    className: "px-3 py-2 rounded-xl bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900 font-extrabold transition active:scale-95"
  }, "\u0412\u0445\u043E\u0434"), /*#__PURE__*/React.createElement("button", {
    onClick: () => setDark(!dark),
    title: "\u0422\u0451\u043C\u043D\u0430\u044F / \u0441\u0432\u0435\u0442\u043B\u0430\u044F \u0442\u0435\u043C\u0430",
    className: "w-10 h-10 rounded-xl grid place-items-center hover:bg-slate-100 dark:hover:bg-slate-800 text-lg"
  }, dark ? '☀️' : '🌙')))), /*#__PURE__*/React.createElement("main", {
    className: "flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 py-6 sm:py-8"
  }, view === 'home' && /*#__PURE__*/React.createElement(Home, {
    sections: sections,
    stats: stats,
    loading: loading,
    user: effKey,
    displayName: me ? me.name : user && user !== 'guest' ? user : 'Гость',
    me: me,
    setUser: u => {
      setUser(u);
    },
    onOpenAuth: () => setAuthOpen(true),
    onPricing: () => go('pricing'),
    onOpenLeaders: () => go('leaders'),
    onOpenVariants: () => go('variants'),
    startRunner: cfg => {
      setRunnerCfg(cfg);
      setRunnerNonce(Date.now());
      setView('runner');
    }
  }), view === 'runner' && /*#__PURE__*/React.createElement(Runner, {
    key: runnerNonce,
    cfg: runnerCfg || {},
    user: effKey,
    token: token,
    me: me,
    sections: sections,
    showToast: showToast,
    onExit: () => go('home'),
    onRestart: () => {
      try {
        ptClearExamSession(effKey);
      } catch (e) {}
      setRunnerNonce(Date.now());
    },
    onStats: () => {
      loadStats();
      setView('stats');
    },
    onPremium: () => go('pricing')
  }), view === 'variants' && /*#__PURE__*/React.createElement(VariantsView, {
    user: effKey,
    showToast: showToast,
    onOpenVariant: openTrialVariant,
    onRestartVariant: restartTrialVariant
  }), view === 'variant-runner' && trialVariantId && /*#__PURE__*/React.createElement(VariantRunner, {
    key: trialVariantId + '-' + trialNonce + '-' + effKey,
    variantId: trialVariantId,
    user: effKey,
    sections: sections,
    showToast: showToast,
    onExit: () => {
      ptClearActiveTrial(trialVariantId);
      go('variants');
    },
    onRestart: () => restartTrialVariant(trialVariantId),
    onStats: () => {
      loadStats();
      setView('stats');
    }
  }), view === 'stats' && /*#__PURE__*/React.createElement(StatsView, {
    stats: stats,
    user: effKey,
    setUser: setUser,
    token: token,
    reload: loadStats,
    showToast: showToast,
    goHome: () => go('home'),
    onPricing: () => go('pricing'),
    onOpenLeaders: () => go('leaders')
  }), view === 'pricing' && /*#__PURE__*/React.createElement(PricingView, {
    me: me,
    token: token,
    showToast: showToast,
    onOpenAuth: () => setAuthOpen(true),
    onActivated: () => {
      refreshMe();
      loadStats();
    },
    goHome: () => go('home')
  }), view === 'leaders' && /*#__PURE__*/React.createElement(LeadersView, {
    token: token,
    me: me,
    showToast: showToast,
    goHome: () => go('home')
  }), view === 'admin' && (me && me.role === 'admin' ? /*#__PURE__*/React.createElement(AdminView, {
    sections: sections,
    showToast: showToast,
    me: me,
    authToken: token,
    onOpenAuth: () => setAuthOpen(true)
  }) : /*#__PURE__*/React.createElement(AccessDenied, {
    me: me,
    onGoHome: () => go('home'),
    onOpenAuth: () => setAuthOpen(true)
  }))), /*#__PURE__*/React.createElement("footer", {
    className: "border-t border-slate-200 dark:border-slate-800 py-6 text-center text-xs text-slate-500 dark:text-slate-400 px-4"
  }, "\u0422\u0440\u0435\u043D\u0430\u0436\u0451\u0440 \u043F\u043E \u0444\u0438\u0437\u0438\u043A\u0435 \u0415\u0413\u042D \xB7 ", totalTasks || '180+', " \u0437\u0430\u0434\u0430\u0447 \u0432 \u0431\u0430\u043D\u043A\u0435 \xB7 15 \u043F\u043E\u043B\u043D\u044B\u0445 \u043F\u0440\u043E\u0431\u043D\u044B\u0445 \u0432\u0430\u0440\u0438\u0430\u043D\u0442\u043E\u0432 (390 \u0437\u0430\u0434\u0430\u043D\u0438\u0439) \xB7 \u043D\u043E\u043C\u0435\u0440\u0430 \u0437\u0430\u0434\u0430\u043D\u0438\u0439 1\u201326 \xB7 \u0440\u0435\u0436\u0438\u043C\u044B \xAB\u0422\u0440\u0435\u043D\u0438\u0440\u043E\u0432\u043A\u0430\xBB \u0438 \xAB\u042D\u043A\u0437\u0430\u043C\u0435\u043D\xBB", me?.is_premium ? ' · у вас Premium 👑' : ' · бесплатно 10 задач в день', " \xB7 \u043F\u0440\u043E\u0433\u0440\u0435\u0441\u0441 \u0441\u043E\u0445\u0440\u0430\u043D\u044F\u0435\u0442\u0441\u044F \u0430\u0432\u0442\u043E\u043C\u0430\u0442\u0438\u0447\u0435\u0441\u043A\u0438", /*#__PURE__*/React.createElement("nav", {
    className: "mt-3 flex flex-wrap justify-center gap-x-4 gap-y-1 font-bold"
  }, /*#__PURE__*/React.createElement("a", {
    href: "/about",
    className: "hover:text-indigo-600 dark:hover:text-indigo-400"
  }, "\u041E \u043F\u0440\u043E\u0435\u043A\u0442\u0435"), /*#__PURE__*/React.createElement("a", {
    href: "/privacy",
    className: "hover:text-indigo-600 dark:hover:text-indigo-400"
  }, "\u041F\u043E\u043B\u0438\u0442\u0438\u043A\u0430 \u043A\u043E\u043D\u0444\u0438\u0434\u0435\u043D\u0446\u0438\u0430\u043B\u044C\u043D\u043E\u0441\u0442\u0438"), /*#__PURE__*/React.createElement("a", {
    href: "/terms",
    className: "hover:text-indigo-600 dark:hover:text-indigo-400"
  }, "\u041F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u0442\u0435\u043B\u044C\u0441\u043A\u043E\u0435 \u0441\u043E\u0433\u043B\u0430\u0448\u0435\u043D\u0438\u0435"), /*#__PURE__*/React.createElement("a", {
    href: "/contacts",
    className: "hover:text-indigo-600 dark:hover:text-indigo-400"
  }, "\u041A\u043E\u043D\u0442\u0430\u043A\u0442\u044B"))), logoutOpen && /*#__PURE__*/React.createElement(LogoutConfirm, {
    name: me ? me.name : '',
    onClose: () => setLogoutOpen(false),
    onConfirm: confirmLogout
  }), authOpen && /*#__PURE__*/React.createElement(AuthModal, {
    onClose: () => setAuthOpen(false),
    onSuccess: onAuthSuccess,
    showToast: showToast
  }), toast && /*#__PURE__*/React.createElement("div", {
    className: "fixed bottom-5 left-1/2 -translate-x-1/2 z-50 bg-slate-900 dark:bg-white text-white dark:text-slate-900 px-5 py-3 rounded-2xl shadow-2xl text-sm font-bold pop-in max-w-[92vw] text-center"
  }, toast));
}

/* ---------------- лимит / paywall ---------------- */
function DailyLimitBar({
  limits,
  onPricing
}) {
  if (!limits) return null;
  if (limits.unlimited) return /*#__PURE__*/React.createElement("p", {
    className: "text-sm font-extrabold text-amber-600 dark:text-amber-400 mt-3"
  }, limits.role === 'admin' ? '∞ Без ограничений (администратор)' : '👑 Premium: без дневного лимита');
  const pct = Math.min(100, Math.round(100 * (limits.used_today || 0) / (limits.limit || 10)));
  return /*#__PURE__*/React.createElement("div", {
    className: "mt-3.5"
  }, /*#__PURE__*/React.createElement("div", {
    className: "flex justify-between text-xs font-extrabold"
  }, /*#__PURE__*/React.createElement("span", {
    className: "text-slate-500 dark:text-slate-400"
  }, limits.role === 'guest' ? 'Гостевой режим: осталось ' + (limits.remaining ?? 10) + ' из ' + (limits.limit || 10) + ' задач сегодня' : 'Сегодня бесплатно'), /*#__PURE__*/React.createElement("span", null, limits.used_today, " \u0438\u0437 ", limits.limit, " \u0437\u0430\u0434\u0430\u0447")), /*#__PURE__*/React.createElement("div", {
    className: "h-2.5 bg-slate-100 dark:bg-slate-800 rounded-full mt-1.5 overflow-hidden"
  }, /*#__PURE__*/React.createElement("div", {
    className: `h-full rounded-full transition-all duration-500 ${pct >= 100 ? 'bg-rose-500' : pct >= 70 ? 'bg-amber-500' : 'bg-gradient-to-r from-indigo-500 to-violet-500'}`,
    style: {
      width: pct + '%'
    }
  })), (limits.remaining ?? 10) <= 0 ? /*#__PURE__*/React.createElement("button", {
    onClick: onPricing,
    className: "mt-2.5 text-xs font-extrabold text-rose-600 dark:text-rose-400 hover:underline"
  }, "\u041B\u0438\u043C\u0438\u0442 \u0438\u0441\u0447\u0435\u0440\u043F\u0430\u043D \u2014 \u043E\u0444\u043E\u0440\u043C\u0438\u0442\u044C \u043F\u043E\u0434\u043F\u0438\u0441\u043A\u0443 \uD83D\uDC51") : /*#__PURE__*/React.createElement("button", {
    onClick: onPricing,
    className: "mt-2.5 text-xs font-extrabold text-indigo-600 dark:text-indigo-400 hover:underline"
  }, "\u0411\u0435\u0437 \u043B\u0438\u043C\u0438\u0442\u0430 \u0441 Premium \uD83D\uDC51"));
}
function Paywall({
  used,
  limit,
  onPricing,
  onExit
}) {
  return /*#__PURE__*/React.createElement("div", {
    className: "max-w-lg mx-auto bg-white dark:bg-slate-900 border-2 border-amber-300 dark:border-amber-800 rounded-[28px] p-8 text-center mt-8 fade-up shadow-soft"
  }, /*#__PURE__*/React.createElement("div", {
    className: "text-6xl"
  }, "\uD83D\uDC51"), /*#__PURE__*/React.createElement("h2", {
    className: "font-display font-black text-2xl mt-3"
  }, "\u041E\u0444\u043E\u0440\u043C\u0438\u0442\u0435 \u043F\u043E\u0434\u043F\u0438\u0441\u043A\u0443"), /*#__PURE__*/React.createElement("p", {
    className: "text-slate-500 dark:text-slate-400 font-semibold mt-2"
  }, "\u0411\u0435\u0441\u043F\u043B\u0430\u0442\u043D\u044B\u0439 \u043B\u0438\u043C\u0438\u0442 \u0438\u0441\u0447\u0435\u0440\u043F\u0430\u043D: \u0441\u0435\u0433\u043E\u0434\u043D\u044F \u0440\u0435\u0448\u0435\u043D\u043E ", used ?? limit, " \u0438\u0437 ", limit || 10, " \u0437\u0430\u0434\u0430\u0447. \u0421 Premium \u043B\u0438\u043C\u0438\u0442\u0430 \u043D\u0435\u0442 \u2014 \u0440\u0435\u0448\u0430\u0439\u0442\u0435 \u0441\u043A\u043E\u043B\u044C\u043A\u043E \u0443\u0433\u043E\u0434\u043D\u043E, \u0432 \u043E\u0431\u043E\u0438\u0445 \u0440\u0435\u0436\u0438\u043C\u0430\u0445."), /*#__PURE__*/React.createElement("div", {
    className: "flex flex-col sm:flex-row justify-center gap-3 mt-6"
  }, /*#__PURE__*/React.createElement("button", {
    onClick: onPricing,
    className: "bg-gradient-to-r from-amber-500 to-orange-500 text-white font-display font-bold px-6 py-3.5 rounded-2xl shadow-lg hover:scale-[1.03] active:scale-95 transition"
  }, "\uD83D\uDC51 \u0422\u0430\u0440\u0438\u0444\u044B \u0438 \u043E\u043F\u043B\u0430\u0442\u0430"), /*#__PURE__*/React.createElement("button", {
    onClick: onExit,
    className: "bg-slate-100 dark:bg-slate-800 font-extrabold px-6 py-3.5 rounded-2xl active:scale-95 transition"
  }, "\u2190 \u041D\u0430 \u0433\u043B\u0430\u0432\u043D\u0443\u044E")), /*#__PURE__*/React.createElement("p", {
    className: "text-xs text-slate-400 font-semibold mt-4"
  }, "\u041B\u0438\u043C\u0438\u0442 \u043E\u0431\u043D\u043E\u0432\u043B\u044F\u0435\u0442\u0441\u044F \u043A\u0430\u0436\u0434\u044B\u0439 \u0434\u0435\u043D\u044C \u0432 \u043F\u043E\u043B\u043D\u043E\u0447\u044C (UTC)."));
}

/* ---------------- Home ---------------- */
function Home({
  sections,
  stats,
  loading,
  user,
  displayName,
  me,
  setUser,
  onOpenAuth,
  onPricing,
  onOpenLeaders,
  onOpenVariants,
  startRunner
}) {
  const [sectionId, setSectionId] = useState(null);
  const [examNumber, setExamNumber] = useState(null);
  const [difficulty, setDifficulty] = useState(0);
  const [mode, setMode] = useState('training');
  const [count, setCount] = useState(10);
  const [shuffle, setShuffle] = useState(true);
  const [avail, setAvail] = useState(0);
  const [profileDraft, setProfileDraft] = useState(displayName && displayName !== 'Гость' ? displayName : '');
  const [profileCode, setProfileCode] = useState('');
  const query = useMemo(() => {
    const p = new URLSearchParams();
    if (sectionId) p.set('section_id', sectionId);
    if (examNumber) p.set('exam_number', examNumber);
    if (difficulty) p.set('difficulty', difficulty);
    p.set('shuffle', shuffle ? '1' : '0');
    p.set('limit', 500);
    return p.toString();
  }, [sectionId, examNumber, difficulty, shuffle]);
  useEffect(() => {
    let alive = true;
    api(`/api/tasks?${query}`).then(d => {
      if (alive) setAvail(d.length);
    }).catch(() => {});
    return () => {
      alive = false;
    };
  }, [query]);
  const start = () => {
    startRunner({
      sectionId,
      examNumber,
      difficulty,
      mode,
      count,
      shuffle,
      nonce: Date.now()
    });
  };
  const quickStart = m => startRunner({
    sectionId,
    examNumber,
    difficulty,
    mode: m,
    count: m === 'exam' ? 10 : count,
    shuffle: true,
    nonce: Date.now()
  });
  const perSectionStat = id => (stats?.per_section || []).find(x => x.section_id === id);
  const guestName = !me && displayName && displayName !== 'Гость' ? displayName : '';
  const guestNameTaken = guestName ? !!ptFindUserByName(guestName) : false;
  const exportProfileCode = () => {
    try {
      setProfileCode(ptExportProfileCode(me.name));
    } catch (e) {
      setProfileCode('');
    }
  };
  return /*#__PURE__*/React.createElement("div", {
    className: "space-y-8"
  }, /*#__PURE__*/React.createElement("section", {
    className: "relative overflow-hidden rounded-[28px] bg-gradient-to-br from-indigo-700 via-violet-700 to-fuchsia-700 text-white px-6 py-10 sm:px-10 sm:py-12 grid-bg fade-up"
  }, /*#__PURE__*/React.createElement("div", {
    className: "absolute -right-10 -top-16 text-[220px] opacity-15 select-none pointer-events-none leading-none"
  }, "\u269B"), /*#__PURE__*/React.createElement("div", {
    className: "relative max-w-2xl"
  }, /*#__PURE__*/React.createElement("p", {
    className: "font-display text-[11px] sm:text-xs tracking-[0.25em] uppercase opacity-80"
  }, "\u0415\u0413\u042D \xB7 \u0424\u0438\u0437\u0438\u043A\u0430 \xB7 \u0437\u0430\u0434\u0430\u043D\u0438\u044F 1\u201326"), /*#__PURE__*/React.createElement("h1", {
    className: "font-display font-black text-3xl sm:text-5xl leading-tight mt-3"
  }, "\u0420\u0435\u0448\u0430\u0439. \u041F\u0440\u043E\u0432\u0435\u0440\u044F\u0439.", /*#__PURE__*/React.createElement("br", null), "\u0421\u0434\u0430\u0432\u0430\u0439 \u043D\u0430 \u043C\u0430\u043A\u0441\u0438\u043C\u0443\u043C."), /*#__PURE__*/React.createElement("p", {
    className: "mt-4 text-white/85 font-medium sm:text-lg"
  }, sections.reduce((a, s) => a + (s.task_count || 0), 0) || 480, " \u0437\u0430\u0434\u0430\u0447 \u0441 \u043F\u043E\u0448\u0430\u0433\u043E\u0432\u044B\u043C\u0438 \u0440\u0435\u0448\u0435\u043D\u0438\u044F\u043C\u0438 \u0438 \u043F\u043E\u0434\u0441\u043A\u0430\u0437\u043A\u0430\u043C\u0438: \u043E\u0442 \u043A\u0438\u043D\u0435\u043C\u0430\u0442\u0438\u043A\u0438 \u0434\u043E \u0430\u0441\u0442\u0440\u043E\u0444\u0438\u0437\u0438\u043A\u0438. \u041C\u0433\u043D\u043E\u0432\u0435\u043D\u043D\u0430\u044F \u043F\u0440\u043E\u0432\u0435\u0440\u043A\u0430 \u0432 \u0442\u0440\u0435\u043D\u0438\u0440\u043E\u0432\u043A\u0435 \u2014 \u0447\u0435\u0441\u0442\u043D\u044B\u0439 \u0440\u0435\u0436\u0438\u043C \u044D\u043A\u0437\u0430\u043C\u0435\u043D\u0430 \u0441 \u0442\u0430\u0439\u043C\u0435\u0440\u043E\u043C."), /*#__PURE__*/React.createElement("div", {
    className: "mt-6 flex flex-wrap gap-3"
  }, /*#__PURE__*/React.createElement("button", {
    onClick: () => quickStart('training'),
    className: "bg-white text-indigo-700 font-extrabold px-6 py-3.5 rounded-2xl shadow-xl hover:scale-[1.03] active:scale-95 transition"
  }, "\u25B6 \u0422\u0440\u0435\u043D\u0438\u0440\u043E\u0432\u043A\u0430 \u0441\u0435\u0439\u0447\u0430\u0441"), /*#__PURE__*/React.createElement("button", {
    onClick: () => quickStart('exam'),
    className: "bg-white/15 border border-white/40 backdrop-blur font-extrabold px-6 py-3.5 rounded-2xl hover:bg-white/25 active:scale-95 transition"
  }, "\u23F1 \u042D\u043A\u0437\u0430\u043C\u0435\u043D \xB7 10 \u0437\u0430\u0434\u0430\u0447"), /*#__PURE__*/React.createElement("button", {
    onClick: onOpenVariants,
    className: "bg-white/15 border border-white/40 backdrop-blur font-extrabold px-6 py-3.5 rounded-2xl hover:bg-white/25 active:scale-95 transition"
  }, "\uD83E\uDDEA \u041F\u0440\u043E\u0431\u043D\u044B\u0435 \u0415\u0413\u042D \xB7 15 \u0432\u0430\u0440\u0438\u0430\u043D\u0442\u043E\u0432")), /*#__PURE__*/React.createElement("div", {
    className: "mt-7 flex flex-wrap gap-2 text-xs font-bold"
  }, /*#__PURE__*/React.createElement("span", {
    className: "bg-white/15 rounded-full px-3 py-1.5"
  }, "\uD83D\uDCDA ", sections.reduce((a, s) => a + (s.task_count || 0), 0) || 480, " \u0437\u0430\u0434\u0430\u0447"), /*#__PURE__*/React.createElement("span", {
    className: "bg-white/15 rounded-full px-3 py-1.5"
  }, "\uD83E\uDDE9 5 \u0440\u0430\u0437\u0434\u0435\u043B\u043E\u0432 \xD7 26 \u043D\u043E\u043C\u0435\u0440\u043E\u0432"), /*#__PURE__*/React.createElement("span", {
    className: "bg-white/15 rounded-full px-3 py-1.5"
  }, "\u2705 \u0420\u0435\u0448\u0435\u043D\u043E \u0432\u0435\u0440\u043D\u043E: ", stats?.mastered || 0), /*#__PURE__*/React.createElement("span", {
    className: "bg-white/15 rounded-full px-3 py-1.5"
  }, "\uD83C\uDFAF \u0422\u043E\u0447\u043D\u043E\u0441\u0442\u044C: ", stats?.percent || 0, "%")))), /*#__PURE__*/React.createElement("section", {
    className: "grid md:grid-cols-5 gap-4 fade-up",
    style: {
      animationDelay: '.05s'
    }
  }, /*#__PURE__*/React.createElement("div", {
    className: "md:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-5 shadow-sm"
  }, me ? /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("label", {
    className: "text-xs font-extrabold uppercase tracking-wider text-slate-400"
  }, "\u0412\u0430\u0448 \u0430\u043A\u043A\u0430\u0443\u043D\u0442"), /*#__PURE__*/React.createElement("div", {
    className: "font-display font-bold text-lg mt-2"
  }, me.is_premium ? '👑 ' : '', me.name, " ", /*#__PURE__*/React.createElement("span", {
    className: "text-xs font-sans font-extrabold bg-indigo-50 dark:bg-indigo-950 text-indigo-600 dark:text-indigo-300 px-2 py-1 rounded-full align-middle"
  }, me.role === 'admin' ? 'администратор' : me.is_premium ? 'Premium' : 'student')), /*#__PURE__*/React.createElement(DailyLimitBar, {
    limits: stats?.limits,
    onPricing: onPricing
  }), /*#__PURE__*/React.createElement("button", {
    onClick: exportProfileCode,
    className: "mt-3 text-xs font-extrabold text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-950 border border-indigo-200 dark:border-indigo-900 px-3.5 py-2 rounded-xl active:scale-95 transition"
  }, "\uD83D\uDD11 \u041A\u043E\u0434 \u043F\u0435\u0440\u0435\u043D\u043E\u0441\u0430 \u043F\u0440\u043E\u0444\u0438\u043B\u044F"), profileCode && /*#__PURE__*/React.createElement("div", {
    className: "mt-2.5 fade-up"
  }, /*#__PURE__*/React.createElement("textarea", {
    readOnly: true,
    value: profileCode,
    rows: "3",
    onFocus: e => e.target.select(),
    className: "w-full text-[11px] font-mono bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 outline-none break-all"
  }), /*#__PURE__*/React.createElement("p", {
    className: "text-[11px] text-slate-400 font-semibold mt-1"
  }, "\u0421\u043A\u043E\u043F\u0438\u0440\u0443\u0439\u0442\u0435 \u043A\u043E\u0434 \u0446\u0435\u043B\u0438\u043A\u043E\u043C \u0438 \u0432\u0441\u0442\u0430\u0432\u044C\u0442\u0435 \u043D\u0430 \u0434\u0440\u0443\u0433\u043E\u043C \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u0435 \u0432\u043E \u0432\u043A\u043B\u0430\u0434\u043A\u0435 \xAB\u041F\u0435\u0440\u0435\u043D\u043E\u0441\xBB \u043E\u043A\u043D\u0430 \u0432\u0445\u043E\u0434\u0430 \u2014 \u043F\u0440\u043E\u0433\u0440\u0435\u0441\u0441 \u0438 \u0430\u043A\u043A\u0430\u0443\u043D\u0442 \u043F\u043E\u044F\u0432\u044F\u0442\u0441\u044F \u0442\u0430\u043C."))) : /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("label", {
    className: "text-xs font-extrabold uppercase tracking-wider text-slate-400"
  }, "\u041F\u0440\u043E\u0444\u0438\u043B\u044C \u0438 \u0434\u043D\u0435\u0432\u043D\u043E\u0439 \u043B\u0438\u043C\u0438\u0442"), /*#__PURE__*/React.createElement("div", {
    className: "flex gap-2 mt-2.5"
  }, /*#__PURE__*/React.createElement("input", {
    value: profileDraft,
    onChange: e => setProfileDraft(e.target.value),
    onKeyDown: e => {
      if (e.key === 'Enter') setUser((profileDraft.trim() || 'guest').slice(0, 60));
    },
    placeholder: "\u041D\u0430\u043F\u0440\u0438\u043C\u0435\u0440: anna",
    className: "flex-1 min-w-0 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3.5 py-2.5 font-bold outline-none focus:ring-2 ring-indigo-500"
  }), /*#__PURE__*/React.createElement("button", {
    onClick: () => setUser((profileDraft.trim() || 'guest').slice(0, 60)),
    className: "bg-indigo-600 hover:bg-indigo-500 text-white font-extrabold px-4 rounded-xl active:scale-95 transition"
  }, "OK")), /*#__PURE__*/React.createElement(DailyLimitBar, {
    limits: stats?.limits,
    onPricing: onPricing
  }), guestNameTaken ? /*#__PURE__*/React.createElement("div", {
    className: "mt-3 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 rounded-2xl p-3.5 text-sm font-semibold fade-up"
  }, "\u26A0 \u0418\u043C\u044F \xAB", guestName, "\xBB \u0443\u0436\u0435 \u0437\u0430\u043D\u044F\u0442\u043E \u0437\u0430\u0440\u0435\u0433\u0438\u0441\u0442\u0440\u0438\u0440\u043E\u0432\u0430\u043D\u043D\u044B\u043C \u0430\u043A\u043A\u0430\u0443\u043D\u0442\u043E\u043C. \u0413\u043E\u0441\u0442\u0435\u0432\u043E\u0439 \u043D\u0438\u043A\u043D\u0435\u0439\u043C \u043D\u0435 \u0434\u0430\u0451\u0442 \u043F\u0440\u0430\u0432 \u044D\u0442\u043E\u0433\u043E \u0430\u043A\u043A\u0430\u0443\u043D\u0442\u0430: \u0432\u044B \u043E\u0441\u0442\u0430\u0451\u0442\u0435\u0441\u044C \u0433\u043E\u0441\u0442\u0435\u043C \u0441 \u043E\u0431\u044B\u0447\u043D\u044B\u043C \u043B\u0438\u043C\u0438\u0442\u043E\u043C, \u0430 \u043F\u0440\u0430\u0432\u0430 \u043F\u043E\u044F\u0432\u044F\u0442\u0441\u044F \u0442\u043E\u043B\u044C\u043A\u043E \u043F\u043E\u0441\u043B\u0435 \u0432\u0445\u043E\u0434\u0430 \u043F\u043E \u043F\u0430\u0440\u043E\u043B\u044E.", /*#__PURE__*/React.createElement("div", {
    className: "flex gap-2 mt-2.5 flex-wrap"
  }, /*#__PURE__*/React.createElement("button", {
    type: "button",
    onClick: onOpenAuth,
    className: "bg-indigo-600 text-white text-xs font-extrabold px-3.5 py-2 rounded-xl active:scale-95 transition"
  }, "\u0412\u043E\u0439\u0442\u0438 \u0432 \u0441\u0443\u0449\u0435\u0441\u0442\u0432\u0443\u044E\u0449\u0438\u0439 \u0430\u043A\u043A\u0430\u0443\u043D\u0442"), /*#__PURE__*/React.createElement("button", {
    type: "button",
    onClick: () => {
      setProfileDraft('');
      setUser('guest');
    },
    className: "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-extrabold px-3.5 py-2 rounded-xl active:scale-95 transition"
  }, "\u0412\u044B\u0431\u0440\u0430\u0442\u044C \u0434\u0440\u0443\u0433\u043E\u0435 \u0438\u043C\u044F"))) : /*#__PURE__*/React.createElement("p", {
    className: "text-xs text-slate-500 dark:text-slate-400 mt-3 font-medium"
  }, "\u0421\u0435\u0439\u0447\u0430\u0441 \u0432\u044B \u0433\u043E\u0441\u0442\u044C", guestName ? ' «' + guestName + '»' : '', " (\u0431\u0435\u0437 \u0430\u043A\u043A\u0430\u0443\u043D\u0442\u0430): \u043E\u0441\u0442\u0430\u043B\u043E\u0441\u044C ", stats?.limits?.remaining ?? 10, " \u0438\u0437 10 \u0437\u0430\u0434\u0430\u0447 \u0441\u0435\u0433\u043E\u0434\u043D\u044F. \u041D\u0438\u043A\u043D\u0435\u0439\u043C \u043D\u0435 \u0434\u0430\u0451\u0442 \u043F\u0440\u0430\u0432 \u0430\u043A\u043A\u0430\u0443\u043D\u0442\u0430 \u2014 ", /*#__PURE__*/React.createElement("button", {
    onClick: onOpenAuth,
    className: "text-indigo-600 dark:text-indigo-400 font-extrabold hover:underline"
  }, "\u0432\u043E\u0439\u0434\u0438\u0442\u0435"), " \u0438\u043B\u0438 ", /*#__PURE__*/React.createElement("button", {
    onClick: onOpenAuth,
    className: "text-indigo-600 dark:text-indigo-400 font-extrabold hover:underline"
  }, "\u0437\u0430\u0440\u0435\u0433\u0438\u0441\u0442\u0440\u0438\u0440\u0443\u0439\u0442\u0435\u0441\u044C"), ", \u0447\u0442\u043E\u0431\u044B \u043F\u0440\u043E\u0433\u0440\u0435\u0441\u0441 \u0438 Premium \u043F\u0440\u0438\u0432\u044F\u0437\u0430\u043B\u0438\u0441\u044C \u043A \u0430\u043A\u043A\u0430\u0443\u043D\u0442\u0443."))), /*#__PURE__*/React.createElement("div", {
    className: "md:col-span-3 grid sm:grid-cols-2 gap-4"
  }, /*#__PURE__*/React.createElement("button", {
    onClick: () => setMode('training'),
    className: `text-left rounded-3xl p-5 border-2 transition active:scale-[.98] ${mode === 'training' ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/60 shadow-soft' : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-indigo-300'}`
  }, /*#__PURE__*/React.createElement("div", {
    className: "text-2xl"
  }, "\uD83C\uDF93"), /*#__PURE__*/React.createElement("div", {
    className: "font-display font-bold mt-1.5"
  }, "\u0422\u0440\u0435\u043D\u0438\u0440\u043E\u0432\u043A\u0430"), /*#__PURE__*/React.createElement("p", {
    className: "text-sm text-slate-500 dark:text-slate-400 font-medium mt-1"
  }, "\u041F\u0440\u043E\u0432\u0435\u0440\u043A\u0430 \u0441\u0440\u0430\u0437\u0443 \u043F\u043E\u0441\u043B\u0435 \u043E\u0442\u0432\u0435\u0442\u0430, \u043F\u043E\u0434\u0441\u043A\u0430\u0437\u043A\u0430 \u043F\u043E \u043A\u043D\u043E\u043F\u043A\u0435, \u0440\u0435\u0448\u0435\u043D\u0438\u0435 \u2014 \u043F\u043E\u0441\u043B\u0435 \u043F\u043E\u043F\u044B\u0442\u043A\u0438. \u0418\u0434\u0435\u0430\u043B\u044C\u043D\u043E \u0434\u043B\u044F \u0440\u0430\u0437\u0431\u043E\u0440\u0430 \u0442\u0435\u043C."), mode === 'training' && /*#__PURE__*/React.createElement("span", {
    className: "inline-block mt-3 text-xs font-extrabold bg-indigo-600 text-white px-2.5 py-1 rounded-full"
  }, "\u0412\u042B\u0411\u0420\u0410\u041D")), /*#__PURE__*/React.createElement("button", {
    onClick: () => setMode('exam'),
    className: `text-left rounded-3xl p-5 border-2 transition active:scale-[.98] ${mode === 'exam' ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/60 shadow-soft' : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-indigo-300'}`
  }, /*#__PURE__*/React.createElement("div", {
    className: "text-2xl"
  }, "\uD83D\uDCDD"), /*#__PURE__*/React.createElement("div", {
    className: "font-display font-bold mt-1.5"
  }, "\u042D\u043A\u0437\u0430\u043C\u0435\u043D"), /*#__PURE__*/React.createElement("p", {
    className: "text-sm text-slate-500 dark:text-slate-400 font-medium mt-1"
  }, "\u0411\u0435\u0437 \u043F\u043E\u0434\u0441\u043A\u0430\u0437\u043E\u043A \u0438 \u043C\u0433\u043D\u043E\u0432\u0435\u043D\u043D\u043E\u0439 \u043F\u0440\u043E\u0432\u0435\u0440\u043A\u0438, \u0441 \u0442\u0430\u0439\u043C\u0435\u0440\u043E\u043C. \u0420\u0430\u0437\u0431\u043E\u0440 \u0432\u0441\u0435\u0445 \u0437\u0430\u0434\u0430\u0447 \u2014 \u0432 \u043A\u043E\u043D\u0446\u0435. \u041A\u0430\u043A \u043D\u0430 \u043D\u0430\u0441\u0442\u043E\u044F\u0449\u0435\u043C \u0415\u0413\u042D."), mode === 'exam' && /*#__PURE__*/React.createElement("span", {
    className: "inline-block mt-3 text-xs font-extrabold bg-indigo-600 text-white px-2.5 py-1 rounded-full"
  }, "\u0412\u042B\u0411\u0420\u0410\u041D")))), /*#__PURE__*/React.createElement(LeaderboardTeaser, {
    onOpenLeaders: onOpenLeaders
  }), /*#__PURE__*/React.createElement("section", null, /*#__PURE__*/React.createElement("div", {
    className: "flex items-end justify-between flex-wrap gap-3"
  }, /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("h2", {
    className: "font-display font-bold text-xl sm:text-2xl"
  }, "\u0420\u0430\u0437\u0434\u0435\u043B\u044B \u0444\u0438\u0437\u0438\u043A\u0438"), /*#__PURE__*/React.createElement("p", {
    className: "text-sm text-slate-500 dark:text-slate-400 font-medium mt-1"
  }, "\u041D\u0430\u0436\u043C\u0438\u0442\u0435 \u043D\u0430 \u0440\u0430\u0437\u0434\u0435\u043B, \u0447\u0442\u043E\u0431\u044B \u0444\u0438\u043B\u044C\u0442\u0440\u043E\u0432\u0430\u0442\u044C \u0437\u0430\u0434\u0430\u043D\u0438\u044F. \u041F\u043E\u0432\u0442\u043E\u0440\u043D\u043E\u0435 \u043D\u0430\u0436\u0430\u0442\u0438\u0435 \u2014 \u0441\u0431\u0440\u043E\u0441.")), sectionId && /*#__PURE__*/React.createElement("button", {
    onClick: () => setSectionId(null),
    className: "text-sm font-extrabold text-indigo-600 dark:text-indigo-400 hover:underline"
  }, "\u0421\u0431\u0440\u043E\u0441\u0438\u0442\u044C \u0444\u0438\u043B\u044C\u0442\u0440 \u2715")), loading ? /*#__PURE__*/React.createElement("div", {
    className: "mt-5 text-slate-400 font-bold"
  }, "\u0417\u0430\u0433\u0440\u0443\u0437\u043A\u0430 \u0440\u0430\u0437\u0434\u0435\u043B\u043E\u0432\u2026") : /*#__PURE__*/React.createElement("div", {
    className: "grid sm:grid-cols-2 lg:grid-cols-3 gap-4 mt-5"
  }, sections.map((s, i) => {
    const st = perSectionStat(s.id);
    const active = sectionId === s.id;
    return /*#__PURE__*/React.createElement("button", {
      key: s.id,
      onClick: () => setSectionId(active ? null : s.id),
      className: `fade-up text-left bg-white dark:bg-slate-900 border-2 rounded-3xl p-5 transition hover:-translate-y-0.5 hover:shadow-soft ${active ? 'border-indigo-500 shadow-soft' : 'border-slate-200 dark:border-slate-800'}`,
      style: {
        animationDelay: `${i * 0.05}s`
      }
    }, /*#__PURE__*/React.createElement("div", {
      className: "flex items-start justify-between gap-3"
    }, /*#__PURE__*/React.createElement("span", {
      className: "w-12 h-12 rounded-2xl bg-gradient-to-br from-indigo-100 to-violet-100 dark:from-indigo-950 dark:to-violet-950 grid place-items-center text-2xl"
    }, s.icon || '📘'), active && /*#__PURE__*/React.createElement("span", {
      className: "text-[11px] font-extrabold bg-indigo-600 text-white px-2 py-1 rounded-full"
    }, "\u0412\u042B\u0411\u0420\u0410\u041D")), /*#__PURE__*/React.createElement("div", {
      className: "font-display font-bold mt-3 leading-snug"
    }, s.name), /*#__PURE__*/React.createElement("p", {
      className: "text-sm text-slate-500 dark:text-slate-400 font-medium mt-1 min-h-[40px]"
    }, s.description), /*#__PURE__*/React.createElement("div", {
      className: "flex gap-2 mt-3 text-xs font-extrabold text-slate-500 dark:text-slate-400"
    }, /*#__PURE__*/React.createElement("span", {
      className: "bg-slate-100 dark:bg-slate-800 rounded-full px-2.5 py-1"
    }, s.task_count, " \u0437\u0430\u0434\u0430\u0447"), /*#__PURE__*/React.createElement("span", {
      className: "bg-slate-100 dark:bg-slate-800 rounded-full px-2.5 py-1"
    }, "\u043D\u043E\u043C\u0435\u0440\u0430 1\u201326"), st && st.attempts > 0 && /*#__PURE__*/React.createElement("span", {
      className: "bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 rounded-full px-2.5 py-1"
    }, st.percent, "% \u0432\u0435\u0440\u043D\u043E")), st && st.attempts > 0 && /*#__PURE__*/React.createElement("div", {
      className: "h-2 bg-slate-100 dark:bg-slate-800 rounded-full mt-3 overflow-hidden"
    }, /*#__PURE__*/React.createElement("div", {
      className: "h-full bg-gradient-to-r from-indigo-500 to-violet-500 rounded-full transition-all",
      style: {
        width: Math.min(100, st.percent) + '%'
      }
    })));
  }))), /*#__PURE__*/React.createElement("section", {
    className: "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-5 sm:p-7 shadow-sm"
  }, /*#__PURE__*/React.createElement("h2", {
    className: "font-display font-bold text-xl sm:text-2xl"
  }, "\u041D\u043E\u043C\u0435\u0440 \u0437\u0430\u0434\u0430\u043D\u0438\u044F \u0415\u0413\u042D"), /*#__PURE__*/React.createElement("p", {
    className: "text-sm text-slate-500 dark:text-slate-400 font-medium mt-1"
  }, "\u041A\u043E\u043D\u043A\u0440\u0435\u0442\u043D\u044B\u0439 \u043D\u043E\u043C\u0435\u0440 \u0438\u043B\u0438 \u0432\u0435\u0441\u044C \u0440\u0430\u0437\u0434\u0435\u043B \u043F\u043E\u0434\u0440\u044F\u0434. \u041A\u0430\u0436\u0434\u044B\u0439 \u043D\u043E\u043C\u0435\u0440 \u043F\u0440\u0435\u0434\u0441\u0442\u0430\u0432\u043B\u0435\u043D \u0437\u0430\u0434\u0430\u0447\u0430\u043C\u0438 \u0438\u0437 \u0432\u0441\u0435\u0445 \u0440\u0430\u0437\u0434\u0435\u043B\u043E\u0432."), /*#__PURE__*/React.createElement("div", {
    className: "grid grid-cols-6 sm:grid-cols-10 lg:grid-cols-15 gap-2 mt-5",
    style: {
      gridTemplateColumns: 'repeat(auto-fill,minmax(52px,1fr))'
    }
  }, Array.from({
    length: 26
  }, (_, i) => i + 1).map(n => /*#__PURE__*/React.createElement("button", {
    key: n,
    onClick: () => setExamNumber(examNumber === n ? null : n),
    className: `py-3 rounded-2xl font-display font-bold text-sm transition active:scale-90 ${examNumber === n ? 'bg-indigo-600 text-white shadow-soft' : 'bg-slate-100 dark:bg-slate-800 hover:bg-indigo-100 dark:hover:bg-indigo-950 hover:text-indigo-700 dark:hover:text-indigo-300'}`
  }, n))), /*#__PURE__*/React.createElement("div", {
    className: "grid sm:grid-cols-4 gap-3 mt-6"
  }, /*#__PURE__*/React.createElement("label", {
    className: "block"
  }, /*#__PURE__*/React.createElement("span", {
    className: "text-xs font-extrabold uppercase tracking-wide text-slate-400"
  }, "\u0421\u043B\u043E\u0436\u043D\u043E\u0441\u0442\u044C"), /*#__PURE__*/React.createElement("select", {
    value: difficulty,
    onChange: e => setDifficulty(+e.target.value),
    className: "mt-1.5 w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-3 font-bold outline-none focus:ring-2 ring-indigo-500"
  }, /*#__PURE__*/React.createElement("option", {
    value: 0
  }, "\u041B\u044E\u0431\u0430\u044F"), /*#__PURE__*/React.createElement("option", {
    value: 1
  }, "\u2605 \u0411\u0430\u0437\u043E\u0432\u044B\u0439"), /*#__PURE__*/React.createElement("option", {
    value: 2
  }, "\u2605\u2605 \u041F\u043E\u0432\u044B\u0448\u0435\u043D\u043D\u044B\u0439"), /*#__PURE__*/React.createElement("option", {
    value: 3
  }, "\u2605\u2605\u2605 \u0412\u044B\u0441\u043E\u043A\u0438\u0439"))), /*#__PURE__*/React.createElement("label", {
    className: "block"
  }, /*#__PURE__*/React.createElement("span", {
    className: "text-xs font-extrabold uppercase tracking-wide text-slate-400"
  }, "\u041A\u043E\u043B\u0438\u0447\u0435\u0441\u0442\u0432\u043E \u0437\u0430\u0434\u0430\u0447"), /*#__PURE__*/React.createElement("select", {
    value: count,
    onChange: e => setCount(+e.target.value),
    className: "mt-1.5 w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-3 font-bold outline-none focus:ring-2 ring-indigo-500"
  }, [5, 10, 15, 20, 30].map(n => /*#__PURE__*/React.createElement("option", {
    key: n,
    value: n
  }, n, " \u0437\u0430\u0434\u0430\u0447")))), /*#__PURE__*/React.createElement("label", {
    className: "flex items-center gap-3 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-2xl px-4 py-3 cursor-pointer select-none mt-0 sm:mt-6"
  }, /*#__PURE__*/React.createElement("input", {
    type: "checkbox",
    checked: shuffle,
    onChange: e => setShuffle(e.target.checked),
    className: "w-5 h-5 accent-indigo-600"
  }), /*#__PURE__*/React.createElement("span", {
    className: "font-bold text-sm"
  }, "\u0421\u043B\u0443\u0447\u0430\u0439\u043D\u044B\u0439 \u043F\u043E\u0440\u044F\u0434\u043E\u043A")), /*#__PURE__*/React.createElement("div", {
    className: "flex items-end"
  }, /*#__PURE__*/React.createElement("button", {
    onClick: start,
    disabled: !avail,
    className: "w-full bg-gradient-to-r from-indigo-600 to-violet-600 text-white font-display font-bold py-3.5 rounded-2xl shadow-soft hover:scale-[1.02] active:scale-95 transition disabled:opacity-40 disabled:scale-100"
  }, "\u041D\u0430\u0447\u0430\u0442\u044C \xB7 ", mode === 'training' ? 'тренировка' : 'экзамен', /*#__PURE__*/React.createElement("span", {
    className: "block text-[11px] font-sans font-bold opacity-80 mt-0.5"
  }, "\u0434\u043E\u0441\u0442\u0443\u043F\u043D\u043E \u0437\u0430\u0434\u0430\u0447: ", avail)))), /*#__PURE__*/React.createElement("p", {
    className: "text-xs text-slate-400 font-semibold mt-4"
  }, "\uD83D\uDCA1 \u0415\u0434\u0438\u043D\u0438\u0446\u044B \u0438\u0437\u043C\u0435\u0440\u0435\u043D\u0438\u044F \u0443\u0447\u0438\u0442\u044B\u0432\u0430\u044E\u0442\u0441\u044F: \u0434\u043B\u044F \u0447\u0438\u0441\u043B\u043E\u0432\u044B\u0445 \u043E\u0442\u0432\u0435\u0442\u043E\u0432 \u0434\u043E\u043F\u0443\u0441\u0442\u0438\u043C\u0430 \u043F\u043E\u0433\u0440\u0435\u0448\u043D\u043E\u0441\u0442\u044C (\u043E\u0431\u044B\u0447\u043D\u043E 2%, \u0434\u043B\u044F \u03C0-\u0437\u0430\u0434\u0430\u0447 \u2014 5%). \u0412\u0432\u043E\u0434\u0438\u0442\u0435 \u0447\u0438\u0441\u043B\u043E \u0441 \u0435\u0434\u0438\u043D\u0438\u0446\u0435\u0439 \u0438\u043B\u0438 \u0431\u0435\u0437 \u2014 \u0440\u0430\u0437\u0431\u0435\u0440\u0451\u0442\u0441\u044F \u043F\u0430\u0440\u0441\u0435\u0440.")));
}

/* ---- персист сессии обычного экзамена: очередь/ответы/дедлайн переживают перезагрузку ---- */
const PT_EXAM_SESSION_KEY = 'pt_exam_session_v1';
function ptGetExamSession(user) {
  try {
    const all = LS.get(PT_EXAM_SESSION_KEY, {});
    return all && all[String(user || 'guest')] || null;
  } catch (e) {
    return null;
  }
}
function ptSaveExamSession(user, sess) {
  try {
    const all = LS.get(PT_EXAM_SESSION_KEY, {});
    all[String(user || 'guest')] = sess;
    LS.set(PT_EXAM_SESSION_KEY, all);
  } catch (e) {}
}
function ptClearExamSession(user) {
  try {
    const all = LS.get(PT_EXAM_SESSION_KEY, {});
    delete all[String(user || 'guest')];
    LS.set(PT_EXAM_SESSION_KEY, all);
  } catch (e) {}
}
function ptExamCfgSig(cfg) {
  return JSON.stringify({
    m: cfg.mode || 'training',
    s: cfg.sectionId || '',
    n: cfg.examNumber || '',
    d: cfg.difficulty || '',
    c: cfg.count || ''
  });
}

/* ---------------- Runner ---------------- */
function Runner({
  cfg,
  user,
  token,
  me,
  sections,
  showToast,
  onExit,
  onStats,
  onRestart,
  onPremium
}) {
  const [queue, setQueue] = useState(null);
  const [idx, setIdx] = useState(0);
  const [answers, setAnswers] = useState({}); // taskId -> answer string/value
  const [checked, setChecked] = useState({}); // training: taskId -> {correct, correct_answer, solution}
  const [hintUsed, setHintUsed] = useState({});
  const [showHint, setShowHint] = useState({});
  const [examResults, setExamResults] = useState(null);
  const [timeLeft, setTimeLeft] = useState(null);
  const [deadline, setDeadline] = useState(null);
  const deadlineRef = useRef(null);
  const examFinishingRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [loadErr, setLoadErr] = useState('');
  const [paywall, setPaywall] = useState(null); // {used, limit} когда бесплатный лимит исчерпан

  const isExam = cfg.mode === 'exam';
  const task = queue ? queue[idx] : null;
  useEffect(() => {
    loadQueue();
  }, []);
  useEffect(() => {
    deadlineRef.current = deadline;
  }, [deadline]);
  useEffect(() => {
    if (!isExam || examResults || !queue || !deadline) return;
    const tick = () => {
      const left = Math.max(0, Math.ceil((deadlineRef.current - Date.now()) / 1000));
      setTimeLeft(left);
      if (left <= 0 && !examFinishingRef.current) {
        examFinishingRef.current = true;
        finishExam(true);
      }
    };
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
    // eslint-disable-next-line
  }, [queue, deadline, examResults]);
  useEffect(() => {
    if (!isExam || examResults || !queue || !queue.length || !deadline) return;
    ptSaveExamSession(user, {
      sig: ptExamCfgSig(cfg),
      ids: queue.map(t => t.id),
      answers: answers,
      idx: idx,
      deadline: deadline,
      savedAt: Date.now()
    });
  }, [isExam, examResults, queue, answers, idx, deadline, user]);
  const exitRunner = () => {
    try {
      ptClearExamSession(user);
    } catch (e) {}
    onExit();
  };
  async function loadQueue() {
    try {
      if (isExam) {
        try {
          const saved = ptGetExamSession(user);
          if (saved && saved.sig === ptExamCfgSig(cfg) && saved.deadline && Date.now() < saved.deadline && Array.isArray(saved.ids) && saved.ids.length) {
            await ptEnsureRemoteBank();
            const byId = new Map(ptAllTasks().map(t => [String(t.id), t]));
            const restoredQ = saved.ids.map(id => byId.get(String(id))).filter(Boolean);
            if (restoredQ.length) {
              setQueue(restoredQ);
              setAnswers(saved.answers || {});
              setIdx(Math.min(Math.max(0, Number(saved.idx) || 0), restoredQ.length - 1));
              setDeadline(saved.deadline);
              setTimeLeft(Math.max(0, Math.ceil((saved.deadline - Date.now()) / 1000)));
              return;
            }
          }
          if (saved) ptClearExamSession(user);
        } catch (e) {/* восстановление не удалось — обычная загрузка */}
      }
      // дневной лимит: сначала узнаём остаток бесплатных задач
      let remaining = null;
      try {
        const lim = await api(`/api/limits?user=${encodeURIComponent(user || 'guest')}`, {
          headers: authHeaders(token)
        });
        const L = lim.limits || {};
        if (!L.unlimited) {
          remaining = L.remaining !== null && L.remaining !== undefined ? L.remaining : Math.max(0, (L.limit || 10) - (L.used_today || 0));
          if (remaining <= 0) {
            setPaywall({
              used: L.used_today || 0,
              limit: L.limit || 10
            });
            setQueue([]);
            return;
          }
        }
      } catch (e) {/* лимиты недоступны — не блокируем, сервер всё равно проверит */}
      const p = new URLSearchParams();
      if (cfg.sectionId) p.set('section_id', cfg.sectionId);
      if (cfg.examNumber) p.set('exam_number', cfg.examNumber);
      if (cfg.difficulty) p.set('difficulty', cfg.difficulty);
      p.set('shuffle', cfg.shuffle === false ? '0' : '1');
      p.set('limit', 500);
      const all = await api(`/api/tasks?${p.toString()}`);
      if (!all.length) {
        setLoadErr('По выбранным фильтрам задачи не найдены. Смягчите фильтры на главной.');
        setQueue([]);
        return;
      }
      let n = cfg.count ? Math.min(cfg.count, all.length) : all.length;
      if (remaining !== null && n > remaining) {
        n = remaining;
        showToast(`Бесплатный лимит: сегодня доступно ещё ${remaining} задач`);
      }
      const slicedQueue = all.slice(0, n);
      setQueue(slicedQueue);
      if (isExam) {
        const dl = Date.now() + slicedQueue.length * 180 * 1000;
        setDeadline(dl);
        setTimeLeft(slicedQueue.length * 180);
      }
    } catch (e) {
      setLoadErr('Не удалось загрузить задачи: ' + e.message);
      setQueue([]);
    }
  }
  const getAnswer = t => {
    const a = answers[t.id];
    const tt = taskTypeOf(t);
    if (tt === 'single_choice') return a !== undefined ? String(a) : '';
    if (tt === 'multi_choice') return Array.isArray(a) ? a.slice().sort((x, y) => x - y).join(',') : '';
    return a !== undefined ? String(a) : '';
  };
  async function checkTraining() {
    if (!task) return;
    const ans = getAnswer(task);
    if (!ans) {
      showToast('Введите ответ, прежде чем проверять');
      return;
    }
    setBusy(true);
    try {
      const r = await api('/api/check', {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({
          task_id: task.id,
          answer: ans,
          user: user || 'guest',
          mode: 'training',
          used_hint: !!hintUsed[task.id]
        })
      });
      setChecked(prev => ({
        ...prev,
        [task.id]: r
      }));
    } catch (e) {
      if (e.status === 402) {
        setPaywall({
          used: e.data && e.data.used_today || 10,
          limit: e.data && e.data.limit || 10
        });
      } else showToast(e.message);
    }
    setBusy(false);
  }
  async function finishExam(auto = false) {
    if (!queue || examResults) return;
    if (!auto && !window.confirm('Завершить экзамен и проверить все ответы?')) return;
    examFinishingRef.current = true;
    setBusy(true);
    try {
      const items = queue.map(t => ({
        task_id: t.id,
        answer: getAnswer(t)
      }));
      const r = await api('/api/bulk-check', {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({
          user: user || 'guest',
          items
        })
      });
      try {
        ptClearExamSession(user);
      } catch (e) {}
      setExamResults(r.results);
      showToast(auto ? 'Время вышло — экзамен завершён автоматически' : 'Экзамен завершён!');
    } catch (e) {
      if (e.status === 402) {
        setPaywall({
          used: e.data && e.data.used_today || 10,
          limit: e.data && e.data.limit || 10
        });
      } else showToast(e.message);
    }
    setBusy(false);
  }
  if (queue === null) return /*#__PURE__*/React.createElement("div", {
    className: "py-24 text-center font-display font-bold text-slate-400"
  }, "\u0417\u0430\u0433\u0440\u0443\u0436\u0430\u0435\u043C \u0437\u0430\u0434\u0430\u0447\u0438\u2026 \u269B");
  if (paywall) return /*#__PURE__*/React.createElement(Paywall, {
    used: paywall.used,
    limit: paywall.limit,
    onPricing: onPremium,
    onExit: exitRunner
  });
  if (loadErr || !queue.length) return /*#__PURE__*/React.createElement("div", {
    className: "max-w-lg mx-auto text-center bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-8 mt-10"
  }, /*#__PURE__*/React.createElement("div", {
    className: "text-5xl"
  }, "\uD83E\uDDEA"), /*#__PURE__*/React.createElement("h2", {
    className: "font-display font-bold text-xl mt-3"
  }, "\u041D\u0435\u0442 \u0437\u0430\u0434\u0430\u0447"), /*#__PURE__*/React.createElement("p", {
    className: "text-slate-500 font-medium mt-2"
  }, loadErr), /*#__PURE__*/React.createElement("button", {
    onClick: exitRunner,
    className: "mt-5 bg-indigo-600 text-white font-extrabold px-6 py-3 rounded-2xl"
  }, "\u2190 \u041D\u0430 \u0433\u043B\u0430\u0432\u043D\u0443\u044E"));

  /* --- exam results screen --- */
  if (isExam && examResults) {
    const correctCount = examResults.filter(r => r.correct).length;
    const examXp = examResults.reduce((s, r) => s + (+r.xp_gain || 0), 0);
    const pct = Math.round(100 * correctCount / queue.length);
    const mark = pct >= 80 ? '5' : pct >= 60 ? '4' : pct >= 40 ? '3' : '2';
    return /*#__PURE__*/React.createElement("div", {
      className: "max-w-3xl mx-auto space-y-5 fade-up"
    }, /*#__PURE__*/React.createElement("div", {
      className: "bg-gradient-to-br from-indigo-700 to-violet-700 text-white rounded-[28px] p-8 text-center grid-bg"
    }, /*#__PURE__*/React.createElement("p", {
      className: "text-xs font-display tracking-[0.25em] uppercase opacity-80"
    }, "\u0420\u0435\u0437\u0443\u043B\u044C\u0442\u0430\u0442\u044B \u044D\u043A\u0437\u0430\u043C\u0435\u043D\u0430"), /*#__PURE__*/React.createElement("div", {
      className: "font-display font-black text-6xl mt-3"
    }, correctCount, /*#__PURE__*/React.createElement("span", {
      className: "text-2xl opacity-70"
    }, "/", queue.length)), /*#__PURE__*/React.createElement("p", {
      className: "font-bold mt-2 text-white/85"
    }, pct, "% \u0432\u0435\u0440\u043D\u044B\u0445 \u043E\u0442\u0432\u0435\u0442\u043E\u0432 \xB7 \u043F\u0440\u0435\u0434\u0432\u0430\u0440\u0438\u0442\u0435\u043B\u044C\u043D\u0430\u044F \u043E\u0442\u043C\u0435\u0442\u043A\u0430: ", /*#__PURE__*/React.createElement("b", {
      className: "text-2xl"
    }, mark), examXp > 0 ? ' · +' + examXp + ' XP' : ''), /*#__PURE__*/React.createElement("div", {
      className: "flex justify-center gap-3 mt-6 flex-wrap"
    }, /*#__PURE__*/React.createElement("button", {
      onClick: () => onRestart && onRestart(),
      className: "bg-white text-indigo-700 font-extrabold px-5 py-3 rounded-2xl active:scale-95 transition"
    }, "\u21BB \u0415\u0449\u0451 \u0440\u0430\u0437"), /*#__PURE__*/React.createElement("button", {
      onClick: onStats,
      className: "bg-white/15 border border-white/40 font-extrabold px-5 py-3 rounded-2xl active:scale-95 transition"
    }, "\uD83D\uDCCA \u0421\u0442\u0430\u0442\u0438\u0441\u0442\u0438\u043A\u0430"), /*#__PURE__*/React.createElement("button", {
      onClick: exitRunner,
      className: "bg-white/15 border border-white/40 font-extrabold px-5 py-3 rounded-2xl active:scale-95 transition"
    }, "\uD83C\uDFE0 \u0413\u043B\u0430\u0432\u043D\u0430\u044F"))), queue.map((t, i) => {
      const res = examResults.find(r => r.task_id === t.id);
      return /*#__PURE__*/React.createElement("article", {
        key: t.id,
        className: `bg-white dark:bg-slate-900 border-2 rounded-3xl p-5 sm:p-6 ${res?.correct ? 'border-emerald-300 dark:border-emerald-900' : 'border-rose-300 dark:border-rose-900'}`
      }, /*#__PURE__*/React.createElement("div", {
        className: "flex flex-wrap items-center gap-2 text-xs font-extrabold"
      }, /*#__PURE__*/React.createElement("span", {
        className: res?.correct ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 px-2.5 py-1 rounded-full' : 'bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300 px-2.5 py-1 rounded-full'
      }, res?.correct ? '✓ Верно' : '✗ Неверно'), /*#__PURE__*/React.createElement(SectionBadge, {
        task: t,
        sections: sections
      }), /*#__PURE__*/React.createElement("span", {
        className: "text-slate-400"
      }, "\u0417\u0430\u0434\u0430\u043D\u0438\u0435 \u2116", t.exam_number, " \xB7 ", t.topic)), /*#__PURE__*/React.createElement("p", {
        className: "font-bold mt-3 whitespace-pre-line"
      }, /*#__PURE__*/React.createElement(RichText, {
        text: t.question
      })), /*#__PURE__*/React.createElement("p", {
        className: "text-sm font-semibold mt-3 text-slate-600 dark:text-slate-300"
      }, "\u0412\u0430\u0448 \u043E\u0442\u0432\u0435\u0442: ", /*#__PURE__*/React.createElement("b", null, String(getAnswer(t) || '—')), " \xB7 \u041F\u0440\u0430\u0432\u0438\u043B\u044C\u043D\u044B\u0439: ", /*#__PURE__*/React.createElement("b", {
        className: "text-indigo-600 dark:text-indigo-400"
      }, displayCorrect(t, res))), res?.solution && /*#__PURE__*/React.createElement("div", {
        className: "mt-3 bg-slate-50 dark:bg-slate-800/70 rounded-2xl p-4 text-sm whitespace-pre-line font-medium text-slate-700 dark:text-slate-200"
      }, /*#__PURE__*/React.createElement("b", {
        className: "text-indigo-600 dark:text-indigo-400"
      }, "\u0420\u0435\u0448\u0435\u043D\u0438\u0435:"), '\n', /*#__PURE__*/React.createElement(RichText, {
        text: res.solution
      })));
    }));
  }
  const result = task ? checked[task.id] : null;
  const answeredCount = queue.filter(t => getAnswer(t)).length;
  return /*#__PURE__*/React.createElement("div", {
    className: "max-w-3xl mx-auto fade-up"
  }, /*#__PURE__*/React.createElement("div", {
    className: "flex flex-wrap items-center gap-2 sm:gap-3 mb-4"
  }, /*#__PURE__*/React.createElement("button", {
    onClick: exitRunner,
    className: "font-extrabold text-sm bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-3.5 py-2.5 rounded-2xl hover:border-indigo-400 active:scale-95 transition"
  }, "\u2190 \u0417\u0430\u0434\u0430\u043D\u0438\u044F"), /*#__PURE__*/React.createElement("span", {
    className: `text-xs font-extrabold px-3 py-2 rounded-full ${isExam ? 'bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300' : 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'}`
  }, isExam ? '📝 ЭКЗАМЕН' : '🎓 ТРЕНИРОВКА'), /*#__PURE__*/React.createElement("span", {
    className: "text-sm font-extrabold text-slate-500 dark:text-slate-400"
  }, "\u0417\u0430\u0434\u0430\u0447\u0430 ", idx + 1, " \u0438\u0437 ", queue.length), isExam && timeLeft !== null && /*#__PURE__*/React.createElement("span", {
    className: `ml-auto font-display font-bold px-3 py-2 rounded-2xl ${timeLeft < 60 ? 'bg-rose-600 text-white animate-pulse' : 'bg-slate-900 dark:bg-white text-white dark:text-slate-900'}`
  }, "\u23F1 ", fmtTime(timeLeft)), !isExam && /*#__PURE__*/React.createElement("span", {
    className: "ml-auto text-sm font-extrabold text-slate-500 dark:text-slate-400"
  }, "\u0420\u0435\u0448\u0435\u043D\u043E \u0441 \u043F\u0440\u043E\u0432\u0435\u0440\u043A\u043E\u0439: ", Object.keys(checked).length)), /*#__PURE__*/React.createElement("div", {
    className: "h-2.5 bg-slate-200 dark:bg-slate-800 rounded-full overflow-hidden mb-5"
  }, /*#__PURE__*/React.createElement("div", {
    className: "h-full bg-gradient-to-r from-indigo-500 via-violet-500 to-fuchsia-500 transition-all duration-500",
    style: {
      width: (idx + 1) / queue.length * 100 + '%'
    }
  })), /*#__PURE__*/React.createElement("div", {
    className: "flex flex-wrap gap-1.5 mb-5"
  }, queue.map((t, i) => {
    const done = isExam ? !!getAnswer(t) : !!checked[t.id];
    const ok = !isExam && checked[t.id]?.correct;
    const bad = !isExam && checked[t.id] && !checked[t.id].correct;
    return /*#__PURE__*/React.createElement("button", {
      key: t.id,
      onClick: () => setIdx(i),
      title: `Задача ${i + 1}${done ? ' · отвечено' : ''}`,
      className: `w-8 h-8 rounded-lg text-xs font-extrabold transition active:scale-90 ${i === idx ? 'ring-2 ring-indigo-500 ring-offset-2 dark:ring-offset-slate-950' : ''} ${ok ? 'bg-emerald-500 text-white' : bad ? 'bg-rose-500 text-white' : done ? 'bg-indigo-500 text-white' : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-500'}`
    }, i + 1);
  })), /*#__PURE__*/React.createElement("article", {
    key: task.id,
    className: "pop-in bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-[28px] p-5 sm:p-8 shadow-sm"
  }, /*#__PURE__*/React.createElement("div", {
    className: "flex flex-wrap items-center gap-2 text-xs font-bold"
  }, /*#__PURE__*/React.createElement(SectionBadge, {
    task: task,
    sections: sections
  }), /*#__PURE__*/React.createElement("span", {
    className: "bg-slate-100 dark:bg-slate-800 px-2.5 py-1 rounded-full font-extrabold"
  }, "\u0415\u0413\u042D \u2116", task.exam_number), /*#__PURE__*/React.createElement("span", {
    className: "text-slate-500 dark:text-slate-400 font-semibold"
  }, task.topic), /*#__PURE__*/React.createElement("span", {
    className: "ml-auto flex items-center gap-2"
  }, /*#__PURE__*/React.createElement(Stars, {
    n: task.difficulty
  }), /*#__PURE__*/React.createElement("span", {
    className: "text-slate-400"
  }, DIFF_LABEL[task.difficulty]))), /*#__PURE__*/React.createElement("p", {
    className: "text-[17px] sm:text-lg font-bold leading-relaxed mt-4 whitespace-pre-line"
  }, /*#__PURE__*/React.createElement(RichText, {
    text: task.question
  })), /*#__PURE__*/React.createElement("div", {
    className: "mt-6"
  }, taskTypeOf(task) === 'single_choice' && task.options && /*#__PURE__*/React.createElement("div", {
    className: "space-y-2.5"
  }, task.options.map((opt, i) => {
    const val = String(i + 1);
    const sel = String(answers[task.id]) === val;
    return /*#__PURE__*/React.createElement("label", {
      key: i,
      className: "opt-radio block cursor-pointer"
    }, /*#__PURE__*/React.createElement("input", {
      type: "radio",
      name: `q-${task.id}`,
      className: "sr-only",
      checked: sel,
      onChange: () => setAnswers(p => ({
        ...p,
        [task.id]: val
      })),
      disabled: !!result
    }), /*#__PURE__*/React.createElement("span", {
      className: `flex items-start gap-3 border-2 rounded-2xl px-4 py-3.5 font-semibold transition ${sel ? '' : 'border-slate-200 dark:border-slate-700 hover:border-indigo-300 bg-white dark:bg-slate-900'}`
    }, /*#__PURE__*/React.createElement("span", {
      className: "shrink-0 w-7 h-7 rounded-full bg-indigo-600 text-white grid place-items-center text-xs font-display font-bold"
    }, i + 1), /*#__PURE__*/React.createElement("span", {
      className: "pt-0.5 whitespace-pre-line"
    }, opt)));
  })), taskTypeOf(task) === 'multi_choice' && task.options && /*#__PURE__*/React.createElement("div", {
    className: "space-y-2.5"
  }, /*#__PURE__*/React.createElement("p", {
    className: "text-xs font-extrabold uppercase tracking-wide text-indigo-600 dark:text-indigo-400"
  }, "\u0412\u044B\u0431\u0435\u0440\u0438\u0442\u0435 \u0432\u0441\u0435 \u0432\u0435\u0440\u043D\u044B\u0435 \u0432\u0430\u0440\u0438\u0430\u043D\u0442\u044B"), task.options.map((opt, i) => {
    const val = i + 1;
    const arr = Array.isArray(answers[task.id]) ? answers[task.id] : [];
    const sel = arr.includes(val);
    return /*#__PURE__*/React.createElement("label", {
      key: i,
      className: "opt-check block cursor-pointer"
    }, /*#__PURE__*/React.createElement("input", {
      type: "checkbox",
      className: "sr-only",
      checked: sel,
      disabled: !!result,
      onChange: e => {
        setAnswers(p => {
          const cur = Array.isArray(p[task.id]) ? p[task.id] : [];
          return {
            ...p,
            [task.id]: e.target.checked ? [...cur, val] : cur.filter(x => x !== val)
          };
        });
      }
    }), /*#__PURE__*/React.createElement("span", {
      className: `flex items-start gap-3 border-2 rounded-2xl px-4 py-3.5 font-semibold transition ${sel ? '' : 'border-slate-200 dark:border-slate-700 hover:border-indigo-300 bg-white dark:bg-slate-900'}`
    }, /*#__PURE__*/React.createElement("span", {
      className: `shrink-0 w-7 h-7 rounded-lg grid place-items-center text-xs font-display font-bold ${sel ? 'bg-indigo-600 text-white' : 'bg-slate-200 dark:bg-slate-700'}`
    }, sel ? '✓' : i + 1), /*#__PURE__*/React.createElement("span", {
      className: "pt-0.5 whitespace-pre-line"
    }, opt)));
  })), (taskTypeOf(task) === 'numeric' || taskTypeOf(task) === 'short') && /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("label", {
    className: "text-xs font-extrabold uppercase tracking-wide text-slate-400"
  }, taskTypeOf(task) === 'numeric' ? 'Ваш числовой ответ' : 'Краткий ответ'), /*#__PURE__*/React.createElement("div", {
    className: "flex gap-2 mt-2"
  }, /*#__PURE__*/React.createElement("input", {
    value: answers[task.id] || '',
    disabled: !!result,
    onChange: e => setAnswers(p => ({
      ...p,
      [task.id]: e.target.value
    })),
    onKeyDown: e => {
      if (e.key === 'Enter' && !isExam) checkTraining();
    },
    placeholder: taskTypeOf(task) === 'numeric' ? 'Например: 12 или 2,5' : 'Введите ответ',
    inputMode: taskTypeOf(task) === 'numeric' ? 'decimal' : 'text',
    autoFocus: true,
    className: "flex-1 min-w-0 text-lg font-extrabold bg-slate-50 dark:bg-slate-800 border-2 border-slate-200 dark:border-slate-700 rounded-2xl px-4 py-3.5 outline-none focus:border-indigo-500 focus:ring-4 ring-indigo-100 dark:ring-indigo-950 disabled:opacity-60"
  }), task.unit && /*#__PURE__*/React.createElement("span", {
    className: "self-center font-extrabold text-slate-400 bg-slate-100 dark:bg-slate-800 px-3 py-2.5 rounded-xl text-sm"
  }, task.unit)), taskTypeOf(task) === 'numeric' && /*#__PURE__*/React.createElement("p", {
    className: "text-xs text-slate-400 font-semibold mt-2"
  }, "\u041C\u043E\u0436\u043D\u043E \u043F\u0438\u0441\u0430\u0442\u044C \xAB5 \u043C/\u0441\xBB, \xAB2,5\xBB \u0438\u043B\u0438 \xAB2.5\xBB \u2014 \u0435\u0434\u0438\u043D\u0438\u0446\u044B \u0438 \u0437\u0430\u043F\u044F\u0442\u0430\u044F \u0443\u0447\u0438\u0442\u044B\u0432\u0430\u044E\u0442\u0441\u044F, \u043F\u043E\u0433\u0440\u0435\u0448\u043D\u043E\u0441\u0442\u044C \u0434\u043E ", (task.tolerance * 100).toFixed(0), "%."))), !isExam && task.hint && /*#__PURE__*/React.createElement("div", {
    className: "mt-5"
  }, !showHint[task.id] ? /*#__PURE__*/React.createElement("button", {
    onClick: () => {
      setShowHint(p => ({
        ...p,
        [task.id]: true
      }));
      setHintUsed(p => ({
        ...p,
        [task.id]: true
      }));
    },
    className: "text-sm font-extrabold text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-900 px-4 py-2.5 rounded-2xl hover:bg-amber-100 active:scale-95 transition"
  }, "\uD83D\uDCA1 \u041F\u043E\u043A\u0430\u0437\u0430\u0442\u044C \u043F\u043E\u0434\u0441\u043A\u0430\u0437\u043A\u0443") : /*#__PURE__*/React.createElement("div", {
    className: "bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 rounded-2xl p-4 text-sm font-semibold whitespace-pre-line fade-up"
  }, "\uD83D\uDCA1 ", /*#__PURE__*/React.createElement("b", null, "\u041F\u043E\u0434\u0441\u043A\u0430\u0437\u043A\u0430:"), " ", task.hint)), result && /*#__PURE__*/React.createElement("div", {
    className: `mt-5 rounded-3xl p-5 border-2 pop-in ${result.correct ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800' : 'bg-rose-50 dark:bg-rose-950/40 border-rose-300 dark:border-rose-800'}`
  }, /*#__PURE__*/React.createElement("div", {
    className: "font-display font-bold text-lg"
  }, result.correct ? '🎉 Верно!' : '❌ Неверно', result.correct && result.xp_gain ? /*#__PURE__*/React.createElement("span", {
    className: "ml-2 text-sm font-extrabold bg-amber-400/90 text-slate-900 px-2.5 py-1 rounded-full align-middle"
  }, "+", result.xp_gain, " XP") : null), /*#__PURE__*/React.createElement("p", {
    className: "font-semibold mt-1 text-sm sm:text-base"
  }, "\u041F\u0440\u0430\u0432\u0438\u043B\u044C\u043D\u044B\u0439 \u043E\u0442\u0432\u0435\u0442: ", /*#__PURE__*/React.createElement("b", {
    className: "text-indigo-700 dark:text-indigo-300"
  }, displayCorrect(task, result)), !result.correct && taskTypeOf(task) === 'numeric' && task.unit ? ` (${task.unit})` : ''), result.solution && /*#__PURE__*/React.createElement("div", {
    className: "mt-3 bg-white/70 dark:bg-slate-900/70 rounded-2xl p-4 text-sm sm:text-[15px] font-medium whitespace-pre-line leading-relaxed"
  }, /*#__PURE__*/React.createElement("b", {
    className: "text-indigo-600 dark:text-indigo-400"
  }, "\u0420\u0435\u0448\u0435\u043D\u0438\u0435:"), '\n', /*#__PURE__*/React.createElement(RichText, {
    text: result.solution
  })))), /*#__PURE__*/React.createElement("div", {
    className: "flex flex-wrap gap-3 mt-5"
  }, /*#__PURE__*/React.createElement("button", {
    onClick: () => setIdx(Math.max(0, idx - 1)),
    disabled: idx === 0,
    className: "px-5 py-3.5 rounded-2xl font-extrabold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 disabled:opacity-40 active:scale-95 transition"
  }, "\u2190 \u041D\u0430\u0437\u0430\u0434"), !isExam && !result && /*#__PURE__*/React.createElement("button", {
    onClick: checkTraining,
    disabled: busy,
    className: "flex-1 min-w-[170px] bg-gradient-to-r from-indigo-600 to-violet-600 text-white font-display font-bold py-3.5 rounded-2xl shadow-soft hover:scale-[1.02] active:scale-95 transition disabled:opacity-50"
  }, busy ? 'Проверяем…' : 'Проверить ответ'), !isExam && result && (idx < queue.length - 1 ? /*#__PURE__*/React.createElement("button", {
    onClick: () => setIdx(idx + 1),
    className: "flex-1 min-w-[170px] bg-gradient-to-r from-indigo-600 to-violet-600 text-white font-display font-bold py-3.5 rounded-2xl shadow-soft hover:scale-[1.02] active:scale-95 transition"
  }, "\u0421\u043B\u0435\u0434\u0443\u044E\u0449\u0430\u044F \u0437\u0430\u0434\u0430\u0447\u0430 \u2192") : /*#__PURE__*/React.createElement("button", {
    onClick: onStats,
    className: "flex-1 min-w-[170px] bg-emerald-600 text-white font-display font-bold py-3.5 rounded-2xl shadow-soft hover:scale-[1.02] active:scale-95 transition"
  }, "\uD83C\uDFC1 \u0417\u0430\u0432\u0435\u0440\u0448\u0438\u0442\u044C \xB7 \u0441\u0442\u0430\u0442\u0438\u0441\u0442\u0438\u043A\u0430")), isExam && idx < queue.length - 1 && /*#__PURE__*/React.createElement("button", {
    onClick: () => setIdx(idx + 1),
    className: "flex-1 min-w-[170px] bg-gradient-to-r from-indigo-600 to-violet-600 text-white font-display font-bold py-3.5 rounded-2xl shadow-soft hover:scale-[1.02] active:scale-95 transition"
  }, "\u0414\u0430\u043B\u0435\u0435 \u2192 ", /*#__PURE__*/React.createElement("span", {
    className: "opacity-70 text-xs"
  }, "(\u043E\u0442\u0432\u0435\u0447\u0435\u043D\u043E ", answeredCount, "/", queue.length, ")")), isExam && idx === queue.length - 1 && /*#__PURE__*/React.createElement("button", {
    onClick: () => finishExam(false),
    disabled: busy,
    className: "flex-1 min-w-[170px] bg-rose-600 text-white font-display font-bold py-3.5 rounded-2xl shadow-soft hover:scale-[1.02] active:scale-95 transition disabled:opacity-50"
  }, busy ? 'Проверяем…' : `Завершить экзамен (${answeredCount}/${queue.length} отвечено)`)), isExam && /*#__PURE__*/React.createElement("button", {
    onClick: () => finishExam(false),
    disabled: busy,
    className: "w-full mt-3 text-sm font-extrabold text-rose-600 dark:text-rose-400 hover:underline py-2"
  }, "\u0417\u0430\u0432\u0435\u0440\u0448\u0438\u0442\u044C \u044D\u043A\u0437\u0430\u043C\u0435\u043D \u0434\u043E\u0441\u0440\u043E\u0447\u043D\u043E"), !isExam && !result && idx < queue.length - 1 && /*#__PURE__*/React.createElement("button", {
    onClick: () => setIdx(idx + 1),
    className: "w-full mt-2 text-sm font-extrabold text-slate-400 hover:text-indigo-600 py-2"
  }, "\u041F\u0440\u043E\u043F\u0443\u0441\u0442\u0438\u0442\u044C \u0437\u0430\u0434\u0430\u0447\u0443 \u2192"));
}
function displayCorrect(task, res) {
  const raw = res && res.correct_options !== undefined ? String(res.correct_options) : res && res.correct_answer !== undefined ? String(res.correct_answer) : String(task.correct_options !== undefined ? task.correct_options : task.answer || '');
  const tt = taskTypeOf(task);
  if (tt === 'single_choice' && task.options) {
    const i = parseInt(raw, 10) - 1;
    if (i >= 0 && task.options[i] !== undefined) return `${raw}. ${task.options[i]}`;
    return raw;
  }
  if (tt === 'multi_choice' && task.options) {
    const idxs = raw.split(',').map(s => parseInt(s.trim(), 10)).filter(n => !isNaN(n));
    if (idxs.length) return idxs.map(n => `${n}. ${task.options[n - 1] || ''}`).join('  ·  ');
    return raw;
  }
  if (tt === 'numeric') return raw.replace('.', ',');
  return raw;
}

/* ---------------- Пробные ЕГЭ ---------------- */
function VariantsView({
  user,
  showToast,
  onOpenVariant,
  onRestartVariant
}) {
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [now, setNow] = useState(() => new Date());
  const [reloadKey, setReloadKey] = useState(0);
  const weekId = ptTrialWeekVariantId(now);
  const nextRotation = ptNextTrialRotation(now);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    ptEnsureTrialIndex(reloadKey > 0).then(v => {
      if (alive) {
        setEntries(v);
        setLoading(false);
      }
    }).catch(e => {
      if (alive) {
        setError(e && e.message || 'Не удалось загрузить список вариантов');
        setLoading(false);
      }
    });
    return () => {
      alive = false;
    };
  }, [reloadKey]);
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  const weekEntry = entries.find(e => Number(e.id) === weekId);
  const answeredIn = p => {
    if (!p || !p.answers) return 0;
    return Object.values(p.answers).filter(v => Array.isArray(v) ? v.length > 0 : String(v === null || v === undefined ? '' : v).trim() !== '').length;
  };
  const progressOf = entry => ptGetTrialProgress(user, entry && entry.id);
  const statusLine = entry => {
    const p = progressOf(entry);
    if (!p) return /*#__PURE__*/React.createElement("p", {
      className: "text-sm font-semibold text-slate-500 dark:text-slate-400"
    }, "\u0415\u0449\u0451 \u043D\u0435 \u043F\u0440\u043E\u0439\u0434\u0435\u043D");
    if (p.finished && p.result) return /*#__PURE__*/React.createElement("p", {
      className: "text-sm font-extrabold text-emerald-600 dark:text-emerald-400"
    }, "\u2713 \u041F\u0440\u043E\u0439\u0434\u0435\u043D \xB7 \u043F\u0435\u0440\u0432\u0438\u0447\u043D\u044B\u0439 ", p.result.primary, " \u0438\u0437 ", p.result.max, " \xB7 \u2248", p.result.score100, " \u0438\u0437 100");
    return /*#__PURE__*/React.createElement("p", {
      className: "text-sm font-extrabold text-indigo-600 dark:text-indigo-400"
    }, "\u25CF \u0412 \u043F\u0440\u043E\u0446\u0435\u0441\u0441\u0435 \xB7 \u043E\u0442\u0432\u0435\u0447\u0435\u043D\u043E ", answeredIn(p), " \u0438\u0437 26 \xB7 \u043E\u0441\u0442\u0430\u043B\u043E\u0441\u044C ", fmtTrialTime(p.timeLeft));
  };
  const actions = entry => {
    const p = progressOf(entry);
    if (p && p.finished && p.result) {
      return /*#__PURE__*/React.createElement("div", {
        className: "flex flex-wrap gap-2 mt-4"
      }, /*#__PURE__*/React.createElement("button", {
        onClick: () => onOpenVariant(entry.id),
        className: "bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-extrabold px-4 py-2.5 rounded-2xl active:scale-95 transition"
      }, "\uD83D\uDCCB \u0421\u043C\u043E\u0442\u0440\u0435\u0442\u044C \u0440\u0430\u0437\u0431\u043E\u0440"), /*#__PURE__*/React.createElement("button", {
        onClick: () => onRestartVariant(entry.id),
        className: "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-sm font-extrabold px-4 py-2.5 rounded-2xl active:scale-95 transition"
      }, "\u21BB \u041F\u0440\u043E\u0439\u0442\u0438 \u0437\u0430\u043D\u043E\u0432\u043E"));
    }
    return /*#__PURE__*/React.createElement("div", {
      className: "flex flex-wrap gap-2 mt-4"
    }, /*#__PURE__*/React.createElement("button", {
      onClick: () => onOpenVariant(entry.id),
      className: "bg-gradient-to-r from-indigo-600 to-violet-600 text-white text-sm font-extrabold px-4 py-2.5 rounded-2xl shadow-soft hover:scale-[1.02] active:scale-95 transition"
    }, p ? '▶ Продолжить' : '▶ Начать'), p && /*#__PURE__*/React.createElement("button", {
      onClick: () => onRestartVariant(entry.id),
      className: "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-sm font-extrabold px-4 py-2.5 rounded-2xl active:scale-95 transition"
    }, "\u21BB \u041D\u0430\u0447\u0430\u0442\u044C \u0437\u0430\u043D\u043E\u0432\u043E"));
  };
  const topicChips = entry => /*#__PURE__*/React.createElement("div", {
    className: "flex flex-wrap gap-1.5 mt-3"
  }, (entry.topics || []).map((topic, i) => /*#__PURE__*/React.createElement("span", {
    key: i,
    className: "text-[11px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 rounded-full px-2.5 py-1"
  }, topic)));
  return /*#__PURE__*/React.createElement("div", {
    className: "space-y-6 fade-up"
  }, /*#__PURE__*/React.createElement("div", {
    className: "flex flex-wrap items-end justify-between gap-3"
  }, /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("h1", {
    className: "font-display font-black text-2xl sm:text-3xl"
  }, "\uD83E\uDDEA \u041F\u0440\u043E\u0431\u043D\u044B\u0435 \u0415\u0413\u042D"), /*#__PURE__*/React.createElement("p", {
    className: "text-slate-500 dark:text-slate-400 font-semibold mt-1"
  }, "15 \u043F\u043E\u043B\u043D\u044B\u0445 \u0432\u0430\u0440\u0438\u0430\u043D\u0442\u043E\u0432 \xB7 26 \u0437\u0430\u0434\u0430\u043D\u0438\u0439 \xB7 235 \u043C\u0438\u043D\u0443\u0442 \xB7 \u0430\u0432\u0442\u043E\u0441\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u0438\u0435 \u043E\u0442\u0432\u0435\u0442\u043E\u0432 \u0438 \u0432\u043E\u0437\u0432\u0440\u0430\u0442 \u043F\u043E\u0441\u043B\u0435 \u043F\u0435\u0440\u0435\u0437\u0430\u0433\u0440\u0443\u0437\u043A\u0438 \u0441\u0442\u0440\u0430\u043D\u0438\u0446\u044B")), /*#__PURE__*/React.createElement("span", {
    className: "text-xs font-extrabold bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 rounded-full px-3 py-2"
  }, "15 \xD7 26 = 390 \u0437\u0430\u0434\u0430\u043D\u0438\u0439")), error && !entries.length && /*#__PURE__*/React.createElement("div", {
    className: "bg-rose-50 dark:bg-rose-950/40 border-2 border-rose-200 dark:border-rose-900 rounded-3xl p-6 text-center"
  }, /*#__PURE__*/React.createElement("div", {
    className: "text-4xl"
  }, "\uD83D\uDCE1"), /*#__PURE__*/React.createElement("h2", {
    className: "font-display font-bold text-lg mt-2"
  }, "\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u0437\u0430\u0433\u0440\u0443\u0437\u0438\u0442\u044C \u0432\u0430\u0440\u0438\u0430\u043D\u0442\u044B"), /*#__PURE__*/React.createElement("p", {
    className: "text-sm font-semibold text-slate-500 dark:text-slate-300 mt-1"
  }, error), /*#__PURE__*/React.createElement("button", {
    onClick: () => setReloadKey(k => k + 1),
    className: "mt-4 bg-rose-600 text-white font-extrabold px-5 py-3 rounded-2xl active:scale-95 transition"
  }, "\u21BB \u041F\u043E\u0432\u0442\u043E\u0440\u0438\u0442\u044C")), loading && !entries.length && !error && /*#__PURE__*/React.createElement("div", {
    className: "py-20 text-center font-display font-bold text-slate-400"
  }, "\u0417\u0430\u0433\u0440\u0443\u0436\u0430\u0435\u043C \u0441\u043F\u0438\u0441\u043E\u043A \u0432\u0430\u0440\u0438\u0430\u043D\u0442\u043E\u0432\u2026"), weekEntry && /*#__PURE__*/React.createElement("section", {
    className: "relative overflow-hidden rounded-[28px] bg-gradient-to-br from-orange-600 via-rose-600 to-fuchsia-700 text-white px-6 py-8 sm:px-8 grid-bg shadow-soft"
  }, /*#__PURE__*/React.createElement("div", {
    className: "absolute -right-8 -top-14 text-[190px] opacity-15 select-none pointer-events-none leading-none"
  }, "\uD83D\uDD25"), /*#__PURE__*/React.createElement("div", {
    className: "relative max-w-3xl"
  }, /*#__PURE__*/React.createElement("div", {
    className: "flex flex-wrap items-center gap-2"
  }, /*#__PURE__*/React.createElement("span", {
    className: "bg-white text-rose-700 text-xs font-black px-3 py-1.5 rounded-full"
  }, "\uD83D\uDD25 \u0412\u0430\u0440\u0438\u0430\u043D\u0442 \u043D\u0435\u0434\u0435\u043B\u0438"), /*#__PURE__*/React.createElement("span", {
    className: "bg-white/15 border border-white/40 text-xs font-extrabold px-3 py-1.5 rounded-full"
  }, "\u23F3 \u041D\u043E\u0432\u044B\u0439 \u0432\u0430\u0440\u0438\u0430\u043D\u0442 \u0447\u0435\u0440\u0435\u0437 ", ptFormatCountdown(nextRotation - now))), /*#__PURE__*/React.createElement("h2", {
    className: "font-display font-black text-3xl sm:text-4xl mt-4"
  }, weekEntry.title || 'Вариант ' + weekEntry.id), /*#__PURE__*/React.createElement("p", {
    className: "font-semibold text-white/85 mt-2"
  }, "\u0421\u043B\u043E\u0436\u043D\u043E\u0441\u0442\u044C: ", weekEntry.difficulty || 'Повышенный', " \xB7 26 \u0437\u0430\u0434\u0430\u043D\u0438\u0439 \xB7 235 \u043C\u0438\u043D\u0443\u0442 \xB7 \u0437\u0430\u0434\u0430\u043D\u0438\u044F 21\u201326 \u0441 \u044D\u0442\u0430\u043B\u043E\u043D\u043E\u043C \u0438 \u043A\u0440\u0438\u0442\u0435\u0440\u0438\u044F\u043C\u0438 \u043F\u043E\u0441\u043B\u0435 \u0437\u0430\u0432\u0435\u0440\u0448\u0435\u043D\u0438\u044F"), /*#__PURE__*/React.createElement("div", {
    className: "flex flex-wrap gap-1.5 mt-4"
  }, (weekEntry.topics || []).map((topic, i) => /*#__PURE__*/React.createElement("span", {
    key: i,
    className: "text-[11px] font-bold bg-white/15 border border-white/25 rounded-full px-2.5 py-1"
  }, topic))), /*#__PURE__*/React.createElement("div", {
    className: "mt-5"
  }, statusLine(weekEntry), /*#__PURE__*/React.createElement("div", {
    className: "flex flex-wrap gap-2 mt-4"
  }, progressOf(weekEntry) && progressOf(weekEntry).finished ? /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("button", {
    onClick: () => onOpenVariant(weekEntry.id),
    className: "bg-white text-rose-700 font-extrabold px-5 py-3 rounded-2xl shadow-lg active:scale-95 transition"
  }, "\uD83D\uDCCB \u0421\u043C\u043E\u0442\u0440\u0435\u0442\u044C \u0440\u0430\u0437\u0431\u043E\u0440"), /*#__PURE__*/React.createElement("button", {
    onClick: () => onRestartVariant(weekEntry.id),
    className: "bg-white/15 border border-white/40 font-extrabold px-5 py-3 rounded-2xl active:scale-95 transition"
  }, "\u21BB \u041F\u0440\u043E\u0439\u0442\u0438 \u0437\u0430\u043D\u043E\u0432\u043E")) : /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("button", {
    onClick: () => onOpenVariant(weekEntry.id),
    className: "bg-white text-rose-700 font-extrabold px-5 py-3 rounded-2xl shadow-lg hover:scale-[1.02] active:scale-95 transition"
  }, progressOf(weekEntry) ? '▶ Продолжить вариант недели' : '▶ Начать вариант недели'), progressOf(weekEntry) && /*#__PURE__*/React.createElement("button", {
    onClick: () => onRestartVariant(weekEntry.id),
    className: "bg-white/15 border border-white/40 font-extrabold px-5 py-3 rounded-2xl active:scale-95 transition"
  }, "\u21BB \u041D\u0430\u0447\u0430\u0442\u044C \u0437\u0430\u043D\u043E\u0432\u043E")))))), entries.length > 0 && /*#__PURE__*/React.createElement("section", null, /*#__PURE__*/React.createElement("h2", {
    className: "font-display font-bold text-xl sm:text-2xl"
  }, "\u0410\u0440\u0445\u0438\u0432 \u0432\u0430\u0440\u0438\u0430\u043D\u0442\u043E\u0432"), /*#__PURE__*/React.createElement("p", {
    className: "text-sm text-slate-500 dark:text-slate-400 font-medium mt-1"
  }, "\u0424\u0430\u0439\u043B \u0432\u0430\u0440\u0438\u0430\u043D\u0442\u0430 \u0437\u0430\u0433\u0440\u0443\u0436\u0430\u0435\u0442\u0441\u044F \u0442\u043E\u043B\u044C\u043A\u043E \u043F\u043E\u0441\u043B\u0435 \u043D\u0430\u0436\u0430\u0442\u0438\u044F \xAB\u041D\u0430\u0447\u0430\u0442\u044C\xBB. \u041F\u0440\u043E\u0433\u0440\u0435\u0441\u0441 \u043A\u0430\u0436\u0434\u043E\u0433\u043E \u0432\u0430\u0440\u0438\u0430\u043D\u0442\u0430 \u0441\u043E\u0445\u0440\u0430\u043D\u044F\u0435\u0442\u0441\u044F \u043E\u0442\u0434\u0435\u043B\u044C\u043D\u043E."), /*#__PURE__*/React.createElement("div", {
    className: "grid sm:grid-cols-2 lg:grid-cols-3 gap-4 mt-5"
  }, entries.map((entry, i) => {
    const isWeek = Number(entry.id) === weekId;
    return /*#__PURE__*/React.createElement("article", {
      key: entry.id,
      className: `fade-up bg-white dark:bg-slate-900 border-2 rounded-3xl p-5 shadow-sm ${isWeek ? 'border-orange-400 dark:border-orange-700' : 'border-slate-200 dark:border-slate-800'}`,
      style: {
        animationDelay: i * 0.03 + 's'
      }
    }, /*#__PURE__*/React.createElement("div", {
      className: "flex items-start justify-between gap-2"
    }, /*#__PURE__*/React.createElement("h3", {
      className: "font-display font-black text-xl"
    }, entry.title || 'Вариант ' + entry.id), isWeek && /*#__PURE__*/React.createElement("span", {
      className: "shrink-0 bg-orange-100 dark:bg-orange-950 text-orange-700 dark:text-orange-300 text-[11px] font-black px-2.5 py-1 rounded-full"
    }, "\uD83D\uDD25 \u0412\u0430\u0440\u0438\u0430\u043D\u0442 \u043D\u0435\u0434\u0435\u043B\u0438")), /*#__PURE__*/React.createElement("p", {
      className: "text-sm font-semibold text-slate-500 dark:text-slate-400 mt-1"
    }, "\u0421\u043B\u043E\u0436\u043D\u043E\u0441\u0442\u044C: ", entry.difficulty || 'Повышенный', " \xB7 26 \u0437\u0430\u0434\u0430\u043D\u0438\u0439"), topicChips(entry), Array.isArray(entry.sections) && entry.sections.length > 0 && /*#__PURE__*/React.createElement("p", {
      className: "text-xs font-medium text-slate-400 mt-3 leading-relaxed"
    }, entry.sections.join(' · ')), /*#__PURE__*/React.createElement("div", {
      className: "mt-3"
    }, statusLine(entry)), actions(entry));
  }))));
}
function VariantRunner({
  variantId,
  user,
  sections,
  showToast,
  onExit,
  onRestart,
  onStats
}) {
  const [tasks, setTasks] = useState([]);
  const [variantTitle, setVariantTitle] = useState('Вариант ' + variantId);
  const [progressLoaded, setProgressLoaded] = useState(false);
  const [loadErr, setLoadErr] = useState('');
  const [idx, setIdx] = useState(0);
  const [answers, setAnswers] = useState({});
  const [drafts, setDrafts] = useState({});
  const [paused, setPaused] = useState(false);
  const [timeLeft, setTimeLeft] = useState(PT_TRIAL_DURATION_SEC);
  const [finished, setFinished] = useState(null);
  const [finishing, setFinishing] = useState(false);
  const [resultFilter, setResultFilter] = useState('all');
  const finishingRef = useRef(false);
  const startedAtRef = useRef(Date.now());
  const stateRef = useRef({
    tasks: [],
    answers: {},
    drafts: {},
    idx: 0,
    timeLeft: PT_TRIAL_DURATION_SEC,
    paused: false,
    finished: null
  });
  const task = tasks[idx] || null;
  const getAnswer = t => {
    if (!t) return '';
    const a = answers[t.id];
    if (taskTypeOf(t) === 'multi_choice') return Array.isArray(a) ? a.slice().sort((x, y) => x - y).join(',') : '';
    return a !== undefined && a !== null ? String(a) : '';
  };
  const isAnswered = t => {
    const a = answers[t.id];
    return Array.isArray(a) ? a.length > 0 : String(a === null || a === undefined ? '' : a).trim() !== '';
  };
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const data = await ptFetchTrialVariant(variantId);
        if (!alive) return;
        const sorted = (data.tasks || []).slice().sort((a, b) => Number(a.exam_number) - Number(b.exam_number));
        const saved = ptGetTrialProgress(user, variantId);
        setVariantTitle(data.title || 'Вариант ' + variantId);
        setTasks(sorted);
        if (saved && saved.finished && saved.result) {
          setAnswers(saved.answers || {});
          setDrafts(saved.drafts || {});
          setIdx(Math.max(0, Math.min(sorted.length - 1, Number(saved.idx) || 0)));
          setPaused(false);
          setTimeLeft(typeof saved.timeLeft === 'number' ? saved.timeLeft : PT_TRIAL_DURATION_SEC);
          setFinished(saved.result);
          startedAtRef.current = saved.startedAt || Date.now();
        } else if (saved) {
          setAnswers(saved.answers || {});
          setDrafts(saved.drafts || {});
          setIdx(Math.max(0, Math.min(sorted.length - 1, Number(saved.idx) || 0)));
          setPaused(!!saved.paused);
          let tl = typeof saved.timeLeft === 'number' ? saved.timeLeft : PT_TRIAL_DURATION_SEC;
          if (!saved.paused && saved.savedAt) {
            const elapsed = Math.floor((Date.now() - Number(saved.savedAt)) / 1000);
            if (isFinite(elapsed) && elapsed > 0) tl = Math.max(0, tl - elapsed);
          }
          setTimeLeft(tl);
          startedAtRef.current = saved.startedAt || Date.now();
        }
        setProgressLoaded(true);
      } catch (e) {
        if (!alive) return;
        setLoadErr(e && e.message || 'Не удалось загрузить вариант');
        setProgressLoaded(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, [variantId, user]);
  useEffect(() => {
    stateRef.current = {
      tasks,
      answers,
      drafts,
      idx,
      timeLeft,
      paused,
      finished
    };
  });
  useEffect(() => {
    if (!progressLoaded || !tasks.length || finished) return;
    ptSaveTrialProgress(user, variantId, {
      variantId: Number(variantId),
      answers: answers,
      drafts: drafts,
      idx: idx,
      timeLeft: timeLeft,
      paused: paused,
      startedAt: startedAtRef.current,
      savedAt: Date.now(),
      finished: false
    });
    ptSetActiveTrial(variantId, user);
  }, [progressLoaded, tasks.length, answers, drafts, idx, timeLeft, paused, finished, user, variantId]);
  useEffect(() => {
    if (!progressLoaded || !tasks.length || finished || paused) return;
    if (timeLeft <= 0) {
      finishVariant(true);
      return;
    }
    const t = setInterval(() => setTimeLeft(s => Math.max(0, s - 1)), 1000);
    return () => clearInterval(t);
    // eslint-disable-next-line
  }, [progressLoaded, tasks.length, finished, paused, timeLeft]);
  async function finishVariant(auto) {
    if (finishingRef.current || finished) return;
    const snap = stateRef.current || {};
    const useTasks = snap.tasks && snap.tasks.length ? snap.tasks : tasks;
    if (!useTasks.length) return;
    const useAnswers = snap.answers || answers;
    const useDrafts = snap.drafts || drafts;
    const useIdx = typeof snap.idx === 'number' ? snap.idx : idx;
    const useTimeLeft = typeof snap.timeLeft === 'number' ? snap.timeLeft : timeLeft;
    const answerOf = t => {
      const a = useAnswers[t.id];
      if (taskTypeOf(t) === 'multi_choice') return Array.isArray(a) ? a.slice().sort((x, y) => x - y).join(',') : '';
      return a !== undefined && a !== null ? String(a) : '';
    };
    const unanswered = useTasks.filter(t => !answerOf(t)).length;
    if (!auto && !window.confirm(unanswered > 0 ? 'Завершить вариант? Не отвечено заданий: ' + unanswered + '. Они будут проверены как неверные.' : 'Завершить вариант и проверить все ответы?')) return;
    finishingRef.current = true;
    setFinishing(true);
    try {
      /* Серверная проверка варианта: сервер ставит частичные баллы, записывает
         попытки и считает XP. Локальный путь — только для статической версии (Pages). */
      let serverResp = null;
      try {
        const resp = await api('/api/variants/' + variantId + '/check', {
          method: 'POST',
          body: JSON.stringify({
            user: user,
            answers: useTasks.map(t => ({
              task_id: t.id,
              answer: answerOf(t)
            }))
          })
        });
        if (resp && Array.isArray(resp.results) && resp.results.length) serverResp = resp;
      } catch (e) {
        serverResp = null;
      }
      let results,
        primary,
        max,
        xpGain = 0;
      if (serverResp) {
        results = serverResp.results;
        primary = Number(serverResp.primary || 0);
        max = Number(serverResp.max || 0);
        xpGain = Number(serverResp.xpGain || 0);
      } else {
        if (!useTasks[0] || useTasks[0].correct_options === undefined && useTasks[0].answer === undefined) {
          showToast('Сервер проверки недоступен — вариант не завершён');
          return;
        }
        results = useTasks.map(t => {
          const ans = answerOf(t);
          const correct = ptCheckAnswer(t, ans);
          const score = ptVariantTaskScore(t, ans);
          const max = ptVariantTaskMax(t);
          return {
            task_id: t.id,
            exam_number: t.exam_number,
            section_id: t.section_id,
            section_name: t.section_name || '',
            topic: t.topic || '',
            answer: ans,
            correct: !!correct,
            score: score,
            max: max,
            correct_answer: String(t.correct_options !== undefined && t.correct_options !== '' ? t.correct_options : t.answer || ''),
            solution: t.solution || '',
            hint: t.hint || '',
            criteria: t.criteria || ''
          };
        });
        primary = results.reduce((sum, r) => sum + r.score, 0);
        max = results.reduce((sum, r) => sum + r.max, 0);
        const byId = {};
        results.forEach(r => {
          byId[r.task_id] = r;
        });
        const limInfo = ptLimitsInfo(user);
        const doneTodayStr = new Set([...ptUsedTodaySet(user)].map(String));
        const seenFresh = new Set();
        let freshLeft = limInfo.unlimited ? Infinity : Math.max(0, (limInfo.limit || FREE_DAILY_LIMIT_STATIC) - doneTodayStr.size);
        useTasks.forEach(t => {
          try {
            const key = String(t.id);
            const isFresh = !doneTodayStr.has(key) && !seenFresh.has(key);
            seenFresh.add(key);
            let overLimit = false;
            if (isFresh) {
              if (freshLeft > 0) freshLeft--;else overLimit = true;
            }
            const rec = ptRecordAttempt(user, t, byId[t.id] ? byId[t.id].answer : '', 'exam', false, overLimit ? {
              overLimit: true
            } : null);
            xpGain += Number(rec.xp_gain || 0);
          } catch (e) {}
        });
      }
      const result = {
        primary: primary,
        max: max,
        score100: ptVariantScore100(primary, max),
        correctCount: results.filter(r => r.correct).length,
        partialCount: results.filter(r => !r.correct && r.score > 0).length,
        total: useTasks.length,
        xpGain: xpGain,
        completedAt: new Date().toISOString(),
        timeUsedSec: Math.max(0, PT_TRIAL_DURATION_SEC - Math.max(0, useTimeLeft)),
        results: results
      };
      const payload = {
        variantId: Number(variantId),
        answers: useAnswers,
        drafts: useDrafts,
        idx: useIdx,
        timeLeft: Math.max(0, useTimeLeft),
        paused: false,
        startedAt: startedAtRef.current,
        savedAt: Date.now(),
        finished: true,
        completedAt: result.completedAt,
        result: result
      };
      ptSaveTrialProgress(user, variantId, payload);
      ptClearActiveTrial(variantId);
      setFinished(result);
      showToast(auto ? 'Время варианта вышло — вариант завершён' : 'Вариант завершён и проверен');
    } finally {
      finishingRef.current = false;
      setFinishing(false);
    }
  }
  if (!progressLoaded) return /*#__PURE__*/React.createElement("div", {
    className: "py-24 text-center font-display font-bold text-slate-400"
  }, "\u0417\u0430\u0433\u0440\u0443\u0436\u0430\u0435\u043C \u0432\u0430\u0440\u0438\u0430\u043D\u0442\u2026 \uD83E\uDDEA");
  if (loadErr || !tasks.length) {
    return /*#__PURE__*/React.createElement("div", {
      className: "max-w-lg mx-auto text-center bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-8 mt-10 fade-up"
    }, /*#__PURE__*/React.createElement("div", {
      className: "text-5xl"
    }, "\uD83E\uDDEA"), /*#__PURE__*/React.createElement("h2", {
      className: "font-display font-bold text-xl mt-3"
    }, "\u0412\u0430\u0440\u0438\u0430\u043D\u0442 \u043D\u0435 \u0437\u0430\u0433\u0440\u0443\u0437\u0438\u043B\u0441\u044F"), /*#__PURE__*/React.createElement("p", {
      className: "text-slate-500 dark:text-slate-400 font-semibold mt-2"
    }, loadErr || 'В файле варианта нет заданий.'), /*#__PURE__*/React.createElement("div", {
      className: "flex justify-center gap-3 mt-6 flex-wrap"
    }, /*#__PURE__*/React.createElement("button", {
      onClick: onRestart,
      className: "bg-indigo-600 text-white font-extrabold px-5 py-3 rounded-2xl active:scale-95 transition"
    }, "\u21BB \u041F\u043E\u0432\u0442\u043E\u0440\u0438\u0442\u044C \u0437\u0430\u0433\u0440\u0443\u0437\u043A\u0443"), /*#__PURE__*/React.createElement("button", {
      onClick: onExit,
      className: "bg-slate-100 dark:bg-slate-800 font-extrabold px-5 py-3 rounded-2xl active:scale-95 transition"
    }, "\u2190 \u041A\u043E \u0432\u0441\u0435\u043C \u0432\u0430\u0440\u0438\u0430\u043D\u0442\u0430\u043C")));
  }
  if (finished) {
    const fr = finished;
    const taskById = {};
    tasks.forEach(t => {
      taskById[t.id] = t;
    });
    const groups = {};
    (fr.results || []).forEach(r => {
      const t = taskById[r.task_id] || r;
      const sec = (sections || []).find(s => s.id === (t.section_id || r.section_id));
      const key = (sec ? sec.name : t.section_name || r.section_name || 'Раздел') + ' · ' + (r.topic || t.topic || 'Без темы');
      if (!groups[key]) groups[key] = {
        key: key,
        total: 0,
        correct: 0,
        errors: 0,
        primary: 0,
        max: 0
      };
      const g = groups[key];
      g.total += 1;
      if (r.correct) g.correct += 1;else g.errors += 1;
      g.primary += Number(r.score || 0);
      g.max += Number(r.max || 0);
    });
    const groupRows = Object.values(groups).sort((a, b) => b.errors - a.errors || a.key.localeCompare(b.key, 'ru'));
    const visibleResults = (fr.results || []).filter(r => resultFilter === 'all' ? true : resultFilter === 'errors' ? !r.correct : Number(r.exam_number) >= 21);
    return /*#__PURE__*/React.createElement("div", {
      className: "max-w-4xl mx-auto space-y-5 fade-up"
    }, /*#__PURE__*/React.createElement("div", {
      className: "bg-gradient-to-br from-indigo-700 via-violet-700 to-fuchsia-700 text-white rounded-[28px] p-8 text-center grid-bg"
    }, /*#__PURE__*/React.createElement("p", {
      className: "text-xs font-display tracking-[0.25em] uppercase opacity-80"
    }, variantTitle, " \xB7 \u0440\u0435\u0437\u0443\u043B\u044C\u0442\u0430\u0442\u044B"), /*#__PURE__*/React.createElement("div", {
      className: "font-display font-black text-6xl mt-3"
    }, fr.primary, /*#__PURE__*/React.createElement("span", {
      className: "text-2xl opacity-70"
    }, "/", fr.max)), /*#__PURE__*/React.createElement("p", {
      className: "font-bold mt-2 text-white/85"
    }, "\u043F\u0435\u0440\u0432\u0438\u0447\u043D\u044B\u0439 \u0431\u0430\u043B\u043B \xB7 \u2248", fr.score100, " \u0438\u0437 100 \xB7 \u0432\u0435\u0440\u043D\u043E \u043F\u043E\u043B\u043D\u043E\u0441\u0442\u044C\u044E: ", fr.correctCount, " \u0438\u0437 ", fr.total, fr.partialCount ? ' · частично: ' + fr.partialCount : ''), /*#__PURE__*/React.createElement("p", {
      className: "text-sm font-semibold text-white/70 mt-1"
    }, "\u041F\u043E\u0442\u0440\u0430\u0447\u0435\u043D\u043E \u0432\u0440\u0435\u043C\u0435\u043D\u0438: ", fmtTrialTime(fr.timeUsedSec), fr.xpGain ? ' · +' + fr.xpGain + ' XP' : ''), /*#__PURE__*/React.createElement("div", {
      className: "flex justify-center gap-3 mt-6 flex-wrap"
    }, /*#__PURE__*/React.createElement("button", {
      onClick: onRestart,
      className: "bg-white text-indigo-700 font-extrabold px-5 py-3 rounded-2xl active:scale-95 transition"
    }, "\u21BB \u041F\u0440\u043E\u0439\u0442\u0438 \u0437\u0430\u043D\u043E\u0432\u043E"), /*#__PURE__*/React.createElement("button", {
      onClick: onStats,
      className: "bg-white/15 border border-white/40 font-extrabold px-5 py-3 rounded-2xl active:scale-95 transition"
    }, "\uD83D\uDCCA \u0421\u0442\u0430\u0442\u0438\u0441\u0442\u0438\u043A\u0430"), /*#__PURE__*/React.createElement("button", {
      onClick: onExit,
      className: "bg-white/15 border border-white/40 font-extrabold px-5 py-3 rounded-2xl active:scale-95 transition"
    }, "\uD83E\uDDEA \u0412\u0441\u0435 \u0432\u0430\u0440\u0438\u0430\u043D\u0442\u044B"))), /*#__PURE__*/React.createElement("section", {
      className: "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-5 sm:p-6"
    }, /*#__PURE__*/React.createElement("h2", {
      className: "font-display font-bold text-lg"
    }, "\u0420\u0430\u0437\u0431\u043E\u0440 \u043E\u0448\u0438\u0431\u043E\u043A \u043F\u043E \u0442\u0435\u043C\u0430\u043C"), /*#__PURE__*/React.createElement("div", {
      className: "space-y-2.5 mt-4"
    }, groupRows.map(g => /*#__PURE__*/React.createElement("div", {
      key: g.key,
      className: `flex flex-wrap items-center gap-x-4 gap-y-1 rounded-2xl px-4 py-3 border ${g.errors ? 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-900' : 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900'}`
    }, /*#__PURE__*/React.createElement("span", {
      className: "font-extrabold text-sm flex-1 min-w-[220px]"
    }, g.key), /*#__PURE__*/React.createElement("span", {
      className: "text-sm font-bold text-slate-500 dark:text-slate-300"
    }, "\u0432\u0435\u0440\u043D\u043E ", g.correct, "/", g.total), /*#__PURE__*/React.createElement("span", {
      className: "text-sm font-bold text-slate-500 dark:text-slate-300"
    }, "\u043F\u0435\u0440\u0432\u0438\u0447\u043D\u044B\u0439 ", g.primary, "/", g.max), /*#__PURE__*/React.createElement("span", {
      className: `text-xs font-black px-2.5 py-1 rounded-full ${g.errors ? 'bg-rose-600 text-white' : 'bg-emerald-600 text-white'}`
    }, g.errors ? 'ошибок: ' + g.errors : 'без ошибок')))), /*#__PURE__*/React.createElement("div", {
      className: "flex flex-wrap gap-2 mt-5"
    }, [['all', 'Все задания'], ['errors', 'Только ошибки'], ['part2', 'Часть 2 · №21–26']].map(([v, l]) => /*#__PURE__*/React.createElement("button", {
      key: v,
      onClick: () => setResultFilter(v),
      className: `text-sm font-extrabold px-4 py-2.5 rounded-2xl transition active:scale-95 ${resultFilter === v ? 'bg-indigo-600 text-white shadow-soft' : 'bg-slate-100 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-950'}`
    }, l)))), visibleResults.length === 0 && /*#__PURE__*/React.createElement("div", {
      className: "text-center font-bold text-slate-400 py-8"
    }, "\u041F\u043E \u044D\u0442\u043E\u043C\u0443 \u0444\u0438\u043B\u044C\u0442\u0440\u0443 \u0437\u0430\u0434\u0430\u043D\u0438\u0439 \u043D\u0435\u0442 \uD83C\uDF89"), visibleResults.map(r => {
      const t = taskById[r.task_id] || r;
      const status = r.score >= r.max && r.max > 0 ? 'correct' : r.score > 0 ? 'partial' : 'wrong';
      const statusLabel = status === 'correct' ? '✓ Верно' : status === 'partial' ? '◐ Частично' : '✗ Неверно';
      const yourDisplay = r.answer ? displayCorrect(t, {
        correct_options: r.answer
      }) : '—';
      return /*#__PURE__*/React.createElement("article", {
        key: r.task_id,
        className: `bg-white dark:bg-slate-900 border-2 rounded-3xl p-5 sm:p-6 ${status === 'correct' ? 'border-emerald-300 dark:border-emerald-900' : status === 'partial' ? 'border-amber-300 dark:border-amber-900' : 'border-rose-300 dark:border-rose-900'}`
      }, /*#__PURE__*/React.createElement("div", {
        className: "flex flex-wrap items-center gap-2 text-xs font-extrabold"
      }, /*#__PURE__*/React.createElement("span", {
        className: status === 'correct' ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 px-2.5 py-1 rounded-full' : status === 'partial' ? 'bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300 px-2.5 py-1 rounded-full' : 'bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300 px-2.5 py-1 rounded-full'
      }, statusLabel, " \xB7 ", r.score, "/", r.max), /*#__PURE__*/React.createElement("span", {
        className: "bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 px-2.5 py-1 rounded-full"
      }, "\u0417\u0430\u0434\u0430\u043D\u0438\u0435 \u2116", r.exam_number), /*#__PURE__*/React.createElement(SectionBadge, {
        task: t,
        sections: sections
      }), /*#__PURE__*/React.createElement("span", {
        className: "text-slate-400"
      }, r.topic || t.topic)), /*#__PURE__*/React.createElement("p", {
        className: "font-bold mt-3 whitespace-pre-line"
      }, /*#__PURE__*/React.createElement(RichText, {
        text: t.question
      })), /*#__PURE__*/React.createElement("p", {
        className: "text-sm font-semibold mt-3 text-slate-600 dark:text-slate-300"
      }, "\u0412\u0430\u0448 \u043E\u0442\u0432\u0435\u0442: ", /*#__PURE__*/React.createElement("b", null, String(yourDisplay)), " \xB7 \u041F\u0440\u0430\u0432\u0438\u043B\u044C\u043D\u044B\u0439: ", /*#__PURE__*/React.createElement("b", {
        className: "text-indigo-600 dark:text-indigo-400"
      }, displayCorrect(t, {
        correct_options: r.correct_answer
      })), taskTypeOf(t) === 'numeric' && t.unit ? ' ' + t.unit : ''), (t.solution || r.solution) && /*#__PURE__*/React.createElement("div", {
        className: "mt-3 bg-slate-50 dark:bg-slate-800/70 rounded-2xl p-4 text-sm whitespace-pre-line font-medium text-slate-700 dark:text-slate-200"
      }, /*#__PURE__*/React.createElement("b", {
        className: "text-indigo-600 dark:text-indigo-400"
      }, "\u042D\u0442\u0430\u043B\u043E\u043D\u043D\u043E\u0435 \u0440\u0435\u0448\u0435\u043D\u0438\u0435:"), /*#__PURE__*/React.createElement("div", {
        className: "mt-1"
      }, /*#__PURE__*/React.createElement(RichText, {
        text: t.solution || r.solution
      }))), Number(r.exam_number) >= 21 && (t.criteria || r.criteria) && /*#__PURE__*/React.createElement("div", {
        className: "mt-3 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 rounded-2xl p-4 text-sm font-semibold whitespace-pre-line"
      }, /*#__PURE__*/React.createElement("b", null, "\u041A\u0440\u0438\u0442\u0435\u0440\u0438\u0438 \u043E\u0446\u0435\u043D\u0438\u0432\u0430\u043D\u0438\u044F:"), /*#__PURE__*/React.createElement("div", {
        className: "mt-1 font-medium"
      }, t.criteria || r.criteria)));
    }));
  }
  const answeredCount = tasks.filter(t => isAnswered(t)).length;
  const trialLim = ptLimitsInfo(user);
  if (!finished && !trialLim.unlimited && (trialLim.remaining || 0) <= 0) {
    return /*#__PURE__*/React.createElement("div", {
      className: "max-w-lg mx-auto text-center bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-8 mt-10 fade-up"
    }, /*#__PURE__*/React.createElement("div", {
      className: "text-5xl"
    }, "\uD83D\uDEA7"), /*#__PURE__*/React.createElement("h2", {
      className: "font-display font-bold text-xl mt-3"
    }, "\u0414\u043D\u0435\u0432\u043D\u043E\u0439 \u043B\u0438\u043C\u0438\u0442 \u0438\u0441\u0447\u0435\u0440\u043F\u0430\u043D"), /*#__PURE__*/React.createElement("p", {
      className: "text-slate-500 dark:text-slate-400 font-semibold mt-2 text-sm"
    }, "\u0411\u0435\u0441\u043F\u043B\u0430\u0442\u043D\u044B\u0439 \u043B\u0438\u043C\u0438\u0442: \u0440\u0435\u0448\u0435\u043D\u043E ", trialLim.used_today, " \u0438\u0437 ", trialLim.limit, " \u0437\u0430\u0434\u0430\u0447 \u0441\u0435\u0433\u043E\u0434\u043D\u044F. \u041F\u0440\u043E\u0431\u043D\u044B\u0435 \u0432\u0430\u0440\u0438\u0430\u043D\u0442\u044B \u0442\u043E\u0436\u0435 \u0440\u0430\u0441\u0445\u043E\u0434\u0443\u044E\u0442 \u0434\u043D\u0435\u0432\u043D\u043E\u0439 \u043B\u0438\u043C\u0438\u0442, \u043F\u043E\u044D\u0442\u043E\u043C\u0443 \u043D\u043E\u0432\u044B\u0439 \u0432\u0430\u0440\u0438\u0430\u043D\u0442 \u043D\u0430\u0447\u043D\u0451\u0442\u0441\u044F \u0437\u0430\u0432\u0442\u0440\u0430 \u0438\u043B\u0438 \u0441 Premium. \u0423\u0436\u0435 \u043D\u0430\u0447\u0430\u0442\u044B\u0439 \u0432\u0430\u0440\u0438\u0430\u043D\u0442 \u0441\u043E\u0445\u0440\u0430\u043D\u0451\u043D \u2014 \u0435\u0433\u043E \u043C\u043E\u0436\u043D\u043E \u043F\u0440\u043E\u0434\u043E\u043B\u0436\u0438\u0442\u044C \u043F\u043E\u0437\u0436\u0435."), /*#__PURE__*/React.createElement("div", {
      className: "flex gap-2 justify-center mt-5 flex-wrap"
    }, /*#__PURE__*/React.createElement("button", {
      onClick: onExit,
      className: "bg-indigo-600 text-white font-extrabold px-5 py-3 rounded-2xl active:scale-95 transition"
    }, "\u2190 \u041A \u0432\u0430\u0440\u0438\u0430\u043D\u0442\u0430\u043C"), /*#__PURE__*/React.createElement("button", {
      onClick: onStats,
      className: "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-extrabold px-5 py-3 rounded-2xl active:scale-95 transition"
    }, "\u0421\u0442\u0430\u0442\u0438\u0441\u0442\u0438\u043A\u0430")));
  }
  const lowTime = timeLeft < 300;
  return /*#__PURE__*/React.createElement("div", {
    className: "max-w-4xl mx-auto fade-up"
  }, /*#__PURE__*/React.createElement("div", {
    className: "flex flex-wrap items-center gap-2 sm:gap-3 mb-4"
  }, /*#__PURE__*/React.createElement("button", {
    onClick: onExit,
    className: "font-extrabold text-sm bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-3.5 py-2.5 rounded-2xl hover:border-indigo-400 active:scale-95 transition"
  }, "\u2190 \u041A \u0432\u0430\u0440\u0438\u0430\u043D\u0442\u0430\u043C"), /*#__PURE__*/React.createElement("span", {
    className: "text-xs font-extrabold px-3 py-2 rounded-full bg-violet-100 dark:bg-violet-950 text-violet-700 dark:text-violet-300"
  }, "\uD83E\uDDEA ", variantTitle), /*#__PURE__*/React.createElement("span", {
    className: "text-sm font-extrabold text-slate-500 dark:text-slate-400"
  }, "\u0417\u0430\u0434\u0430\u043D\u0438\u0435 ", idx + 1, " \u0438\u0437 ", tasks.length), /*#__PURE__*/React.createElement("span", {
    className: `ml-auto font-display font-bold px-3 py-2 rounded-2xl ${lowTime ? 'bg-rose-600 text-white animate-pulse' : 'bg-slate-900 dark:bg-white text-white dark:text-slate-900'}`
  }, "\u23F1 ", fmtTrialTime(timeLeft)), /*#__PURE__*/React.createElement("button", {
    onClick: () => setPaused(p => !p),
    className: "font-extrabold text-sm bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-3.5 py-2.5 rounded-2xl hover:border-indigo-400 active:scale-95 transition"
  }, paused ? '▶ Продолжить' : '⏸ Пауза')), /*#__PURE__*/React.createElement("div", {
    className: "h-2.5 bg-slate-200 dark:bg-slate-800 rounded-full overflow-hidden mb-5"
  }, /*#__PURE__*/React.createElement("div", {
    className: "h-full bg-gradient-to-r from-indigo-500 via-violet-500 to-fuchsia-500 transition-all duration-500",
    style: {
      width: (tasks.length ? answeredCount / tasks.length * 100 : 0) + '%'
    }
  })), /*#__PURE__*/React.createElement("section", {
    className: "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-4 sm:p-5 mb-5 shadow-sm"
  }, /*#__PURE__*/React.createElement("div", {
    className: "flex flex-wrap items-center justify-between gap-2"
  }, /*#__PURE__*/React.createElement("h2", {
    className: "font-display font-bold"
  }, "\u041A\u0430\u0440\u0442\u0430 \u043E\u0442\u0432\u0435\u0442\u043E\u0432"), /*#__PURE__*/React.createElement("p", {
    className: "text-xs font-extrabold text-slate-400"
  }, "\u043E\u0442\u0432\u0435\u0447\u0435\u043D\u043E ", answeredCount, "/", tasks.length, " \xB7 \u043F\u0440\u043E\u043F\u0443\u0449\u0435\u043D\u043E ", tasks.length - answeredCount, "/", tasks.length)), /*#__PURE__*/React.createElement("div", {
    className: "grid grid-cols-5 sm:grid-cols-10 gap-2 mt-3"
  }, tasks.map((t, i) => {
    const done = isAnswered(t);
    const current = i === idx;
    return /*#__PURE__*/React.createElement("button", {
      key: t.id,
      onClick: () => setIdx(i),
      title: 'Задание №' + t.exam_number + (current ? ' · текущее' : done ? ' · отвечено' : ' · пропущено'),
      className: `h-10 rounded-xl text-sm font-black transition active:scale-90 ${current ? 'ring-2 ring-indigo-500 ring-offset-2 dark:ring-offset-slate-950 ' : ''}${done ? 'bg-indigo-600 text-white' : 'bg-white dark:bg-slate-950 border-2 border-dashed border-slate-300 dark:border-slate-700 text-slate-500 dark:text-slate-400'}`
    }, t.exam_number);
  })), /*#__PURE__*/React.createElement("div", {
    className: "flex flex-wrap gap-4 mt-3 text-[11px] font-bold text-slate-400"
  }, /*#__PURE__*/React.createElement("span", null, /*#__PURE__*/React.createElement("span", {
    className: "inline-block w-2.5 h-2.5 rounded bg-indigo-600 align-middle mr-1"
  }), "\u043E\u0442\u0432\u0435\u0447\u0435\u043D\u043E"), /*#__PURE__*/React.createElement("span", null, /*#__PURE__*/React.createElement("span", {
    className: "inline-block w-2.5 h-2.5 rounded border-2 border-dashed border-slate-400 align-middle mr-1"
  }), "\u043F\u0440\u043E\u043F\u0443\u0449\u0435\u043D\u043E"), /*#__PURE__*/React.createElement("span", null, /*#__PURE__*/React.createElement("span", {
    className: "inline-block w-2.5 h-2.5 rounded ring-2 ring-indigo-500 align-middle mr-1"
  }), "\u0442\u0435\u043A\u0443\u0449\u0435\u0435"))), paused && /*#__PURE__*/React.createElement("div", {
    className: "mb-5 rounded-3xl border-2 border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-5 text-center pop-in"
  }, /*#__PURE__*/React.createElement("div", {
    className: "text-3xl"
  }, "\u23F8"), /*#__PURE__*/React.createElement("h2", {
    className: "font-display font-black text-xl mt-1"
  }, "\u041F\u0430\u0443\u0437\u0430"), /*#__PURE__*/React.createElement("p", {
    className: "text-sm font-semibold text-slate-600 dark:text-slate-300 mt-1"
  }, "\u0422\u0430\u0439\u043C\u0435\u0440 \u043E\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D, \u043E\u0442\u0432\u0435\u0442\u044B \u0430\u0432\u0442\u043E\u0441\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u044B. \u041C\u043E\u0436\u043D\u043E \u0437\u0430\u043A\u0440\u044B\u0442\u044C \u0441\u0442\u0440\u0430\u043D\u0438\u0446\u0443 \u0438 \u0432\u0435\u0440\u043D\u0443\u0442\u044C\u0441\u044F \u043F\u043E\u0437\u0436\u0435."), /*#__PURE__*/React.createElement("button", {
    onClick: () => setPaused(false),
    className: "mt-4 bg-indigo-600 hover:bg-indigo-500 text-white font-extrabold px-5 py-3 rounded-2xl active:scale-95 transition"
  }, "\u25B6 \u041F\u0440\u043E\u0434\u043E\u043B\u0436\u0438\u0442\u044C")), task && /*#__PURE__*/React.createElement("article", {
    key: task.id,
    className: "pop-in bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-[28px] p-5 sm:p-8 shadow-sm"
  }, /*#__PURE__*/React.createElement("div", {
    className: "flex flex-wrap items-center gap-2 text-xs font-bold"
  }, /*#__PURE__*/React.createElement("span", {
    className: "bg-violet-100 dark:bg-violet-950 text-violet-700 dark:text-violet-300 px-2.5 py-1 rounded-full font-extrabold"
  }, "\u0427\u0430\u0441\u0442\u044C ", Number(task.exam_number) <= 20 ? 1 : 2), /*#__PURE__*/React.createElement(SectionBadge, {
    task: task,
    sections: sections
  }), /*#__PURE__*/React.createElement("span", {
    className: "bg-slate-100 dark:bg-slate-800 px-2.5 py-1 rounded-full font-extrabold"
  }, "\u0415\u0413\u042D \u2116", task.exam_number), /*#__PURE__*/React.createElement("span", {
    className: "text-slate-500 dark:text-slate-400 font-semibold"
  }, task.topic), /*#__PURE__*/React.createElement("span", {
    className: "ml-auto flex items-center gap-2"
  }, /*#__PURE__*/React.createElement(Stars, {
    n: task.difficulty
  }), /*#__PURE__*/React.createElement("span", {
    className: "text-slate-400"
  }, DIFF_LABEL[task.difficulty]))), /*#__PURE__*/React.createElement("p", {
    className: "text-[17px] sm:text-lg font-bold leading-relaxed mt-4 whitespace-pre-line"
  }, /*#__PURE__*/React.createElement(RichText, {
    text: task.question
  })), /*#__PURE__*/React.createElement("div", {
    className: "mt-6"
  }, taskTypeOf(task) === 'single_choice' && task.options && /*#__PURE__*/React.createElement("div", {
    className: "space-y-2.5"
  }, task.options.map((opt, i) => {
    const val = String(i + 1);
    const sel = String(answers[task.id]) === val;
    return /*#__PURE__*/React.createElement("label", {
      key: i,
      className: "opt-radio block cursor-pointer"
    }, /*#__PURE__*/React.createElement("input", {
      type: "radio",
      name: 'trial-q-' + task.id,
      className: "sr-only",
      checked: sel,
      disabled: paused,
      onChange: () => setAnswers(p => ({
        ...p,
        [task.id]: val
      }))
    }), /*#__PURE__*/React.createElement("span", {
      className: `flex items-start gap-3 border-2 rounded-2xl px-4 py-3.5 font-semibold transition ${sel ? '' : 'border-slate-200 dark:border-slate-700 hover:border-indigo-300 bg-white dark:bg-slate-900'}`
    }, /*#__PURE__*/React.createElement("span", {
      className: "shrink-0 w-7 h-7 rounded-full bg-indigo-600 text-white grid place-items-center text-xs font-display font-bold"
    }, i + 1), /*#__PURE__*/React.createElement("span", {
      className: "pt-0.5 whitespace-pre-line"
    }, opt)));
  })), taskTypeOf(task) === 'multi_choice' && task.options && /*#__PURE__*/React.createElement("div", {
    className: "space-y-2.5"
  }, /*#__PURE__*/React.createElement("p", {
    className: "text-xs font-extrabold uppercase tracking-wide text-indigo-600 dark:text-indigo-400"
  }, "\u0412\u044B\u0431\u0435\u0440\u0438\u0442\u0435 \u0432\u0441\u0435 \u0432\u0435\u0440\u043D\u044B\u0435 \u0432\u0430\u0440\u0438\u0430\u043D\u0442\u044B"), task.options.map((opt, i) => {
    const val = i + 1;
    const arr = Array.isArray(answers[task.id]) ? answers[task.id] : [];
    const sel = arr.includes(val);
    return /*#__PURE__*/React.createElement("label", {
      key: i,
      className: "opt-check block cursor-pointer"
    }, /*#__PURE__*/React.createElement("input", {
      type: "checkbox",
      className: "sr-only",
      checked: sel,
      disabled: paused,
      onChange: e => {
        setAnswers(p => {
          const cur = Array.isArray(p[task.id]) ? p[task.id] : [];
          return {
            ...p,
            [task.id]: e.target.checked ? [...cur, val] : cur.filter(x => x !== val)
          };
        });
      }
    }), /*#__PURE__*/React.createElement("span", {
      className: `flex items-start gap-3 border-2 rounded-2xl px-4 py-3.5 font-semibold transition ${sel ? '' : 'border-slate-200 dark:border-slate-700 hover:border-indigo-300 bg-white dark:bg-slate-900'}`
    }, /*#__PURE__*/React.createElement("span", {
      className: `shrink-0 w-7 h-7 rounded-lg grid place-items-center text-xs font-display font-bold ${sel ? 'bg-indigo-600 text-white' : 'bg-slate-200 dark:bg-slate-700'}`
    }, sel ? '✓' : i + 1), /*#__PURE__*/React.createElement("span", {
      className: "pt-0.5 whitespace-pre-line"
    }, opt)));
  })), (taskTypeOf(task) === 'numeric' || taskTypeOf(task) === 'short') && /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("label", {
    className: "text-xs font-extrabold uppercase tracking-wide text-slate-400"
  }, taskTypeOf(task) === 'numeric' ? 'Ваш числовой ответ' : 'Краткий ответ'), /*#__PURE__*/React.createElement("div", {
    className: "flex gap-2 mt-2"
  }, /*#__PURE__*/React.createElement("input", {
    value: answers[task.id] || '',
    disabled: paused,
    onChange: e => setAnswers(p => ({
      ...p,
      [task.id]: e.target.value
    })),
    placeholder: taskTypeOf(task) === 'numeric' ? 'Например: 12 или 2,5' : 'Введите ответ',
    inputMode: taskTypeOf(task) === 'numeric' ? 'decimal' : 'text',
    autoFocus: !paused,
    className: "flex-1 min-w-0 text-lg font-extrabold bg-slate-50 dark:bg-slate-800 border-2 border-slate-200 dark:border-slate-700 rounded-2xl px-4 py-3.5 outline-none focus:border-indigo-500 focus:ring-4 ring-indigo-100 dark:ring-indigo-950 disabled:opacity-60"
  }), task.unit && /*#__PURE__*/React.createElement("span", {
    className: "self-center font-extrabold text-slate-400 bg-slate-100 dark:bg-slate-800 px-3 py-2.5 rounded-xl text-sm"
  }, task.unit)), taskTypeOf(task) === 'numeric' && /*#__PURE__*/React.createElement("p", {
    className: "text-xs text-slate-400 font-semibold mt-2"
  }, "\u041C\u043E\u0436\u043D\u043E \u043F\u0438\u0441\u0430\u0442\u044C \xAB5 \u043C/\u0441\xBB, \xAB2,5\xBB \u0438\u043B\u0438 \xAB2.5\xBB \u2014 \u0435\u0434\u0438\u043D\u0438\u0446\u044B \u0438 \u0437\u0430\u043F\u044F\u0442\u0430\u044F \u0443\u0447\u0438\u0442\u044B\u0432\u0430\u044E\u0442\u0441\u044F, \u043F\u043E\u0433\u0440\u0435\u0448\u043D\u043E\u0441\u0442\u044C \u0434\u043E ", ((Number(task.tolerance) || 0.02) * 100).toFixed(0), "%.")), Number(task.exam_number) >= 21 && /*#__PURE__*/React.createElement("div", {
    className: "mt-5"
  }, /*#__PURE__*/React.createElement("label", {
    className: "text-xs font-extrabold uppercase tracking-wide text-slate-400"
  }, "\u0427\u0435\u0440\u043D\u043E\u0432\u0438\u043A \u0440\u0435\u0448\u0435\u043D\u0438\u044F (\u0441\u043E\u0445\u0440\u0430\u043D\u044F\u0435\u0442\u0441\u044F, \u043D\u0435 \u043F\u0440\u043E\u0432\u0435\u0440\u044F\u0435\u0442\u0441\u044F \u0430\u0432\u0442\u043E\u043C\u0430\u0442\u0438\u0447\u0435\u0441\u043A\u0438)"), /*#__PURE__*/React.createElement("textarea", {
    value: drafts[task.id] || '',
    disabled: paused,
    onChange: e => setDrafts(p => ({
      ...p,
      [task.id]: e.target.value
    })),
    rows: "4",
    placeholder: "\u0417\u0430\u043F\u0438\u0448\u0438\u0442\u0435 \u0445\u043E\u0434 \u0440\u0435\u0448\u0435\u043D\u0438\u044F: \u0444\u043E\u0440\u043C\u0443\u043B\u044B, \u043F\u043E\u0434\u0441\u0442\u0430\u043D\u043E\u0432\u043A\u0443 \u0438 \u043E\u0442\u0432\u0435\u0442\u2026",
    className: "mt-2 w-full bg-slate-50 dark:bg-slate-800 border-2 border-slate-200 dark:border-slate-700 rounded-2xl px-4 py-3.5 font-semibold outline-none focus:border-indigo-500 focus:ring-4 ring-indigo-100 dark:ring-indigo-950 disabled:opacity-60"
  }), /*#__PURE__*/React.createElement("p", {
    className: "text-xs text-slate-400 font-semibold mt-2"
  }, "\u041F\u043E\u0441\u043B\u0435 \u0437\u0430\u0432\u0435\u0440\u0448\u0435\u043D\u0438\u044F \u0437\u0434\u0435\u0441\u044C \u043F\u043E\u044F\u0432\u044F\u0442\u0441\u044F \u044D\u0442\u0430\u043B\u043E\u043D\u043D\u043E\u0435 \u0440\u0435\u0448\u0435\u043D\u0438\u0435 \u0438 \u043A\u0440\u0438\u0442\u0435\u0440\u0438\u0438 \u043E\u0446\u0435\u043D\u0438\u0432\u0430\u043D\u0438\u044F.")))), /*#__PURE__*/React.createElement("div", {
    className: "flex flex-wrap gap-3 mt-5"
  }, /*#__PURE__*/React.createElement("button", {
    onClick: () => setIdx(Math.max(0, idx - 1)),
    disabled: idx === 0,
    className: "px-5 py-3.5 rounded-2xl font-extrabold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 disabled:opacity-40 active:scale-95 transition"
  }, "\u2190 \u041D\u0430\u0437\u0430\u0434"), idx < tasks.length - 1 ? /*#__PURE__*/React.createElement("button", {
    onClick: () => setIdx(idx + 1),
    className: "flex-1 min-w-[170px] bg-gradient-to-r from-indigo-600 to-violet-600 text-white font-display font-bold py-3.5 rounded-2xl shadow-soft hover:scale-[1.02] active:scale-95 transition"
  }, "\u0414\u0430\u043B\u0435\u0435 \u2192 ", /*#__PURE__*/React.createElement("span", {
    className: "opacity-70 text-xs"
  }, "(\u043E\u0442\u0432\u0435\u0447\u0435\u043D\u043E ", answeredCount, "/", tasks.length, ")")) : /*#__PURE__*/React.createElement("button", {
    disabled: finishing,
    className: "flex-1 min-w-[170px] bg-transparent"
  }), /*#__PURE__*/React.createElement("button", {
    onClick: () => setPaused(p => !p),
    className: "px-5 py-3.5 rounded-2xl font-extrabold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 active:scale-95 transition"
  }, paused ? '▶ Продолжить' : '⏸ Пауза')), /*#__PURE__*/React.createElement("button", {
    onClick: () => finishVariant(false),
    disabled: finishing,
    className: "w-full mt-3 bg-rose-600 hover:bg-rose-500 text-white font-display font-bold py-3.5 rounded-2xl shadow-soft active:scale-[.98] transition disabled:opacity-50"
  }, finishing ? 'Проверяем…' : '🏁 Завершить вариант досрочно (' + answeredCount + '/' + tasks.length + ' отвечено)'), /*#__PURE__*/React.createElement("p", {
    className: "text-center text-xs font-semibold text-slate-400 mt-2"
  }, "\u041E\u0442\u0432\u0435\u0442\u044B \u0441\u043E\u0445\u0440\u0430\u043D\u044F\u044E\u0442\u0441\u044F \u0430\u0432\u0442\u043E\u043C\u0430\u0442\u0438\u0447\u0435\u0441\u043A\u0438. \u041F\u0440\u0438 \u043F\u0435\u0440\u0435\u0437\u0430\u0433\u0440\u0443\u0437\u043A\u0435 \u0441\u0442\u0440\u0430\u043D\u0438\u0446\u044B \u0432\u0430\u0440\u0438\u0430\u043D\u0442 \u043E\u0442\u043A\u0440\u043E\u0435\u0442\u0441\u044F \u0441 \u0442\u0435\u043A\u0443\u0449\u0435\u0433\u043E \u0437\u0430\u0434\u0430\u043D\u0438\u044F."));
}

/* ---------------- Stats ---------------- */
function StatsView({
  stats,
  user,
  setUser,
  token,
  reload,
  showToast,
  goHome,
  onPricing,
  onOpenLeaders
}) {
  const [nameDraft, setNameDraft] = useState(user || 'guest');
  useEffect(() => setNameDraft(user || 'guest'), [user]);
  const reset = async () => {
    if (!window.confirm(`Сбросить всю статистику пользователя «${user}»?`)) return;
    try {
      await api('/api/reset-stats', {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({
          user
        })
      });
      showToast('Статистика сброшена');
      reload();
    } catch (e) {
      showToast(e.message);
    }
  };
  if (!stats) return /*#__PURE__*/React.createElement("div", {
    className: "py-20 text-center font-display font-bold text-slate-400"
  }, "\u0417\u0430\u0433\u0440\u0443\u0436\u0430\u0435\u043C \u0441\u0442\u0430\u0442\u0438\u0441\u0442\u0438\u043A\u0443\u2026");
  const cards = [['✅', stats.mastered || 0, 'задач решено верно\n(из пройденных)'], ['🎯', (stats.percent || 0) + '%', 'точность ответов'], ['✍️', stats.total_attempts || 0, 'всего попыток'], ['🏆', stats.unique_solved || 0, 'задач хотя бы раз\nрешено верно']];
  return /*#__PURE__*/React.createElement("div", {
    className: "space-y-6 fade-up"
  }, /*#__PURE__*/React.createElement("div", {
    className: "flex flex-wrap items-end justify-between gap-3"
  }, /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("h1", {
    className: "font-display font-black text-2xl sm:text-3xl"
  }, "\u0421\u0442\u0430\u0442\u0438\u0441\u0442\u0438\u043A\u0430"), /*#__PURE__*/React.createElement("p", {
    className: "text-slate-500 dark:text-slate-400 font-semibold mt-1"
  }, "\u041F\u0440\u043E\u0444\u0438\u043B\u044C: ", /*#__PURE__*/React.createElement("b", {
    className: "text-indigo-600 dark:text-indigo-400"
  }, user), stats.limits && (stats.limits.unlimited ? /*#__PURE__*/React.createElement("span", {
    className: "text-amber-600 dark:text-amber-400 font-extrabold"
  }, " \xB7 \uD83D\uDC51 \u0431\u0435\u0437 \u043B\u0438\u043C\u0438\u0442\u0430") : /*#__PURE__*/React.createElement("span", null, stats.limits.role === 'guest' ? ' · гостевой режим' : '', " \xB7 \u0441\u0435\u0433\u043E\u0434\u043D\u044F \u0431\u0435\u0441\u043F\u043B\u0430\u0442\u043D\u043E ", stats.limits.used_today, " \u0438\u0437 ", stats.limits.limit, " ", /*#__PURE__*/React.createElement("button", {
    onClick: onPricing,
    className: "text-indigo-600 dark:text-indigo-400 font-extrabold hover:underline"
  }, "\xB7 Premium"))))), /*#__PURE__*/React.createElement("div", {
    className: "flex gap-2"
  }, /*#__PURE__*/React.createElement("input", {
    value: nameDraft,
    onChange: e => setNameDraft(e.target.value),
    className: "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2.5 font-bold outline-none focus:ring-2 ring-indigo-500 w-40"
  }), /*#__PURE__*/React.createElement("button", {
    onClick: () => setUser(nameDraft.trim() || 'guest'),
    className: "bg-indigo-600 text-white font-extrabold px-4 rounded-xl active:scale-95 transition"
  }, "\u0421\u043C\u0435\u043D\u0438\u0442\u044C"), /*#__PURE__*/React.createElement("button", {
    onClick: reset,
    className: "bg-rose-50 dark:bg-rose-950 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-900 font-extrabold px-4 rounded-xl active:scale-95 transition"
  }, "\u0421\u0431\u0440\u043E\u0441\u0438\u0442\u044C"))), /*#__PURE__*/React.createElement("div", {
    className: "grid grid-cols-2 lg:grid-cols-4 gap-4"
  }, cards.map(([ic, v, l], i) => /*#__PURE__*/React.createElement("div", {
    key: i,
    className: "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-5 text-center shadow-sm"
  }, /*#__PURE__*/React.createElement("div", {
    className: "text-3xl"
  }, ic), /*#__PURE__*/React.createElement("div", {
    className: "font-display font-black text-3xl mt-1.5"
  }, v), /*#__PURE__*/React.createElement("div", {
    className: "text-xs font-bold text-slate-400 mt-1 whitespace-pre-line leading-snug"
  }, l)))), /*#__PURE__*/React.createElement(LeaderboardTeaser, {
    onOpenLeaders: onOpenLeaders
  }), /*#__PURE__*/React.createElement("div", {
    className: "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-5 sm:p-7"
  }, /*#__PURE__*/React.createElement("h2", {
    className: "font-display font-bold text-lg"
  }, "\u041F\u043E \u0440\u0430\u0437\u0434\u0435\u043B\u0430\u043C"), /*#__PURE__*/React.createElement("div", {
    className: "space-y-4 mt-4"
  }, (stats.per_section || []).map(s => /*#__PURE__*/React.createElement("div", {
    key: s.section_id
  }, /*#__PURE__*/React.createElement("div", {
    className: "flex justify-between text-sm font-bold gap-3"
  }, /*#__PURE__*/React.createElement("span", null, s.icon, " ", s.name), /*#__PURE__*/React.createElement("span", {
    className: "text-slate-400 shrink-0"
  }, s.correct, "/", s.attempts, " \xB7 ", s.percent, "%")), /*#__PURE__*/React.createElement("div", {
    className: "h-3 bg-slate-100 dark:bg-slate-800 rounded-full mt-1.5 overflow-hidden"
  }, /*#__PURE__*/React.createElement("div", {
    className: "h-full bg-gradient-to-r from-indigo-500 to-violet-500 rounded-full transition-all duration-700",
    style: {
      width: (s.percent || 0) + '%'
    }
  }))))), !stats.total_attempts && /*#__PURE__*/React.createElement("div", {
    className: "mt-6 text-center bg-indigo-50 dark:bg-indigo-950/50 rounded-2xl p-5"
  }, /*#__PURE__*/React.createElement("p", {
    className: "font-bold"
  }, "\u041F\u043E\u043A\u0430 \u043F\u0443\u0441\u0442\u043E \u2014 \u0440\u0435\u0448\u0438\u0442\u0435 \u043F\u0435\u0440\u0432\u0443\u044E \u0437\u0430\u0434\u0430\u0447\u0443!"), /*#__PURE__*/React.createElement("button", {
    onClick: goHome,
    className: "mt-3 bg-indigo-600 text-white font-extrabold px-5 py-2.5 rounded-xl active:scale-95 transition"
  }, "\u041A \u0437\u0430\u0434\u0430\u043D\u0438\u044F\u043C \u2192"))), !!(stats.history || []).length && /*#__PURE__*/React.createElement("div", {
    className: "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-5 sm:p-7 overflow-x-auto"
  }, /*#__PURE__*/React.createElement("h2", {
    className: "font-display font-bold text-lg mb-4"
  }, "\u0418\u0441\u0442\u043E\u0440\u0438\u044F \u043F\u043E\u0441\u043B\u0435\u0434\u043D\u0438\u0445 \u043F\u043E\u043F\u044B\u0442\u043E\u043A"), /*#__PURE__*/React.createElement("table", {
    className: "w-full text-sm min-w-[640px]"
  }, /*#__PURE__*/React.createElement("thead", null, /*#__PURE__*/React.createElement("tr", {
    className: "text-left text-slate-400 border-b border-slate-100 dark:border-slate-800"
  }, ['Дата', 'Задача', 'Режим', 'Ответ', 'Итог'].map(h => /*#__PURE__*/React.createElement("th", {
    key: h,
    className: "py-2.5 pr-4 font-extrabold text-xs uppercase tracking-wide"
  }, h)))), /*#__PURE__*/React.createElement("tbody", null, stats.history.map(h => /*#__PURE__*/React.createElement("tr", {
    key: h.id,
    className: "border-b border-slate-50 dark:border-slate-800/60 font-medium"
  }, /*#__PURE__*/React.createElement("td", {
    className: "py-2.5 pr-4 text-slate-400 whitespace-nowrap"
  }, new Date(h.created_at).toLocaleString('ru-RU', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit'
  })), /*#__PURE__*/React.createElement("td", {
    className: "py-2.5 pr-4 max-w-[280px]"
  }, /*#__PURE__*/React.createElement("span", {
    className: "line-clamp-2"
  }, h.question || '№' + h.task_id), /*#__PURE__*/React.createElement("span", {
    className: "text-xs text-slate-400"
  }, "\u0415\u0413\u042D \u2116", h.exam_number, " \xB7 ", h.topic || '')), /*#__PURE__*/React.createElement("td", {
    className: "py-2.5 pr-4"
  }, h.mode === 'exam' ? '📝 Экзамен' : '🎓 Тренировка'), /*#__PURE__*/React.createElement("td", {
    className: "py-2.5 pr-4 font-bold"
  }, h.user_answer || '—'), /*#__PURE__*/React.createElement("td", {
    className: "py-2.5"
  }, h.is_correct ? /*#__PURE__*/React.createElement("span", {
    className: "bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 px-2 py-1 rounded-full text-xs font-extrabold"
  }, "\u2713 \u0432\u0435\u0440\u043D\u043E") : /*#__PURE__*/React.createElement("span", {
    className: "bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300 px-2 py-1 rounded-full text-xs font-extrabold"
  }, "\u2717 \u043D\u0435\u0442"))))))));
}

/* ---------------- Logout confirm ---------------- */
function LogoutConfirm({
  name,
  onClose,
  onConfirm
}) {
  return /*#__PURE__*/React.createElement("div", {
    className: "fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm grid place-items-center px-4",
    onClick: onClose
  }, /*#__PURE__*/React.createElement("div", {
    className: "pop-in w-full max-w-md bg-white dark:bg-slate-900 rounded-[28px] p-6 sm:p-8 shadow-2xl text-center",
    onClick: e => e.stopPropagation()
  }, /*#__PURE__*/React.createElement("div", {
    className: "text-5xl"
  }, "\uD83D\uDC4B"), /*#__PURE__*/React.createElement("h2", {
    className: "font-display font-black text-2xl mt-3"
  }, "\u0412\u044B \u0442\u043E\u0447\u043D\u043E \u0445\u043E\u0442\u0438\u0442\u0435 \u0432\u044B\u0439\u0442\u0438 \u0438\u0437 \u0430\u043A\u043A\u0430\u0443\u043D\u0442\u0430?"), /*#__PURE__*/React.createElement("p", {
    className: "text-slate-500 dark:text-slate-400 font-semibold mt-2"
  }, name ? /*#__PURE__*/React.createElement("span", null, "\u0412\u044B \u0432\u044B\u0439\u0434\u0435\u0442\u0435 \u0438\u0437 \u0430\u043A\u043A\u0430\u0443\u043D\u0442\u0430 \xAB", /*#__PURE__*/React.createElement("b", null, name), "\xBB. \u041F\u0440\u043E\u0433\u0440\u0435\u0441\u0441 \u0438 \u043F\u043E\u0434\u043F\u0438\u0441\u043A\u0430 \u0441\u043E\u0445\u0440\u0430\u043D\u044F\u0442\u0441\u044F \u2014 \u043C\u043E\u0436\u043D\u043E \u0431\u0443\u0434\u0435\u0442 \u0432\u043E\u0439\u0442\u0438 \u0441\u043D\u043E\u0432\u0430.") : 'Вы выйдете из текущего аккаунта. Прогресс и подписка сохранятся — можно будет войти снова.'), /*#__PURE__*/React.createElement("div", {
    className: "grid grid-cols-2 gap-3 mt-6"
  }, /*#__PURE__*/React.createElement("button", {
    onClick: onClose,
    className: "py-3.5 rounded-2xl font-extrabold bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 active:scale-95 transition"
  }, "\u041E\u0442\u043C\u0435\u043D\u0430"), /*#__PURE__*/React.createElement("button", {
    onClick: onConfirm,
    className: "py-3.5 rounded-2xl font-extrabold bg-rose-600 text-white shadow-lg hover:bg-rose-500 active:scale-95 transition"
  }, "\u0412\u044B\u0439\u0442\u0438"))));
}

/* ---------------- Leaderboard ---------------- */
function useLeaderboardData() {
  const [data, setData] = useState(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    api('/api/leaderboard' + (tick ? '?force=1' : '')).then(d => {
      if (!alive || !d) return;
      if (d.mode === 'server' && Array.isArray(d.entries)) {
        /* сервер отдаёт только реальных пользователей; демо-строки добавляем на клиенте */
        const demo = PT_DEMO_LEADERBOARD.map(e => ({
          ...e,
          accuracy: e.total ? Math.round(1000 * e.correct / e.total) / 10 : 0
        }));
        const merged = d.entries.concat(demo).sort((a, b) => (b.xp || 0) - (a.xp || 0));
        setData({
          ...d,
          entries: merged,
          status: 'online'
        });
      } else setData(d);
    }).catch(() => {
      if (alive) setData({
        entries: [],
        status: 'local',
        mode: 'local',
        message: 'Локальный режим',
        can_push: false
      });
    });
    return () => {
      alive = false;
    };
  }, [tick]);
  const reload = () => setTick(t => t + 1);
  return [data, reload, setData];
}
function LeaderboardTeaser({
  onOpenLeaders
}) {
  const [data] = useLeaderboardData();
  const top = data && data.entries ? data.entries.slice(0, 3) : [];
  return /*#__PURE__*/React.createElement("section", {
    className: "bg-gradient-to-br from-amber-50 to-indigo-50 dark:from-amber-950/40 dark:to-indigo-950/40 border border-amber-200 dark:border-amber-900 rounded-3xl p-5 sm:p-6 fade-up"
  }, /*#__PURE__*/React.createElement("div", {
    className: "flex items-center justify-between gap-3 flex-wrap"
  }, /*#__PURE__*/React.createElement("h2", {
    className: "font-display font-bold text-lg sm:text-xl"
  }, "\uD83C\uDFC6 \u041B\u0438\u0434\u0435\u0440\u044B"), /*#__PURE__*/React.createElement("button", {
    onClick: onOpenLeaders,
    className: "text-sm font-extrabold text-indigo-600 dark:text-indigo-400 hover:underline"
  }, "\u0412\u0441\u044F \u0442\u0430\u0431\u043B\u0438\u0446\u0430 \u2192")), data === null ? /*#__PURE__*/React.createElement("p", {
    className: "text-sm font-semibold text-slate-400 mt-3"
  }, "\u0417\u0430\u0433\u0440\u0443\u0436\u0430\u0435\u043C \u043B\u0438\u0434\u0435\u0440\u0431\u043E\u0440\u0434\u2026") : top.length === 0 ? /*#__PURE__*/React.createElement("p", {
    className: "text-sm font-semibold text-slate-500 dark:text-slate-400 mt-3"
  }, "\u041F\u043E\u043A\u0430 \u043F\u0443\u0441\u0442\u043E \u2014 \u0440\u0435\u0448\u0438\u0442\u0435 \u043F\u0435\u0440\u0432\u0443\u044E \u0437\u0430\u0434\u0430\u0447\u0443, \u0447\u0442\u043E\u0431\u044B \u043F\u043E\u043F\u0430\u0441\u0442\u044C \u0432 \u043B\u0438\u0434\u0435\u0440\u044B!") : /*#__PURE__*/React.createElement("div", {
    className: "grid sm:grid-cols-3 gap-3 mt-4"
  }, top.map((e, i) => /*#__PURE__*/React.createElement("div", {
    key: i,
    className: "bg-white/80 dark:bg-slate-900/70 rounded-2xl px-4 py-3.5 flex items-center gap-3"
  }, /*#__PURE__*/React.createElement("span", {
    className: "text-2xl shrink-0"
  }, ['🥇', '🥈', '🥉'][i]), /*#__PURE__*/React.createElement("div", {
    className: "min-w-0"
  }, /*#__PURE__*/React.createElement("div", {
    className: "font-extrabold truncate"
  }, e.name, e.is_premium && /*#__PURE__*/React.createElement("span", {
    title: "Premium"
  }, " \uD83D\uDC51"), e.demo && /*#__PURE__*/React.createElement("span", {
    className: "ml-1.5 text-[10px] font-extrabold bg-slate-200 dark:bg-slate-700 text-slate-500 px-1.5 py-0.5 rounded-full align-middle"
  }, "\u0414\u0415\u041C\u041E")), /*#__PURE__*/React.createElement("div", {
    className: "text-xs font-bold text-slate-400"
  }, e.xp, " XP \xB7 ", e.accuracy, "% \u0442\u043E\u0447\u043D\u043E\u0441\u0442\u0438"))))), data && data.status !== 'online' && /*#__PURE__*/React.createElement("p", {
    className: "text-[11px] font-bold text-slate-400 mt-3"
  }, "\uD83D\uDCBB \u041B\u043E\u043A\u0430\u043B\u044C\u043D\u044B\u0439 \u0440\u0435\u0436\u0438\u043C: \u0430\u043A\u043A\u0430\u0443\u043D\u0442\u044B \u044D\u0442\u043E\u0433\u043E \u0431\u0440\u0430\u0443\u0437\u0435\u0440\u0430 \u0438 \u0434\u0435\u043C\u043E-\u0434\u0430\u043D\u043D\u044B\u0435."), data && data.status === 'online' && /*#__PURE__*/React.createElement("p", {
    className: "text-[11px] font-bold text-emerald-600 dark:text-emerald-400 mt-3"
  }, "\uD83C\uDF10 \u041E\u0431\u0449\u0438\u0439 \u043B\u0438\u0434\u0435\u0440\u0431\u043E\u0440\u0434 \u0441\u0438\u043D\u0445\u0440\u043E\u043D\u0438\u0437\u0438\u0440\u043E\u0432\u0430\u043D."));
}
function LeadersView({
  token,
  me,
  showToast,
  goHome
}) {
  const [data, reload, setData] = useLeaderboardData();
  const [busy, setBusy] = useState(false);
  const push = async () => {
    setBusy(true);
    try {
      const r = await api('/api/leaderboard/push', {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({})
      });
      showToast(r.message || 'Лидерборд отправлен в общий банк');
      if (r && Array.isArray(r.entries) && r.entries.length) setData(prev => prev ? {
        ...prev,
        entries: r.entries,
        status: 'online'
      } : prev); /* таблица обновляется сразу после синхронизации */
      reload();
    } catch (ex) {
      showToast(ex.message);
    }
    setBusy(false);
  };
  const medals = ['🥇', '🥈', '🥉'];
  return /*#__PURE__*/React.createElement("div", {
    className: "space-y-6 fade-up"
  }, /*#__PURE__*/React.createElement("div", {
    className: "flex flex-wrap items-end justify-between gap-3"
  }, /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("h1", {
    className: "font-display font-black text-2xl sm:text-3xl"
  }, "\uD83C\uDFC6 \u041B\u0438\u0434\u0435\u0440\u044B"), /*#__PURE__*/React.createElement("p", {
    className: "text-slate-500 dark:text-slate-400 font-semibold mt-1"
  }, "\u041E\u0447\u043A\u0438: ", /*#__PURE__*/React.createElement("b", null, "+10"), " \u0437\u0430 \u0432\u0435\u0440\u043D\u0443\u044E \u0437\u0430\u0434\u0430\u0447\u0443 \u0432 \u0442\u0440\u0435\u043D\u0438\u0440\u043E\u0432\u043A\u0435, ", /*#__PURE__*/React.createElement("b", null, "+20"), " \u0437\u0430 \u0432\u0435\u0440\u043D\u0443\u044E \u0437\u0430\u0434\u0430\u0447\u0443 \u043D\u0430 \u044D\u043A\u0437\u0430\u043C\u0435\u043D\u0435, ", /*#__PURE__*/React.createElement("b", null, "+5"), " \u0431\u043E\u043D\u0443\u0441 \u0437\u0430 \u0441\u0435\u0440\u0438\u044E \u0438\u0437 3+ \u0432\u0435\u0440\u043D\u044B\u0445 \u043F\u043E\u0434\u0440\u044F\u0434.")), /*#__PURE__*/React.createElement("div", {
    className: "flex gap-2 flex-wrap"
  }, /*#__PURE__*/React.createElement("button", {
    onClick: reload,
    className: "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-extrabold px-4 py-2.5 rounded-xl active:scale-95 transition"
  }, "\uD83D\uDD04 \u041E\u0431\u043D\u043E\u0432\u0438\u0442\u044C"), /*#__PURE__*/React.createElement("button", {
    onClick: push,
    disabled: !data || !data.can_push || busy,
    title: data && data.can_push ? 'Отправить объединённый лидерборд в общее хранилище' : data && data.mode === 'server' ? 'На сервере лидерборд обновляется автоматически из попыток пользователей' : 'Нужен GitHub PAT администратора или настройка внешнего хранилища в docs/config.js',
    className: "bg-gradient-to-r from-amber-500 to-orange-500 text-white font-extrabold px-4 py-2.5 rounded-xl shadow-lg active:scale-95 transition disabled:opacity-40 disabled:shadow-none"
  }, busy ? 'Отправляем…' : '⬆ В общий лидерборд'))), data === null ? /*#__PURE__*/React.createElement("div", {
    className: "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-8 text-center font-display font-bold text-slate-400"
  }, "\u0417\u0430\u0433\u0440\u0443\u0436\u0430\u0435\u043C \u043B\u0438\u0434\u0435\u0440\u0431\u043E\u0440\u0434\u2026") : /*#__PURE__*/React.createElement(React.Fragment, null, data.status === 'online' ? /*#__PURE__*/React.createElement("div", {
    className: "bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-900 rounded-2xl px-5 py-4 text-sm font-bold text-emerald-700 dark:text-emerald-300 fade-up"
  }, "\uD83C\uDF10 \u041E\u0431\u0449\u0438\u0439 \u043B\u0438\u0434\u0435\u0440\u0431\u043E\u0440\u0434: ", data.message, data.synced_at ? ' · обновлено: ' + new Date(data.synced_at).toLocaleString('ru-RU') : '', ". \u041B\u043E\u043A\u0430\u043B\u044C\u043D\u044B\u0435 \u0440\u0435\u0437\u0443\u043B\u044C\u0442\u0430\u0442\u044B \u0438\u0437 \u044D\u0442\u043E\u0433\u043E \u0431\u0440\u0430\u0443\u0437\u0435\u0440\u0430 \u043E\u0431\u044A\u0435\u0434\u0438\u043D\u0435\u043D\u044B \u0441 \u043E\u0431\u0449\u0438\u043C\u0438.") : data.status === 'error' ? /*#__PURE__*/React.createElement("div", {
    className: "bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900 rounded-2xl px-5 py-4 text-sm font-bold text-rose-700 dark:text-rose-300 fade-up"
  }, "\u26A0 ", data.message, " \u041F\u043E\u043A\u0430\u0437\u0430\u043D\u044B \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u044B\u0435 \u0430\u043A\u043A\u0430\u0443\u043D\u0442\u044B \u044D\u0442\u043E\u0433\u043E \u0431\u0440\u0430\u0443\u0437\u0435\u0440\u0430 \u0438 \u0434\u0435\u043C\u043E-\u0434\u0430\u043D\u043D\u044B\u0435.") : /*#__PURE__*/React.createElement("div", {
    className: "bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-900 rounded-2xl px-5 py-4 text-sm font-bold text-amber-700 dark:text-amber-300 fade-up"
  }, "\uD83D\uDCBB \u041B\u043E\u043A\u0430\u043B\u044C\u043D\u044B\u0439 \u0440\u0435\u0436\u0438\u043C: ", data.message || 'синхронизация не настроена', ". \u041F\u043E\u043A\u0430\u0437\u0430\u043D\u044B \u0430\u043A\u043A\u0430\u0443\u043D\u0442\u044B \u044D\u0442\u043E\u0433\u043E \u0431\u0440\u0430\u0443\u0437\u0435\u0440\u0430 \u0438 \u0434\u0435\u043C\u043E-\u0434\u0430\u043D\u043D\u044B\u0435. \u041A\u0430\u043A \u0432\u043A\u043B\u044E\u0447\u0438\u0442\u044C \u043E\u0431\u0449\u0438\u0439 \u043B\u0438\u0434\u0435\u0440\u0431\u043E\u0440\u0434 \u0431\u0435\u0437 \u0441\u0435\u0440\u0432\u0435\u0440\u0430 \u2014 \u0441\u043C. README (docs/config.js: GitHub / Supabase / \u0432\u043D\u0435\u0448\u043D\u0435\u0435 JSON-\u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435)."), /*#__PURE__*/React.createElement("div", {
    className: "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-5 sm:p-7 overflow-x-auto shadow-sm"
  }, /*#__PURE__*/React.createElement("table", {
    className: "w-full text-sm min-w-[780px]"
  }, /*#__PURE__*/React.createElement("thead", null, /*#__PURE__*/React.createElement("tr", {
    className: "text-left text-slate-400 border-b border-slate-100 dark:border-slate-800"
  }, ['Место', 'Пользователь', 'Решено задач', 'Правильных ответов', 'Точность', 'Очки / XP', 'Premium'].map(h => /*#__PURE__*/React.createElement("th", {
    key: h,
    className: "py-2.5 pr-4 font-extrabold text-xs uppercase tracking-wide whitespace-nowrap"
  }, h)))), /*#__PURE__*/React.createElement("tbody", null, data.entries.map((e, i) => {
    const isMe = me && e.name === me.name;
    return /*#__PURE__*/React.createElement("tr", {
      key: i,
      className: `border-b border-slate-50 dark:border-slate-800/60 font-semibold ${isMe ? 'bg-indigo-50 dark:bg-indigo-950/50' : ''}`
    }, /*#__PURE__*/React.createElement("td", {
      className: "py-3 pr-4 text-lg"
    }, medals[i] || /*#__PURE__*/React.createElement("span", {
      className: "font-display font-bold text-slate-400"
    }, i + 1)), /*#__PURE__*/React.createElement("td", {
      className: "py-3 pr-4"
    }, /*#__PURE__*/React.createElement("b", null, e.name), isMe && /*#__PURE__*/React.createElement("span", {
      className: "ml-2 text-[10px] font-extrabold bg-indigo-600 text-white px-1.5 py-0.5 rounded-full align-middle"
    }, "\u0412\u042B"), e.demo && /*#__PURE__*/React.createElement("span", {
      className: "ml-2 text-[10px] font-extrabold bg-slate-200 dark:bg-slate-700 text-slate-500 px-1.5 py-0.5 rounded-full align-middle"
    }, "\u0414\u0415\u041C\u041E")), /*#__PURE__*/React.createElement("td", {
      className: "py-3 pr-4"
    }, e.solved), /*#__PURE__*/React.createElement("td", {
      className: "py-3 pr-4"
    }, e.correct), /*#__PURE__*/React.createElement("td", {
      className: "py-3 pr-4"
    }, e.accuracy, "%"), /*#__PURE__*/React.createElement("td", {
      className: "py-3 pr-4 font-display font-bold"
    }, e.xp, " XP"), /*#__PURE__*/React.createElement("td", {
      className: "py-3"
    }, e.is_premium ? /*#__PURE__*/React.createElement("span", {
      className: "bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300 px-2 py-1 rounded-full text-xs font-extrabold"
    }, "\uD83D\uDC51 Premium") : /*#__PURE__*/React.createElement("span", {
      className: "text-slate-300 dark:text-slate-600"
    }, "\u2014")));
  }))), data.entries.length === 0 && /*#__PURE__*/React.createElement("p", {
    className: "text-slate-400 font-semibold text-sm py-4"
  }, "\u041F\u043E\u043A\u0430 \u043F\u0443\u0441\u0442\u043E.")), /*#__PURE__*/React.createElement("div", {
    className: "flex flex-wrap gap-3"
  }, /*#__PURE__*/React.createElement("button", {
    onClick: goHome,
    className: "bg-indigo-600 text-white font-extrabold px-5 py-3 rounded-2xl active:scale-95 transition"
  }, "\u2190 \u041A \u0437\u0430\u0434\u0430\u043D\u0438\u044F\u043C"), !data.can_push && /*#__PURE__*/React.createElement("p", {
    className: "text-xs font-bold text-slate-400 self-center max-w-md"
  }, "\u041A\u043D\u043E\u043F\u043A\u0430 \xAB\u0412 \u043E\u0431\u0449\u0438\u0439 \u043B\u0438\u0434\u0435\u0440\u0431\u043E\u0440\u0434\xBB \u0441\u0442\u0430\u043D\u0435\u0442 \u0430\u043A\u0442\u0438\u0432\u043D\u043E\u0439, \u043A\u043E\u0433\u0434\u0430 \u0430\u0434\u043C\u0438\u043D\u0438\u0441\u0442\u0440\u0430\u0442\u043E\u0440 \u0443\u043A\u0430\u0436\u0435\u0442 GitHub PAT \u0432 \u0430\u0434\u043C\u0438\u043D\u043A\u0435 (\u0440\u0435\u0436\u0438\u043C GitHub) \u0438\u043B\u0438 \u0431\u0443\u0434\u0435\u0442 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043D\u043E \u0432\u043D\u0435\u0448\u043D\u0435\u0435 \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435/Supabase \u0432 docs/config.js."))));
}

/* ---------------- Auth ---------------- */
function AuthModal({
  onClose,
  onSuccess,
  showToast
}) {
  const [mode, setMode] = useState('login'); // login | register | transfer
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [transferCode, setTransferCode] = useState('');
  const [nameTaken, setNameTaken] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const switchMode = m => {
    setMode(m);
    setErr('');
    setNameTaken(null);
  };
  const submit = async e => {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      if (mode === 'transfer') {
        const d = ptImportProfileCode(transferCode, password);
        onSuccess(d.token, d.user);
        showToast('Профиль перенесён на это устройство!');
      } else {
        const path = mode === 'login' ? '/api/auth/login' : '/api/auth/register';
        const d = await api(path, {
          method: 'POST',
          body: JSON.stringify({
            name: name.trim(),
            password
          })
        });
        onSuccess(d.token, d.user);
        if (mode === 'register') showToast(d.user.role === 'admin' ? 'Аккаунт создан! Вы первый пользователь — вам выдана роль администратора.' : 'Аккаунт создан!');
      }
    } catch (ex) {
      if (ex.data && ex.data.name_taken) {
        setNameTaken(String(ex.data.name || name.trim()));
        setErr('');
      } else setErr(ex.message);
    }
    setBusy(false);
  };
  const inp = "w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-2xl px-4 py-3.5 font-bold outline-none focus:ring-2 ring-indigo-500 mt-1.5";
  return /*#__PURE__*/React.createElement("div", {
    className: "fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm grid place-items-center px-4",
    onClick: onClose
  }, /*#__PURE__*/React.createElement("div", {
    className: "pop-in w-full max-w-md bg-white dark:bg-slate-900 rounded-[28px] p-6 sm:p-8 shadow-2xl",
    onClick: e => e.stopPropagation()
  }, /*#__PURE__*/React.createElement("div", {
    className: "flex items-start justify-between"
  }, /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("h2", {
    className: "font-display font-black text-2xl"
  }, mode === 'login' ? 'С возвращением' : mode === 'transfer' ? 'Перенос профиля' : 'Создать аккаунт'), /*#__PURE__*/React.createElement("p", {
    className: "text-sm text-slate-500 dark:text-slate-400 font-semibold mt-1"
  }, mode === 'login' ? 'Войдите, чтобы продолжить с того же места.' : mode === 'transfer' ? 'Вставьте код переноса, скопированный на старом устройстве, и задайте пароль для входа на этом устройстве.' : 'Статистика, лимиты и Premium привяжутся к аккаунту.')), /*#__PURE__*/React.createElement("button", {
    onClick: onClose,
    className: "w-9 h-9 rounded-xl bg-slate-100 dark:bg-slate-800 font-extrabold shrink-0 active:scale-90 transition"
  }, "\u2715")), /*#__PURE__*/React.createElement("div", {
    className: "grid grid-cols-3 gap-2 bg-slate-100 dark:bg-slate-800 rounded-2xl p-1.5 mt-5 text-sm font-extrabold text-center"
  }, [['login', 'Вход'], ['register', 'Регистрация'], ['transfer', 'Перенос']].map(([m, l]) => /*#__PURE__*/React.createElement("button", {
    key: m,
    type: "button",
    onClick: () => switchMode(m),
    className: `py-2.5 rounded-xl transition ${mode === m ? 'bg-white dark:bg-slate-900 shadow text-indigo-700 dark:text-indigo-300' : 'text-slate-500'}`
  }, l))), nameTaken && /*#__PURE__*/React.createElement("div", {
    className: "mt-4 bg-amber-50 dark:bg-amber-950/40 border-2 border-amber-300 dark:border-amber-800 rounded-2xl px-4 py-3.5 text-sm fade-up"
  }, /*#__PURE__*/React.createElement("div", {
    className: "font-extrabold text-amber-700 dark:text-amber-300"
  }, "\u26A0 \u0418\u043C\u044F \xAB", nameTaken, "\xBB \u0443\u0436\u0435 \u0437\u0430\u043D\u044F\u0442\u043E \u0441\u0443\u0449\u0435\u0441\u0442\u0432\u0443\u044E\u0449\u0438\u043C \u0430\u043A\u043A\u0430\u0443\u043D\u0442\u043E\u043C \u0432 \u043E\u0431\u0449\u0435\u043C \u0441\u043F\u0438\u0441\u043A\u0435."), /*#__PURE__*/React.createElement("p", {
    className: "text-xs font-semibold text-slate-600 dark:text-slate-300 mt-1.5 leading-relaxed"
  }, "\u0410\u043A\u043A\u0430\u0443\u043D\u0442\u044B \u0445\u0440\u0430\u043D\u044F\u0442\u0441\u044F \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u043E \u0432 \u044D\u0442\u043E\u043C \u0431\u0440\u0430\u0443\u0437\u0435\u0440\u0435 \u0438 \u043D\u0435 \u0441\u0438\u043D\u0445\u0440\u043E\u043D\u0438\u0437\u0438\u0440\u0443\u044E\u0442\u0441\u044F \u043C\u0435\u0436\u0434\u0443 \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u0430\u043C\u0438. \u0415\u0441\u043B\u0438 \u044D\u0442\u043E\u0442 \u0430\u043A\u043A\u0430\u0443\u043D\u0442 \u0441\u043E\u0437\u0434\u0430\u043D \u043D\u0430 \u0434\u0440\u0443\u0433\u043E\u043C \u0442\u0435\u043B\u0435\u0444\u043E\u043D\u0435 \u0438\u043B\u0438 \u043A\u043E\u043C\u043F\u044C\u044E\u0442\u0435\u0440\u0435, \u0435\u0433\u043E \u0437\u0434\u0435\u0441\u044C \u043D\u0435\u0442 \u2014 \u0438 \u043F\u0430\u0440\u043E\u043B\u044C \u0441 \u0442\u043E\u0433\u043E \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u0430 \u043D\u0435 \u043F\u043E\u0434\u043E\u0439\u0434\u0451\u0442. \u0427\u0442\u043E \u043C\u043E\u0436\u043D\u043E \u0441\u0434\u0435\u043B\u0430\u0442\u044C:"), /*#__PURE__*/React.createElement("div", {
    className: "flex flex-col sm:flex-row gap-2 mt-3"
  }, /*#__PURE__*/React.createElement("button", {
    type: "button",
    onClick: () => {
      switchMode('login');
    },
    className: "flex-1 bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-extrabold px-4 py-2.5 rounded-xl active:scale-95 transition"
  }, "\u0412\u043E\u0439\u0442\u0438 \u0432 \u0441\u0443\u0449\u0435\u0441\u0442\u0432\u0443\u044E\u0449\u0438\u0439 \u0430\u043A\u043A\u0430\u0443\u043D\u0442"), /*#__PURE__*/React.createElement("button", {
    type: "button",
    onClick: () => {
      setName('');
      setPassword('');
      setNameTaken(null);
      setErr('');
      setMode('register');
    },
    className: "flex-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-sm font-extrabold px-4 py-2.5 rounded-xl active:scale-95 transition"
  }, "\u0412\u044B\u0431\u0440\u0430\u0442\u044C \u0434\u0440\u0443\u0433\u043E\u0435 \u0438\u043C\u044F")), /*#__PURE__*/React.createElement("button", {
    type: "button",
    onClick: () => switchMode('transfer'),
    className: "mt-2.5 text-xs font-extrabold text-indigo-600 dark:text-indigo-400 hover:underline"
  }, "\u0410\u043A\u043A\u0430\u0443\u043D\u0442 \u043D\u0430 \u0434\u0440\u0443\u0433\u043E\u043C \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u0435? \u0418\u043C\u043F\u043E\u0440\u0442\u0438\u0440\u0443\u0439\u0442\u0435 \u043F\u0440\u043E\u0444\u0438\u043B\u044C \u043F\u043E \u043A\u043E\u0434\u0443 \u043F\u0435\u0440\u0435\u043D\u043E\u0441\u0430 \u2192")), /*#__PURE__*/React.createElement("form", {
    onSubmit: submit,
    className: "mt-4 space-y-3"
  }, mode === 'transfer' ? /*#__PURE__*/React.createElement("label", {
    className: "block"
  }, /*#__PURE__*/React.createElement("span", {
    className: "text-xs font-extrabold uppercase tracking-wide text-slate-400"
  }, "\u041A\u043E\u0434 \u043F\u0435\u0440\u0435\u043D\u043E\u0441\u0430 \u043F\u0440\u043E\u0444\u0438\u043B\u044F"), /*#__PURE__*/React.createElement("textarea", {
    value: transferCode,
    onChange: e => setTransferCode(e.target.value),
    required: true,
    rows: "3",
    placeholder: "\u0412\u0441\u0442\u0430\u0432\u044C\u0442\u0435 \u043A\u043E\u0434, \u0441\u043A\u043E\u043F\u0438\u0440\u043E\u0432\u0430\u043D\u043D\u044B\u0439 \u043D\u0430 \u0441\u0442\u0430\u0440\u043E\u043C \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u0435\u2026",
    className: inp + ' font-mono text-xs break-all',
    autoFocus: true
  })) : /*#__PURE__*/React.createElement("label", {
    className: "block"
  }, /*#__PURE__*/React.createElement("span", {
    className: "text-xs font-extrabold uppercase tracking-wide text-slate-400"
  }, "\u0418\u043C\u044F \u043F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u0442\u0435\u043B\u044F"), /*#__PURE__*/React.createElement("input", {
    value: name,
    onChange: e => setName(e.target.value),
    required: true,
    minLength: 2,
    placeholder: "\u041D\u0430\u043F\u0440\u0438\u043C\u0435\u0440: anna",
    className: inp,
    autoFocus: true
  })), /*#__PURE__*/React.createElement("label", {
    className: "block"
  }, /*#__PURE__*/React.createElement("span", {
    className: "text-xs font-extrabold uppercase tracking-wide text-slate-400"
  }, mode === 'transfer' ? 'Пароль для входа на этом устройстве' : 'Пароль'), /*#__PURE__*/React.createElement("input", {
    type: "password",
    value: password,
    onChange: e => setPassword(e.target.value),
    required: true,
    minLength: 4,
    placeholder: "\u041C\u0438\u043D\u0438\u043C\u0443\u043C 4 \u0441\u0438\u043C\u0432\u043E\u043B\u0430",
    className: inp
  })), err && /*#__PURE__*/React.createElement("div", {
    className: "bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900 text-rose-600 dark:text-rose-400 text-sm font-bold rounded-2xl px-4 py-3 fade-up"
  }, err), /*#__PURE__*/React.createElement("button", {
    disabled: busy,
    className: "w-full bg-gradient-to-r from-indigo-600 to-violet-600 text-white font-display font-bold py-3.5 rounded-2xl shadow-soft hover:scale-[1.01] active:scale-95 transition disabled:opacity-50"
  }, busy ? 'Проверяем…' : mode === 'login' ? 'Войти' : mode === 'transfer' ? 'Импортировать и войти' : 'Зарегистрироваться')), /*#__PURE__*/React.createElement("p", {
    className: "text-xs text-slate-400 font-semibold mt-4 text-center"
  }, mode === 'transfer' ? 'Код переноса можно получить на старом устройстве после входа: кнопка «Код переноса профиля» в блоке аккаунта на главной странице.' : 'Первый зарегистрированный пользователь становится администратором и может вручную включать Premium другим аккаунтам в админке.')));
}

/* ---------------- Pricing ---------------- */
function PricingView({
  me,
  token,
  showToast,
  onOpenAuth,
  onActivated,
  goHome
}) {
  const [plan, setPlan] = useState(null); // выбранный платный тариф
  const [stage, setStage] = useState('pay'); // pay | stub | done
  const [card, setCard] = useState({
    num: '',
    exp: '',
    cvc: ''
  });
  const plans = [{
    id: 'month',
    name: 'Premium · месяц',
    price: '299 ₽',
    period: '30 дней',
    badge: 'Популярный',
    feats: ['Без лимита: любое число задач в день', 'Режим экзамена без ограничений', 'Вся статистика и история', 'Новые задачи по мере добавления']
  }, {
    id: 'year',
    name: 'Premium · год',
    price: '1 990 ₽',
    period: '12 месяцев',
    badge: 'Выгоднее на 45%',
    feats: ['Всё из тарифа «месяц»', 'Цена — всего 166 ₽ в месяц', 'Цена зафиксирована на весь год', 'Приоритетная поддержка в чате (демо)']
  }];
  const openPay = p => {
    setPlan(p);
    setStage('pay');
    setCard({
      num: '',
      exp: '',
      cvc: ''
    });
  };
  const payStub = e => {
    e.preventDefault();
    setStage('stub');
  };
  const demoActivate = async () => {
    try {
      await api('/api/premium/demo-activate', {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({
          plan: plan && plan.id
        })
      });
      setStage('done');
      onActivated && onActivated();
      showToast('👑 Premium активирован (демо-доступ включён)');
    } catch (ex) {
      showToast(ex.message);
    }
  };
  const inp = "w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3.5 py-3 font-bold outline-none focus:ring-2 ring-amber-500 mt-1";
  return /*#__PURE__*/React.createElement("div", {
    className: "space-y-8 fade-up"
  }, /*#__PURE__*/React.createElement("div", {
    className: "text-center max-w-2xl mx-auto"
  }, /*#__PURE__*/React.createElement("p", {
    className: "text-xs font-display tracking-[0.25em] uppercase text-amber-600 dark:text-amber-400 font-bold"
  }, "/pricing"), /*#__PURE__*/React.createElement("h1", {
    className: "font-display font-black text-3xl sm:text-4xl mt-2"
  }, "\u0422\u0430\u0440\u0438\u0444\u044B"), /*#__PURE__*/React.createElement("p", {
    className: "text-slate-500 dark:text-slate-400 font-semibold mt-3"
  }, "\u0411\u0435\u0441\u043F\u043B\u0430\u0442\u043D\u043E \u2014 10 \u0437\u0430\u0434\u0430\u0447 \u0432 \u043A\u0430\u0436\u0434\u044B\u0439 \u0434\u0435\u043D\u044C. \u0421 Premium \u043B\u0438\u043C\u0438\u0442\u0430 \u043D\u0435\u0442 \u0432\u043E\u043E\u0431\u0449\u0435: \u043D\u0438 \u0432 \u0442\u0440\u0435\u043D\u0438\u0440\u043E\u0432\u043A\u0435, \u043D\u0438 \u0432 \u044D\u043A\u0437\u0430\u043C\u0435\u043D\u0435. \u041E\u043F\u043B\u0430\u0442\u0430 \u043F\u043E\u043A\u0430 \u0440\u0430\u0431\u043E\u0442\u0430\u0435\u0442 \u0432 \u0434\u0435\u043C\u043E-\u0440\u0435\u0436\u0438\u043C\u0435 (\u043F\u043B\u0430\u0442\u0451\u0436\u043D\u044B\u0439 \u0448\u043B\u044E\u0437 \u0435\u0449\u0451 \u043D\u0435 \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0451\u043D)."), me && me.is_premium && /*#__PURE__*/React.createElement("p", {
    className: "inline-block mt-4 bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300 font-extrabold text-sm px-4 py-2 rounded-full"
  }, "\uD83D\uDC51 \u0423 \u0430\u043A\u043A\u0430\u0443\u043D\u0442\u0430 \xAB", me.name, "\xBB \u0443\u0436\u0435 \u0430\u043A\u0442\u0438\u0432\u0435\u043D Premium")), /*#__PURE__*/React.createElement("div", {
    className: "grid md:grid-cols-3 gap-4 items-stretch max-w-5xl mx-auto"
  }, /*#__PURE__*/React.createElement("div", {
    className: "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-[28px] p-6 flex flex-col"
  }, /*#__PURE__*/React.createElement("div", {
    className: "font-display font-bold"
  }, "\u0411\u0435\u0441\u043F\u043B\u0430\u0442\u043D\u044B\u0439"), /*#__PURE__*/React.createElement("div", {
    className: "font-display font-black text-4xl mt-3"
  }, "0 \u20BD"), /*#__PURE__*/React.createElement("ul", {
    className: "text-sm font-semibold text-slate-500 dark:text-slate-400 space-y-2.5 mt-5 flex-1"
  }, /*#__PURE__*/React.createElement("li", null, "\u2713 10 \u0437\u0430\u0434\u0430\u0447 \u0432 \u0434\u0435\u043D\u044C"), /*#__PURE__*/React.createElement("li", null, "\u2713 \u0412\u0441\u0435 5 \u0440\u0430\u0437\u0434\u0435\u043B\u043E\u0432 \u0438 \u043D\u043E\u043C\u0435\u0440\u0430 1\u201326"), /*#__PURE__*/React.createElement("li", null, "\u2713 \u0422\u0440\u0435\u043D\u0438\u0440\u043E\u0432\u043A\u0430 \u0441 \u043F\u043E\u0434\u0441\u043A\u0430\u0437\u043A\u0430\u043C\u0438"), /*#__PURE__*/React.createElement("li", null, "\u2713 \u042D\u043A\u0437\u0430\u043C\u0435\u043D \u0441 \u0442\u0430\u0439\u043C\u0435\u0440\u043E\u043C"), /*#__PURE__*/React.createElement("li", null, "\u2713 \u0421\u0442\u0430\u0442\u0438\u0441\u0442\u0438\u043A\u0430 \u0438 \u0438\u0441\u0442\u043E\u0440\u0438\u044F")), /*#__PURE__*/React.createElement("button", {
    onClick: goHome,
    className: "mt-6 w-full bg-slate-100 dark:bg-slate-800 font-extrabold py-3.5 rounded-2xl active:scale-95 transition"
  }, me && !me.is_premium ? 'Ваш текущий план' : 'Начать бесплатно')), plans.map(p => /*#__PURE__*/React.createElement("div", {
    key: p.id,
    className: "relative bg-white dark:bg-slate-900 border-2 border-amber-400 dark:border-amber-600 rounded-[28px] p-6 flex flex-col shadow-soft"
  }, /*#__PURE__*/React.createElement("span", {
    className: "absolute -top-3 left-6 bg-gradient-to-r from-amber-500 to-orange-500 text-white text-[11px] font-extrabold px-3 py-1 rounded-full"
  }, p.badge), /*#__PURE__*/React.createElement("div", {
    className: "font-display font-bold"
  }, "\uD83D\uDC51 ", p.name), /*#__PURE__*/React.createElement("div", {
    className: "font-display font-black text-4xl mt-3"
  }, p.price, /*#__PURE__*/React.createElement("span", {
    className: "text-base font-sans font-bold text-slate-400"
  }, " / ", p.period)), /*#__PURE__*/React.createElement("ul", {
    className: "text-sm font-semibold text-slate-600 dark:text-slate-300 space-y-2.5 mt-5 flex-1"
  }, p.feats.map(f => /*#__PURE__*/React.createElement("li", {
    key: f
  }, "\u2713 ", f))), /*#__PURE__*/React.createElement("button", {
    onClick: () => openPay(p),
    className: "mt-6 w-full bg-gradient-to-r from-amber-500 to-orange-500 text-white font-display font-bold py-3.5 rounded-2xl shadow-lg hover:scale-[1.02] active:scale-95 transition"
  }, "\u041E\u043F\u043B\u0430\u0442\u0438\u0442\u044C ", p.price), /*#__PURE__*/React.createElement("p", {
    className: "text-[11px] text-slate-400 font-semibold text-center mt-2.5"
  }, "\u0414\u0435\u043C\u043E: \u0440\u0435\u0430\u043B\u044C\u043D\u043E\u0435 \u0441\u043F\u0438\u0441\u0430\u043D\u0438\u0435 \u043D\u0435 \u043F\u0440\u043E\u0438\u0437\u0432\u043E\u0434\u0438\u0442\u0441\u044F")))), /*#__PURE__*/React.createElement("p", {
    className: "text-center text-sm text-slate-400 font-semibold"
  }, "\u0410\u0434\u043C\u0438\u043D\u0438\u0441\u0442\u0440\u0430\u0442\u043E\u0440 \u043C\u043E\u0436\u0435\u0442 \u0432\u0440\u0443\u0447\u043D\u0443\u044E \u0432\u043A\u043B\u044E\u0447\u0438\u0442\u044C Premium \u0430\u043A\u043A\u0430\u0443\u043D\u0442\u0443 \u0432 \u0440\u0430\u0437\u0434\u0435\u043B\u0435 \xAB\u0410\u0434\u043C\u0438\u043D\u043A\u0430\xBB \u2192 \xAB\u041F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u0442\u0435\u043B\u0438\xBB."), plan && /*#__PURE__*/React.createElement("div", {
    className: "fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm grid place-items-center px-4",
    onClick: () => setPlan(null)
  }, /*#__PURE__*/React.createElement("div", {
    className: "pop-in w-full max-w-md bg-white dark:bg-slate-900 rounded-[28px] p-6 sm:p-8 shadow-2xl",
    onClick: e => e.stopPropagation()
  }, /*#__PURE__*/React.createElement("div", {
    className: "flex items-start justify-between gap-3"
  }, /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("h2", {
    className: "font-display font-black text-xl"
  }, "\uD83D\uDC51 ", plan.name, " \u2014 ", plan.price), /*#__PURE__*/React.createElement("p", {
    className: "text-sm text-slate-500 dark:text-slate-400 font-semibold mt-1"
  }, stage === 'pay' ? 'Оплата картой (демо-форма)' : stage === 'stub' ? 'Платёж — заглушка' : 'Готово!')), /*#__PURE__*/React.createElement("button", {
    onClick: () => setPlan(null),
    className: "w-9 h-9 rounded-xl bg-slate-100 dark:bg-slate-800 font-extrabold shrink-0 active:scale-90 transition"
  }, "\u2715")), !me ? /*#__PURE__*/React.createElement("div", {
    className: "mt-5 bg-indigo-50 dark:bg-indigo-950/50 rounded-2xl p-4 text-sm font-semibold fade-up"
  }, "\u0427\u0442\u043E\u0431\u044B \u043E\u0444\u043E\u0440\u043C\u0438\u0442\u044C \u043F\u043E\u0434\u043F\u0438\u0441\u043A\u0443, \u0441\u043D\u0430\u0447\u0430\u043B\u0430 ", /*#__PURE__*/React.createElement("b", null, "\u0432\u043E\u0439\u0434\u0438\u0442\u0435 \u0438\u043B\u0438 \u0437\u0430\u0440\u0435\u0433\u0438\u0441\u0442\u0440\u0438\u0440\u0443\u0439\u0442\u0435\u0441\u044C"), ": Premium \u043F\u0440\u0438\u0432\u044F\u0437\u044B\u0432\u0430\u0435\u0442\u0441\u044F \u043A \u0430\u043A\u043A\u0430\u0443\u043D\u0442\u0443.") : stage === 'pay' ? /*#__PURE__*/React.createElement("form", {
    onSubmit: payStub,
    className: "mt-5 space-y-3 fade-up"
  }, /*#__PURE__*/React.createElement("label", {
    className: "block"
  }, /*#__PURE__*/React.createElement("span", {
    className: "text-xs font-extrabold uppercase tracking-wide text-slate-400"
  }, "\u041D\u043E\u043C\u0435\u0440 \u043A\u0430\u0440\u0442\u044B"), /*#__PURE__*/React.createElement("input", {
    value: card.num,
    onChange: e => setCard({
      ...card,
      num: e.target.value
    }),
    required: true,
    placeholder: "4242 4242 4242 4242",
    inputMode: "numeric",
    className: inp
  })), /*#__PURE__*/React.createElement("div", {
    className: "grid grid-cols-2 gap-3"
  }, /*#__PURE__*/React.createElement("label", {
    className: "block"
  }, /*#__PURE__*/React.createElement("span", {
    className: "text-xs font-extrabold uppercase tracking-wide text-slate-400"
  }, "\u0421\u0440\u043E\u043A"), /*#__PURE__*/React.createElement("input", {
    value: card.exp,
    onChange: e => setCard({
      ...card,
      exp: e.target.value
    }),
    required: true,
    placeholder: "12/28",
    className: inp
  })), /*#__PURE__*/React.createElement("label", {
    className: "block"
  }, /*#__PURE__*/React.createElement("span", {
    className: "text-xs font-extrabold uppercase tracking-wide text-slate-400"
  }, "CVC"), /*#__PURE__*/React.createElement("input", {
    value: card.cvc,
    onChange: e => setCard({
      ...card,
      cvc: e.target.value
    }),
    required: true,
    placeholder: "123",
    inputMode: "numeric",
    className: inp
  }))), /*#__PURE__*/React.createElement("p", {
    className: "text-xs text-slate-400 font-semibold"
  }, "\u042D\u0442\u043E \u0434\u0435\u043C\u043E\u043D\u0441\u0442\u0440\u0430\u0446\u0438\u043E\u043D\u043D\u0430\u044F \u0444\u043E\u0440\u043C\u0430: \u0434\u0430\u043D\u043D\u044B\u0435 \u043D\u0438\u043A\u0443\u0434\u0430 \u043D\u0435 \u043E\u0442\u043F\u0440\u0430\u0432\u043B\u044F\u044E\u0442\u0441\u044F \u0438 \u043D\u0435 \u0441\u043E\u0445\u0440\u0430\u043D\u044F\u044E\u0442\u0441\u044F."), /*#__PURE__*/React.createElement("button", {
    className: "w-full bg-gradient-to-r from-amber-500 to-orange-500 text-white font-display font-bold py-3.5 rounded-2xl shadow-lg hover:scale-[1.01] active:scale-95 transition"
  }, "\u041E\u043F\u043B\u0430\u0442\u0438\u0442\u044C ", plan.price)) : stage === 'stub' ? /*#__PURE__*/React.createElement("div", {
    className: "mt-5 fade-up"
  }, /*#__PURE__*/React.createElement("div", {
    className: "bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-900 rounded-2xl p-4 text-sm font-semibold"
  }, "\uD83E\uDDEA \u041F\u043B\u0430\u0442\u0451\u0436\u043D\u044B\u0439 \u0448\u043B\u044E\u0437 \u0435\u0449\u0451 \u043D\u0435 \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0451\u043D \u2014 \u044D\u0442\u043E \u043C\u043E\u0434\u0430\u043B\u043A\u0430-\u0437\u0430\u0433\u043B\u0443\u0448\u043A\u0430, \u0441\u043F\u0438\u0441\u0430\u043D\u0438\u0435 \u043D\u0435 \u043F\u0440\u043E\u0438\u0437\u043E\u0448\u043B\u043E. \u0414\u043B\u044F \u043F\u0440\u043E\u0432\u0435\u0440\u043A\u0438 \u0438\u043D\u0442\u0435\u0440\u0444\u0435\u0439\u0441\u0430 \u043C\u043E\u0436\u043D\u043E \u0432\u043A\u043B\u044E\u0447\u0438\u0442\u044C ", /*#__PURE__*/React.createElement("b", null, "\u0434\u0435\u043C\u043E-\u0434\u043E\u0441\u0442\u0443\u043F"), " \u043D\u0430 \u0430\u043A\u043A\u0430\u0443\u043D\u0442 \xAB", me.name, "\xBB (\u0432 \u0440\u0435\u0430\u043B\u044C\u043D\u043E\u043C \u043F\u0440\u043E\u0434\u0435 \u0437\u0434\u0435\u0441\u044C \u0431\u0443\u0434\u0435\u0442 \u043F\u0435\u0440\u0435\u0445\u043E\u0434 \u043D\u0430 \u043F\u043B\u0430\u0442\u0451\u0436\u043D\u0443\u044E \u0441\u0442\u0440\u0430\u043D\u0438\u0446\u0443 \u0431\u0430\u043D\u043A\u0430)."), /*#__PURE__*/React.createElement("button", {
    onClick: demoActivate,
    className: "mt-4 w-full bg-gradient-to-r from-amber-500 to-orange-500 text-white font-display font-bold py-3.5 rounded-2xl shadow-lg active:scale-95 transition"
  }, "\u0412\u043A\u043B\u044E\u0447\u0438\u0442\u044C \u0434\u0435\u043C\u043E-\u0434\u043E\u0441\u0442\u0443\u043F \uD83D\uDC51"), /*#__PURE__*/React.createElement("button", {
    onClick: () => setPlan(null),
    className: "mt-2 w-full text-sm font-extrabold text-slate-400 hover:text-slate-600 py-2"
  }, "\u041E\u0442\u043C\u0435\u043D\u0430")) : /*#__PURE__*/React.createElement("div", {
    className: "mt-5 text-center fade-up"
  }, /*#__PURE__*/React.createElement("div", {
    className: "text-6xl"
  }, "\uD83D\uDC51"), /*#__PURE__*/React.createElement("p", {
    className: "font-display font-bold text-xl mt-3"
  }, "Premium \u0430\u043A\u0442\u0438\u0432\u0438\u0440\u043E\u0432\u0430\u043D!"), /*#__PURE__*/React.createElement("p", {
    className: "text-sm text-slate-500 dark:text-slate-400 font-semibold mt-2"
  }, "\u0414\u043D\u0435\u0432\u043D\u043E\u0439 \u043B\u0438\u043C\u0438\u0442 \u0441\u043D\u044F\u0442 \u0434\u043B\u044F \u0430\u043A\u043A\u0430\u0443\u043D\u0442\u0430 \xAB", me.name, "\xBB. \u041F\u0440\u0438\u044F\u0442\u043D\u043E\u0439 \u043F\u043E\u0434\u0433\u043E\u0442\u043E\u0432\u043A\u0438 \u043A \u0415\u0413\u042D!"), /*#__PURE__*/React.createElement("button", {
    onClick: () => {
      setPlan(null);
      goHome();
    },
    className: "mt-5 w-full bg-gradient-to-r from-indigo-600 to-violet-600 text-white font-display font-bold py-3.5 rounded-2xl shadow-soft active:scale-95 transition"
  }, "\u041A \u0437\u0430\u0434\u0430\u043D\u0438\u044F\u043C \u2192")), !me && /*#__PURE__*/React.createElement("button", {
    onClick: () => {
      setPlan(null);
      onOpenAuth();
    },
    className: "mt-4 w-full bg-gradient-to-r from-indigo-600 to-violet-600 text-white font-display font-bold py-3.5 rounded-2xl shadow-soft active:scale-95 transition"
  }, "\u0412\u043E\u0439\u0442\u0438 / \u0437\u0430\u0440\u0435\u0433\u0438\u0441\u0442\u0440\u0438\u0440\u043E\u0432\u0430\u0442\u044C\u0441\u044F"))));
}

/* ---------------- Admin ---------------- */
function AccessDenied({
  me,
  onGoHome,
  onOpenAuth
}) {
  return /*#__PURE__*/React.createElement("div", {
    className: "max-w-lg mx-auto bg-white dark:bg-slate-900 border-2 border-rose-200 dark:border-rose-900 rounded-[28px] p-8 text-center mt-10 fade-up shadow-soft"
  }, /*#__PURE__*/React.createElement("div", {
    className: "text-6xl"
  }, "\uD83D\uDD12"), /*#__PURE__*/React.createElement("h2", {
    className: "font-display font-black text-2xl mt-3"
  }, "\u0414\u043E\u0441\u0442\u0443\u043F \u0437\u0430\u043F\u0440\u0435\u0449\u0451\u043D"), /*#__PURE__*/React.createElement("p", {
    className: "text-slate-500 dark:text-slate-400 font-semibold mt-2"
  }, me ? 'Раздел «Админка» доступен только администраторам. Ваша текущая роль не даёт прав на управление задачами и пользователями.' : 'Раздел «Админка» доступен только администраторам. Войдите аккаунтом с ролью admin, чтобы продолжить.'), /*#__PURE__*/React.createElement("div", {
    className: "flex flex-col sm:flex-row justify-center gap-3 mt-6"
  }, /*#__PURE__*/React.createElement("button", {
    onClick: onGoHome,
    className: "bg-indigo-600 hover:bg-indigo-500 text-white font-extrabold px-6 py-3.5 rounded-2xl shadow-lg active:scale-95 transition"
  }, "\u2190 \u041D\u0430 \u0433\u043B\u0430\u0432\u043D\u0443\u044E"), !me && /*#__PURE__*/React.createElement("button", {
    onClick: onOpenAuth,
    className: "bg-slate-100 dark:bg-slate-800 font-extrabold px-6 py-3.5 rounded-2xl active:scale-95 transition"
  }, "\u0412\u043E\u0439\u0442\u0438")));
}
function AdminView({
  sections,
  showToast,
  me,
  authToken,
  onOpenAuth
}) {
  const [form, setForm] = useState({
    section_id: '',
    exam_number: 1,
    type: 'numeric',
    difficulty: 1,
    topic: '',
    question: '',
    optionsText: '',
    answer: '',
    unit: '',
    solution: '',
    hint: '',
    tolerance: '0.02'
  });
  /* PAT: при инициализации всегда подгружаем из localStorage (ключ pt_github_pat, фолбэк — старый pt_admin_token) */
  const [token, setToken] = useState(() => ptLoadGithubPat());
  const [showPat, setShowPat] = useState(false);
  const [patSaved, setPatSaved] = useState(false);
  /* при каждом вводе (input/change) сразу сохраняем в pt_github_pat — не ждём отправки задачи */
  const handlePatChange = e => {
    const v = e && e.target ? e.target.value : '';
    setToken(v);
    ptSaveGithubPat(v);
    setPatSaved(false);
  };
  const savePatNow = () => {
    const v = ptSaveGithubPat(String(token || '').trim());
    setToken(v);
    setPatSaved(true);
    showToast(v ? 'PAT сохранён в localStorage этого браузера (pt_github_pat)' : 'PAT очищен: ключ pt_github_pat удалён из localStorage');
  };
  useEffect(() => {
    const saved = ptLoadGithubPat();
    if (saved) {
      setToken(saved);
      setPatSaved(true);
    }
  }, []);
  const [mine, setMine] = useState([]);
  const [busy, setBusy] = useState(false);
  const [syncMsg, setSyncMsg] = useState('');
  const importRef = useRef(null);
  const [users, setUsers] = useState(null);
  const isAdmin = !!(me && me.role === 'admin');
  const loadMine = async () => {
    try {
      const all = await api('/api/tasks?limit=500');
      setMine(all.filter(t => t.source === 'admin'));
    } catch (e) {}
  };
  useEffect(() => {
    loadMine();
  }, []);
  const loadUsers = async () => {
    try {
      const u = await api('/api/admin/users', {
        headers: authHeaders(authToken)
      });
      setUsers(u);
    } catch (e) {
      setUsers([]);
    }
  };
  useEffect(() => {
    if (isAdmin) loadUsers();
  }, [isAdmin, authToken]);
  const adminUpdateUser = async (uid, patch) => {
    try {
      await api(`/api/admin/users/${uid}`, {
        method: 'POST',
        headers: authHeaders(authToken),
        body: JSON.stringify(patch)
      });
      showToast('Пользователь обновлён');
      loadUsers();
    } catch (ex) {
      showToast(ex.message);
    }
  };
  const set = (k, v) => setForm(p => ({
    ...p,
    [k]: v
  }));
  const submit = async e => {
    e.preventDefault();
    if (!form.section_id) {
      showToast('Выберите раздел');
      return;
    }
    if (!form.question.trim() || !form.answer.trim()) {
      showToast('Заполните условие и правильный ответ');
      return;
    }
    const options = form.optionsText.split('\n').map(s => s.trim()).filter(Boolean);
    if ((form.type === 'single_choice' || form.type === 'multi_choice') && options.length < 2) {
      showToast('Для тестовых типов укажите варианты — каждый с новой строки');
      return;
    }
    setBusy(true);
    try {
      ptSaveGithubPat(token);
      const payload = {
        ...form,
        task_type: form.type,
        correct_options: form.answer,
        section_id: +form.section_id,
        exam_number: +form.exam_number,
        difficulty: +form.difficulty,
        tolerance: parseFloat(String(form.tolerance).replace(',', '.')) || 0.02,
        options: options.length ? options : null
      };
      const hdrs = {
        ...(token ? {
          'X-Admin-Token': token
        } : {}),
        ...authHeaders(authToken)
      };
      const r = await api('/api/tasks', {
        method: 'POST',
        headers: hdrs,
        body: JSON.stringify(payload)
      });
      setSyncMsg(r.syncMessage || 'Сохранено локально');
      showToast(`Задача добавлена и сразу доступна в тренажёре · ${r.syncMessage || 'Сохранено локально'}`);
      setForm({
        section_id: '',
        exam_number: 1,
        type: 'numeric',
        difficulty: 1,
        topic: '',
        question: '',
        optionsText: '',
        answer: '',
        unit: '',
        solution: '',
        hint: '',
        tolerance: '0.02'
      });
      loadMine();
    } catch (err) {
      showToast(err.message);
    }
    setBusy(false);
  };
  const del = async id => {
    if (!window.confirm('Удалить задачу безвозвратно?')) return;
    try {
      const r = await api(`/api/tasks/${id}`, {
        method: 'DELETE',
        headers: {
          ...(token ? {
            'X-Admin-Token': token
          } : {}),
          ...authHeaders(authToken)
        }
      });
      setSyncMsg(r.syncMessage || 'Удалено локально');
      showToast(r.syncMessage || 'Задача удалена');
      loadMine();
    } catch (e) {
      showToast(e.message);
    }
  };
  const exportTasks = async () => {
    try {
      const pkg = await api('/api/tasks/export-package');
      const blob = new Blob([JSON.stringify(pkg, null, 2)], {
        type: 'application/json'
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'physics-trainer-tasks.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      showToast(`Экспортировано задач: ${(pkg.tasks || []).length}`);
    } catch (ex) {
      showToast(ex.message);
    }
  };
  const importTasks = async e => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const r = await api('/api/tasks/import', {
        method: 'POST',
        headers: authHeaders(authToken),
        body: JSON.stringify(parsed)
      });
      setSyncMsg(r.syncMessage || 'Импортировано локально');
      showToast(`Импортировано задач: ${r.imported || 0}${r.skipped ? ` (пропущено: ${r.skipped})` : ''} · ${r.syncMessage || ''}`);
      loadMine();
    } catch (ex) {
      showToast('Не удалось импортировать: ' + ex.message);
    }
    e.target.value = '';
  };
  const inp = "w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3.5 py-3 font-semibold outline-none focus:ring-2 ring-indigo-500";
  const lbl = "text-xs font-extrabold uppercase tracking-wide text-slate-400";
  return /*#__PURE__*/React.createElement("div", {
    className: "max-w-4xl mx-auto space-y-6 fade-up"
  }, /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("h1", {
    className: "font-display font-black text-2xl sm:text-3xl"
  }, "\u0410\u0434\u043C\u0438\u043D-\u043F\u0430\u043D\u0435\u043B\u044C"), /*#__PURE__*/React.createElement("p", {
    className: "text-slate-500 dark:text-slate-400 font-semibold mt-1"
  }, "\u0414\u043E\u0431\u0430\u0432\u043B\u044F\u0439\u0442\u0435 \u0437\u0430\u0434\u0430\u0447\u0438 \u0432 \u0431\u0430\u043D\u043A, \u0432\u0440\u0443\u0447\u043D\u0443\u044E \u0432\u043A\u043B\u044E\u0447\u0430\u0439\u0442\u0435 Premium \u043F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u0442\u0435\u043B\u044F\u043C \u0438 \u0443\u043F\u0440\u0430\u0432\u043B\u044F\u0439\u0442\u0435 \u0440\u043E\u043B\u044F\u043C\u0438. \u0421 GitHub PAT \u0437\u0430\u0434\u0430\u0447\u0438 \u0438 \u043B\u0438\u0434\u0435\u0440\u0431\u043E\u0440\u0434 \u043C\u043E\u0436\u043D\u043E \u043E\u0442\u043F\u0440\u0430\u0432\u043B\u044F\u0442\u044C \u0432 \u043E\u0431\u0449\u0438\u0439 \u0431\u0430\u043D\u043A \u0434\u043B\u044F \u0432\u0441\u0435\u0445 \u043F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u0442\u0435\u043B\u0435\u0439 \u0441\u0430\u0439\u0442\u0430.")), /*#__PURE__*/React.createElement("div", {
    className: "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-5 sm:p-7 shadow-sm"
  }, /*#__PURE__*/React.createElement("h2", {
    className: "font-display font-bold text-lg"
  }, "\uD83D\uDC65 \u041F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u0442\u0435\u043B\u0438 \u0438 \u043F\u043E\u0434\u043F\u0438\u0441\u043A\u0438"), isAdmin ? users === null ? /*#__PURE__*/React.createElement("p", {
    className: "text-slate-400 font-semibold text-sm mt-3"
  }, "\u0417\u0430\u0433\u0440\u0443\u0436\u0430\u0435\u043C \u043F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u0442\u0435\u043B\u0435\u0439\u2026") : !users.length ? /*#__PURE__*/React.createElement("p", {
    className: "text-slate-400 font-semibold text-sm mt-3"
  }, "\u041F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u0442\u0435\u043B\u0435\u0439 \u043F\u043E\u043A\u0430 \u043D\u0435\u0442.") : /*#__PURE__*/React.createElement("div", {
    className: "overflow-x-auto mt-4"
  }, /*#__PURE__*/React.createElement("table", {
    className: "w-full text-sm min-w-[640px]"
  }, /*#__PURE__*/React.createElement("thead", null, /*#__PURE__*/React.createElement("tr", {
    className: "text-left text-slate-400 border-b border-slate-100 dark:border-slate-800"
  }, ['Пользователь', 'Роль', 'Premium', 'Сегодня', 'Действия'].map(h => /*#__PURE__*/React.createElement("th", {
    key: h,
    className: "py-2.5 pr-4 font-extrabold text-xs uppercase tracking-wide"
  }, h)))), /*#__PURE__*/React.createElement("tbody", null, users.map(u => /*#__PURE__*/React.createElement("tr", {
    key: u.id,
    className: "border-b border-slate-50 dark:border-slate-800/60 font-semibold"
  }, /*#__PURE__*/React.createElement("td", {
    className: "py-3 pr-4"
  }, /*#__PURE__*/React.createElement("b", null, u.name), u.is_premium && /*#__PURE__*/React.createElement("span", {
    className: "text-amber-500"
  }, " \uD83D\uDC51"), /*#__PURE__*/React.createElement("span", {
    className: "block text-xs text-slate-400 font-bold"
  }, u.has_password ? 'аккаунт с паролем' : 'без пароля (гость)')), /*#__PURE__*/React.createElement("td", {
    className: "py-3 pr-4"
  }, /*#__PURE__*/React.createElement("span", {
    className: `px-2 py-1 rounded-full text-xs font-extrabold ${u.role === 'admin' ? 'bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300' : 'bg-slate-100 dark:bg-slate-800 text-slate-500'}`
  }, u.role)), /*#__PURE__*/React.createElement("td", {
    className: "py-3 pr-4"
  }, u.is_premium ? /*#__PURE__*/React.createElement("span", {
    className: "bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300 px-2 py-1 rounded-full text-xs font-extrabold"
  }, "\uD83D\uDC51 Premium") : /*#__PURE__*/React.createElement("span", {
    className: "text-slate-400 text-xs font-extrabold"
  }, "\u043D\u0435\u0442")), /*#__PURE__*/React.createElement("td", {
    className: "py-3 pr-4 text-slate-500"
  }, u.limits && !u.limits.unlimited ? `${u.limits.used_today}/${u.limits.limit}` : '∞'), /*#__PURE__*/React.createElement("td", {
    className: "py-3"
  }, /*#__PURE__*/React.createElement("div", {
    className: "flex flex-wrap gap-1.5"
  }, /*#__PURE__*/React.createElement("button", {
    onClick: () => adminUpdateUser(u.id, {
      is_premium: !u.is_premium
    }),
    className: `text-xs font-extrabold px-2.5 py-1.5 rounded-lg active:scale-95 transition ${u.is_premium ? 'bg-slate-100 dark:bg-slate-800 text-slate-500' : 'bg-amber-500 text-white'}`
  }, u.is_premium ? 'Снять Premium' : '👑 Включить Premium'), /*#__PURE__*/React.createElement("button", {
    onClick: () => adminUpdateUser(u.id, {
      role: u.role === 'admin' ? 'student' : 'admin'
    }),
    className: "text-xs font-extrabold px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 active:scale-95 transition"
  }, u.role === 'admin' ? 'Сделать student' : 'Сделать admin')))))))) : /*#__PURE__*/React.createElement("div", {
    className: "mt-3 bg-indigo-50 dark:bg-indigo-950/50 rounded-2xl p-4 text-sm font-semibold"
  }, "\u0423\u043F\u0440\u0430\u0432\u043B\u0435\u043D\u0438\u0435 \u043F\u043E\u0434\u043F\u0438\u0441\u043A\u0430\u043C\u0438 \u0434\u043E\u0441\u0442\u0443\u043F\u043D\u043E \u0430\u043A\u043A\u0430\u0443\u043D\u0442\u0443 \u0441 \u0440\u043E\u043B\u044C\u044E ", /*#__PURE__*/React.createElement("b", null, "admin"), ". ", me ? /*#__PURE__*/React.createElement(React.Fragment, null, "\u0412\u044B \u0432\u043E\u0448\u043B\u0438 \u043A\u0430\u043A \xAB", me.name, "\xBB (\u0440\u043E\u043B\u044C: ", me.role, ").") : /*#__PURE__*/React.createElement(React.Fragment, null, "\u0412\u044B \u043D\u0435 \u0432\u043E\u0448\u043B\u0438."), ' ', /*#__PURE__*/React.createElement("button", {
    onClick: onOpenAuth,
    className: "text-indigo-600 dark:text-indigo-400 font-extrabold hover:underline"
  }, me ? 'Войти под админом' : 'Войти / зарегистрироваться'), /*#__PURE__*/React.createElement("span", {
    className: "block text-xs text-slate-400 mt-2"
  }, "\u041F\u0435\u0440\u0432\u044B\u0439 \u0437\u0430\u0440\u0435\u0433\u0438\u0441\u0442\u0440\u0438\u0440\u043E\u0432\u0430\u043D\u043D\u044B\u0439 \u043F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u0442\u0435\u043B\u044C \u0430\u0432\u0442\u043E\u043C\u0430\u0442\u0438\u0447\u0435\u0441\u043A\u0438 \u0441\u0442\u0430\u043D\u043E\u0432\u0438\u0442\u0441\u044F \u0430\u0434\u043C\u0438\u043D\u0438\u0441\u0442\u0440\u0430\u0442\u043E\u0440\u043E\u043C."))), /*#__PURE__*/React.createElement("form", {
    onSubmit: submit,
    className: "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-5 sm:p-7 space-y-4 shadow-sm"
  }, /*#__PURE__*/React.createElement("div", {
    className: "grid sm:grid-cols-2 gap-4"
  }, /*#__PURE__*/React.createElement("label", {
    className: "block"
  }, /*#__PURE__*/React.createElement("span", {
    className: lbl
  }, "GitHub Fine-grained PAT (Contents: Read & Write)"), /*#__PURE__*/React.createElement("div", {
    className: "flex flex-wrap gap-2 mt-1.5"
  }, /*#__PURE__*/React.createElement("input", {
    type: showPat ? 'text' : 'password',
    value: token,
    onInput: handlePatChange,
    onChange: handlePatChange,
    placeholder: "\u0412\u0441\u0442\u0430\u0432\u044C\u0442\u0435 PAT \u0434\u043B\u044F \u043E\u0431\u0449\u0435\u0433\u043E \u0431\u0430\u043D\u043A\u0430",
    autoComplete: "off",
    className: inp + " flex-1 min-w-[180px]"
  }), /*#__PURE__*/React.createElement("button", {
    type: "button",
    onClick: () => setShowPat(s => !s),
    title: showPat ? 'Скрыть токен' : 'Показать токен',
    className: "shrink-0 bg-slate-100 dark:bg-slate-800 font-extrabold text-xs px-3 py-2 rounded-xl active:scale-95 transition"
  }, showPat ? '🙈 Скрыть' : '👁 Показать'), /*#__PURE__*/React.createElement("button", {
    type: "button",
    onClick: savePatNow,
    className: "shrink-0 bg-indigo-600 hover:bg-indigo-500 text-white font-extrabold text-xs px-3 py-2 rounded-xl active:scale-95 transition"
  }, "\u0421\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C \u0442\u043E\u043A\u0435\u043D")), token ? /*#__PURE__*/React.createElement("span", {
    className: "block text-xs font-bold text-emerald-600 dark:text-emerald-400 mt-2"
  }, "\u2713 PAT \u0437\u0430\u0434\u0430\u043D: \u043D\u043E\u0432\u044B\u0435 \u0437\u0430\u0434\u0430\u0447\u0438 \u0438 \u0443\u0434\u0430\u043B\u0435\u043D\u0438\u044F \u0431\u0443\u0434\u0443\u0442 \u043A\u043E\u043C\u043C\u0438\u0442\u0438\u0442\u044C\u0441\u044F \u0432 docs/data/custom_tasks.json \u2014 GitHub Pages \u043E\u0431\u043D\u043E\u0432\u0438\u0442\u0441\u044F \u0447\u0435\u0440\u0435\u0437 1\u20132 \u043C\u0438\u043D. \u0422\u043E\u043A\u0435\u043D \u0445\u0440\u0430\u043D\u0438\u0442\u0441\u044F \u0442\u043E\u043B\u044C\u043A\u043E \u0432 localStorage \u044D\u0442\u043E\u0433\u043E \u0431\u0440\u0430\u0443\u0437\u0435\u0440\u0430 (\u043A\u043B\u044E\u0447 pt_github_pat), \u0441\u043E\u0445\u0440\u0430\u043D\u044F\u0435\u0442\u0441\u044F \u043F\u0440\u0438 \u043A\u0430\u0436\u0434\u043E\u043C \u0438\u0437\u043C\u0435\u043D\u0435\u043D\u0438\u0438 \u043F\u043E\u043B\u044F \u0438 \u043D\u0435 \u043E\u0447\u0438\u0449\u0430\u0435\u0442\u0441\u044F \u043F\u0440\u0438 \u0432\u044B\u0445\u043E\u0434\u0435 \u0438\u0437 \u0430\u043A\u043A\u0430\u0443\u043D\u0442\u0430.", patSaved ? ' Токен сохранён.' : '') : /*#__PURE__*/React.createElement("span", {
    className: "block text-xs font-bold text-amber-600 dark:text-amber-400 mt-2"
  }, "\u26A0 PAT \u043D\u0435 \u0437\u0430\u0434\u0430\u043D: \u0437\u0430\u0434\u0430\u0447\u0430 \u0441\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u0441\u044F \u0442\u043E\u043B\u044C\u043A\u043E \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u043E \u0432 \u044D\u0442\u043E\u043C \u0431\u0440\u0430\u0443\u0437\u0435\u0440\u0435. \u0427\u0442\u043E\u0431\u044B \u043F\u043E\u0434\u0435\u043B\u0438\u0442\u044C\u0441\u044F \u0441\u043E \u0432\u0441\u0435\u043C\u0438: GitHub \u2192 Settings \u2192 Developer settings \u2192 Fine-grained tokens \u2192 \u0442\u043E\u043A\u0435\u043D \u0441 \u043F\u0440\u0430\u0432\u043E\u043C Contents: Read and write \u043D\u0430 \u0440\u0435\u043F\u043E\u0437\u0438\u0442\u043E\u0440\u0438\u0439 physics-trainer \u2014 \u0438 \u0432\u0441\u0442\u0430\u0432\u044C\u0442\u0435 \u0435\u0433\u043E \u0441\u044E\u0434\u0430.")), /*#__PURE__*/React.createElement("label", {
    className: "block"
  }, /*#__PURE__*/React.createElement("span", {
    className: lbl
  }, "\u0420\u0430\u0437\u0434\u0435\u043B *"), /*#__PURE__*/React.createElement("select", {
    value: form.section_id,
    onChange: e => set('section_id', e.target.value),
    className: inp + " mt-1.5",
    required: true
  }, /*#__PURE__*/React.createElement("option", {
    value: ""
  }, "\u2014 \u0432\u044B\u0431\u0435\u0440\u0438\u0442\u0435 \u2014"), sections.map(s => /*#__PURE__*/React.createElement("option", {
    key: s.id,
    value: s.id
  }, s.icon, " ", s.name))))), /*#__PURE__*/React.createElement("div", {
    className: "grid grid-cols-2 sm:grid-cols-4 gap-4"
  }, /*#__PURE__*/React.createElement("label", {
    className: "block"
  }, /*#__PURE__*/React.createElement("span", {
    className: lbl
  }, "\u041D\u043E\u043C\u0435\u0440 \u0415\u0413\u042D *"), /*#__PURE__*/React.createElement("select", {
    value: form.exam_number,
    onChange: e => set('exam_number', e.target.value),
    className: inp + " mt-1.5"
  }, Array.from({
    length: 26
  }, (_, i) => i + 1).map(n => /*#__PURE__*/React.createElement("option", {
    key: n
  }, n)))), /*#__PURE__*/React.createElement("label", {
    className: "block"
  }, /*#__PURE__*/React.createElement("span", {
    className: lbl
  }, "\u0422\u0438\u043F \u043E\u0442\u0432\u0435\u0442\u0430 *"), /*#__PURE__*/React.createElement("select", {
    value: form.type,
    onChange: e => set('type', e.target.value),
    className: inp + " mt-1.5"
  }, /*#__PURE__*/React.createElement("option", {
    value: "numeric"
  }, "\u0427\u0438\u0441\u043B\u043E\u0432\u043E\u0439 (numeric)"), /*#__PURE__*/React.createElement("option", {
    value: "single_choice"
  }, "\u041E\u0434\u0438\u043D \u0432\u0430\u0440\u0438\u0430\u043D\u0442 (single_choice)"), /*#__PURE__*/React.createElement("option", {
    value: "multi_choice"
  }, "\u041D\u0435\u0441\u043A\u043E\u043B\u044C\u043A\u043E (multi_choice)"), /*#__PURE__*/React.createElement("option", {
    value: "short"
  }, "\u041A\u0440\u0430\u0442\u043A\u0438\u0439"))), /*#__PURE__*/React.createElement("label", {
    className: "block"
  }, /*#__PURE__*/React.createElement("span", {
    className: lbl
  }, "\u0421\u043B\u043E\u0436\u043D\u043E\u0441\u0442\u044C"), /*#__PURE__*/React.createElement("select", {
    value: form.difficulty,
    onChange: e => set('difficulty', e.target.value),
    className: inp + " mt-1.5"
  }, /*#__PURE__*/React.createElement("option", {
    value: 1
  }, "\u2605 \u0411\u0430\u0437\u043E\u0432\u044B\u0439"), /*#__PURE__*/React.createElement("option", {
    value: 2
  }, "\u2605\u2605 \u041F\u043E\u0432\u044B\u0448\u0435\u043D\u043D\u044B\u0439"), /*#__PURE__*/React.createElement("option", {
    value: 3
  }, "\u2605\u2605\u2605 \u0412\u044B\u0441\u043E\u043A\u0438\u0439"))), /*#__PURE__*/React.createElement("label", {
    className: "block"
  }, /*#__PURE__*/React.createElement("span", {
    className: lbl
  }, "\u0415\u0434\u0438\u043D\u0438\u0446\u0430 (\u0434\u043B\u044F \u0447\u0438\u0441\u0435\u043B)"), /*#__PURE__*/React.createElement("input", {
    value: form.unit,
    onChange: e => set('unit', e.target.value),
    placeholder: "\u043C/\u0441",
    className: inp + " mt-1.5"
  }))), /*#__PURE__*/React.createElement("label", {
    className: "block"
  }, /*#__PURE__*/React.createElement("span", {
    className: lbl
  }, "\u0422\u0435\u043C\u0430"), /*#__PURE__*/React.createElement("input", {
    value: form.topic,
    onChange: e => set('topic', e.target.value),
    placeholder: "\u041D\u0430\u043F\u0440\u0438\u043C\u0435\u0440: \u0414\u0438\u043D\u0430\u043C\u0438\u043A\u0430. \u0412\u0442\u043E\u0440\u043E\u0439 \u0437\u0430\u043A\u043E\u043D \u041D\u044C\u044E\u0442\u043E\u043D\u0430",
    className: inp + " mt-1.5"
  })), /*#__PURE__*/React.createElement("label", {
    className: "block"
  }, /*#__PURE__*/React.createElement("span", {
    className: lbl
  }, "\u0423\u0441\u043B\u043E\u0432\u0438\u0435 \u0437\u0430\u0434\u0430\u0447\u0438 *"), /*#__PURE__*/React.createElement("textarea", {
    value: form.question,
    onChange: e => set('question', e.target.value),
    rows: 4,
    required: true,
    placeholder: "\u041F\u043E\u043B\u043D\u044B\u0439 \u0442\u0435\u043A\u0441\u0442 \u0443\u0441\u043B\u043E\u0432\u0438\u044F\u2026",
    className: inp + " mt-1.5"
  })), (form.type === 'single_choice' || form.type === 'multi_choice') && /*#__PURE__*/React.createElement("label", {
    className: "block fade-up"
  }, /*#__PURE__*/React.createElement("span", {
    className: lbl
  }, "\u0412\u0430\u0440\u0438\u0430\u043D\u0442\u044B \u043E\u0442\u0432\u0435\u0442\u0430 \u2014 \u043A\u0430\u0436\u0434\u044B\u0439 \u0441 \u043D\u043E\u0432\u043E\u0439 \u0441\u0442\u0440\u043E\u043A\u0438"), /*#__PURE__*/React.createElement("textarea", {
    value: form.optionsText,
    onChange: e => set('optionsText', e.target.value),
    rows: 4,
    placeholder: "Первый вариант\nВторой вариант\nТретий вариант\nЧетвёртый вариант",
    className: inp + " mt-1.5"
  })), /*#__PURE__*/React.createElement("div", {
    className: "grid sm:grid-cols-2 gap-4"
  }, /*#__PURE__*/React.createElement("label", {
    className: "block"
  }, /*#__PURE__*/React.createElement("span", {
    className: lbl
  }, "\u041F\u0440\u0430\u0432\u0438\u043B\u044C\u043D\u044B\u0439 \u043E\u0442\u0432\u0435\u0442 * ", form.type === 'single_choice' && '(номер варианта)', form.type === 'multi_choice' && '(номера через запятую)', form.type === 'numeric' && '(число)'), /*#__PURE__*/React.createElement("input", {
    value: form.answer,
    onChange: e => set('answer', e.target.value),
    required: true,
    placeholder: form.type === 'multi_choice' ? '1,3' : form.type === 'single_choice' ? '2' : '42',
    className: inp + " mt-1.5"
  })), /*#__PURE__*/React.createElement("label", {
    className: "block"
  }, /*#__PURE__*/React.createElement("span", {
    className: lbl
  }, "\u0414\u043E\u043F\u0443\u0441\u0442\u0438\u043C\u0430\u044F \u043F\u043E\u0433\u0440\u0435\u0448\u043D\u043E\u0441\u0442\u044C (\u0447\u0438\u0441\u043B\u043E\u0432\u044B\u0435)"), /*#__PURE__*/React.createElement("input", {
    value: form.tolerance,
    onChange: e => set('tolerance', e.target.value),
    placeholder: "0.02",
    className: inp + " mt-1.5"
  }))), /*#__PURE__*/React.createElement("label", {
    className: "block"
  }, /*#__PURE__*/React.createElement("span", {
    className: lbl
  }, "\u041F\u043E\u0434\u0441\u043A\u0430\u0437\u043A\u0430"), /*#__PURE__*/React.createElement("textarea", {
    value: form.hint,
    onChange: e => set('hint', e.target.value),
    rows: 2,
    placeholder: "\u041D\u0430 \u0447\u0442\u043E \u043E\u0431\u0440\u0430\u0442\u0438\u0442\u044C \u0432\u043D\u0438\u043C\u0430\u043D\u0438\u0435 \u0432 \u044D\u0442\u043E\u0439 \u0437\u0430\u0434\u0430\u0447\u0435\u2026",
    className: inp + " mt-1.5"
  })), /*#__PURE__*/React.createElement("label", {
    className: "block"
  }, /*#__PURE__*/React.createElement("span", {
    className: lbl
  }, "\u041F\u043E\u0434\u0440\u043E\u0431\u043D\u043E\u0435 \u0440\u0435\u0448\u0435\u043D\u0438\u0435"), /*#__PURE__*/React.createElement("textarea", {
    value: form.solution,
    onChange: e => set('solution', e.target.value),
    rows: 5,
    placeholder: "\u041F\u043E\u0448\u0430\u0433\u043E\u0432\u043E\u0435 \u0440\u0435\u0448\u0435\u043D\u0438\u0435 \u0441 \u0444\u043E\u0440\u043C\u0443\u043B\u0430\u043C\u0438 \u0438 \u043E\u0442\u0432\u0435\u0442\u043E\u043C\u2026",
    className: inp + " mt-1.5"
  })), /*#__PURE__*/React.createElement("button", {
    disabled: busy,
    className: "w-full bg-gradient-to-r from-indigo-600 to-violet-600 text-white font-display font-bold py-4 rounded-2xl shadow-soft hover:scale-[1.01] active:scale-95 transition disabled:opacity-50"
  }, busy ? 'Сохраняем…' : '＋ Добавить задачу в тренажёр'), syncMsg && /*#__PURE__*/React.createElement("div", {
    className: "bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-900 rounded-2xl px-4 py-3 text-sm font-bold text-indigo-700 dark:text-indigo-300 fade-up"
  }, syncMsg.includes('общий банк') ? '🌐 ' : '💻 ', syncMsg)), /*#__PURE__*/React.createElement("div", {
    className: "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-5 sm:p-7 shadow-sm"
  }, /*#__PURE__*/React.createElement("h2", {
    className: "font-display font-bold text-lg"
  }, "\uD83D\uDCE6 \u042D\u043A\u0441\u043F\u043E\u0440\u0442 / \u0438\u043C\u043F\u043E\u0440\u0442 \u0437\u0430\u0434\u0430\u0447"), /*#__PURE__*/React.createElement("p", {
    className: "text-sm text-slate-500 dark:text-slate-400 font-semibold mt-1.5"
  }, "\u0420\u0435\u0437\u0435\u0440\u0432\u043D\u044B\u0439 \u0432\u0430\u0440\u0438\u0430\u043D\u0442 \u043E\u0431\u0449\u0435\u0433\u043E \u0431\u0430\u043D\u043A\u0430 \u0431\u0435\u0437 GitHub: \u0432\u044B\u0433\u0440\u0443\u0437\u0438\u0442\u0435 \u0441\u0432\u043E\u0438 \u0437\u0430\u0434\u0430\u0447\u0438 \u0432 JSON \u0438\u043B\u0438 \u0438\u043C\u043F\u043E\u0440\u0442\u0438\u0440\u0443\u0439\u0442\u0435 \u0447\u0443\u0436\u043E\u0439 \u0444\u0430\u0439\u043B \u2014 \u0437\u0430\u0434\u0430\u0447\u0438 \u0441\u0440\u0430\u0437\u0443 \u043F\u043E\u044F\u0432\u044F\u0442\u0441\u044F \u0432 \u0442\u0440\u0435\u043D\u0430\u0436\u0451\u0440\u0435 \u044D\u0442\u043E\u0433\u043E \u0431\u0440\u0430\u0443\u0437\u0435\u0440\u0430 (\u0430 \u0441 PAT \u0435\u0449\u0451 \u0438 \u0443 \u0432\u0441\u0435\u0445)."), /*#__PURE__*/React.createElement("div", {
    className: "flex flex-wrap gap-3 mt-4"
  }, /*#__PURE__*/React.createElement("button", {
    type: "button",
    onClick: exportTasks,
    className: "bg-indigo-600 hover:bg-indigo-500 text-white font-extrabold px-5 py-3 rounded-2xl active:scale-95 transition"
  }, "\u2B07 \u042D\u043A\u0441\u043F\u043E\u0440\u0442 \u0437\u0430\u0434\u0430\u0447 \u0432 JSON"), /*#__PURE__*/React.createElement("button", {
    type: "button",
    onClick: () => importRef.current && importRef.current.click(),
    className: "bg-slate-100 dark:bg-slate-800 font-extrabold px-5 py-3 rounded-2xl active:scale-95 transition"
  }, "\u2B06 \u0418\u043C\u043F\u043E\u0440\u0442 \u0437\u0430\u0434\u0430\u0447 \u0438\u0437 JSON"), /*#__PURE__*/React.createElement("input", {
    ref: importRef,
    type: "file",
    accept: "application/json,.json",
    className: "hidden",
    onChange: importTasks
  }))), /*#__PURE__*/React.createElement("div", {
    className: "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-5 sm:p-7"
  }, /*#__PURE__*/React.createElement("h2", {
    className: "font-display font-bold text-lg"
  }, "\u0414\u043E\u0431\u0430\u0432\u043B\u0435\u043D\u043D\u044B\u0435 \u0437\u0430\u0434\u0430\u0447\u0438 (", mine.length, ")"), /*#__PURE__*/React.createElement("div", {
    className: "space-y-3 mt-4"
  }, mine.map(t => /*#__PURE__*/React.createElement("div", {
    key: t.id,
    className: "flex gap-3 items-start bg-slate-50 dark:bg-slate-800/60 rounded-2xl p-4"
  }, /*#__PURE__*/React.createElement("div", {
    className: "flex-1 min-w-0"
  }, /*#__PURE__*/React.createElement("p", {
    className: "font-bold text-sm line-clamp-2"
  }, t.question), /*#__PURE__*/React.createElement("p", {
    className: "text-xs text-slate-400 font-bold mt-1"
  }, "\u0415\u0413\u042D \u2116", t.exam_number, " \xB7 ", TYPE_LABEL[taskTypeOf(t)] || taskTypeOf(t), " \xB7 \u0438\u0441\u0442\u043E\u0447\u043D\u0438\u043A: ", t.source)), /*#__PURE__*/React.createElement("button", {
    onClick: () => del(t.id),
    className: "shrink-0 bg-rose-100 dark:bg-rose-950 text-rose-600 dark:text-rose-400 font-extrabold text-xs px-3 py-2 rounded-xl active:scale-95 transition"
  }, "\u0423\u0434\u0430\u043B\u0438\u0442\u044C"))), !mine.length && /*#__PURE__*/React.createElement("p", {
    className: "text-slate-400 font-semibold text-sm"
  }, "\u041F\u043E\u043A\u0430 \u043D\u0438\u0447\u0435\u0433\u043E \u043D\u0435\u0442. \u0414\u043E\u0431\u0430\u0432\u044C\u0442\u0435 \u043F\u0435\u0440\u0432\u0443\u044E \u0437\u0430\u0434\u0430\u0447\u0443 \u0444\u043E\u0440\u043C\u043E\u0439 \u0432\u044B\u0448\u0435."))));
}
ReactDOM.createRoot(document.getElementById('root')).render(/*#__PURE__*/React.createElement(App, null));
