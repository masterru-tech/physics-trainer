# -*- coding: utf-8 -*-
"""WSGI-точка входа для PythonAnywhere (и любого WSGI-хостинга).

PythonAnywhere, вкладка Web → WSGI configuration file — оставьте там:

    import sys
    path = '/home/<username>/physics-trainer'
    if path not in sys.path:
        sys.path.insert(0, path)
    from wsgi import application

Перед импортом при желании задайте переменные окружения, например:
    import os
    os.environ['ADMIN_USERNAME'] = 'ваш_логин'   # станет админом при регистрации
    os.environ['SECRET_KEY'] = 'длинная-случайная-строка'

Без DATABASE_URL приложение использует SQLite (server/physics.db);
таблицы и задачи создаются автоматически при первом импорте.
"""
import os
import sys

_root = os.path.dirname(os.path.abspath(__file__))
_server_dir = os.path.join(_root, "server")
if _server_dir not in sys.path:
    sys.path.insert(0, _server_dir)

from app import app as application  # noqa: E402,F401

app = application
