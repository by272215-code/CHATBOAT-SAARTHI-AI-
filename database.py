# database.py - Saarthi AI SQLite Chat History

import sqlite3

from contextlib import closing
from datetime import datetime

DB_PATH = "saarthi_history.db"


def get_connection():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init_db():
    with closing(get_connection()) as conn:
        conn.executescript("""
        CREATE TABLE IF NOT EXISTS chats (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL DEFAULT 'New Chat',
            pinned INTEGER NOT NULL DEFAULT 0,
            archived INTEGER NOT NULL DEFAULT 0,
            private INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            chat_id TEXT NOT NULL,
            role TEXT NOT NULL,
            type TEXT NOT NULL DEFAULT 'text',
            content TEXT NOT NULL,
            created_at TEXT NOT NULL,
            FOREIGN KEY(chat_id) REFERENCES chats(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_messages_chat_id
        ON messages(chat_id);

        CREATE INDEX IF NOT EXISTS idx_chats_updated_at
        ON chats(updated_at);
        """)
        conn.commit()


def now():
    return datetime.now().isoformat(timespec="seconds")


def create_chat(chat_id, title="New Chat", private=False):
    stamp = now()
    with closing(get_connection()) as conn:
        conn.execute(
            """INSERT OR IGNORE INTO chats
               (id, title, pinned, archived, private, created_at, updated_at)
               VALUES (?, ?, 0, 0, ?, ?, ?)""",
            (chat_id, title[:120], int(private), stamp, stamp)
        )
        conn.commit()


def list_chats(search="", archived=False):
    search = f"%{search.strip()}%"
    with closing(get_connection()) as conn:
        rows = conn.execute(
            """SELECT c.id, c.title, c.pinned, c.archived, c.private,
                      c.created_at, c.updated_at,
                      (SELECT COUNT(*) FROM messages m WHERE m.chat_id=c.id) AS message_count
               FROM chats c
               WHERE c.private=0 AND c.archived=?
                 AND (c.title LIKE ? OR EXISTS (
                    SELECT 1 FROM messages m
                    WHERE m.chat_id=c.id AND m.content LIKE ?
                 ))
               ORDER BY c.pinned DESC, c.updated_at DESC""",
            (int(archived), search, search)
        ).fetchall()
        return [dict(row) for row in rows]


def get_chat(chat_id):
    with closing(get_connection()) as conn:
        chat = conn.execute(
            "SELECT * FROM chats WHERE id=?",
            (chat_id,)
        ).fetchone()
        if not chat:
            return None
        messages = conn.execute(
            """SELECT role, type, content, created_at
               FROM messages WHERE chat_id=?
               ORDER BY id ASC""",
            (chat_id,)
        ).fetchall()
        result = dict(chat)
        result["messages"] = [dict(row) for row in messages]
        return result


def add_message(chat_id, role, content, msg_type="text"):
    stamp = now()
    with closing(get_connection()) as conn:
        exists = conn.execute(
            "SELECT id FROM chats WHERE id=?",
            (chat_id,)
        ).fetchone()
        if not exists:
            create_chat(chat_id)
        conn.execute(
            """INSERT INTO messages
               (chat_id, role, type, content, created_at)
               VALUES (?, ?, ?, ?, ?)""",
            (chat_id, role, msg_type, str(content), stamp)
        )
        first_user = conn.execute(
            """SELECT content FROM messages
               WHERE chat_id=? AND role='user' AND type='text'
               ORDER BY id ASC LIMIT 1""",
            (chat_id,)
        ).fetchone()
        title = (first_user["content"][:60] if first_user else "New Chat")
        conn.execute(
            "UPDATE chats SET title=?, updated_at=? WHERE id=?",
            (title, stamp, chat_id)
        )
        conn.commit()


def update_chat(chat_id, title=None, pinned=None, archived=None):
    fields, values = [], []
    if title is not None:
        fields.append("title=?")
        values.append(title.strip()[:120] or "Untitled Chat")
    if pinned is not None:
        fields.append("pinned=?")
        values.append(int(bool(pinned)))
    if archived is not None:
        fields.append("archived=?")
        values.append(int(bool(archived)))
    if not fields:
        return
    values.append(chat_id)
    with closing(get_connection()) as conn:
        conn.execute(
            f"UPDATE chats SET {', '.join(fields)}, updated_at=? WHERE id=?",
            values[:-1] + [now(), values[-1]]
        )
        conn.commit()


def delete_chat(chat_id):
    with closing(get_connection()) as conn:
        conn.execute("DELETE FROM chats WHERE id=?", (chat_id,))
        conn.commit()


def clear_chats():
    with closing(get_connection()) as conn:
        conn.execute("DELETE FROM chats WHERE private=0")
        conn.commit()


# =====================================================
# USERS (LOGIN SYSTEM)
# =====================================================

import sqlite3
from werkzeug.security import generate_password_hash, check_password_hash


def init_users():
    conn = sqlite3.connect("saarthi_history.db")
    conn.execute("""
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            email TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL
        )
    """)
    conn.commit()
    conn.close()


def create_user(name, email, password):
    conn = sqlite3.connect("saarthi_history.db")
    try:
        conn.execute(
            "INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)",
            (name, email.lower(), generate_password_hash(password)),
        )
        conn.commit()
        return True
    except sqlite3.IntegrityError:
        return False
    finally:
        conn.close()


def check_user(email, password):
    conn = sqlite3.connect("saarthi_history.db")
    conn.row_factory = sqlite3.Row
    row = conn.execute(
        "SELECT * FROM users WHERE email = ?", (email.lower(),)
    ).fetchone()
    conn.close()
    if row and check_password_hash(row["password_hash"], password):
        return dict(row)
    return None

# =====================================================
# USER MEMORY IN DATABASE
# =====================================================

def init_user_memory():
    conn = sqlite3.connect("saarthi_history.db")
    conn.execute("""
        CREATE TABLE IF NOT EXISTS user_memory (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id TEXT NOT NULL,
            fact TEXT NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(user_id, fact)
        )
    """)
    conn.commit()
    conn.close()


def save_user_memory(user_id, facts):
    if not user_id or str(user_id) == "guest":
        return
    conn = sqlite3.connect("saarthi_history.db")
    for fact in facts:
        clean = str(fact).strip()
        if clean:
            conn.execute(
                "INSERT OR IGNORE INTO user_memory "
                "(user_id, fact) VALUES (?, ?)",
                (str(user_id), clean),
            )
    conn.commit()
    conn.close()


def get_user_memory(user_id, limit=30):
    if not user_id or str(user_id) == "guest":
        return []
    conn = sqlite3.connect("saarthi_history.db")
    rows = conn.execute(
        "SELECT fact FROM user_memory WHERE user_id = ? "
        "ORDER BY id DESC LIMIT ?",
        (str(user_id), limit),
    ).fetchall()
    conn.close()
    return [row[0] for row in reversed(rows)]


def clear_user_memory(user_id):
    if not user_id or str(user_id) == "guest":
        return
    conn = sqlite3.connect("saarthi_history.db")
    conn.execute(
        "DELETE FROM user_memory WHERE user_id = ?",
        (str(user_id),),
    )
    conn.commit()
    conn.close()