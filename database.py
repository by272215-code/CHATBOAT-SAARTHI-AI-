"""Saarthi AI database layer (SQLite).

Compatible with both old and new callers:
- get_chat(chat_id) and get_chat(chat_id, user_id)
- delete_chat(chat_id) and delete_chat(chat_id, user_id)
- list_chats(), list_chats(search), list_chats(search=..., user_id=...)
All row-returning functions return plain dicts (never tuples/ints),
so app.py can safely use user["id"], chat.get("messages"), etc.
Existing databases from older versions are migrated in place:
missing columns are added, existing rows are kept.
"""

import os
import sqlite3

from werkzeug.security import generate_password_hash, check_password_hash

DB_PATH = os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "saarthi_history.db")


def _conn():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def _columns(conn, table):
    return [r[1] for r in conn.execute("PRAGMA table_info(%s)" % table)]


def _ensure_columns(conn, table, wanted):
    cols = _columns(conn, table)
    for name, decl in wanted.items():
        if name not in cols:
            conn.execute(
                "ALTER TABLE %s ADD COLUMN %s %s" % (table, name, decl))


def init_db():
    with _conn() as c:
        c.execute("""CREATE TABLE IF NOT EXISTS chats (
            id TEXT PRIMARY KEY, user_id TEXT DEFAULT '',
            title TEXT DEFAULT '', pinned INTEGER DEFAULT 0,
            archived INTEGER DEFAULT 0, private INTEGER DEFAULT 0,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)""")
        c.execute("""CREATE TABLE IF NOT EXISTS messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT,
            role TEXT, content TEXT,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)""")
        _ensure_columns(c, "chats", {
            "user_id": "TEXT DEFAULT ''",
            "title": "TEXT DEFAULT ''",
            "pinned": "INTEGER DEFAULT 0",
            "archived": "INTEGER DEFAULT 0",
            "private": "INTEGER DEFAULT 0",
            "created_at": "TIMESTAMP",
        })
        _ensure_columns(c, "messages", {
            "chat_id": "TEXT", "role": "TEXT", "content": "TEXT",
            "created_at": "TIMESTAMP",
        })


def init_users():
    with _conn() as c:
        c.execute("""CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT,
            email TEXT UNIQUE, password_hash TEXT)""")
        _ensure_columns(c, "users", {
            "name": "TEXT", "email": "TEXT", "password_hash": "TEXT",
        })


def init_user_memory():
    with _conn() as c:
        c.execute("""CREATE TABLE IF NOT EXISTS user_memory (
            user_id TEXT, fact TEXT, UNIQUE(user_id, fact))""")
        _ensure_columns(c, "user_memory", {
            "user_id": "TEXT", "fact": "TEXT",
        })


def _init_all():
    init_db()
    init_users()
    init_user_memory()


def create_user(name, email, password):
    _init_all()
    with _conn() as c:
        if c.execute("SELECT 1 FROM users WHERE email=?",
                     (str(email).lower().strip(),)).fetchone():
            return False
    try:
        with _conn() as c:
            c.execute(
                "INSERT INTO users(name,email,password_hash) VALUES(?,?,?)",
                (name, str(email).lower().strip(),
                 generate_password_hash(password)))
        return True
    except sqlite3.IntegrityError:
        return False


def check_user(email, password):
    """Return {'id','name','email'} dict or None. Handles old rows
    that stored a plain 'password' column instead of password_hash."""
    _init_all()
    with _conn() as c:
        cols = _columns(c, "users")
        row = c.execute(
            "SELECT * FROM users WHERE email=?",
            (str(email).lower().strip(),)).fetchone()
    if not row:
        return None
    row = dict(row)
    stored = row.get("password_hash") or ""
    ok = False
    if stored:
        try:
            ok = check_password_hash(stored, password)
        except Exception:
            ok = stored == password
    if not ok and "password" in cols and row.get("password"):
        ok = row["password"] == password
    if not ok:
        return None
    return {"id": row.get("id"), "name": row.get("name") or "",
            "email": row.get("email") or ""}


def create_chat(chat_id, user_id="", *args, **kwargs):
    if args and not user_id:
        user_id = args[0]
    user_id = kwargs.get("user_id", user_id)
    init_db()
    with _conn() as c:
        c.execute("INSERT OR IGNORE INTO chats(id,user_id) VALUES(?,?)",
                  (chat_id, str(user_id or "")))
        if user_id:
            c.execute(
                "UPDATE chats SET user_id=? WHERE id=? "
                "AND (user_id='' OR user_id IS NULL)",
                (str(user_id), chat_id))


def add_message(chat_id, role, content):
    init_db()
    with _conn() as c:
        c.execute("INSERT OR IGNORE INTO chats(id) VALUES(?)", (chat_id,))
        c.execute(
            "INSERT INTO messages(chat_id,role,content) VALUES(?,?,?)",
            (chat_id, role, content))


def _chat_dict(conn, row):
    msgs = conn.execute(
        "SELECT role,content FROM messages WHERE chat_id=? ORDER BY id",
        (row["id"],)).fetchall()
    messages = [{"role": m["role"], "content": m["content"]} for m in msgs]
    title = row["title"] or (
        messages[0]["content"][:60] if messages else "New chat")
    return {"id": row["id"], "title": title,
            "pinned": bool(row["pinned"]),
            "archived": bool(row["archived"]) if "archived" in row.keys() else False,
            "private": bool(row["private"]) if "private" in row.keys() else False,
            "messages": messages}


def _visible(row, user_id):
    if user_id is None:
        return True
    owner = str(row["user_id"] or "") if "user_id" in row.keys() else ""
    return owner in ("", str(user_id))


def list_chats(search="", user_id=None, *args, **kwargs):
    if args and user_id is None:
        user_id = args[0]
    user_id = kwargs.get("user_id", user_id)
    search = kwargs.get("search", search) or ""
    init_db()
    with _conn() as c:
        rows = c.execute(
            "SELECT * FROM chats ORDER BY created_at DESC, rowid DESC"
        ).fetchall()
        out = []
        for r in rows:
            if not _visible(r, user_id):
                continue
            chat = _chat_dict(c, r)
            if search and search.lower() not in chat["title"].lower():
                continue
            out.append(chat)
        return out


def get_chat(chat_id, user_id=None, *args, **kwargs):
    """get_chat(chat_id) or get_chat(chat_id, user_id) -> dict or None."""
    if args and user_id is None:
        user_id = args[0]
    user_id = kwargs.get("user_id", user_id)
    init_db()
    with _conn() as c:
        r = c.execute(
            "SELECT * FROM chats WHERE id=?", (chat_id,)).fetchone()
        if not r or not _visible(r, user_id):
            return None
        return _chat_dict(c, r)


def update_chat(chat_id, *args, **kw):
    init_db()
    allowed = {"title", "pinned", "archived", "private"}
    items = [(k, v) for k, v in kw.items() if k in allowed]
    if items:
        with _conn() as c:
            c.execute(
                "UPDATE chats SET " + ", ".join(k + "=?" for k, _ in items)
                + " WHERE id=?",
                [v for _, v in items] + [chat_id])


def delete_chat(chat_id, user_id=None, *args, **kwargs):
    if args and user_id is None:
        user_id = args[0]
    user_id = kwargs.get("user_id", user_id)
    init_db()
    with _conn() as c:
        r = c.execute(
            "SELECT * FROM chats WHERE id=?", (chat_id,)).fetchone()
        if r and not _visible(r, user_id):
            return
        c.execute("DELETE FROM chats WHERE id=?", (chat_id,))
        c.execute("DELETE FROM messages WHERE chat_id=?", (chat_id,))


def clear_chats(user_id=None, *args, **kwargs):
    if args and user_id is None:
        user_id = args[0]
    user_id = kwargs.get("user_id", user_id)
    init_db()
    with _conn() as c:
        if user_id is None:
            c.execute("DELETE FROM messages")
            c.execute("DELETE FROM chats")
        else:
            ids = [r["id"] for r in c.execute(
                "SELECT id FROM chats WHERE user_id=? OR user_id='' "
                "OR user_id IS NULL", (str(user_id),))]
            for cid in ids:
                c.execute("DELETE FROM messages WHERE chat_id=?", (cid,))
                c.execute("DELETE FROM chats WHERE id=?", (cid,))


def save_user_memory(user_id, facts):
    if not user_id or user_id == "guest":
        return
    init_user_memory()
    with _conn() as c:
        for f in (facts or [])[-30:]:
            if f and str(f).strip():
                c.execute(
                    "INSERT OR IGNORE INTO user_memory(user_id,fact) "
                    "VALUES(?,?)", (str(user_id), str(f).strip()))


def get_user_memory(user_id):
    if not user_id or user_id == "guest":
        return []
    init_user_memory()
    with _conn() as c:
        return [r[0] for r in c.execute(
            "SELECT fact FROM user_memory WHERE user_id=? "
            "ORDER BY rowid DESC LIMIT 30", (str(user_id),))][::-1]


def clear_user_memory(user_id):
    if user_id:
        init_user_memory()
        with _conn() as c:
            c.execute("DELETE FROM user_memory WHERE user_id=?",
                      (str(user_id),))
