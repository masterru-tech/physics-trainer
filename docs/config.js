/* Основной режим — серверный Flask API (/api/*): аккаунты, XP, лимиты и банк
   задач живут в БД сервера, и этот файл тогда не используется.
   Настройки ниже нужны только статическому fallback-варианту (GitHub Pages),
   если сервер недоступен. Секреты (токены) сюда НЕ пишем: GitHub PAT
   администратора хранится только в localStorage его браузера. */
window.LEADERBOARD_SYNC_CONFIG = {
  // 'github'    — общий лидерборд и банк задач в этом же репозитории (docs/data/*.json).
  //               Чтение публичного репозитория работает без токена; запись — только с PAT администратора.
  // 'supabase'  — общий лидерборд в бесплатном Supabase (нужны url + anonKey, таблица с уникальным name).
  // 'external'  — любое внешнее бесплатное JSON-хранилище (JSONBin и т.п.): GET/PUT по endpoint.
  // 'local'     — без синхронизации: только аккаунты этого браузера + демо-данные.
  mode: 'github',

  github: {
    owner: 'masterru-tech',
    repo: 'physics-trainer',
    branch: 'main',
    leaderboardPath: 'docs/data/leaderboard.json',
    customTasksPath: 'docs/data/custom_tasks.json'
  },

  supabase: {
    url: '',        // например: https://abcdefgh.supabase.co
    anonKey: '',    // публичный anon key (не секретный сервисный ключ!)
    table: 'leaderboard'
  },

  external: {
    endpoint: '',   // URL JSON-хранилища, например https://api.jsonbin.io/v3/b/<binId>
    apiKey: '',     // ключ доступа хранилища, если требуется
    method: 'PUT'   // метод записи объединённого лидерборда
  }
};
