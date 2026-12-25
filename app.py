from flask import Flask, render_template, request, jsonify, send_file, session, redirect, url_for
from chatboat import ask_saarthi, strip_file_markers

from database import (
    init_db,
    create_chat,
    add_message,
    list_chats,
    get_chat,
    update_chat,
    delete_chat,
    clear_chats,
    init_users,
    create_user,
    check_user,
    init_user_memory,
    save_user_memory,
    get_user_memory,
    clear_user_memory
)

import os
import uuid
import textwrap
import time
import re
from datetime import datetime
from urllib.parse import quote
from urllib.request import Request, urlopen

from dotenv import load_dotenv
from PIL import Image, ImageDraw, ImageFont

load_dotenv()

app = Flask(__name__)
app.secret_key = os.environ.get("SECRET_KEY", "saarthi-secret-change-this")
app.config["MAX_CONTENT_LENGTH"] = 25 * 1024 * 1024
app.config["SESSION_COOKIE_HTTPONLY"] = True
app.config["SESSION_COOKIE_SAMESITE"] = "Lax"

# Initialize Saarthi AI Chat History Database
init_db()
init_users()
init_user_memory()

# =====================================================
# FOLDERS
# =====================================================

_BASE_DIR = os.path.dirname(os.path.abspath(__file__))
UPLOAD_FOLDER = os.path.join(_BASE_DIR, "uploads")

GENERATED_FOLDER = os.path.join(_BASE_DIR, "static", "generated")
PDF_FOLDER = os.path.join(GENERATED_FOLDER, "pdf")
FLOWCHART_FOLDER = os.path.join(GENERATED_FOLDER, "flowcharts")
IMAGE_FOLDER = os.path.join(GENERATED_FOLDER, "images")

os.makedirs(UPLOAD_FOLDER, exist_ok=True)
os.makedirs(PDF_FOLDER, exist_ok=True)
os.makedirs(FLOWCHART_FOLDER, exist_ok=True)
os.makedirs(IMAGE_FOLDER, exist_ok=True)


def message_language(text):
    """Language/script of the user's own message.

    Returns "english", "hinglish" (Roman Hindi),
    "devanagari" or "bhojpuri". Direct answers (date,
    weather) and the model reply language use this, so
    the reply always matches the user's own message.
    """
    from chatboat import detect_reply_language
    return detect_reply_language(text)


# =====================================================
# OFFICIAL LINK CHECKS
# Board names are matched as whole words and CBSE is
# checked before BSEB, so "cbse" can never trigger the
# Bihar Board links through its inner "bse" letters.
# Every link shown to the user is fetched first; dead
# or blank pages are dropped instead of appended.
# =====================================================

_BROWSER_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/126.0 Safari/537.36")
_LINK_CHECK_CACHE = {}


def _link_is_live(url):
    """True only if the page answers and is not blank."""
    cached = _LINK_CHECK_CACHE.get(url)
    if cached and time.time() - cached[0] < 600:
        return cached[1]
    live = False
    try:
        link_request = Request(
            url,
            headers={
                "User-Agent": _BROWSER_UA,
                "Accept": "text/html,application/pdf,*/*",
            },
        )
        with urlopen(link_request, timeout=5) as response:
            status = getattr(response, "status", 200) or 200
            body = response.read(65536)
            content_type = (response.headers.get("Content-Type")
                            or "").lower()
        if status < 400 and body:
            if "html" in content_type or body[:1] == b"<":
                text = body.decode("utf-8", "ignore")
                text = re.sub(
                    r"(?is)<(script|style|noscript).*?</\1>", " ", text)
                text = re.sub(r"(?s)<[^>]+>", " ", text)
                text = re.sub(r"&[a-z#0-9]+;", " ", text)
                live = len(" ".join(text.split())) >= 20
            else:
                live = len(body) >= 200
    except Exception:
        live = False
    _LINK_CHECK_CACHE[url] = (time.time(), live)
    return live


def _verified_links(pairs):
    """Keep only live, non-blank links, without repeats."""
    kept = []
    seen = set()
    for title, link in pairs:
        if link in seen:
            continue
        seen.add(link)
        if _link_is_live(link):
            kept.append((title, link))
    return kept


def _board_official_links(message):
    """Official fallback links for a board query, else []."""
    lower = str(message or "").lower()
    if re.search(r"\bcbse\b", lower) or "central board" in lower:
        if "sample" in lower or "paper" in lower:
            if re.search(r"\b(class\s*)?(12|xii)\b", lower):
                return [
                    ("CBSE Class XII Sample Papers",
                     "https://cbseacademic.nic.in/SQP_CLASSXII_2026-27.html"),
                    ("CBSE", "https://www.cbse.gov.in/"),
                ]
            return [
                ("CBSE Class X Sample Papers",
                 "https://cbseacademic.nic.in/SQP_CLASSX_2026-27.html"),
                ("CBSE", "https://www.cbse.gov.in/"),
            ]
        return [
            ("CBSE Academic", "https://cbseacademic.nic.in/"),
            ("CBSE", "https://www.cbse.gov.in/"),
        ]
    if (re.search(r"\b(bseb|bse)\b", lower)
            or "bihar board" in lower
            or "bihar school examination" in lower):
        return [
            ("Bihar Board", "https://biharboardonline.bihar.gov.in/"),
            ("BSEB", "https://bsebinter.org/"),
        ]
    return []


# =====================================================
# LONG-TERM MEMORY - LEARN FACTS FROM THE MESSAGE ITSELF
# Facts are saved per logged-in user in the user_memory
# table, so they survive new chats, logout/login and
# server restart. Guests keep memory in the browser only.
# =====================================================

_FORGET_RE = re.compile(
    r"^\s*(forget everything|forget all( my)? memor\w*|"
    r"delete (all )?(my )?memory|sab bhool jao|"
    r"sab kuch bhool jao|meri memory (delete|saaf) kar( do)?|"
    r"memory (delete|saaf) kar( do)?|"
    r"सब भूल जाओ|मेरी मेमोरी (डिलीट|साफ़|साफ) कर( दो)?)\s*[.!]*\s*$",
    re.IGNORECASE)

_REMEMBER_RE = re.compile(
    r"(?:yaad rakho|yaad rakhna|yaad rakh lena|bhoolna mat|"
    r"note kar lo|remember(?: that)?|याद रखो|याद रखना|"
    r"भूलना मत)\s*[:,-]?\s*(.+)",
    re.IGNORECASE | re.DOTALL)

_FACT_PATTERNS = [
    r"\bmy name is\b", r"\bmera naam\b", r"\bmeri umar\b",
    r"\bmy age is\b", r"\bi am \d+ years old\b",
    r"\bmy favou?rite\b", r"\bmera favou?rite\b",
    r"\bmeri favou?rite\b", r"\bmera pasandeeda\b",
    r"\bmeri pasandeeda\b", r"\bmujhe .+ pasand hai\b",
    r"\bi (?:like|love)\b", r"\bi study\b",
    r"\bi am in class\b", r"\bmain class\b",
    r"\bmeri class\b", r"\bmain .+ padhta\b",
    r"\bmain .+ padhti\b", r"\bi live in\b",
    r"\bmera gaon\b", r"\bmera ghar\b",
    r"\bmain .+ gaon se\b", r"\bmain .+ se hu\b",
    r"\bmain .+ se hoon\b", r"\bmy (?:school|college|village|hobby)\b",
    r"\bmera (?:school|college)\b", r"\bmeri hobby\b",
    r"\bmujhe .+ me(?:in)? jawab dena\b",
    r"मेरा नाम", r"मेरा गाँव", r"मेरा गांव",
    r"मुझे .+ पसंद है", r"मेरी क्लास", r"मैं .+ पढ़ता",
    r"मैं .+ पढ़ती",
]


def extract_memory_facts(text):
    """Facts worth remembering from one user message."""
    value = " ".join(str(text or "").split()).strip()
    if not value or _FORGET_RE.match(value):
        return []
    match = _REMEMBER_RE.search(value)
    if match:
        fact = match.group(1).strip(" .")
        # "yaad rakho ki mera naam..." -> keep the fact itself
        fact = re.sub(r"^(ki|that)\s+", "", fact, flags=re.I)
        return [fact[:200]] if fact else []
    lower = value.lower()
    if "?" in value:
        return []
    for pattern in _FACT_PATTERNS:
        if re.search(pattern, lower):
            return [value[:200]]
    return []


def is_forget_request(text):
    return bool(_FORGET_RE.match(str(text or "").strip()))


_WEATHER_STOP = {
    "aaj", "kal", "abhi", "yahan", "yaha", "wahan", "waha", "gaon",
    "shehar", "shahar", "mere", "mera", "meri", "batao", "btaao",
    "bata", "please", "kaisa", "kaisi", "kya", "hai", "hoga", "hogi",
    "rahega", "rahegi", "today", "tomorrow", "now", "the", "in", "of",
    "at", "for", "mein", "me", "ka", "ki", "ke", "mausam", "weather",
    "temperature", "tell", "what", "is", "how", "check", "show",
}


def _clean_weather_city(raw):
    words = [w for w in re.findall(r"[a-z]+", str(raw or "").lower())]
    while words and words[0] in _WEATHER_STOP:
        words.pop(0)
    while words and words[-1] in _WEATHER_STOP:
        words.pop()
    words = [w for w in words if w not in _WEATHER_STOP][-3:]
    return " ".join(words).title() if words else ""


def extract_weather_city(message):
    """City named in a weather question, or Madhubani by default.

    Handles 'Muzaffarpur mein aaj kaisa mausam rahega',
    'Patna ka mausam', 'mausam kaisa hai Delhi me' and
    'weather in New Delhi today' in any case.
    """
    text = " " + re.sub(r"[^a-z ]", " ", str(message or "").lower()) + " "
    text = re.sub(r"\s+", " ", text)
    patterns = [
        r"weather\s+(?:in|of|at|for)\s+([a-z ]+?)(?:\s+(?:today|tomorrow|now)\b|\s*$)",
        r"([a-z ]+?)\s+(?:ka|ki)\s+(?:mausam|weather)\b",
        r"([a-z ]+?)\s+(?:mein|me)\s+(?:aaj\s+|kal\s+|abhi\s+)?.{0,20}?(?:mausam|weather)\b",
        r"(?:mausam|weather)\b.{0,30}?\s([a-z ]+?)\s+(?:mein|me)\b",
        r"([a-z ]+?)\s+(?:mausam|weather)\b",
    ]
    for pattern in patterns:
        match = re.search(pattern, text)
        if match:
            city = _clean_weather_city(match.group(1))
            if city:
                return city
    return "Madhubani"



# =====================================================
# FORGOT PASSWORD + OTP LOGIN
# 6-digit OTP by email, valid 10 minutes, max 5 tries.
# Real email needs SMTP_HOST / SMTP_PORT / SMTP_USER /
# SMTP_PASS / SMTP_FROM in .env. Without them the OTP is
# printed in the server terminal only (local testing).
# The OTP is never returned in any page or API response.
# =====================================================

import hashlib
import html as _html
import secrets
import sqlite3
import smtplib
from email.message import EmailMessage
from werkzeug.security import generate_password_hash

OTP_EXPIRY_SECONDS = 600
OTP_MAX_ATTEMPTS = 5
OTP_MAX_SENDS = 3
OTP_SEND_WINDOW = 900


def _otp_db():
    conn = sqlite3.connect(os.path.join(os.path.dirname(os.path.abspath(__file__)), "saarthi_history.db"))
    conn.row_factory = sqlite3.Row
    conn.execute("""
        CREATE TABLE IF NOT EXISTS otp_codes (
            email TEXT NOT NULL,
            purpose TEXT NOT NULL,
            code_hash TEXT NOT NULL,
            expires_at REAL NOT NULL,
            attempts INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (email, purpose)
        )""")
    conn.execute("""
        CREATE TABLE IF NOT EXISTS otp_sends (
            email TEXT NOT NULL,
            purpose TEXT NOT NULL,
            sent_at REAL NOT NULL
        )""")
    conn.commit()
    return conn


def _otp_hash(email, purpose, code):
    raw = email + "|" + purpose + "|" + code + "|" + app.secret_key
    return hashlib.sha256(raw.encode()).hexdigest()


def _user_by_email(email):
    conn = _otp_db()
    try:
        row = conn.execute(
            "SELECT * FROM users WHERE email = ?",
            (email.lower(),)).fetchone()
        return dict(row) if row else None
    except sqlite3.Error:
        return None
    finally:
        conn.close()


def _send_otp_email(email, code, purpose):
    host = os.environ.get("SMTP_HOST", "").strip()
    user = os.environ.get("SMTP_USER", "").strip()
    password = os.environ.get("SMTP_PASS", "")
    sender = os.environ.get("SMTP_FROM", "").strip() or user
    if not host or not sender:
        print("[Saarthi OTP] " + purpose + " code for " + email
              + ": " + code + " (valid 10 minutes)")
        return False
    port = int(os.environ.get("SMTP_PORT", "587") or 587)
    message = EmailMessage()
    message["Subject"] = "Your Saarthi AI OTP"
    message["From"] = sender
    message["To"] = email
    message.set_content(
        "Your Saarthi AI one-time code is " + code + ".\n"
        "It is valid for 10 minutes. Do not share it with anyone.")
    try:
        if port == 465:
            server = smtplib.SMTP_SSL(host, port, timeout=10)
        else:
            server = smtplib.SMTP(host, port, timeout=10)
            server.starttls()
        if user:
            server.login(user, password)
        server.send_message(message)
        server.quit()
        return True
    except Exception as error:
        print("[Saarthi OTP] Email failed for " + email
              + ": " + str(error)[:200])
        return False


def _issue_otp(email, purpose):
    """Create and send an OTP. Returns an error string or ''."""
    email = email.strip().lower()
    if not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", email):
        return "Please enter a valid email address."
    now = time.time()
    conn = _otp_db()
    try:
        recent = conn.execute(
            "SELECT COUNT(*) AS c FROM otp_sends WHERE email = ?"
            " AND purpose = ? AND sent_at > ?",
            (email, purpose, now - OTP_SEND_WINDOW)).fetchone()["c"]
        if recent >= OTP_MAX_SENDS:
            return ("Too many OTP requests. Please wait 15 minutes"
                    " and try again.")
        conn.execute(
            "INSERT INTO otp_sends (email, purpose, sent_at)"
            " VALUES (?, ?, ?)", (email, purpose, now))
        conn.commit()
    finally:
        conn.close()
    # Only registered emails get a code; the page reply stays
    # the same either way, so emails cannot be probed.
    if _user_by_email(email):
        code = "%06d" % secrets.randbelow(1000000)
        conn = _otp_db()
        try:
            conn.execute(
                "INSERT OR REPLACE INTO otp_codes"
                " (email, purpose, code_hash, expires_at, attempts)"
                " VALUES (?, ?, ?, ?, 0)",
                (email, purpose, _otp_hash(email, purpose, code),
                 now + OTP_EXPIRY_SECONDS))
            conn.commit()
        finally:
            conn.close()
        _send_otp_email(email, code, purpose)
    return ""


def _verify_otp(email, purpose, code):
    """True if the code is right; consumes it either way at limit."""
    email = email.strip().lower()
    code = re.sub(r"\D", "", str(code or ""))
    conn = _otp_db()
    try:
        row = conn.execute(
            "SELECT * FROM otp_codes WHERE email = ? AND purpose = ?",
            (email, purpose)).fetchone()
        if not row:
            return False
        if time.time() > row["expires_at"] or \
                row["attempts"] >= OTP_MAX_ATTEMPTS:
            conn.execute(
                "DELETE FROM otp_codes WHERE email = ? AND purpose = ?",
                (email, purpose))
            conn.commit()
            return False
        if secrets.compare_digest(
                row["code_hash"], _otp_hash(email, purpose, code)):
            conn.execute(
                "DELETE FROM otp_codes WHERE email = ? AND purpose = ?",
                (email, purpose))
            conn.commit()
            return True
        conn.execute(
            "UPDATE otp_codes SET attempts = attempts + 1"
            " WHERE email = ? AND purpose = ?", (email, purpose))
        conn.commit()
        return False
    finally:
        conn.close()


def _otp_page(title, body, error="", note=""):
    error_html = ('<p style="color:#c0392b">'
                  + _html.escape(error) + "</p>"
                  if error else "")
    note_html = ('<p style="color:#1e7d32">'
                 + _html.escape(note) + "</p>"
                 if note else "")
    return """<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>""" + title + """ - Saarthi AI</title></head>
<body style="font-family:Arial,sans-serif;background:#f4f6fb;
display:flex;align-items:center;justify-content:center;
min-height:100vh;margin:0">
<div style="background:#fff;padding:28px;border-radius:14px;
box-shadow:0 4px 24px rgba(0,0,0,.12);width:min(92vw,380px)">
<h2 style="margin:0 0 6px">Saarthi AI</h2>
<h3 style="margin:0 0 14px;font-weight:600">""" + title + """</h3>
""" + error_html + note_html + body + """
<p style="margin-top:16px;font-size:14px">
<a href="/login">Back to login</a> &nbsp;|&nbsp;
<a href="/forgot-password">Forgot password?</a> &nbsp;|&nbsp;
<a href="/otp-login">Login with OTP</a></p>
</div></body></html>"""


_OTP_INPUT = ('style="width:100%;padding:11px;margin:6px 0 12px;'
              'border:1px solid #ccc;border-radius:8px;'
              'box-sizing:border-box"')
_OTP_BUTTON = ('style="width:100%;padding:12px;border:0;'
               'border-radius:8px;background:#2563eb;color:#fff;'
               'font-size:16px;cursor:pointer"')
_OTP_SENT_NOTE = ("If this email is registered, an OTP has been"
                  " sent. Please check your email.")


@app.route("/forgot-password", methods=["GET", "POST"])
def forgot_password_page():
    error = ""
    if request.method == "POST":
        email = request.form.get("email", "").strip().lower()
        error = _issue_otp(email, "reset")
        if not error:
            return redirect(url_for("reset_password_page",
                                    email=email, sent=1))
    body = ('<form method="post"><label>Email address</label>'
            '<input name="email" type="email" required '
            + _OTP_INPUT + ' placeholder="you@example.com">'
            '<button ' + _OTP_BUTTON + '>Send OTP</button></form>')
    return _otp_page("Forgot password", body, error=error)


@app.route("/reset-password", methods=["GET", "POST"])
def reset_password_page():
    error = ""
    email = (request.values.get("email", "") or "").strip().lower()
    note = _OTP_SENT_NOTE if request.args.get("sent") else ""
    if request.method == "POST":
        code = request.form.get("otp", "")
        new_password = request.form.get("new_password", "")
        confirm = request.form.get("confirm_password", "")
        if len(new_password) < 6:
            error = "Password must be at least 6 characters."
        elif new_password != confirm:
            error = "Both passwords do not match."
        elif not _verify_otp(email, "reset", code):
            error = "Wrong or expired OTP. Please try again."
        else:
            conn = _otp_db()
            try:
                conn.execute(
                    "UPDATE users SET password_hash = ?"
                    " WHERE email = ?",
                    (generate_password_hash(new_password), email))
                conn.commit()
            finally:
                conn.close()
            return redirect(url_for("login_page"))
    body = ('<form method="post"><label>Email address</label>'
            '<input name="email" type="email" required value="'
            + _html.escape(email, quote=True) + '" '
            + _OTP_INPUT + '>'
            '<label>6-digit OTP</label>'
            '<input name="otp" inputmode="numeric" maxlength="6"'
            ' required ' + _OTP_INPUT + ' placeholder="123456">'
            '<label>New password</label>'
            '<input name="new_password" type="password" required '
            + _OTP_INPUT + '>'
            '<label>Confirm new password</label>'
            '<input name="confirm_password" type="password"'
            ' required ' + _OTP_INPUT + '>'
            '<button ' + _OTP_BUTTON + '>Reset password</button>'
            '</form>')
    return _otp_page("Reset password", body, error=error, note=note)


@app.route("/otp-login", methods=["GET", "POST"])
def otp_login_page():
    error = ""
    if request.method == "POST":
        email = request.form.get("email", "").strip().lower()
        error = _issue_otp(email, "login")
        if not error:
            return redirect(url_for("otp_login_verify_page",
                                    email=email, sent=1))
    body = ('<form method="post"><label>Email address</label>'
            '<input name="email" type="email" required '
            + _OTP_INPUT + ' placeholder="you@example.com">'
            '<button ' + _OTP_BUTTON + '>Send OTP</button></form>')
    return _otp_page("Login with OTP", body, error=error)


@app.route("/otp-login/verify", methods=["GET", "POST"])
def otp_login_verify_page():
    error = ""
    email = (request.values.get("email", "") or "").strip().lower()
    note = _OTP_SENT_NOTE if request.args.get("sent") else ""
    if request.method == "POST":
        if _verify_otp(email, "login", request.form.get("otp", "")):
            user = _user_by_email(email)
            if user:
                session["user_id"] = user["id"]
                session["user_name"] = user["name"]
                session["user_email"] = user["email"]
                return redirect(url_for("home"))
        error = "Wrong or expired OTP. Please try again."
    body = ('<form method="post"><label>Email address</label>'
            '<input name="email" type="email" required value="'
            + _html.escape(email, quote=True) + '" '
            + _OTP_INPUT + '>'
            '<label>6-digit OTP</label>'
            '<input name="otp" inputmode="numeric" maxlength="6"'
            ' required ' + _OTP_INPUT + ' placeholder="123456">'
            '<button ' + _OTP_BUTTON + '>Login</button></form>')
    return _otp_page("Enter OTP", body, error=error, note=note)


@app.after_request
def _add_otp_links(response):
    """Forgot / OTP links on any login or register page.

    Robust to the exact route/template: any HTML page that looks
    like the login card (Continue as Guest, or a password form)
    gets the links, fixed at the bottom centre so they are always
    visible on the dark background. Idempotent via the marker id.
    """
    try:
        if response.status_code != 200 or \
                response.direct_passthrough:
            return response
        content_type = (response.content_type or "").lower()
        if "text/html" not in content_type:
            return response
        html = response.get_data(as_text=True)
        if "saarthi-otp-links" in html:
            return response
        lower = html.lower()
        looks_like_login = (
            "continue as guest" in lower
            or ("type=\"password\"" in lower
                or "type='password'" in lower
                or "type=password" in lower)
            and ("login" in lower or "create account" in lower))
        if not looks_like_login:
            return response
        links = (
            '<div id="saarthi-otp-links" style="position:fixed;'
            'left:50%;transform:translateX(-50%);bottom:22px;'
            'z-index:99999;background:#1e293b;color:#e2e8f0;'
            'border:1px solid #334155;border-radius:999px;'
            'padding:10px 20px;font-family:Arial,sans-serif;'
            'font-size:15px;box-shadow:0 8px 24px rgba(0,0,0,.45);'
            'white-space:nowrap">'
            '<a href="/forgot-password" style="color:#60a5fa;'
            'text-decoration:none;font-weight:600">'
            'Forgot password?</a>'
            '<span style="color:#64748b">&nbsp;&nbsp;|&nbsp;&nbsp;</span>'
            '<a href="/otp-login" style="color:#60a5fa;'
            'text-decoration:none;font-weight:600">'
            'Login with OTP</a></div>')
        if "</body>" in lower:
            index = lower.rindex("</body>")
            html = html[:index] + links + html[index:]
        elif "</html>" in lower:
            index = lower.rindex("</html>")
            html = html[:index] + links + html[index:]
        else:
            html = html + links
        response.set_data(html)
    except Exception:
        pass
    return response


@app.after_request
def _add_pwa_head(response):
    """Manifest + icon links in every HTML page head.

    Without these Chrome shows a grey letter shortcut instead of
    the Saarthi icon when the site is installed on a phone.
    Idempotent: skipped when the page already links a manifest.
    """
    try:
        if response.status_code != 200 or response.direct_passthrough:
            return response
        if "text/html" not in (response.content_type or "").lower():
            return response
        html = response.get_data(as_text=True)
        lower = html.lower()
        if 'rel="manifest"' in lower or "rel='manifest'" in lower:
            return response
        head = (
            '<link rel="manifest" href="/manifest.json">'
            '<link rel="icon" type="image/png" sizes="192x192"'
            ' href="/static/icon-192.png">'
            '<link rel="apple-touch-icon"'
            ' href="/static/icon-192.png">'
            '<meta name="theme-color" content="#0f172a">'
            '<meta name="mobile-web-app-capable" content="yes">')
        if "</head>" in lower:
            index = lower.index("</head>")
            html = html[:index] + head + html[index:]
        else:
            html = head + html
        response.set_data(html)
    except Exception:
        pass
    return response


# =====================================================
# LOGIN / REGISTER / LOGOUT
# =====================================================

@app.before_request
def require_login():
    allowed = {"login_page", "register_page", "guest_page", "static",
               "forgot_password_page", "reset_password_page",
               "otp_login_page", "otp_login_verify_page",
               "service_worker", "push_public_key",
               "pwa_manifest"}
    if request.endpoint not in allowed and "user_id" not in session:
        if request.path.startswith(("/chat", "/history", "/push-", "/schedule-")):
            return jsonify({"reply": "Please login first."}), 401
        return redirect(url_for("login_page"))


@app.route("/login", methods=["GET", "POST"])
def login_page():
    error = ""
    if request.method == "POST":
        user = check_user(
            request.form.get("email", ""),
            request.form.get("password", ""),
        )
        if user:
            session["user_id"] = user["id"]
            session["user_name"] = user["name"]
            session["user_email"] = user["email"]
            return redirect(url_for("home"))
        error = "Wrong email or password."
    return render_template("login.html", error=error, mode="login")


GUEST_LIMIT = 10


@app.route("/guest")
def guest_page():
    session.clear()
    session["user_id"] = "guest"
    session["user_name"] = "Guest"
    session["user_email"] = ""
    session["guest_count"] = 0
    return redirect(url_for("home"))


@app.route("/register", methods=["GET", "POST"])
def register_page():
    error = ""
    if request.method == "POST":
        name = request.form.get("name", "").strip()
        email = request.form.get("email", "").strip()
        password = request.form.get("password", "")
        if len(password) < 6:
            error = "Password must be at least 6 characters."
        elif create_user(name, email, password):
            user = check_user(email, password)
            session["user_id"] = user["id"]
            session["user_name"] = user["name"]
            session["user_email"] = user["email"]
            return redirect(url_for("home"))
        else:
            error = "This email is already registered. Please login."
    return render_template("login.html", error=error, mode="register")


@app.route("/logout")
def logout_page():
    session.clear()
    return redirect(url_for("login_page"))


@app.route("/me")
def me():
    return jsonify({
        "name": session.get("user_name", ""),
        "email": session.get("user_email", ""),
    })


# =====================================================
# HOME
# =====================================================

@app.route("/")
def home():
    return render_template("index.html")


# =====================================================
# CHAT + IMAGE ANALYSIS
# =====================================================

@app.route("/chat", methods=["POST"])
def chat():
    image_path = None

    try:
        raw_message = request.form.get("message", "").strip()
        # The browser appends language/voice instructions to
        # the message. Keep them for the model prompt only:
        # they must not be saved as the user's message and
        # must not confuse date/weather/search detection
        # (the rule text itself contains words like
        # "English" and "Hindi").
        user_message = raw_message
        instruction_suffix = ""
        for marker in ("\n\nLanguage rule", "\n\nVoice conversation mode:"):
            index = raw_message.find(marker)
            if index != -1:
                user_message = raw_message[:index].strip()
                instruction_suffix = raw_message[index:].strip()
                break
        voice_mode = (
            request.form.get("voice", "") == "1"
            or "Voice conversation mode:" in instruction_suffix)
        if session.get("user_id") == "guest":
            used = session.get("guest_count", 0)
            if used >= GUEST_LIMIT:
                return jsonify({
                    "reply": "Guest limit finished (10 messages). "
                             "Please create a free account to continue."
                }), 403
            session["guest_count"] = used + 1

        image = request.files.get("image")

        # Chat History
        chat_id = request.form.get("chat_id", "").strip()

        if not chat_id:
            chat_id = str(uuid.uuid4())

        create_chat(chat_id, session.get("user_id", ""))

        # ---------------------------------------------
        # IMAGE UPLOAD
        # ---------------------------------------------
        if image and image.filename:
            extension = os.path.splitext(image.filename)[1].lower()

            allowed_extensions = [
                ".jpg",
                ".jpeg",
                ".png",
                ".webp",
                ".pdf",
                ".mp4",
                ".mov",
                ".webm",
                ".avi",
                ".mpeg"
            ]

            if extension not in allowed_extensions:
                return jsonify({
                    "reply": "Please upload an image, PDF or video (up to 19 MB)."
                }), 400

            filename = str(uuid.uuid4()) + extension
            image_path = os.path.join(UPLOAD_FOLDER, filename)
            image.save(image_path)

        # ---------------------------------------------
        # EMPTY REQUEST
        # ---------------------------------------------
        if not user_message and not image_path:
            return jsonify({
                "reply": "Please enter a message or select an image."
            }), 400

        # Load previous messages for Gemini context
        saved_chat = get_chat(chat_id, session.get("user_id", ""))
        history = []

        if saved_chat:
            for msg in saved_chat.get("messages", [])[-10:]:
                role = "model" if msg.get("role") == "assistant" else "user"
                text = strip_file_markers(msg.get("content", ""))
                if text:
                    history.append({"role": role, "text": text})

        # Save User Message
        if user_message:
            add_message(chat_id, "user", user_message)
        elif image_path:
            add_message(chat_id, "user", "Image uploaded for analysis")

        # ---------------------------------------------
        # GEMINI
        # ---------------------------------------------
        start_time = time.time()
        memory = request.form.get("memory", "").strip()
        current_user_id = session.get("user_id")

        forget_request = is_forget_request(user_message)
        if forget_request:
            clear_user_memory(current_user_id)
            memory = ""

        browser_facts = [
            line.strip("- ").strip()
            for line in memory.splitlines()
            if line.strip()
        ]
        # Learn from the message itself on the server too, so
        # a fact is saved even if the browser memory was
        # cleared or the user logs in on another device.
        learned_facts = extract_memory_facts(user_message)
        save_user_memory(
            current_user_id, browser_facts + learned_facts)

        database_facts = get_user_memory(current_user_id)
        all_facts = list(dict.fromkeys(
            database_facts + browser_facts + learned_facts))

        if forget_request:
            lang = message_language(user_message)
            direct_reply = (
                "Theek hai, maine aapki saari purani baatein "
                "bhool di hain."
                if lang in ("hinglish", "bhojpuri") else
                "ठीक है, मैंने आपकी सारी पुरानी बातें भुला दी हैं।"
                if lang == "devanagari" else
                "Okay, I have forgotten everything I remembered "
                "about you.")
            add_message(chat_id, "assistant", direct_reply)
            return jsonify({"reply": direct_reply,
                            "chat_id": chat_id})

        if learned_facts and _REMEMBER_RE.search(user_message):
            lang = message_language(user_message)
            fact = learned_facts[0]
            direct_reply = (
                "Theek hai, yaad rakh liya: " + fact
                if lang in ("hinglish", "bhojpuri") else
                "ठीक है, याद रख लिया: " + fact
                if lang == "devanagari" else
                "Okay, I will remember: " + fact)
            add_message(chat_id, "assistant", direct_reply)
            return jsonify({"reply": direct_reply,
                            "chat_id": chat_id})

        prompt_message = user_message
        if voice_mode:
            # Voice replies must be fast: no memory block, no
            # date block, no instruction suffix in the prompt.
            all_facts = []
            instruction_suffix = ""
        if all_facts:
            prompt_message = (
                "Long-term memory - things the user told you "
                "in earlier chats. Use them naturally. If the "
                "user asks what you remember, or asks about "
                "their name, favourite subject, class, village "
                "or preferences, answer from this memory. "
                "Never say you have no memory of earlier chats:\n"
                + "\n".join("- " + fact for fact in all_facts[-30:])
                + "\n\nUser message: "
                + user_message
            )
        if instruction_suffix:
            prompt_message = prompt_message + "\n\n" + instruction_suffix
        now = datetime.now()
        if not voice_mode:
            prompt_message = (
                "Today is " + now.strftime("%A, %d %B %Y")
                + " and the current time is "
                + now.strftime("%I:%M %p")
                + " in India. Use this for date, day, month, "
                "time and tomorrow or yesterday questions.\n\n"
                + prompt_message
            )
        lower_message = user_message.lower()
        if any(word in lower_message for word in ["date", "din hai", "day hai", "mahina", "month", "time kya", "samay", "what time", "current time", "what day"]):
            now = datetime.now()
            if message_language(user_message) == "english":
                direct_reply = (
                    "Today is " + now.strftime("%A, %d %B %Y")
                    + ". The current time is " + now.strftime("%I:%M %p") + "."
                )
            else:
                direct_reply = (
                    "Aaj " + now.strftime("%A, %d %B %Y")
                    + " hai. Abhi time " + now.strftime("%I:%M %p") + " hai."
                )
            add_message(chat_id, "assistant", direct_reply)
            return jsonify({"reply": direct_reply, "chat_id": chat_id})

        if "mausam" in lower_message or "weather" in lower_message:
            try:
                import requests
                city = extract_weather_city(user_message)
                geo = requests.get(
                    "https://geocoding-api.open-meteo.com/v1/search",
                    params={"name": city, "count": 1},
                    timeout=8,
                ).json()
                place = geo["results"][0]
                city = place["name"]
                data = requests.get(
                    "https://api.open-meteo.com/v1/forecast"
                    "?latitude=" + str(place["latitude"])
                    + "&longitude=" + str(place["longitude"])
                    + "&current=temperature_2m,relative_humidity_2m,wind_speed_10m",
                    timeout=8,
                ).json()["current"]
                if message_language(user_message) == "english":
                    direct_reply = (
                        city + " weather right now: temperature "
                        + str(data["temperature_2m"]) + " degree Celsius, "
                        "humidity " + str(data["relative_humidity_2m"])
                        + " percent, wind speed "
                        + str(data["wind_speed_10m"]) + " km per hour."
                    )
                else:
                    direct_reply = (
                        city + " ka mausam abhi: temperature "
                        + str(data["temperature_2m"]) + " degree Celsius, "
                        "nami " + str(data["relative_humidity_2m"])
                        + " percent, hawa ki speed "
                        + str(data["wind_speed_10m"]) + " km per hour hai."
                    )
            except Exception:
                direct_reply = (
                    "Weather information is not available right now. "
                    "Please check the internet."
                    if message_language(user_message) == "english"
                    else "Mausam ki jaankari abhi nahi mil rahi. "
                         "Internet check karo.")
            add_message(chat_id, "assistant", direct_reply)
            return jsonify({"reply": direct_reply, "chat_id": chat_id})

        search_words = ["latest", "news", "khabar", "result", "paper", "sample paper", "admit card", "vacancy", "form kab"]
        checked_results = []
        if not voice_mode and any(
                word in lower_message for word in search_words):
            try:
                board_links = _board_official_links(user_message)
                # A board sample-paper query gets that board's own
                # official page first, never a search result from
                # another board.
                if board_links and ("sample" in lower_message
                                    or "paper" in lower_message):
                    checked_results = _verified_links(board_links)
                if not checked_results:
                    from html.parser import HTMLParser
                    from urllib.parse import parse_qs, urlparse, unquote
                    class SearchParser(HTMLParser):
                        def __init__(self):
                            super().__init__()
                            self.capture = False
                            self.results = []
                            self.current = ""
                        def handle_starttag(self, tag, attrs):
                            if tag == "a" and dict(attrs).get("href", "").startswith("http") and "bing.com" not in dict(attrs).get("href", ""):
                                self.capture = True
                                self.current = ""
                                self.link = dict(attrs).get("href", "")
                        def handle_data(self, data):
                            if self.capture:
                                self.current += data
                        def handle_endtag(self, tag):
                            if tag == "a" and self.capture:
                                self.capture = False
                                self.results.append((self.current.strip(), self.link))
                    search_url = (
                        "https://www.bing.com/search?q="
                        + quote(user_message)
                    )
                    search_request = Request(
                        search_url,
                        headers={"User-Agent": _BROWSER_UA},
                    )
                    with urlopen(search_request, timeout=10) as response:
                        page = response.read().decode("utf-8", "ignore")
                    parser = SearchParser()
                    parser.feed(page)
                    for title, link in parser.results[:6]:
                        try:
                            if link.startswith("//"):
                                link = "https:" + link
                            parsed_link = urlparse(link)
                            redirect_target = parse_qs(parsed_link.query).get("uddg")
                            if redirect_target:
                                link = unquote(redirect_target[0])
                            if not link.startswith(("http://", "https://")):
                                continue
                            if _link_is_live(link):
                                checked_results.append((title, link))
                            if len(checked_results) >= 3:
                                break
                        except Exception:
                            pass
                if not checked_results and board_links:
                    checked_results = _verified_links(board_links)
                if checked_results:
                    prompt_message = (
                        "Verified official links are below. Answer using "
                        "these links. Give the official link on its own "
                        "line. Copy each link exactly as given. Do not "
                        "change or invent any link.\n"
                        + "\n".join(
                            title + " - " + link
                            for title, link in checked_results
                        )
                        + "\n\n" + prompt_message
                    )
                else:
                    prompt_message = (
                        "No verified live link was found for this question. "
                        "Do not invent or guess any URL. Answer with what you "
                        "know and clearly say the exact official link could "
                        "not be verified right now.\n\n" + prompt_message
                    )
            except Exception as search_error:
                print("Live search error:", repr(search_error))
                # Search failed: still try the board's own links.
                try:
                    checked_results = _verified_links(
                        _board_official_links(user_message))
                except Exception:
                    checked_results = []

        # Final check right before appending (cached, so fast):
        # a link that died or went blank is dropped here.
        verified_links = _verified_links(checked_results)
        reply = strip_file_markers(
            ask_saarthi(prompt_message,
                       history[-2:] if voice_mode else history,
                       image_path=image_path,
                       language=message_language(user_message),
                       voice=voice_mode))
        if verified_links:
            reply = re.sub(r"https?://\S+", "", str(reply)).strip()
            reply += "\n\nOfficial links:\n" + "\n".join(
                link for title, link in verified_links
            )
        print("Chat response time:", round(time.time() - start_time, 2), "seconds")

        reply = strip_file_markers(reply)

        # Save AI Reply (marker-free, so history stays clean)
        add_message(chat_id, "assistant", str(reply))

        return jsonify({
            "reply": reply,
            "chat_id": chat_id
        })

    except Exception as e:
        print("Chat Error:", repr(e))

        return jsonify({
            "reply": "Sorry, something went wrong. Please try again."
        }), 500

    finally:
        if image_path and os.path.exists(image_path):
            try:
                os.remove(image_path)
            except Exception as e:
                print("Image cleanup error:", repr(e))


# =====================================================
# CHAT HISTORY API
# =====================================================

@app.route("/history", methods=["GET"])
def chat_history():
    search = request.args.get("search", "")
    chats = list_chats(search=search, user_id=session.get("user_id", ""))

    return jsonify({
        "chats": chats
    })


@app.route("/history/<chat_id>", methods=["GET"])
def load_chat_history(chat_id):
    chat = get_chat(chat_id, session.get("user_id", ""))

    if not chat:
        return jsonify({
            "error": "Chat not found"
        }), 404

    for msg in chat.get("messages", []):
        if isinstance(msg, dict) and msg.get("content"):
            msg["content"] = strip_file_markers(msg["content"])

    return jsonify({
        "chat": chat
    })


@app.route("/history/<chat_id>", methods=["DELETE"])
def remove_chat_history(chat_id):
    delete_chat(chat_id, session.get("user_id", ""))

    return jsonify({
        "success": True,
        "message": "Chat deleted successfully"
    })


# =====================================================
# PDF GENERATION
# =====================================================

@app.route("/generate-pdf", methods=["POST"])
def generate_pdf():
    try:
        from reportlab.lib.pagesizes import A4
        from reportlab.platypus import (
            SimpleDocTemplate,
            Paragraph,
            Spacer
        )
        from reportlab.lib.styles import getSampleStyleSheet
        from reportlab.lib.enums import TA_CENTER
        import re

        data = request.get_json(silent=True) or {}

        # IMPORTANT:
        # PDF is generated from the topic entered in the
        # message box, not from old currentChat history.
        topic = data.get("topic", "").strip()

        # Optional fallback for old frontend versions.
        messages = data.get("messages", [])

        if topic:
            prompt = f"""
Create a professional educational PDF document about:

{topic}

Write clear, useful and student-friendly content.

Include these sections:

1. Introduction
2. Definition
3. How it works
4. Main concepts
5. Examples
6. Advantages
7. Applications
8. Conclusion

Use short paragraphs and clear headings.
Do not mention that you are an AI.
"""

            content = strip_file_markers(ask_saarthi(prompt))
            pdf_title = topic.title()

        elif messages:
            # Backward compatibility only.
            content_parts = []

            for message in messages:
                role = message.get("role", "")
                text = strip_file_markers(message.get("content", ""))

                if not text:
                    continue

                label = "You" if role == "user" else "Saarthi AI"
                content_parts.append(f"{label}: {text}")

            content = "\n\n".join(content_parts)
            pdf_title = "Saarthi AI Chat"

        else:
            return jsonify({
                "error": "Please enter a topic first."
            }), 400

        # ---------------------------------------------
        # PDF FILE
        # ---------------------------------------------
        filename = (
            "Saarthi_AI_"
            + datetime.now().strftime("%Y%m%d_%H%M%S")
            + ".pdf"
        )

        filepath = os.path.join(PDF_FOLDER, filename)

        document = SimpleDocTemplate(
            filepath,
            pagesize=A4,
            rightMargin=45,
            leftMargin=45,
            topMargin=45,
            bottomMargin=45
        )

        styles = getSampleStyleSheet()
        styles["Title"].alignment = TA_CENTER

        story = []
        story.append(Paragraph("SAARTHI AI", styles["Title"]))
        story.append(Paragraph(pdf_title, styles["Heading1"]))
        story.append(Spacer(1, 20))

        # ---------------------------------------------
        # CONTENT
        # ---------------------------------------------
        content = str(content)

        for line in content.splitlines():
            line = line.strip()

            if not line:
                story.append(Spacer(1, 8))
                continue

            clean_line = re.sub(r"^#{1,6}\s*", "", line)
            clean_line = re.sub(r"\*\*(.*?)\*\*", r"\1", clean_line)
            clean_line = (
                clean_line
                .replace("&", "&amp;")
                .replace("<", "&lt;")
                .replace(">", "&gt;")
            )

            if line.startswith("#") or re.match(r"^\d+\.\s+[A-Z]", line):
                story.append(
                    Paragraph(f"<b>{clean_line}</b>", styles["Heading3"])
                )
            elif line.startswith("-"):
                clean_line = line[1:].strip()
                story.append(
                    Paragraph(f"• {clean_line}", styles["BodyText"])
                )
            else:
                story.append(
                    Paragraph(clean_line, styles["BodyText"])
                )

            story.append(Spacer(1, 7))

        document.build(story)

        # PDF is created on the server, but it is NOT downloaded automatically.
        # Frontend receives the URL and shows a Download PDF button.
        pdf_url = "/download-pdf/" + filename

        return jsonify({
            "reply": f"PDF successfully created for: {topic or pdf_title}",
            "pdf": pdf_url,
            "filename": filename
        })

    except Exception as e:
        print("PDF Error:", repr(e))

        return jsonify({
            "error": "Could not generate PDF."
        }), 500


# =====================================================
# DOWNLOAD PDF
# =====================================================

@app.route("/download-pdf/<filename>")
def download_pdf(filename):
    try:
        # Prevent path traversal. Only files inside PDF_FOLDER are served.
        safe_name = os.path.basename(filename)

        if safe_name != filename or not safe_name.lower().endswith(".pdf"):
            return jsonify({"error": "Invalid PDF file."}), 400

        filepath = os.path.join(PDF_FOLDER, safe_name)

        if not os.path.isfile(filepath):
            return jsonify({"error": "PDF file not found."}), 404

        return send_file(
            filepath,
            as_attachment=True,
            download_name=safe_name,
            mimetype="application/pdf"
        )

    except Exception as e:
        print("PDF Download Error:", repr(e))
        return jsonify({"error": "Could not download PDF."}), 500


# =====================================================
# GET FONT
# =====================================================

def get_font(size, bold=False):
    font_paths = []

    if os.name == "nt":
        if bold:
            font_paths.append(r"C:\Windows\Fonts\arialbd.ttf")
        font_paths.append(r"C:\Windows\Fonts\arial.ttf")

    font_paths.append(
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
    )
    font_paths.append(
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
    )

    for path in font_paths:
        if os.path.exists(path):
            try:
                return ImageFont.truetype(path, size)
            except Exception:
                pass

    return ImageFont.load_default()


# =====================================================
# FLOWCHART TEXT
# =====================================================

def get_flowchart_steps(topic):
    prompt = f"""
Create a simple educational flowchart for:

{topic}

Return exactly 6 short steps.

Use this format:

1. Short step
2. Short step
3. Short step
4. Short step
5. Short step
6. Short step

Keep every step short.
Do not add explanations.
"""

    result = strip_file_markers(ask_saarthi(prompt))
    steps = []

    for line in result.splitlines():
        line = line.strip()

        if not line:
            continue

        if "." in line:
            number, step_text = line.split(".", 1)

            if number.strip().isdigit():
                step_text = step_text.strip()

                if step_text:
                    steps.append(step_text)

    if not steps:
        steps = [
            "Understand the topic",
            "Learn the fundamentals",
            "Practice the concepts",
            "Apply the knowledge",
            "Test the result",
            "Complete the task"
        ]

    return steps[:6]


# =====================================================
# FLOWCHART GENERATION
# =====================================================

@app.route("/generate-flowchart", methods=["POST"])
def generate_flowchart():
    try:
        data = request.get_json(silent=True) or {}
        topic = data.get("topic", "").strip()

        if not topic:
            return jsonify({
                "reply": "Please enter a topic for the flowchart."
            }), 400

        steps = get_flowchart_steps(topic)

        # ---------------------------------------------
        # IMAGE SIZE
        # ---------------------------------------------
        width = 1000
        box_width = 760
        box_height = 100
        gap = 75
        top_margin = 120
        bottom_margin = 80

        height = (
            top_margin
            + len(steps) * (box_height + gap)
            + bottom_margin
        )

        # ---------------------------------------------
        # CREATE PNG
        # ---------------------------------------------
        image = Image.new("RGB", (width, height), "white")
        draw = ImageDraw.Draw(image)

        title_font = get_font(34, bold=True)
        step_font = get_font(22, bold=True)

        # ---------------------------------------------
        # TITLE
        # ---------------------------------------------
        title = f"Flowchart: {topic}"
        title_bbox = draw.textbbox((0, 0), title, font=title_font)
        title_width = title_bbox[2] - title_bbox[0]

        draw.text(
            ((width - title_width) / 2, 35),
            title,
            fill="black",
            font=title_font
        )

        # ---------------------------------------------
        # BOXES
        # ---------------------------------------------
        for index, step in enumerate(steps):
            x = (width - box_width) // 2
            y = top_margin + index * (box_height + gap)

            # ARROW
            if index > 0:
                arrow_start = y - gap + 5
                arrow_end = y - 5
                center_x = width // 2

                draw.line(
                    (center_x, arrow_start, center_x, arrow_end),
                    fill="black",
                    width=4
                )

                draw.polygon(
                    [
                        (center_x - 10, arrow_end - 14),
                        (center_x + 10, arrow_end - 14),
                        (center_x, arrow_end)
                    ],
                    fill="black"
                )

            # BOX
            draw.rounded_rectangle(
                (x, y, x + box_width, y + box_height),
                radius=18,
                outline="black",
                width=3,
                fill="#f8fafc"
            )

            # TEXT WRAP
            wrapped = textwrap.wrap(step, width=48)
            lines = wrapped[:2]
            line_heights = []

            for line in lines:
                bbox = draw.textbbox((0, 0), line, font=step_font)
                line_heights.append(bbox[3] - bbox[1])

            total_height = (
                sum(line_heights)
                + max(0, len(lines) - 1) * 8
            )
            current_y = y + (box_height - total_height) / 2

            for line in lines:
                bbox = draw.textbbox((0, 0), line, font=step_font)
                text_width = bbox[2] - bbox[0]

                draw.text(
                    ((width - text_width) / 2, current_y),
                    line,
                    fill="black",
                    font=step_font
                )

                current_y += bbox[3] - bbox[1] + 8

        # ---------------------------------------------
        # SAVE PNG
        # ---------------------------------------------
        filename = (
            "flowchart_"
            + datetime.now().strftime("%Y%m%d_%H%M%S")
            + "_"
            + str(uuid.uuid4())[:6]
            + ".png"
        )

        filepath = os.path.join(FLOWCHART_FOLDER, filename)
        image.save(filepath, "PNG")

        image_url = "/static/generated/flowcharts/" + filename

        return jsonify({
            "reply": f"Flowchart created for: {topic}",
            "image": image_url
        })

    except Exception as e:
        print("Flowchart Error:", repr(e))

        return jsonify({
            "reply": "Could not generate the flowchart. Please try again."
        }), 500


# =====================================================
# AI IMAGE GENERATION
# =====================================================

@app.route("/generate-image", methods=["POST"])
def generate_image():
    """
    Free text-to-image generation using Pollinations.
    This keeps normal Saarthi chat on Gemini and uses a separate
    image backend so Gemini paid image billing is not required.
    """
    try:
        data = request.get_json(silent=True) or {}
        prompt = data.get("prompt", "").strip()

        if not prompt:
            return jsonify({
                "reply": "Please enter an image description."
            }), 400

        # Encode the complete prompt safely for the URL.
        encoded_prompt = quote(prompt, safe="")

        # Pollinations' public image endpoint.
        image_url = (
            "https://image.pollinations.ai/prompt/"
            + encoded_prompt
            + "?model=flux"
            + "&width=1024"
            + "&height=1024"
            + "&nologo=true"
        )

        request_obj = Request(
            image_url,
            headers={"User-Agent": "Saarthi-AI/1.0"}
        )

        with urlopen(request_obj, timeout=120) as response:
            image_bytes = response.read()

        if not image_bytes:
            return jsonify({
                "reply": "Image service returned an empty image."
            }), 502

        filename = (
            "generated_"
            + datetime.now().strftime("%Y%m%d_%H%M%S")
            + "_"
            + str(uuid.uuid4())[:8]
            + ".png"
        )

        filepath = os.path.join(IMAGE_FOLDER, filename)

        with open(filepath, "wb") as image_file:
            image_file.write(image_bytes)

        generated_file = "/static/generated/images/" + filename

        return jsonify({
            "reply": "Your image has been generated successfully.",
            "image": generated_file
        })

    except Exception as e:
        print("IMAGE GENERATION ERROR:", repr(e))

        return jsonify({
            "reply": (
                "Image generation failed. "
                "The free image service may be busy or rate-limited. "
                "Please try again."
            )
        }), 500


# =====================================================
# TRANSLATE FOR LISTEN FEATURE
# =====================================================

@app.route("/translate", methods=["POST"])
def translate_text():
    try:
        data = request.get_json(silent=True) or {}
        text = data.get("text", "").strip()
        lang = data.get("lang", "hindi")

        if not text:
            return jsonify({"text": ""}), 400

        if lang == "english":
            prompt = (
                "Translate the following text into simple English. "
                "Reply with only the translation, nothing else.\n\n"
                + text[:4000]
            )
        else:
            prompt = (
                "Translate the following text into simple Hindi "
                "written in Devanagari script. "
                "Reply with only the translation, nothing else.\n\n"
                + text[:4000]
            )

        result = strip_file_markers(ask_saarthi(prompt))
        return jsonify({"text": str(result)})

    except Exception as e:
        print("Translate Error:", repr(e))
        return jsonify({"text": ""}), 500



# =====================================================
# RUN PYTHON CODE FROM CHAT
# The model sometimes puts an explanation line inside
# the code block, or repeats the code twice. Clean that
# up here so Run executes only the real code.
# =====================================================

_CODE_KEYWORDS = (
    "import", "from", "def", "class", "return", "if", "elif",
    "else", "for", "while", "try", "except", "finally", "with",
    "pass", "break", "continue", "raise", "yield", "assert",
    "del", "global", "nonlocal", "async", "await", "lambda",
)


def _looks_like_python(line):
    """True when a line is runnable Python, False for prose."""
    text = line.strip()
    if not text:
        return True
    if text.startswith("#") or text.startswith("@"):
        return True
    if re.match(r"^(```|~~~)", text):
        return False
    if text.lower() in ("python", "py", "python3"):
        return False
    first = re.split(r"[\s(:]", text, 1)[0]
    if first in _CODE_KEYWORDS:
        return True
    # Assignment / augmented assignment: x = 5, total += i,
    # name: str = "x", a, b = 1, 2, data[0] = 9
    if re.match(r"^[A-Za-z_][\w\s,\.\[\]]*(:[^=]+)?"
                r"(\+|-|\*|/|%|\*\*|//)?=(?!=)", text):
        return True
    # Call or method call: print(i), a.append(1), obj.run()
    if re.match(r"^[A-Za-z_][\w\.]*\s*\(.*\)\s*:?$", text):
        return True
    # String literal line (docstring or bare string)
    if re.match(r"^([rbfuRBFU]{0,2})('''|\"\"\"|'|\")", text):
        return True
    # Continuation / closing brackets / operators
    if re.match(r"^[\]\)\},]", text):
        return True
    if re.search(r"[=<>!]=|\+=|-=|\*\*|//|->", text) and \
            re.match(r"^[A-Za-z_0-9\(\[\{]", text):
        return True
    # A line of plain words (any language) is explanation,
    # not code: "This code prints...", Hindi prose lines, etc.
    if re.match(r"^[^\W\d_][\w\s\.\,\:\-\(\)]*$", text, re.UNICODE) \
            and not re.search(r"[=\+\-\*/%<>_]", text):
        return False
    if re.search(r"[\u0900-\u097F]", text):
        return False
    return bool(re.search(r"[\(\)\[\]\{\}=:]", text))


def _dedupe_code_lines(lines):
    """If the whole block is the same code repeated, keep one copy."""
    core = [ln.rstrip() for ln in lines]
    while core and not core[0].strip():
        core.pop(0)
    while core and not core[-1].strip():
        core.pop()
    # Compare ignoring blank lines and leading indentation,
    # which the chat rendering sometimes mangles.
    norm = [ln.strip() for ln in core if ln.strip()]
    real = [ln for ln in core if ln.strip()]
    n = len(norm)
    for size in range(1, n // 2 + 1):
        if n % size == 0 and norm[:size] * (n // size) == norm:
            return real[:size]
    return core


def _reindent_code(lines):
    """Rebuild indentation from block structure (lines ending
    with ':' open a block). Used only when the original
    indentation does not compile."""
    out = []
    level = 0
    depth = 0
    for raw in lines:
        text = raw.strip()
        if not text:
            continue
        if depth > 0:
            out.append("    " * (level + 1) + text)
        elif re.match(r"^(elif|else|except|finally)\b", text):
            out.append("    " * max(level - 1, 0) + text)
        else:
            out.append("    " * level + text)
        depth += text.count("(") + text.count("[") + text.count("{")
        depth -= text.count(")") + text.count("]") + text.count("}")
        depth = max(depth, 0)
        if depth == 0 and text.endswith(":") and \
                not text.startswith("#"):
            if re.match(r"^(elif|else|except|finally)\b", text):
                pass  # level stays: block continues
            else:
                level += 1
    return out


def clean_runnable_code(code):
    """Strip prose/fence lines, dedupe repeats, fix indent."""
    lines = str(code or "").replace("\r\n", "\n").split("\n")
    kept = []
    depth = 0
    in_triple = None
    for line in lines:
        text = line.strip()
        if in_triple:
            kept.append(line.rstrip())
            if in_triple in text:
                in_triple = None
            continue
        triple = re.match(r"^([rbfuRBFU]{0,2})('''|\"\"\")", text)
        if depth > 0 or _looks_like_python(line):
            kept.append(line.rstrip())
            if triple and text.count(triple.group(2)) == 1:
                in_triple = triple.group(2)
            depth += text.count("(") + text.count("[") \
                + text.count("{")
            depth -= text.count(")") + text.count("]") \
                + text.count("}")
            depth = max(depth, 0)
        # else: explanation/prose line inside the block, drop it
    kept = _dedupe_code_lines(kept)
    # Drop leading blank lines, then dedent a common prefix.
    while kept and not kept[0].strip():
        kept.pop(0)
    indents = [len(ln) - len(ln.lstrip())
               for ln in kept if ln.strip()]
    if indents and min(indents) > 0:
        cut = min(indents)
        kept = [ln[cut:] if len(ln) >= cut else ln.lstrip()
                for ln in kept]
    cleaned = "\n".join(kept).strip("\n")
    if not cleaned.strip():
        return cleaned
    try:
        compile(cleaned, "<string>", "exec")
        return cleaned
    except (SyntaxError, IndentationError):
        pass
    # Indentation mangled by chat rendering: rebuild it.
    rebuilt = "\n".join(_reindent_code(kept))
    try:
        compile(rebuilt, "<string>", "exec")
        return rebuilt
    except (SyntaxError, IndentationError):
        pass
    # Last resort: drop leading lines the compiler chokes on
    # (leftover prose) one at a time, up to a few lines.
    trial = list(kept)
    for _ in range(5):
        if not trial:
            break
        try:
            compile("\n".join(trial), "<string>", "exec")
            return "\n".join(trial)
        except (SyntaxError, IndentationError) as err:
            lineno = getattr(err, "lineno", None) or 1
            if lineno > 3 or lineno > len(trial):
                break
            del trial[lineno - 1]
    return cleaned


@app.route("/run-code", methods=["POST"])
def run_code():
    data = request.get_json(silent=True) or {}
    code = clean_runnable_code(str(data.get("code", ""))[:10000])
    blocked = ["import os", "import sys", "import subprocess",
               "import shutil", "import socket", "open(",
               "__import__", "eval(", "exec(", "importlib", "pathlib", "__class__", "__subclasses__", "getattr(", "globals(", "compile(", "input("]
    if any(word in code for word in blocked):
        return jsonify({"output": "This code is blocked for safety. "
                        "File, system and network code cannot be run here."})
    try:
        import subprocess as sp
        result = sp.run(
            [__import__("sys").executable, "-c", code],
            capture_output=True, text=True, timeout=5,
        )
        output = (result.stdout or "") + (result.stderr or "")
        return jsonify({"output": output.strip() or "Code ran with no output."})
    except sp.TimeoutExpired:
        return jsonify({"output": "Code took too long and was stopped after 5 seconds."})
    except Exception as e:
        return jsonify({"output": "Could not run code: " + str(e)})


@app.route("/make-ppt", methods=["POST"])
def make_ppt():
    data = request.get_json(silent=True) or {}
    title = str(data.get("title", "Saarthi Presentation"))[:120]
    slides = data.get("slides") or []
    if str(data.get("format", "pptx")).lower() == "pdf":
        try:
            sections = [{"heading": title, "text": ""}]
            for item in slides[:12]:
                points = [str(x)[:220] for x in (item.get("points") or [])][:6]
                sections.append({
                    "heading": str(item.get("heading", "Slide"))[:120],
                    "text": "\n".join("- " + point for point in points),
                })
            sections.append({"heading": "Thank You", "text": ""})
            buffer = _make_simple_pdf(title, sections)
            safe = re.sub(r"[^A-Za-z0-9 _-]", "", title).strip().replace(" ", "-") or "saarthi-ppt"
            return send_file(buffer, as_attachment=True, download_name=safe + ".pdf",
                             mimetype="application/pdf")
        except Exception as e:
            return jsonify({"error": "Could not make PDF: " + str(e)}), 500
    try:
        from pptx import Presentation
        from pptx.util import Inches, Pt
        from pptx.dml.color import RGBColor
        from pptx.enum.shapes import MSO_SHAPE
        from pptx.enum.text import PP_ALIGN, MSO_ANCHOR
    except ImportError:
        return jsonify({"error": "python-pptx is not installed. Run: pip install python-pptx"}), 500
    try:
        import io, random
        # A different designed theme is picked on every generation.
        # The frontend sends one theme_seed per request set, so the
        # PDF preview and the downloaded PPTX use the same theme.
        themes = [
            {"name": "Midnight Blue", "bg": "0F172A", "panel": "1E3A8A",
             "accent": "38BDF8", "accent2": "F59E0B", "heading": "FFFFFF",
             "body": "E2E8F0", "sub": "BFDBFE", "font": "Calibri", "layout": 0},
            {"name": "Emerald Fresh", "bg": "ECFDF5", "panel": "047857",
             "accent": "10B981", "accent2": "F97316", "heading": "064E3B",
             "body": "1F2937", "sub": "D1FAE5", "font": "Verdana", "layout": 1},
            {"name": "Sunset Orange", "bg": "FFF7ED", "panel": "C2410C",
             "accent": "F97316", "accent2": "7C3AED", "heading": "7C2D12",
             "body": "374151", "sub": "FFEDD5", "font": "Georgia", "layout": 2},
            {"name": "Royal Purple", "bg": "2E1065", "panel": "6D28D9",
             "accent": "C084FC", "accent2": "22D3EE", "heading": "FFFFFF",
             "body": "EDE9FE", "sub": "DDD6FE", "font": "Trebuchet MS", "layout": 3},
            {"name": "Clean Corporate", "bg": "F8FAFC", "panel": "0F766E",
             "accent": "0EA5E9", "accent2": "EAB308", "heading": "0F172A",
             "body": "334155", "sub": "CCFBF1", "font": "Arial", "layout": 4},
            {"name": "Rose Bold", "bg": "1F2937", "panel": "BE123C",
             "accent": "FB7185", "accent2": "FACC15", "heading": "FFFFFF",
             "body": "F3F4F6", "sub": "FFE4E6", "font": "Calibri", "layout": 5},
        ]
        seed = data.get("theme_seed")
        theme = random.Random(seed).choice(themes) if seed is not None else random.choice(themes)
        prs = Presentation()
        prs.slide_width = Inches(13.33)
        prs.slide_height = Inches(7.5)
        blank = prs.slide_layouts[6]
        W, H = 13.33, 7.5

        def shape(slide, kind, x, y, w, h, color, line=None):
            item = slide.shapes.add_shape(kind, Inches(x), Inches(y), Inches(w), Inches(h))
            item.fill.solid(); item.fill.fore_color.rgb = RGBColor.from_string(color)
            if line:
                item.line.color.rgb = RGBColor.from_string(line); item.line.width = Pt(2)
            else:
                item.line.fill.background()
            item.shadow.inherit = False
            return item

        def bg(slide, color=None):
            return shape(slide, MSO_SHAPE.RECTANGLE, 0, 0, W, H, color or theme["bg"])

        def text(slide, x, y, w, h, value, size, bold=False, color=None,
                 align=PP_ALIGN.LEFT, anchor=MSO_ANCHOR.TOP):
            box = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
            tf = box.text_frame; tf.word_wrap = True
            tf.vertical_anchor = anchor
            tf.text = value
            for para in tf.paragraphs:
                para.alignment = align
                para.font.size = Pt(size); para.font.bold = bold
                para.font.name = theme["font"]
                para.font.color.rgb = RGBColor.from_string(color or theme["body"])
            return box

        def decorate(slide, number=None):
            layout = theme["layout"]
            if layout == 0:      # top bar + corner circle
                shape(slide, MSO_SHAPE.RECTANGLE, 0, 0, W, 0.22, theme["accent"])
                shape(slide, MSO_SHAPE.OVAL, 12.35, -0.65, 1.7, 1.7, theme["accent2"])
                shape(slide, MSO_SHAPE.RECTANGLE, 0, 7.28, W, 0.22, theme["panel"])
            elif layout == 1:    # left rail
                shape(slide, MSO_SHAPE.RECTANGLE, 0, 0, 0.55, H, theme["panel"])
                shape(slide, MSO_SHAPE.RECTANGLE, 0.55, 0, 0.14, H, theme["accent2"])
                shape(slide, MSO_SHAPE.OVAL, 12.55, 6.75, 0.55, 0.55, theme["accent"])
            elif layout == 2:    # bottom wave bars
                shape(slide, MSO_SHAPE.RECTANGLE, 0, 6.95, W, 0.55, theme["panel"])
                shape(slide, MSO_SHAPE.RECTANGLE, 0, 6.78, 5.2, 0.17, theme["accent2"])
                shape(slide, MSO_SHAPE.OVAL, -0.7, -0.7, 1.8, 1.8, theme["accent"])
            elif layout == 3:    # right panel + dots
                shape(slide, MSO_SHAPE.RECTANGLE, 12.45, 0, 0.88, H, theme["panel"])
                for i in range(4):
                    shape(slide, MSO_SHAPE.OVAL, 12.72, 0.7 + i * 0.65, 0.32, 0.32,
                          theme["accent"] if i % 2 == 0 else theme["accent2"])
            elif layout == 4:    # header band
                shape(slide, MSO_SHAPE.RECTANGLE, 0, 0, W, 1.35, theme["panel"])
                shape(slide, MSO_SHAPE.RECTANGLE, 0, 1.35, W, 0.12, theme["accent2"])
            else:                # diagonal corner blocks
                for i, col in enumerate([theme["panel"], theme["accent"], theme["accent2"]]):
                    bar = shape(slide, MSO_SHAPE.RECTANGLE, 11.2 + i * 0.55, -1.2, 0.38, 3.4, col)
                    bar.rotation = 32
                shape(slide, MSO_SHAPE.RECTANGLE, 0, 7.15, 4.6, 0.35, theme["accent"])
            if number is not None:
                badge = shape(slide, MSO_SHAPE.OVAL, 12.35, 6.72, 0.58, 0.58, theme["accent"])
                tf = badge.text_frame; tf.word_wrap = False
                tf.text = str(number)
                tf.paragraphs[0].alignment = PP_ALIGN.CENTER
                tf.paragraphs[0].font.size = Pt(16); tf.paragraphs[0].font.bold = True
                tf.paragraphs[0].font.name = theme["font"]
                tf.paragraphs[0].font.color.rgb = RGBColor.from_string("FFFFFF")

        # ---- Title slide (layout changes with theme) ----
        slide = prs.slides.add_slide(blank)
        if theme["layout"] in (0, 3, 5):
            bg(slide, theme["panel"]); decorate(slide)
            align = PP_ALIGN.CENTER if theme["layout"] == 0 else PP_ALIGN.LEFT
            x = 1.1 if align == PP_ALIGN.CENTER else 0.9
            shape(slide, MSO_SHAPE.RECTANGLE, x + (4.55 if align == PP_ALIGN.CENTER else 0),
                  2.15, 1.6, 0.14, theme["accent2"])
            text(slide, x, 2.45, 11.1, 1.9, title, 48, True, "FFFFFF", align)
        elif theme["layout"] == 1:
            bg(slide); decorate(slide)
            shape(slide, MSO_SHAPE.RECTANGLE, 0.69, 0, 4.4, H, theme["panel"])
            text(slide, 1.15, 2.2, 3.7, 2.4, title, 40, True, "FFFFFF")
        elif theme["layout"] == 2:
            bg(slide); decorate(slide)
            shape(slide, MSO_SHAPE.OVAL, 4.65, 0.75, 4.05, 4.05, theme["accent"])
            shape(slide, MSO_SHAPE.OVAL, 4.9, 1.0, 3.55, 3.55, theme["panel"])
            text(slide, 1.4, 5.15, 10.55, 1.25, title, 44, True, theme["heading"],
                 PP_ALIGN.CENTER)
        else:  # layout 4, clean split
            bg(slide)
            shape(slide, MSO_SHAPE.RECTANGLE, 0, 0, W, 2.1, theme["panel"])
            shape(slide, MSO_SHAPE.RECTANGLE, 0, 2.1, W, 0.14, theme["accent2"])
            text(slide, 0.9, 2.85, 11.5, 1.9, title, 48, True, theme["heading"])

        # ---- Content slides: heading + designed point cards ----
        for index, item in enumerate(slides[:12], start=1):
            heading = str(item.get("heading", "Slide"))[:120]
            points = [str(x)[:220] for x in (item.get("points") or [])][:5] or ["-"]
            slide = prs.slides.add_slide(blank); bg(slide); decorate(slide, index)
            head_y = 0.28 if theme["layout"] == 4 else 0.55
            head_color = "FFFFFF" if theme["layout"] == 4 else theme["heading"]
            head_x = 1.05 if theme["layout"] == 1 else 0.85
            if theme["layout"] != 4:
                shape(slide, MSO_SHAPE.RECTANGLE, head_x, head_y + 0.08, 0.16, 0.78,
                      theme["accent"])
                head_x += 0.38
            text(slide, head_x, head_y, 11.0, 1.05, heading, 35, True, head_color)
            top = 1.95 if theme["layout"] == 4 else 1.75
            card_h = min(0.92, 4.85 / max(len(points), 1))
            for i, point in enumerate(points):
                y = top + i * (card_h + 0.16)
                card_x = 1.25 if theme["layout"] == 1 else 0.95
                card_w = 10.7 if theme["layout"] == 3 else 11.45
                if theme["layout"] == 1:
                    card_w = 11.15
                card = shape(slide, MSO_SHAPE.ROUNDED_RECTANGLE, card_x, y, card_w,
                             card_h, theme["panel"] if theme["layout"] in (0, 3, 5)
                             else "FFFFFF")
                try:
                    card.adjustments[0] = 0.08
                except Exception:
                    pass
                shape(slide, MSO_SHAPE.OVAL, card_x + 0.28, y + card_h / 2 - 0.13,
                      0.26, 0.26, theme["accent2"] if i % 2 else theme["accent"])
                point_color = "FFFFFF" if theme["layout"] in (0, 3, 5) else theme["body"]
                text(slide, card_x + 0.85, y + 0.08, card_w - 1.15, card_h - 0.16,
                     point, 21, False, point_color, PP_ALIGN.LEFT, MSO_ANCHOR.MIDDLE)

        # ---- Thank-you slide ----
        slide = prs.slides.add_slide(blank)
        bg(slide, theme["panel"]); decorate(slide)
        text(slide, 1.1, 2.85, 11.1, 1.3, "Thank You", 48, True, "FFFFFF",
             PP_ALIGN.CENTER)
        text(slide, 1.1, 4.3, 11.1, 0.7, title, 20, False, theme["sub"],
             PP_ALIGN.CENTER)
        buffer = io.BytesIO(); prs.save(buffer); buffer.seek(0)
        safe = re.sub(r"[^A-Za-z0-9 _-]", "", title).strip().replace(" ", "-") or "saarthi-ppt"
        return send_file(buffer, as_attachment=True, download_name=safe + ".pptx",
                         mimetype="application/vnd.openxmlformats-officedocument.presentationml.presentation")
    except Exception as e:
        return jsonify({"error": "Could not make PPT: " + str(e)}), 500



def _make_simple_pdf(title, sections):
    """Build a simple text PDF. Uses reportlab if installed,
    otherwise builds a basic PDF manually (no extra install needed)."""
    lines = [(title, 18, True), ("", 12, False)]
    for item in sections[:20]:
        lines.append((str(item.get("heading", "Section"))[:160], 14, True))
        for para in str(item.get("text", ""))[:6000].split("\n"):
            for wrapped in textwrap.wrap(para.strip(), width=95) or [""]:
                lines.append((wrapped, 12, False))
        lines.append(("", 12, False))
    try:
        from reportlab.lib.pagesizes import A4
        from reportlab.pdfgen import canvas as pdf_canvas
        import io as _io
        buffer = _io.BytesIO()
        pdf = pdf_canvas.Canvas(buffer, pagesize=A4)
        width, height = A4
        y = height - 50
        for text_line, size, bold in lines:
            if y < 50:
                pdf.showPage()
                y = height - 50
            pdf.setFont("Helvetica-Bold" if bold else "Helvetica", size)
            safe_line = text_line.encode("latin-1", "replace").decode("latin-1")
            if size == 18:
                pdf.drawCentredString(width / 2, y, safe_line)
            else:
                pdf.drawString(50, y, safe_line)
            y -= size + 7
        pdf.save()
        buffer.seek(0)
        return buffer
    except ImportError:
        pass
    # Manual fallback PDF (plain text pages, Helvetica).
    pages = [lines[i:i + 42] for i in range(0, len(lines), 42)] or [[("", 12, False)]]
    objects = []
    def esc(value):
        return (value.encode("latin-1", "replace").decode("latin-1")
                .replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)"))
    page_ids = []
    content_ids = []
    next_id = 4
    for _ in pages:
        page_ids.append(next_id); content_ids.append(next_id + 1); next_id += 2
    font_id = next_id
    font_bold_id = next_id + 1
    objects.append((1, b"<< /Type /Catalog /Pages 2 0 R >>"))
    kids = " ".join(str(i) + " 0 R" for i in page_ids)
    objects.append((2, ("<< /Type /Pages /Kids [" + kids + "] /Count " +
                        str(len(pages)) + " >>").encode()))
    objects.append((3, b"<< /Title (Saarthi Report) >>"))
    for page_lines, page_id, content_id in zip(pages, page_ids, content_ids):
        stream = []
        y = 790
        for text_line, size, bold in page_lines:
            font = "/F2" if bold else "/F1"
            stream.append("BT %s %d Tf 50 %d Td (%s) Tj ET" %
                          (font, size, y, esc(text_line)))
            y -= size + 7
        data = "\n".join(stream).encode("latin-1", "replace")
        objects.append((content_id, b"<< /Length " + str(len(data)).encode() +
                        b" >>\nstream\n" + data + b"\nendstream"))
        objects.append((page_id,
                        ("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] "
                         "/Contents %d 0 R /Resources << /Font << /F1 %d 0 R /F2 %d 0 R >> >> >>"
                         % (content_id, font_id, font_bold_id)).encode()))
    objects.append((font_id, b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"))
    objects.append((font_bold_id, b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>"))
    objects.sort(key=lambda item: item[0])
    import io as _io
    out = _io.BytesIO()
    out.write(b"%PDF-1.4\n")
    offsets = {}
    for obj_id, body in objects:
        offsets[obj_id] = out.tell()
        out.write(str(obj_id).encode() + b" 0 obj\n" + body + b"\nendobj\n")
    xref = out.tell()
    total = max(offsets) + 1
    out.write(b"xref\n0 " + str(total).encode() + b"\n")
    out.write(b"0000000000 65535 f \n")
    for obj_id in range(1, total):
        out.write(("%010d 00000 n \n" % offsets.get(obj_id, 0)).encode())
    out.write(b"trailer\n<< /Size " + str(total).encode() +
              b" /Root 1 0 R /Info 3 0 R >>\nstartxref\n" +
              str(xref).encode() + b"\n%%EOF")
    out.seek(0)
    return out


@app.route("/make-report", methods=["POST"])
def make_report():
    data = request.get_json(silent=True) or {}
    title = str(data.get("title", "Saarthi Report"))[:120]
    sections = data.get("sections") or []
    file_format = str(data.get("format", "docx")).lower()
    if file_format == "pdf":
        try:
            buffer = _make_simple_pdf(title, sections)
            safe = re.sub(r"[^A-Za-z0-9 _-]", "", title).strip().replace(" ", "-") or "saarthi-report"
            return send_file(buffer, as_attachment=True, download_name=safe + "-report.pdf",
                             mimetype="application/pdf")
        except Exception as e:
            return jsonify({"error": "Could not make PDF report: " + str(e)}), 500
    try:
        from docx import Document
        from docx.shared import Pt, RGBColor
        from docx.enum.text import WD_ALIGN_PARAGRAPH
    except ImportError:
        return jsonify({"error": "python-docx is not installed. Run: pip install python-docx"}), 500
    try:
        import io
        doc = Document()
        style = doc.styles["Normal"]
        style.font.name = "Calibri"
        style.font.size = Pt(12)
        heading = doc.add_heading(title, level=0)
        heading.alignment = WD_ALIGN_PARAGRAPH.CENTER
        for run in heading.runs:
            run.font.color.rgb = RGBColor(0x1E, 0x3A, 0x8A)
        for item in sections[:20]:
            head = str(item.get("heading", "Section"))[:160]
            text = str(item.get("text", ""))[:6000]
            doc.add_heading(head, level=1)
            for para in text.split("\n"):
                para = para.strip()
                if para:
                    doc.add_paragraph(para)
        buffer = io.BytesIO()
        doc.save(buffer)
        buffer.seek(0)
        safe = re.sub(r"[^A-Za-z0-9 _-]", "", title).strip().replace(" ", "-") or "saarthi-report"
        return send_file(buffer, as_attachment=True, download_name=safe + "-report.docx",
                         mimetype="application/vnd.openxmlformats-officedocument.wordprocessingml.document")
    except Exception as e:
        return jsonify({"error": "Could not make report: " + str(e)}), 500



@app.route("/make-excel", methods=["POST"])
def make_excel():
    data = request.get_json(silent=True) or {}
    title = str(data.get("title", "Saarthi Excel"))[:120]
    headers = [str(h)[:80] for h in (data.get("headers") or [])][:12]
    rows = [[str(c)[:300] for c in (row or [])][:12] for row in (data.get("rows") or [])][:200]
    if not headers:
        headers = ["Item", "Details"]
    width = len(headers)
    rows = [(row + [""] * width)[:width] for row in rows]
    safe = re.sub(r"[^A-Za-z0-9 _-]", "", title).strip().replace(" ", "-") or "saarthi-excel"
    if str(data.get("format", "xlsx")).lower() == "pdf":
        try:
            table_lines = [" | ".join(headers)]
            table_lines.append("-" * min(90, len(table_lines[0])))
            for row in rows:
                table_lines.append(" | ".join(row))
            sections = [{"heading": title, "text": "\n".join(table_lines)}]
            buffer = _make_simple_pdf(title, sections)
            return send_file(buffer, as_attachment=True, download_name=safe + ".pdf",
                             mimetype="application/pdf")
        except Exception as e:
            return jsonify({"error": "Could not make PDF: " + str(e)}), 500
    try:
        from openpyxl import Workbook
        from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
        from openpyxl.utils import get_column_letter
    except ImportError:
        return jsonify({"error": "openpyxl is not installed. Run: pip install openpyxl"}), 500
    try:
        import io
        wb = Workbook()
        ws = wb.active
        ws.title = (re.sub(r"[\\/*?:\[\]]", "", title)[:31] or "Sheet1")
        thin = Side(style="thin", color="CBD5E1")
        border = Border(left=thin, right=thin, top=thin, bottom=thin)
        ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=width)
        cell = ws.cell(row=1, column=1, value=title)
        cell.font = Font(name="Calibri", size=16, bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="166534")
        cell.alignment = Alignment(horizontal="center", vertical="center")
        ws.row_dimensions[1].height = 30
        for col, head in enumerate(headers, start=1):
            c = ws.cell(row=2, column=col, value=head)
            c.font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
            c.fill = PatternFill("solid", fgColor="16A34A")
            c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
            c.border = border
        ws.row_dimensions[2].height = 22
        for r, row in enumerate(rows, start=3):
            fill = PatternFill("solid", fgColor="F0FDF4") if r % 2 == 0 else PatternFill("solid", fgColor="FFFFFF")
            for col, value in enumerate(row, start=1):
                text = value.strip()
                number = None
                try:
                    number = float(text.replace(",", "").replace("%", ""))
                    if number == int(number):
                        number = int(number)
                except Exception:
                    number = None
                c = ws.cell(row=r, column=col, value=number if number is not None and text else value)
                c.font = Font(name="Calibri", size=11, color="111827")
                c.fill = fill
                c.border = border
                c.alignment = Alignment(vertical="center", wrap_text=True,
                                        horizontal="center" if number is not None else "left")
        for col in range(1, width + 1):
            longest = max([len(headers[col - 1])] + [len(row[col - 1]) for row in rows] or [10])
            ws.column_dimensions[get_column_letter(col)].width = min(42, max(14, longest + 4))
        ws.freeze_panes = "A3"
        if rows:
            ws.auto_filter.ref = "A2:%s%d" % (get_column_letter(width), 2 + len(rows))
        ws.sheet_properties.pageSetUpPr.fitToPage = True
        ws.page_setup.orientation = "landscape" if width > 5 else "portrait"
        ws.page_setup.fitToWidth = 1
        ws.print_title_rows = "1:2"
        buffer = io.BytesIO()
        wb.save(buffer)
        buffer.seek(0)
        return send_file(buffer, as_attachment=True, download_name=safe + ".xlsx",
                         mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    except Exception as e:
        return jsonify({"error": "Could not make Excel: " + str(e)}), 500


# =====================================================
# PHOTO EDIT (Update 8)
# Upload a photo and write an edit instruction, for
# example "background blue kar do", "photo achha karo",
# "black and white kar do" or "bright karo".
# Background changes try the Gemini image model first;
# everything else is done locally with Pillow filters.
# =====================================================

def _pil_edit_photo(image, instruction):
    """Apply keyword-based Pillow edits. Returns (image, applied_list)."""
    from PIL import ImageEnhance, ImageFilter, ImageOps

    text = (instruction or "").lower()
    applied = []
    img = ImageOps.exif_transpose(image).convert("RGB")

    # Rotate first so later filters work on the final orientation.
    if any(word in text for word in ("rotate", "ghuma", "ghumao", "ulta")):
        angle = 180 if ("180" in text or "ulta" in text) else 90
        img = img.rotate(-angle, expand=True)
        applied.append("rotated")

    if any(word in text for word in ("square", "crop", "1:1", "profile photo")):
        side = min(img.size)
        left = (img.width - side) // 2
        top = (img.height - side) // 2
        img = img.crop((left, top, left + side, top + side))
        applied.append("square crop")

    if any(word in text for word in (
            "black and white", "black & white", "bw", "b/w",
            "grayscale", "grey", "gray", "kala safed")):
        img = ImageOps.grayscale(img).convert("RGB")
        img = ImageEnhance.Contrast(img).enhance(1.12)
        applied.append("black and white")
    elif "vintage" in text or "purana" in text or "retro" in text:
        img = ImageOps.grayscale(img).convert("RGB")
        sepia = Image.new("RGB", img.size, (112, 66, 20))
        img = Image.blend(img, sepia, 0.28)
        img = ImageEnhance.Color(img).enhance(0.75)
        img = ImageEnhance.Brightness(img).enhance(1.04)
        applied.append("vintage filter")
    elif "warm" in text or "garam" in text or "sunset" in text:
        red, green, blue = img.split()
        red = red.point(lambda value: min(255, int(value * 1.12)))
        blue = blue.point(lambda value: int(value * 0.88))
        img = Image.merge("RGB", (red, green, blue))
        applied.append("warm filter")
    elif "cool" in text or "thanda" in text or "blue tone" in text:
        red, green, blue = img.split()
        red = red.point(lambda value: int(value * 0.9))
        blue = blue.point(lambda value: min(255, int(value * 1.12)))
        img = Image.merge("RGB", (red, green, blue))
        applied.append("cool filter")

    if any(word in text for word in ("blur", "dhundla", "background blur")):
        # Approximate background blur: keep the centre sharp,
        # blur everything else with a soft elliptical mask.
        from PIL import ImageDraw as _Draw, ImageFilter as _Filter
        blurred = img.filter(_Filter.GaussianBlur(radius=9))
        mask = Image.new("L", img.size, 0)
        draw = _Draw.Draw(mask)
        draw.ellipse(
            [img.width * 0.18, img.height * 0.08,
             img.width * 0.82, img.height * 0.95],
            fill=255,
        )
        mask = mask.filter(_Filter.GaussianBlur(radius=35))
        img = Image.composite(img, blurred, mask)
        applied.append("background blur")

    if any(word in text for word in (
            "bright", "ujala", "roshni", "light karo", "zyada light")):
        img = ImageEnhance.Brightness(img).enhance(1.28)
        img = ImageEnhance.Contrast(img).enhance(1.06)
        applied.append("brightness up")
    if any(word in text for word in ("dark", "andhera", "kam light")):
        img = ImageEnhance.Brightness(img).enhance(0.78)
        applied.append("brightness down")
    if "contrast" in text:
        img = ImageEnhance.Contrast(img).enhance(1.25)
        applied.append("contrast up")
    if any(word in text for word in ("sharp", "saaf", "clear karo", "hd")):
        img = img.filter(ImageFilter.UnsharpMask(radius=2, percent=140, threshold=2))
        applied.append("sharpened")
    if any(word in text for word in ("color", "colour", "rang", "vibrant")):
        img = ImageEnhance.Color(img).enhance(1.35)
        applied.append("colors up")

    # General "make it better" request, or nothing matched:
    # apply a balanced auto-enhance.
    if not applied or any(word in text for word in (
            "achha", "acha", "accha", "better", "enhance",
            "improve", "sundar", "best", "edit")):
        img = ImageOps.autocontrast(img, cutoff=1)
        img = ImageEnhance.Color(img).enhance(1.18)
        img = ImageEnhance.Brightness(img).enhance(1.06)
        img = ImageEnhance.Contrast(img).enhance(1.1)
        img = img.filter(ImageFilter.UnsharpMask(radius=2, percent=120, threshold=2))
        if "enhanced" not in applied:
            applied.append("enhanced")

    return img, applied


def _gemini_edit_photo(image_bytes, instruction):
    """Try Gemini image editing. Returns (edited_bytes, error_text)."""
    api_key = (os.environ.get("GEMINI_API_KEY")
               or os.environ.get("GOOGLE_GEMINI_API_KEY")
               or os.environ.get("GEMINI_KEY")
               or os.environ.get("GOOGLE_API_KEY"))
    if not api_key:
        return None, "GEMINI_API_KEY not found in .env"
    try:
        from google import genai
        from google.genai import types
    except Exception as error:
        return None, "google-genai is not installed: " + str(error)[:160]

    client = genai.Client(api_key=api_key)
    prompt = (
        "Edit this photo exactly as instructed. Change only the "
        "background as asked, keep the main subject unchanged, "
        "sharp and realistic, no text, no watermark: " + instruction
    )
    # Image models first; also discover any image model this key can use.
    models = ["gemini-2.5-flash-image"]
    try:
        for item in client.models.list():
            name = (getattr(item, "name", "") or "").replace("models/", "")
            if "image" in name and name not in models:
                models.append(name)
    except Exception:
        pass
    models += ["gemini-2.5-flash-image-preview", "gemini-3-pro-image-preview"]

    errors = []
    seen = set()
    for model_name in models:
        if model_name in seen:
            continue
        seen.add(model_name)
        try:
            response = client.models.generate_content(
                model=model_name,
                contents=[
                    types.Part.from_bytes(data=image_bytes, mime_type="image/jpeg"),
                    prompt,
                ],
                config=types.GenerateContentConfig(
                    response_modalities=["IMAGE", "TEXT"]
                ),
            )
            for candidate in (response.candidates or []):
                content = getattr(candidate, "content", None)
                for part in (getattr(content, "parts", None) or []):
                    inline = getattr(part, "inline_data", None)
                    if inline is not None and getattr(inline, "data", None):
                        return inline.data, ""
            errors.append(model_name + ": no image returned")
        except Exception as error:
            errors.append(model_name + ": " + str(error)[:220])
    return None, " | ".join(errors)[:500]



def _background_target_color(instruction):
    """Return (rgb, color_name) requested for the background."""
    colors = {
        "white": (255, 255, 255), "safed": (255, 255, 255),
        "blue": (37, 99, 235), "neela": (37, 99, 235),
        "red": (220, 38, 38), "laal": (220, 38, 38),
        "green": (22, 163, 74), "hara": (22, 163, 74),
        "black": (0, 0, 0), "kala": (0, 0, 0),
        "yellow": (250, 204, 21), "peela": (250, 204, 21),
        "pink": (236, 72, 153), "grey": (156, 163, 175),
        "gray": (156, 163, 175),
    }
    text = (instruction or "").lower()
    for word, rgb in colors.items():
        if re.search(r"\b" + word + r"\b", text):
            return rgb, ("white" if word == "safed" else word)
    return (255, 255, 255), "white"


def _short_background_error(error):
    """Short English reason for the chat; full error stays in terminal."""
    text = (error or "").lower()
    if "429" in text or "resource_exhausted" in text or "quota" in text:
        return "quota-429"
    if "403" in text or "permission" in text or "billing" in text:
        return "access-403"
    if "not found" in text or "404" in text:
        return "model-404"
    if "api_key" in text or "api key" in text:
        return "key-missing"
    return "ai-failed"



def _place_background_query(instruction):
    """Detect a place-photo background request.

    Returns (search_query, label) or None for solid colors /
    plain background changes. Examples: "background me Taj
    Mahal laga do", "background me beach ki photo laga do",
    "peeche gaon laga do", "put a mountain behind me".
    """
    text = (instruction or "").lower().strip()
    if "blur" in text:
        return None
    known = [
        ("taj mahal", "Taj Mahal India", "Taj Mahal"),
        ("india gate", "India Gate Delhi", "India Gate"),
        ("eiffel", "Eiffel Tower Paris", "Eiffel Tower"),
        ("beach", "tropical beach sea", "beach"),
        ("samundar", "sea beach waves", "beach"),
        ("samudra", "sea beach waves", "beach"),
        ("gaon", "Indian village", "village"),
        ("village", "Indian village", "village"),
        ("pahad", "mountain landscape", "mountain"),
        ("mountain", "mountain landscape", "mountain"),
        ("nadi", "river landscape", "river"),
        ("river", "river landscape", "river"),
        ("jungle", "green forest", "forest"),
        ("forest", "green forest", "forest"),
        ("khet", "green farm field", "farm field"),
        ("farm", "green farm field", "farm field"),
        ("park", "green park garden", "park"),
        ("shahar", "city skyline", "city"),
        ("city", "city skyline", "city"),
        ("school", "school building", "school"),
        ("jharna", "waterfall nature", "waterfall"),
        ("waterfall", "waterfall nature", "waterfall"),
        ("registan", "desert sand dunes", "desert"),
        ("desert", "desert sand dunes", "desert"),
        ("barf", "snow mountain winter", "snow"),
        ("snow", "snow mountain winter", "snow"),
        ("mandir", "Hindu temple India", "temple"),
        ("temple", "Hindu temple India", "temple"),
        ("sunset", "sunset sky", "sunset"),
        ("goa", "Goa beach India", "Goa"),
        ("kerala", "Kerala backwaters India", "Kerala"),
        ("kashmir", "Kashmir valley India", "Kashmir"),
        ("manali", "Manali mountains India", "Manali"),
        ("varanasi", "Varanasi ghats India", "Varanasi"),
        ("ayodhya", "Ayodhya temple India", "Ayodhya"),
        ("dubai", "Dubai skyline", "Dubai"),
        ("london", "London city", "London"),
        ("paris", "Paris Eiffel Tower", "Paris"),
        ("new york", "New York skyline", "New York"),
    ]
    has_place_cue = bool(re.search(
        r"background|\bbg\b|peeche|behind|laga|lagao|add|rakh|put", text))
    if not has_place_cue:
        return None
    for word, query, label in known:
        if word in text:
            return query, label
    # Generic place: "background me X laga do" / "peeche X ki photo"
    match = re.search(
        r"(?:background|bg|peeche)(?:\s+me|\s+mein|\s+par)?\s+"
        r"(.+?)\s+(?:ki\s+photo|ka\s+photo|photo)?\s*"
        r"(?:laga\s*do|lagao|laga|laga\s*dijiye|add\s*kar\s*do|"
        r"rakh\s*do|kar\s*do)\s*$", text)
    if not match:
        match = re.search(
            r"(?:put|add)\s+(?:a\s+|an\s+|the\s+)?(.+?)\s+"
            r"(?:in\s+the\s+background|behind\s+me)\s*$", text)
    if not match:
        return None
    place = match.group(1).strip(" .")
    place = re.sub(r"\b(ki|ka|ke|photo|tasveer|image|picture)\b", " ", place)
    place = re.sub(r"\s+", " ", place).strip()
    colors = {"white", "safed", "blue", "neela", "red", "laal",
              "green", "hara", "black", "kala", "yellow", "peela",
              "pink", "grey", "gray", "change", "badal", "hata",
              "remove", "blur", "achha", "sundar"}
    if len(place) < 3 or place in colors or place.split()[0] in colors:
        return None
    return place, place.title()


_PLACE_PHOTO_CACHE = {}


def _fetch_place_photo(query):
    """Fetch a real place photo fast: cache first, then
    Openverse/Wikimedia/Picsum in parallel (4s timeouts),
    first success wins."""
    import io as _io
    import json as _json
    from concurrent.futures import (
        ThreadPoolExecutor, as_completed)

    cache_key = query.strip().lower()
    cached = _PLACE_PHOTO_CACHE.get(cache_key)
    if cached is not None:
        return cached.copy()

    headers = {"User-Agent": "Saarthi-AI/2.0 (photo background)"}

    def get(url, timeout=4):
        req = Request(url, headers=headers)
        with urlopen(req, timeout=timeout) as resp:
            return resp.read()

    def as_image(data):
        img = Image.open(_io.BytesIO(data))
        img.load()
        if img.width < 400 or img.height < 300:
            return None
        return img.convert("RGB")

    def from_openverse():
        url = ("https://api.openverse.org/v1/images/?q="
               + quote(query)
               + "&license_type=all&size=large&page_size=3")
        data = _json.loads(get(url).decode("utf-8", "ignore"))
        for item in (data.get("results") or [])[:3]:
            photo_url = item.get("url")
            if not photo_url or not str(photo_url).startswith("http"):
                continue
            try:
                img = as_image(get(photo_url))
                if img is not None:
                    return img
            except Exception:
                continue
        return None

    def from_wikimedia():
        url = ("https://commons.wikimedia.org/w/api.php?action=query"
               "&format=json&generator=search&gsrnamespace=6"
               "&gsrsearch=" + quote("filetype:bitmap " + query)
               + "&gsrlimit=3&prop=imageinfo&iiprop=url"
               "&iiurlwidth=1280")
        data = _json.loads(get(url).decode("utf-8", "ignore"))
        pages = ((data.get("query") or {}).get("pages") or {}).values()
        for page in list(pages)[:3]:
            for info in (page.get("imageinfo") or []):
                photo_url = info.get("thumburl") or info.get("url")
                if not photo_url:
                    continue
                try:
                    img = as_image(get(photo_url))
                    if img is not None:
                        return img
                except Exception:
                    continue
        return None

    def from_picsum():
        seed = quote(query.replace(" ", "-").lower())
        return as_image(get(
            "https://picsum.photos/seed/" + seed + "/1280/960"))

    pool = ThreadPoolExecutor(max_workers=3)
    futures = [pool.submit(fn) for fn in
               (from_openverse, from_wikimedia, from_picsum)]
    result = None
    try:
        for future in as_completed(futures, timeout=12):
            try:
                img = future.result()
            except Exception as error:
                print("Place photo source failed:", str(error)[:120])
                continue
            if img is not None:
                result = img
                break
    except Exception:
        pass
    pool.shutdown(wait=False, cancel_futures=True)
    if result is not None:
        if len(_PLACE_PHOTO_CACHE) >= 20:
            _PLACE_PHOTO_CACHE.pop(
                next(iter(_PLACE_PHOTO_CACHE)), None)
        _PLACE_PHOTO_CACHE[cache_key] = result.copy()
    return result


_REMBG_SESSION = None
_REMBG_SESSION_TRIED = False


def _rembg_cutout(source):
    """Subject cutout (RGBA) via rembg, or None. Fast:
    subject resized to max 1024px and the light u2netp
    model (small download) is reused across requests."""
    global _REMBG_SESSION, _REMBG_SESSION_TRIED
    try:
        from rembg import remove
    except KeyboardInterrupt:
        raise
    except BaseException:
        print('Optional: pip install "rembg[cpu]"  '
              "(needed for place-photo backgrounds)")
        return None
    try:
        import io as _io
        work = source.convert("RGB")
        if max(work.size) > 1024:
            work.thumbnail((1024, 1024))
        if not _REMBG_SESSION_TRIED:
            _REMBG_SESSION_TRIED = True
            try:
                from rembg import new_session
                _REMBG_SESSION = new_session("u2netp")
                print("rembg light model u2netp ready")
            except BaseException as error:
                print("rembg u2netp unavailable, using default:",
                      str(error)[:120])
                _REMBG_SESSION = None
        buffer = _io.BytesIO()
        work.save(buffer, format="PNG")
        if _REMBG_SESSION is not None:
            cut = remove(buffer.getvalue(), session=_REMBG_SESSION)
        else:
            cut = remove(buffer.getvalue())
        foreground = Image.open(
            _io.BytesIO(cut)).convert("RGBA")
        alpha = foreground.getchannel("A")
        histogram = alpha.histogram()
        coverage = sum(histogram[128:]) / max(
            1, alpha.width * alpha.height)
        if coverage < 0.03 or coverage > 0.97:
            print("rembg guard: subject coverage", round(coverage, 3))
            return None
        return foreground
    except KeyboardInterrupt:
        raise
    except BaseException as error:
        print("rembg cutout failed:", error)
        return None


def _place_background_photo(source, instruction):
    """Composite the subject over a real place photo.

    Returns (image, label) or (None, label)."""
    found = _place_background_query(instruction)
    if not found:
        return None, ""
    query, label = found
    # Cutout and place-photo fetch run together, not one
    # after the other, so total wait is the slower of the
    # two instead of the sum.
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=2) as pool:
        cut_future = pool.submit(_rembg_cutout, source)
        place_future = pool.submit(_fetch_place_photo, query)
        foreground = cut_future.result()
        place = place_future.result()
    if foreground is None or place is None:
        return None, label
    # Cover-crop the place photo to the subject photo size.
    target_w, target_h = foreground.size
    scale = max(target_w / place.width, target_h / place.height)
    resized = place.resize(
        (max(1, int(place.width * scale)),
         max(1, int(place.height * scale))))
    left = (resized.width - target_w) // 2
    top = (resized.height - target_h) // 2
    background = resized.crop(
        (left, top, left + target_w, top + target_h)).convert("RGB")
    # Soft contact shadow so the subject sits in the scene.
    from PIL import ImageFilter as _Filter
    alpha = foreground.getchannel("A")
    shadow = Image.new("RGBA", foreground.size, (0, 0, 0, 0))
    shadow.putalpha(alpha.point(lambda v: int(v * 0.35)))
    shadow = shadow.filter(_Filter.GaussianBlur(radius=8))
    canvas = background.convert("RGBA")
    canvas.alpha_composite(shadow, (6, 10))
    canvas.alpha_composite(foreground, (0, 0))
    return canvas.convert("RGB"), label


def _rembg_background_photo(source, instruction):
    """True background removal with rembg when it is installed.

    Returns (image, color_name) or (None, color_name). The
    optional install hint is printed in the terminal only.
    """
    target, color_name = _background_target_color(instruction)
    foreground = _rembg_cutout(source)
    if foreground is None:
        return None, color_name
    background = Image.new("RGB", foreground.size, target)
    background.paste(foreground, mask=foreground.getchannel("A"))
    return background, color_name


def _solid_background_photo(source, instruction):
    """Local fallback: replace the edge-connected background
    with the requested solid color (white/blue/etc.).

    Region growing starts from every border pixel and spreads
    through neighbouring pixels whose color changes only a
    little at each step, so a dark gradient background is
    followed all the way across. A pixel must also stay
    background-like, so a sharp subject edge stops growth.
    Returns (image, color_name), or (None, color_name) when
    the safety guard rejects the mask.
    """
    target, color_name = _background_target_color(instruction)

    from collections import deque
    from PIL import ImageFilter

    img = source.convert("RGB")
    # Grow the mask on a smaller copy for speed, then scale back.
    scale = min(1.0, 900 / max(img.size))
    small = img.resize(
        (max(1, int(img.width * scale)), max(1, int(img.height * scale)))
    ) if scale < 1.0 else img.copy()
    width, height = small.size
    pixels = small.load()

    # Border palette: sample the edges so a gradient border
    # (dark on one side, lighter on the other) is covered.
    border_samples = []
    step = max(1, max(width, height) // 120)
    for x in range(0, width, step):
        border_samples.append(pixels[x, 0])
        border_samples.append(pixels[x, height - 1])
    for y in range(0, height, step):
        border_samples.append(pixels[0, y])
        border_samples.append(pixels[width - 1, y])
    # Keep a compact palette of distinct border colors.
    palette = []
    for color in border_samples:
        if all(abs(color[0] - kept[0]) + abs(color[1] - kept[1])
               + abs(color[2] - kept[2]) > 36 for kept in palette):
            palette.append(color)
        if len(palette) >= 24:
            break
    border_luminance = sorted(
        (c[0] * 299 + c[1] * 587 + c[2] * 114) // 1000
        for c in border_samples)
    # Background may brighten toward the middle of a gradient,
    # so allow headroom above the brightest border tone.
    luminance_cap = border_luminance[int(len(border_luminance) * 0.95)] + 70

    background_cache = {}

    def background_like(px):
        key = (px[0] >> 3, px[1] >> 3, px[2] >> 3)
        cached = background_cache.get(key)
        if cached is not None:
            return cached
        nearest = min(
            abs(px[0] - c[0]) + abs(px[1] - c[1]) + abs(px[2] - c[2])
            for c in palette)
        saturation = max(px) - min(px)
        luminance = (px[0] * 299 + px[1] * 587 + px[2] * 114) // 1000
        result = nearest <= 190 or (
            saturation <= 55 and luminance <= luminance_cap)
        background_cache[key] = result
        return result

    mask = Image.new("L", (width, height), 0)
    mask_px = mask.load()
    visited = bytearray(width * height)
    queue = deque()

    def seed(x, y):
        index = y * width + x
        if not visited[index]:
            visited[index] = 1
            queue.append((x, y, pixels[x, y]))

    for x in range(width):
        seed(x, 0)
        seed(x, height - 1)
    for y in range(height):
        seed(0, y)
        seed(width - 1, y)

    # Neighbour-to-neighbour tolerance: each step may change
    # only a little, which follows gradients and soft shadows
    # but stops at a sharp subject edge.
    step_tolerance = 54
    while queue:
        x, y, parent = queue.popleft()
        px = pixels[x, y]
        step_change = (abs(px[0] - parent[0]) + abs(px[1] - parent[1])
                       + abs(px[2] - parent[2]))
        if step_change > step_tolerance or not background_like(px):
            continue
        mask_px[x, y] = 255
        if x > 0 and not visited[y * width + x - 1]:
            visited[y * width + x - 1] = 1
            queue.append((x - 1, y, px))
        if x < width - 1 and not visited[y * width + x + 1]:
            visited[y * width + x + 1] = 1
            queue.append((x + 1, y, px))
        if y > 0 and not visited[(y - 1) * width + x]:
            visited[(y - 1) * width + x] = 1
            queue.append((x, y - 1, px))
        if y < height - 1 and not visited[(y + 1) * width + x]:
            visited[(y + 1) * width + x] = 1
            queue.append((x, y + 1, px))

    # Fill small enclosed islands (watermark letters, noise)
    # that the growth could not enter. The subject is one big
    # region, so only small non-background components fill.
    seen = bytearray(width * height)
    small_island_limit = max(250, int(width * height * 0.01))
    for start_y in range(height):
        for start_x in range(width):
            start = start_y * width + start_x
            if seen[start] or mask_px[start_x, start_y]:
                continue
            component = []
            stack = [(start_x, start_y)]
            seen[start] = 1
            touches_border = False
            while stack:
                cx, cy = stack.pop()
                component.append((cx, cy))
                if cx == 0 or cy == 0 or cx == width - 1 or cy == height - 1:
                    touches_border = True
                for nx, ny in ((cx - 1, cy), (cx + 1, cy),
                               (cx, cy - 1), (cx, cy + 1)):
                    if 0 <= nx < width and 0 <= ny < height:
                        n_index = ny * width + nx
                        if not seen[n_index] and not mask_px[nx, ny]:
                            seen[n_index] = 1
                            stack.append((nx, ny))
            if not touches_border and len(component) <= small_island_limit:
                for cx, cy in component:
                    mask_px[cx, cy] = 255


    # Safety guard: on a complex photo (person, blackboard,
    # desk) region growing can eat the subject and turn the
    # whole photo into the solid color. If the background
    # mask covers most of the frame, or covers the centre
    # where the subject normally is, abort instead of
    # returning a blank photo.
    mask_histogram = mask.histogram()
    mask_coverage = mask_histogram[255] / max(1, width * height)
    centre_x0, centre_x1 = int(width * 0.3), int(width * 0.7)
    centre_y0, centre_y1 = int(height * 0.25), int(height * 0.75)
    centre_mask = mask.crop((centre_x0, centre_y0, centre_x1, centre_y1))
    centre_coverage = centre_mask.histogram()[255] / max(
        1, centre_mask.width * centre_mask.height)
    print("Local background mask coverage:",
          round(mask_coverage, 3), "centre:", round(centre_coverage, 3))
    if mask_coverage > 0.55 or centre_coverage > 0.60:
        return None, color_name

    # Morphological cleanup (PIL only): closing removes mask
    # pinholes and ragged specks, then a soft edge blend.
    mask = mask.filter(ImageFilter.MaxFilter(3))
    mask = mask.filter(ImageFilter.MinFilter(3))
    if scale < 1.0:
        mask = mask.resize(img.size)
    mask = mask.filter(ImageFilter.GaussianBlur(radius=1.2))
    solid_img = Image.new("RGB", img.size, target)
    return Image.composite(solid_img, img, mask), color_name


def _safe_header_text(text):
    """HTTP headers must be latin-1; strip anything else so the
    exact Gemini error always reaches the browser."""
    clean = (text or "").replace("\n", " ").replace("\r", " ")
    return clean.encode("ascii", "ignore").decode("ascii")[:300]


@app.route("/edit-photo", methods=["POST"])
def edit_photo():
    import io

    uploaded = request.files.get("image") or request.files.get("photo")
    instruction = (request.form.get("instruction")
                   or request.form.get("message") or "").strip()
    if uploaded is None or not uploaded.filename:
        return jsonify({"error": "Upload a photo, then write the edit."}), 400
    if not instruction:
        instruction = "enhance this photo"

    try:
        raw = uploaded.read()
        if not raw:
            return jsonify({"error": "The photo is empty. Please upload it again."}), 400
        source = Image.open(io.BytesIO(raw))
        source.load()
    except Exception:
        return jsonify({"error": "This photo could not be opened. Please give a JPG or PNG photo."}), 400

    text = instruction.lower()
    wants_background = "blur" not in text and (
        re.search(r"\bbackground\b|\bbg\b|peeche ka", text) is not None)

    # Place-photo background: real place photo behind subject.
    place_found = _place_background_query(instruction)
    if place_found:
        placed, place_label = _place_background_photo(
            source, instruction)
        if placed is not None:
            buffer = io.BytesIO()
            placed.save(buffer, format="JPEG", quality=92)
            buffer.seek(0)
            response = send_file(
                buffer, as_attachment=True,
                download_name="saarthi-edited-photo.jpg",
                mimetype="image/jpeg",
            )
            response.headers["X-Saarthi-Edit"] = "background-place"
            response.headers["X-Saarthi-Edit-Place"] = (
                _safe_header_text(place_label))
            return response
        # Honest fallback: enhanced photo, place not applied.
        edited, applied = _pil_edit_photo(source, "enhance this photo")
        buffer = io.BytesIO()
        edited.save(buffer, format="JPEG", quality=92)
        buffer.seek(0)
        response = send_file(
            buffer, as_attachment=True,
            download_name="saarthi-edited-photo.jpg",
            mimetype="image/jpeg",
        )
        response.headers["X-Saarthi-Edit"] = "background-place-fallback"
        response.headers["X-Saarthi-Edit-Place"] = (
            _safe_header_text(place_label))
        return response

    # Background change needs AI editing; try Gemini first.
    if wants_background:
        # Send Gemini a JPEG copy so any uploaded format works.
        jpeg_buffer = io.BytesIO()
        rgb_source = source.convert("RGB")
        rgb_source.save(jpeg_buffer, format="JPEG", quality=92)
        edited_bytes, gemini_error = _gemini_edit_photo(
            jpeg_buffer.getvalue(), instruction)
        print("Gemini background edit:", gemini_error or "OK")
        if edited_bytes:
            buffer = io.BytesIO(edited_bytes)
            response = send_file(
                buffer, as_attachment=True,
                download_name="saarthi-edited-photo.jpg",
                mimetype="image/jpeg",
            )
            response.headers["X-Saarthi-Edit"] = "gemini"
            return response
        # Fallback 1: rembg true background removal, if installed.
        solid, solid_color = _rembg_background_photo(source, instruction)
        edit_kind = "background-rembg"
        if solid is None:
            # Fallback 2: local solid-color background. Its
            # safety guard returns None on complex photos
            # instead of blanking the subject.
            solid, solid_color = _solid_background_photo(
                source, instruction)
            edit_kind = "background-local"
        if solid is not None:
            buffer = io.BytesIO()
            solid.save(buffer, format="JPEG", quality=92)
            buffer.seek(0)
            response = send_file(
                buffer, as_attachment=True,
                download_name="saarthi-edited-photo.jpg",
                mimetype="image/jpeg",
            )
            response.headers["X-Saarthi-Edit"] = edit_kind
            response.headers["X-Saarthi-Edit-Color"] = solid_color or "white"
            response.headers["X-Saarthi-Edit-Error"] = (
                _short_background_error(gemini_error))
            return response
        # Fallback 3: enhance locally and tell the user honestly.
        edited, applied = _pil_edit_photo(source, "enhance this photo")
        buffer = io.BytesIO()
        edited.save(buffer, format="JPEG", quality=92)
        buffer.seek(0)
        response = send_file(
            buffer, as_attachment=True,
            download_name="saarthi-edited-photo.jpg",
            mimetype="image/jpeg",
        )
        response.headers["X-Saarthi-Edit"] = "background-fallback"
        response.headers["X-Saarthi-Edit-Error"] = (
            _short_background_error(gemini_error))
        return response

    try:
        edited, applied = _pil_edit_photo(source, instruction)
    except ImportError:
        return jsonify({"error": "Pillow is not installed. Run: pip install Pillow"}), 500
    except Exception as e:
        return jsonify({"error": "Photo editing failed: " + str(e)}), 500

    buffer = io.BytesIO()
    edited.save(buffer, format="JPEG", quality=92)
    buffer.seek(0)
    response = send_file(
        buffer, as_attachment=True,
        download_name="saarthi-edited-photo.jpg",
        mimetype="image/jpeg",
    )
    response.headers["X-Saarthi-Edit"] = ",".join(applied) or "enhanced"
    return response



# =====================================================
# PDF MERGE + PDF EDIT
# Merge keeps every page exactly as it is (layout,
# diagrams, photos, flowchart all stay in place) because
# pages are copied, not redrawn. Edit searches the old
# line, removes only that text, and writes the new line
# at the same place with about the same font size.
# Installs:  pip install pypdf PyMuPDF
# =====================================================

def _pdf_uploads():
    files = []
    for key in ("pdfs", "pdf", "file", "files"):
        files.extend(request.files.getlist(key))
    return [f for f in files if f is not None and f.filename]


@app.route("/merge-pdf", methods=["POST"])
def merge_pdf():
    import io
    uploads = _pdf_uploads()
    if len(uploads) < 2:
        return jsonify({"error": "Select at least 2 PDF files, then "
                                 "write: merge these PDFs."}), 400
    try:
        from pypdf import PdfReader, PdfWriter
    except ImportError:
        try:
            from PyPDF2 import PdfReader, PdfWriter
        except ImportError:
            return jsonify({"error": "pypdf is not installed. Run: "
                                     "pip install pypdf"}), 500
    writer = PdfWriter()
    total_pages = 0
    for uploaded in uploads:
        raw = uploaded.read()
        if not raw.startswith(b"%PDF"):
            return jsonify({"error": uploaded.filename +
                            " is not a PDF file."}), 400
        try:
            reader = PdfReader(io.BytesIO(raw))
            if reader.is_encrypted:
                try:
                    reader.decrypt("")
                except Exception:
                    return jsonify({"error": uploaded.filename +
                                    " is password protected."}), 400
            for page in reader.pages:
                writer.add_page(page)
                total_pages += 1
        except Exception as error:
            return jsonify({"error": "Could not read " +
                            uploaded.filename + ": " + str(error)}), 400
    buffer = io.BytesIO()
    writer.write(buffer)
    buffer.seek(0)
    response = send_file(
        buffer, as_attachment=True,
        download_name="merged.pdf",
        mimetype="application/pdf",
    )
    response.headers["X-Saarthi-Pages"] = str(total_pages)
    response.headers["X-Saarthi-Files"] = str(len(uploads))
    return response


def _parse_pdf_edit_instruction(instruction):
    """Return (old_text, new_text) from common phrasings, or
    (None, None). The frontend also sends old/new directly."""
    text = (instruction or "").strip()
    patterns = [
        r"replace\s+[\"'\u201c](.+?)[\"'\u201d]\s+with\s+[\"'\u201c](.*?)[\"'\u201d]\s*$",
        r"replace\s+(.+?)\s+with\s+(.+)$",
        r"(.+?)\s*(?:->|=>)\s*(.*)$",
        r"(?:is\s+)?line\s+ko\s+hata\s*kar\s+(.+?)\s+(?:daal|dal|likh)\s*do\s*:\s*(.+)$",
        r"^(?:isme\s+|is\s+pdf\s+me\s+|pdf\s+me\s+)?(.+?)\s+likha\s+hai\s+(?:uske|uski|iski|iske)\s+jagah\s+(?:sirf\s+)?(.+?)\s*(?:kar\s*do|likh\s*do|daal\s*do|dal\s*do)?\s*$",
        r"^(.+?)\s+(?:ke|ki)\s+jagah\s+(?:sirf\s+)?(.+?)\s*(?:kar\s*do|likh\s*do|daal\s*do|dal\s*do|likho)?\s*$",
        r"^(.+?)\s+(?:ko\s+)?hata\s*kar\s+(?:sirf\s+)?(.+?)\s+(?:daal|dal|likh)\s*do\s*$",
        r"^(.+?)\s+ko\s+(.+?)\s+se\s+badal\s*do\s*$",
        r"^(.+?)\s+badal\s*kar\s+(?:sirf\s+)?(.+?)\s*(?:kar\s*do|likh\s*do)?\s*$",
        r"change\s+(.+?)\s+to\s+(.+?)\s*$",
    ]
    for pattern in patterns:
        match = re.search(pattern, text, re.IGNORECASE | re.DOTALL)
        if match:
            old_text = match.group(1).strip(" \"':")
            # Drop an instruction prefix before a colon, for
            # example "is line ko hata kar ye line daal do: OLD".
            old_text = re.sub(
                r"^.*?(?:daal do|dal do|likh do|replace)\s*:\s*",
                "", old_text, flags=re.IGNORECASE).strip(" \"':")
            new_text = re.sub(r"^(?:sirf|only)\s+", "",
                              match.group(2).strip(" \"':"),
                              flags=re.IGNORECASE)
            new_text = re.sub(
                r"\s+(?:kar\s*do|likh\s*do|daal\s*do|dal\s*do)$", "",
                new_text, flags=re.IGNORECASE).strip(" \"':")
            return old_text, new_text
    match = re.search(
        r"(?:remove|delete|hata\s*do|hatado)\s+[\"'](.+?)[\"']\s*$",
        text, re.IGNORECASE)
    if match:
        return match.group(1).strip(), ""
    return None, None


@app.route("/edit-pdf", methods=["POST"])
def edit_pdf():
    import io
    uploads = _pdf_uploads()
    if not uploads:
        return jsonify({"error": "Upload a PDF, then write the edit, "
                                 "for example: replace OLD with NEW."}), 400
    instruction = (request.form.get("instruction")
                   or request.form.get("message") or "").strip()
    old_text = (request.form.get("old_text") or "").strip()
    new_text = request.form.get("new_text")
    new_text = "" if new_text is None else str(new_text)
    if not old_text:
        old_text, parsed_new = _parse_pdf_edit_instruction(instruction)
        if old_text:
            new_text = parsed_new
    if not old_text:
        return jsonify({"error": "Write the edit like this: replace "
                                 "OLD LINE with NEW LINE, or "
                                 "OLD LINE -> NEW LINE."}), 400
    try:
        import fitz
    except ImportError:
        return jsonify({"error": "PyMuPDF is not installed. Run: "
                                 "pip install PyMuPDF"}), 500
    raw = uploads[0].read()
    if not raw.startswith(b"%PDF"):
        return jsonify({"error": "That file is not a PDF."}), 400
    try:
        doc = fitz.open(stream=raw, filetype="pdf")
    except Exception as error:
        return jsonify({"error": "Could not open the PDF: " +
                        str(error)}), 400
    if doc.needs_pass:
        return jsonify({"error": "This PDF is password protected."}), 400

    # Also try the same line with single spaces, in case the
    # PDF stores extra spaces between words.
    search_variants = [old_text]
    collapsed = re.sub(r"\s+", " ", old_text).strip()
    if collapsed not in search_variants:
        search_variants.append(collapsed)

    replacements = 0
    for page in doc:
        rects = []
        for variant in search_variants:
            rects = page.search_for(variant)
            if rects:
                break
        if not rects:
            continue
        # Font size of the original line, from the text spans
        # that overlap the found rectangle.
        spans = []
        try:
            for block in page.get_text("dict").get("blocks", []):
                for line in block.get("lines", []):
                    spans.extend(line.get("spans", []))
        except Exception:
            spans = []
        jobs = []
        for rect in rects:
            font_size = 11.0
            for span in spans:
                span_rect = fitz.Rect(span.get("bbox", (0, 0, 0, 0)))
                if span_rect.intersects(rect):
                    font_size = float(span.get("size") or 11.0)
                    break
            jobs.append((fitz.Rect(rect), font_size))
            page.add_redact_annot(rect, fill=(1, 1, 1))
        try:
            # Keep diagrams/photos that touch the line.
            page.apply_redactions(
                images=fitz.PDF_REDACT_IMAGE_NONE)
        except Exception:
            page.apply_redactions()
        for rect, font_size in jobs:
            replacements += 1
            if not new_text:
                continue
            size = font_size
            # Shrink a little if the new line is longer, so it
            # stays inside the old line's space.
            while size > 5:
                width = fitz.get_text_length(
                    new_text, fontname="helv", fontsize=size)
                if width <= max(rect.width, 40):
                    break
                size -= 0.5
            page.insert_text(
                (rect.x0, rect.y1 - max(1.5, size * 0.18)),
                new_text, fontname="helv",
                fontsize=size, color=(0, 0, 0),
            )
    # Older generated PDFs carry a branding subtitle; edited
    # output should be a normal clean PDF without it.
    for page in doc:
        subtitle_rects = page.search_for("Made with Saarthi AI")
        if subtitle_rects:
            for rect in subtitle_rects:
                page.add_redact_annot(rect, fill=(1, 1, 1))
            try:
                page.apply_redactions(images=fitz.PDF_REDACT_IMAGE_NONE)
            except Exception:
                page.apply_redactions()
    if replacements == 0:
        doc.close()
        return jsonify({"error": "That line was not found in the "
                                 "PDF. Copy the line exactly as it "
                                 "is written in the PDF."}), 400
    buffer = io.BytesIO()
    doc.save(buffer, garbage=3, deflate=True)
    doc.close()
    buffer.seek(0)
    base = re.sub(r"[^A-Za-z0-9 _-]", "",
                  os.path.splitext(uploads[0].filename)[0]).strip()
    response = send_file(
        buffer, as_attachment=True,
        download_name=(base or "saarthi") + "-edited.pdf",
        mimetype="application/pdf",
    )
    response.headers["X-Saarthi-Replacements"] = str(replacements)
    return response


# =====================================================
# WEB PUSH REMINDERS (closed-page notifications)
# The browser subscribes once (pushManager), the server
# keeps the subscription and, at the reminder time, sends
# a Web Push message. The service worker (static/sw.js)
# shows the notification even when the Saarthi page/tab
# is closed, as long as the server is running and the
# browser can reach its push service.
# Needs one install:  pip install pywebpush
# VAPID keys are generated on first use and stored in
# vapid.json next to app.py (private key stays local,
# never share that file).
# =====================================================

import json as _json
import base64 as _base64
import threading as _threading

_PUSH_BASE_DIR = os.path.dirname(os.path.abspath(__file__))
_VAPID_FILE = os.path.join(_PUSH_BASE_DIR, "vapid.json")
_PUSH_SUBS_FILE = os.path.join(_PUSH_BASE_DIR, "push_subscriptions.json")
_PUSH_REMINDERS_FILE = os.path.join(_PUSH_BASE_DIR, "scheduled_reminders.json")
_push_lock = _threading.Lock()
_push_timers = {}


def _push_read_json(path, default):
    try:
        with open(path, "r", encoding="utf-8") as handle:
            return _json.load(handle)
    except Exception:
        return default


def _push_write_json(path, data):
    try:
        with open(path, "w", encoding="utf-8") as handle:
            _json.dump(data, handle, ensure_ascii=False, indent=2)
    except Exception as error:
        print("Push file save error:", error)


def _get_vapid_keys():
    """Return (private_pem_str, public_key_b64url) or (None, error)."""
    saved = _push_read_json(_VAPID_FILE, {})
    if saved.get("private_pem") and saved.get("public_key"):
        return saved["private_pem"], saved["public_key"]
    try:
        from py_vapid import Vapid01
        from cryptography.hazmat.primitives import serialization
    except ImportError:
        return None, "pywebpush is not installed. Run: pip install pywebpush"
    vapid = Vapid01()
    vapid.generate_keys()
    private_pem = vapid.private_pem().decode("utf-8")
    raw_public = vapid.public_key.public_bytes(
        serialization.Encoding.X962,
        serialization.PublicFormat.UncompressedPoint,
    )
    public_key = _base64.urlsafe_b64encode(raw_public).rstrip(b"=").decode("ascii")
    _push_write_json(_VAPID_FILE, {
        "private_pem": private_pem,
        "public_key": public_key,
    })
    return private_pem, public_key


def _load_push_subscriptions():
    subs = _push_read_json(_PUSH_SUBS_FILE, [])
    return subs if isinstance(subs, list) else []


def _windows_toast_fallback(task):
    """Last-resort local toast on the Windows laptop itself."""
    if os.name != "nt":
        return False
    try:
        import subprocess
        safe = task.replace("'", "''").replace('"', "'")
        script = (
            "[Windows.UI.Notifications.ToastNotificationManager, "
            "Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null; "
            "$template = [Windows.UI.Notifications.ToastNotificationManager]::"
            "GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02); "
            "$texts = $template.GetElementsByTagName('text'); "
            "$texts.Item(0).AppendChild($template.CreateTextNode('Saarthi AI Reminder')) | Out-Null; "
            "$texts.Item(1).AppendChild($template.CreateTextNode('"
            + safe + "')) | Out-Null; "
            "$toast = [Windows.UI.Notifications.ToastNotification]::new($template); "
            "[Windows.UI.Notifications.ToastNotificationManager]::"
            "CreateToastNotifier('Saarthi AI').Show($toast)"
        )
        subprocess.Popen(
            ["powershell", "-NoProfile", "-Command", script],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        return True
    except Exception as error:
        print("Windows toast fallback error:", error)
        return False


def _send_push_reminder(task):
    """Send the reminder to every subscribed browser."""
    private_pem, public_or_error = _get_vapid_keys()
    sent = 0
    if private_pem:
        try:
            from pywebpush import webpush, WebPushException
            from py_vapid import Vapid01
        except ImportError:
            print("pywebpush missing. Run: pip install pywebpush")
            webpush = None
        if webpush:
            vapid = Vapid01.from_pem(private_pem.encode("utf-8"))
            payload = _json.dumps({
                "title": "Saarthi AI Reminder",
                "body": task,
                "url": "/",
            }, ensure_ascii=False)
            subs = _load_push_subscriptions()
            alive = []
            for sub in subs:
                try:
                    webpush(
                        subscription_info=sub,
                        data=payload,
                        vapid_private_key=vapid,
                        vapid_claims={"sub": "mailto:saarthi-ai@localhost"},
                        ttl=3600,
                    )
                    sent += 1
                    alive.append(sub)
                except WebPushException as error:
                    status = getattr(getattr(error, "response", None),
                                     "status_code", None)
                    print("Web push failed:", status, error)
                    # 404/410 = subscription dead, drop it.
                    if status not in (404, 410):
                        alive.append(sub)
                except Exception as error:
                    print("Web push error:", error)
                    alive.append(sub)
            if len(alive) != len(subs):
                _push_write_json(_PUSH_SUBS_FILE, alive)
    if not sent:
        _windows_toast_fallback(task)
    return sent


def _fire_scheduled_reminder(reminder_id, task):
    with _push_lock:
        _push_timers.pop(reminder_id, None)
        saved = _push_read_json(_PUSH_REMINDERS_FILE, [])
        _push_write_json(_PUSH_REMINDERS_FILE, [
            item for item in saved if item.get("id") != reminder_id
        ])
    _send_push_reminder(task)


def _arm_reminder_timer(reminder_id, task, timestamp_ms):
    delay = max(0.0, timestamp_ms / 1000.0 - time.time())
    timer = _threading.Timer(
        delay, _fire_scheduled_reminder, args=(reminder_id, task))
    timer.daemon = True
    timer.start()
    with _push_lock:
        _push_timers[reminder_id] = timer
    return delay


def _restore_scheduled_reminders():
    """Re-arm future reminders after a server restart."""
    saved = _push_read_json(_PUSH_REMINDERS_FILE, [])
    now_ms = time.time() * 1000
    future = []
    for item in saved if isinstance(saved, list) else []:
        if item.get("timestamp", 0) > now_ms:
            future.append(item)
            _arm_reminder_timer(item["id"], item["task"], item["timestamp"])
    _push_write_json(_PUSH_REMINDERS_FILE, future)


@app.route("/manifest.json")
def pwa_manifest():
    from flask import send_from_directory
    response = send_from_directory(
        os.path.join(_BASE_DIR, "static"), "manifest.json",
        mimetype="application/manifest+json",
    )
    response.headers["Cache-Control"] = "no-cache"
    return response


@app.route("/sw.js")
def service_worker():
    from flask import send_from_directory
    response = send_from_directory(
        os.path.join(_PUSH_BASE_DIR, "static"), "sw.js",
        mimetype="application/javascript",
    )
    response.headers["Service-Worker-Allowed"] = "/"
    response.headers["Cache-Control"] = "no-cache"
    return response


@app.route("/push-public-key")
def push_public_key():
    private_pem, public_or_error = _get_vapid_keys()
    if not private_pem:
        return jsonify({"error": public_or_error}), 500
    return jsonify({"publicKey": public_or_error})


@app.route("/push-subscribe", methods=["POST"])
def push_subscribe():
    data = request.get_json(silent=True) or {}
    subscription = data.get("subscription") or data
    if not subscription.get("endpoint"):
        return jsonify({"error": "Missing push subscription endpoint."}), 400
    with _push_lock:
        subs = [s for s in _load_push_subscriptions()
                if s.get("endpoint") != subscription["endpoint"]]
        subs.append(subscription)
        _push_write_json(_PUSH_SUBS_FILE, subs)
    return jsonify({"ok": True, "subscriptions": len(subs)})


@app.route("/schedule-reminder", methods=["POST"])
def schedule_reminder():
    data = request.get_json(silent=True) or {}
    task = str(data.get("task") or "").strip()
    timestamp = data.get("timestamp")
    if not task or not isinstance(timestamp, (int, float)):
        return jsonify({"error": "Send task and timestamp (milliseconds)."}), 400
    reminder_id = str(data.get("id") or uuid.uuid4())
    with _push_lock:
        saved = _push_read_json(_PUSH_REMINDERS_FILE, [])
        saved = [i for i in saved if i.get("id") != reminder_id]
        saved.append({"id": reminder_id, "task": task,
                      "timestamp": timestamp})
        _push_write_json(_PUSH_REMINDERS_FILE, saved)
    delay = _arm_reminder_timer(reminder_id, task, timestamp)
    return jsonify({"ok": True, "id": reminder_id,
                    "firesInSeconds": round(delay)})


_restore_scheduled_reminders()


# =====================================================
# RUN SERVER
# =====================================================

if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    app.run(host="0.0.0.0", port=port)
