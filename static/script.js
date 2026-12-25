console.log("Saarthi script v2026-12-25-help-english");
// Coalesce decorator scans: many blocks watch the chat and
// each append triggers the others. Running every scan on
// every mutation saturates the page on long history chats,
// so scans are merged and run once when the browser is idle.
window.saarthiCoalesced = function (fn) {
    let scheduled = false;
    return function () {
        if (scheduled) return;
        scheduled = true;
        const run = function () {
            scheduled = false;
            try { fn(); } catch (error) { console.error(error); }
        };
        if (window.requestIdleCallback) {
            requestIdleCallback(run, { timeout: 1200 });
        } else {
            setTimeout(run, 300);
        }
    };
};

// =====================================================
// PER-USER HISTORY, MEMORY, NOTES AND PLANNER
// IMPORTANT: Keep this block at the very top of script.js
// =====================================================

(function () {
    let userKey = "guest";
    try {
        const xhr = new XMLHttpRequest();
        xhr.open("GET", "/me", false);
        xhr.send();
        const me = JSON.parse(xhr.responseText || "{}");
        userKey = (me.email || me.name || "guest")
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "_");
    } catch (error) {
        userKey = "guest";
    }

    const scopedKeys = [
        "saarthi_ai_history",
        "saarthi_long_memory",
        "saarthi_pinned_chats",
        "saarthi_study_planner",
        "saarthi_saved_notes"
    ];

    const originalGet = Storage.prototype.getItem;
    const originalSet = Storage.prototype.setItem;
    const originalRemove = Storage.prototype.removeItem;

    function realKey(key) {
        return scopedKeys.includes(key)
            ? key + "__" + userKey
            : key;
    }

    Storage.prototype.getItem = function (key) {
        return originalGet.call(this, realKey(key));
    };
    Storage.prototype.setItem = function (key, value) {
        return originalSet.call(this, realKey(key), value);
    };
    Storage.prototype.removeItem = function (key) {
        return originalRemove.call(this, realKey(key));
    };
})();


// =====================================================
// SAARTHI AI - COMPLETE JAVASCRIPT
// =====================================================

let currentChat = [];
let currentChatId = null;

const HISTORY_KEY = "saarthi_ai_history";

// =====================================================
// CHAT HISTORY ORDER - MOST RECENT FIRST
// Every chat carries updatedAt (ms). Saving a message or
// opening a chat refreshes it and moves that chat to the
// top, so Recents always shows the latest chat first.
// Old entries without updatedAt fall back to their saved
// date string, then to a timestamp-like id.
// =====================================================

function saarthiParseChatDate(value) {
    if (typeof value === "number" && isFinite(value)) {
        return value > 100000000000 ? value : 0;
    }
    if (!value || typeof value !== "string") return 0;
    const text = value.trim();
    // Numeric timestamp saved as a string.
    if (/^\d{12,}$/.test(text)) return Number(text);
    // Day/month/year or month/day/year, with optional time.
    const parts = text.match(
        /^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})(?:,?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([aApP][mM])?)?/
    );
    if (parts) {
        let first = Number(parts[1]);
        let second = Number(parts[2]);
        let year = Number(parts[3]);
        if (year < 100) year += 2000;
        // Indian locale writes day first; only swap when the
        // second part cannot be a month.
        let day = first;
        let month = second;
        if (second > 12 && first <= 12) {
            month = first;
            day = second;
        }
        let hour = Number(parts[4] || 0);
        const minute = Number(parts[5] || 0);
        const secondOfMinute = Number(parts[6] || 0);
        const meridiem = (parts[7] || "").toLowerCase();
        if (meridiem === "pm" && hour < 12) hour += 12;
        if (meridiem === "am" && hour === 12) hour = 0;
        const time = new Date(
            year, month - 1, day, hour, minute, secondOfMinute
        ).getTime();
        return isNaN(time) ? 0 : time;
    }
    const parsed = Date.parse(text);
    return isNaN(parsed) ? 0 : parsed;
}

function saarthiChatUpdatedAt(chat) {
    if (!chat) return 0;
    return saarthiParseChatDate(chat.updatedAt) ||
        saarthiParseChatDate(chat.updated_at) ||
        saarthiParseChatDate(chat.lastUpdated) ||
        saarthiParseChatDate(chat.date) ||
        saarthiParseChatDate(chat.createdAt) ||
        saarthiParseChatDate(chat.id) ||
        0;
}

// Returns a new array, newest first. Chats with no usable
// timestamp keep their existing relative order at the end.
function saarthiSortHistory(history) {
    return (Array.isArray(history) ? history : [])
        .map(function (chat, index) {
            return {
                chat: chat,
                index: index,
                time: saarthiChatUpdatedAt(chat)
            };
        })
        .sort(function (a, b) {
            if (b.time !== a.time) return b.time - a.time;
            return a.index - b.index;
        })
        .map(function (entry) { return entry.chat; });
}



// =====================================================
// FEMALE VOICE FOR ALL SPOKEN REPLIES
// Voice Chat, Listen and reminders all speak in a female
// voice. The picker matches the reply language first,
// prefers known female voice names, and avoids male ones.
// =====================================================

const SAARTHI_FEMALE_VOICE_NAMES = [
    "heera", "kalpana", "swara", "veena", "lekha",
    "sangeeta", "ananya", "aarohi", "kavya", "meera",
    "neerja", "shruti", "aditi", "priya", "riya",
    "zira", "aria", "jenny", "sara", "samantha",
    "karen", "moira", "fiona", "tessa",
    "female", "woman"
];

const SAARTHI_MALE_VOICE_NAMES = [
    "hemant", "ravi", "prabhat", "madhur", "david",
    "mark", "james", "guy", "christopher", "eric",
    "brian", "ryan", "george", "daniel", "alex",
    "male", "man"
];

function saarthiVoiceNameHas(voice, names) {
    const name = String((voice && voice.name) || "").toLowerCase();
    return names.some(function (item) {
        return name.includes(item);
    });
}

function pickSaarthiFemaleVoice(lang) {
    if (!window.speechSynthesis) return null;
    const voices = speechSynthesis.getVoices() || [];
    if (!voices.length) return null;

    const wanted = String(lang || "en-IN").toLowerCase();
    const wantedBase = wanted.split("-")[0];

    function score(voice) {
        const voiceLang = String(voice.lang || "")
            .toLowerCase().replace("_", "-");
        const name = String(voice.name || "").toLowerCase();
        let points = 0;

        if (voiceLang === wanted) points += 60;
        else if (voiceLang.startsWith(wantedBase)) points += 45;
        else if (wantedBase === "hi" && voiceLang.startsWith("en-in")) {
            points += 8;
        }

        if (saarthiVoiceNameHas(voice, SAARTHI_FEMALE_VOICE_NAMES)) {
            points += 50;
        }
        if (/google|natural|neural|online/.test(name)) points += 8;
        if (voice.default) points += 2;
        return points;
    }

    const ranked = voices
        .filter(function (voice) {
            return !saarthiVoiceNameHas(
                voice, SAARTHI_MALE_VOICE_NAMES
            ) || saarthiVoiceNameHas(
                voice, SAARTHI_FEMALE_VOICE_NAMES
            );
        })
        .sort(function (a, b) { return score(b) - score(a); });

    return ranked[0] || voices[0] || null;
}

function applySaarthiFemaleVoice(utterance) {
    if (!utterance) return utterance;
    // Story characters keep their own pitch, speed and
    // male/female voice; do not flatten them here.
    if (utterance.__saarthiStoryVoice) return utterance;
    const text = String(utterance.text || "");
    const lang = utterance.lang ||
        (/[\u0900-\u097F]/.test(text) ? "hi-IN" : "en-IN");
    const voice = pickSaarthiFemaleVoice(lang);
    if (voice) {
        utterance.voice = voice;
        const voiceLang = String(voice.lang || "")
            .toLowerCase().replace("_", "-");
        if (voiceLang &&
                !voiceLang.startsWith(lang.toLowerCase().split("-")[0])) {
            utterance.lang = voice.lang;
        } else if (!utterance.lang) {
            utterance.lang = lang;
        }
    }
    utterance.pitch = 1.1;
    if (!utterance.rate || utterance.rate > 1) utterance.rate = 0.98;
    return utterance;
}

// Safety net: every spoken reply goes through the female
// voice picker, including any future speech feature.
if (window.speechSynthesis && !window.__saarthiFemaleVoice) {
    window.__saarthiFemaleVoice = true;
    const speakWithFemaleVoice =
        speechSynthesis.speak.bind(speechSynthesis);
    speechSynthesis.speak = function (utterance) {
        applySaarthiFemaleVoice(utterance);
        speakWithFemaleVoice(utterance);
    };
    // Load the voice list early; browsers fill it async.
    speechSynthesis.getVoices();
    if (typeof speechSynthesis.addEventListener === "function") {
        speechSynthesis.addEventListener("voiceschanged", function () {
            speechSynthesis.getVoices();
        });
    }
}


// =====================================================
// PAGE LOAD
// =====================================================

document.addEventListener("DOMContentLoaded", function () {

    loadHistory();
    setupImagePreview();
    setupEnterKey();

});



// =====================================================
// FILE CARDS (PPT / REPORT / EXCEL) + HISTORY RESTORE
// The structured card data is saved inside the chat
// history entry, so reopening an old chat shows the
// compact file card again instead of plain written text.
// Download buttons regenerate the file from the backend.
// =====================================================

// File-card colours must follow the theme. The dark-mode
// text fix forces message text white, so the card needs
// its own dark background or the file name disappears.
function ensureSaarthiFileCardStyle() {
    if (document.getElementById("saarthi-file-card-style")) return;
    const style = document.createElement("style");
    style.id = "saarthi-file-card-style";
    style.textContent = `
        .message.bot .saarthi-file-card {
            background: #f8fafc !important;
            border: 1px solid #cbd5e1 !important;
            border-radius: 14px;
            padding: 12px 14px;
            max-width: 560px;
            box-sizing: border-box;
            cursor: pointer;
        }
        .message.bot .saarthi-file-card-link {
            background: transparent !important;
            border: none !important;
            color: #111827 !important;
        }
        .message.bot .saarthi-file-name { color: #111827 !important; min-width: 0; }
        .message.bot .saarthi-file-size { color: #64748b !important; }
        .message.bot .saarthi-file-badge { color: #ffffff !important; }
        .saarthi-file-action-btn {
            border: 1px solid #cbd5e1 !important;
            background: #ffffff !important;
            color: #111827 !important;
            border-radius: 999px; padding: 8px 14px;
            font-weight: 700; cursor: pointer; font-size: 13px;
        }
        .saarthi-file-action-btn:hover { background: #eff6ff !important; }
        body.saarthi-dark .saarthi-file-action-btn {
            background: #1e293b !important;
            border-color: #475569 !important;
            color: #f8fafc !important;
        }
        body.saarthi-dark .saarthi-file-action-btn:hover {
            background: #334155 !important;
        }
        body.saarthi-dark .message.bot .saarthi-file-card {
            background: #0f172a !important;
            border-color: #475569 !important;
        }
        body.saarthi-dark .message.bot .saarthi-file-card-link {
            background: transparent !important;
            border: none !important;
            color: #f8fafc !important;
        }
        body.saarthi-dark .message.bot .saarthi-file-name {
            color: #f8fafc !important;
        }
        body.saarthi-dark .message.bot .saarthi-file-size {
            color: #94a3b8 !important;
        }
        body.saarthi-dark .saarthi-pdf-chip {
            background: #1e293b !important;
            border-color: #475569 !important;
            color: #f8fafc !important;
        }
        /* File cards show no buttons; actions live in the
           opened viewer. Hide generic Copy/Download/Listen. */
        .message.bot.saarthi-has-file-card > .saarthi-copy-btn,
        .message.bot.saarthi-has-file-card > .saarthi-download-btn,
        .message.bot.saarthi-has-file-card > .saarthi-menu-wrap,
        .message.bot.saarthi-has-file-card > .saarthi-listen-wrap {
            display: none !important;
        }
        /* Normal answer buttons in dark mode */
        body.saarthi-dark .saarthi-copy-btn,
        body.saarthi-dark .saarthi-download-btn,
        body.saarthi-dark .saarthi-listen-btn {
            background: #334155 !important;
            color: #f1f5f9 !important;
            border: 1px solid #475569 !important;
        }
        body.saarthi-dark .saarthi-copy-btn:hover,
        body.saarthi-dark .saarthi-download-btn:hover,
        body.saarthi-dark .saarthi-listen-btn:hover {
            background: #475569 !important;
        }
        body.saarthi-dark .saarthi-menu-list {
            background: #1e293b !important;
            border-color: #475569 !important;
        }
        body.saarthi-dark .saarthi-menu-list button {
            color: #f1f5f9 !important;
        }
        body.saarthi-dark .saarthi-menu-list button:hover {
            background: #334155 !important;
        }
        /* In-chat file viewer: clicking a file card opens the
           file inside this modal. */
        .saarthi-file-viewer-overlay {
            position: fixed; inset: 0; z-index: 100000;
            background: rgba(2, 6, 23, 0.72);
            display: flex; align-items: center; justify-content: center;
            padding: 18px; box-sizing: border-box;
        }
        .saarthi-file-viewer {
            background: #ffffff; color: #111827;
            width: min(920px, 100%); height: min(92vh, 980px);
            border-radius: 16px; overflow: hidden;
            display: flex; flex-direction: column;
            box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45);
        }
        .saarthi-file-viewer-head {
            display: flex; align-items: center; gap: 10px;
            padding: 12px 14px; border-bottom: 1px solid #e2e8f0;
        }
        .saarthi-file-viewer-name {
            font-weight: 700; flex: 1; min-width: 0;
            overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
        }
        .saarthi-file-viewer-close {
            border: 1px solid #cbd5e1; background: #ffffff; color: #111827;
            border-radius: 999px; width: 36px; height: 36px;
            font-size: 16px; font-weight: 700; cursor: pointer; flex: none;
        }
        .saarthi-file-viewer-body {
            flex: 1; min-height: 0; background: #e2e8f0;
            display: flex; align-items: center; justify-content: center;
        }
        .saarthi-file-viewer-body iframe {
            width: 100%; height: 100%; border: none; background: #ffffff;
        }
        .saarthi-file-viewer-status {
            color: #334155; font-weight: 600; padding: 24px; text-align: center;
        }
        body.saarthi-dark .saarthi-file-viewer {
            background: #0f172a; color: #f8fafc;
        }
        body.saarthi-dark .saarthi-file-viewer-head {
            border-color: #334155;
        }
        body.saarthi-dark .saarthi-file-viewer-close {
            background: #1e293b; border-color: #475569; color: #f8fafc;
        }
        body.saarthi-dark .saarthi-file-viewer-body { background: #1e293b; }
        body.saarthi-dark .saarthi-file-viewer-status { color: #cbd5e1; }
        @media (max-width: 640px) {
            .saarthi-file-viewer-overlay { padding: 0; }
            .saarthi-file-viewer {
                width: 100%; height: 100dvh; border-radius: 0;
            }
        }
    `;
    document.head.appendChild(style);
}
if (document.head) ensureSaarthiFileCardStyle();
document.addEventListener("DOMContentLoaded", ensureSaarthiFileCardStyle);


// =====================================================
// FILE MARKER SAFETY + MAKING PLACEHOLDER
// The model sometimes wraps file content in a raw
// [FILE:{...}] marker. That marker must never be shown
// to the user; its content is reused as document text.
// =====================================================
function parseSaarthiMarkerString(raw, start) {
    // Parse a JSON-like string; tolerates literal newlines
    // inside it, which strict JSON.parse rejects.
    let out = "";
    let i = start + 1;
    const escapes = { n: "\n", t: "\t", r: "\r", b: "\b",
        f: "\f", "/": "/", "\\": "\\", '"': '"', "'": "'" };
    while (i < raw.length) {
        const ch = raw[i];
        if (ch === "\\" && i + 1 < raw.length) {
            const nxt = raw[i + 1];
            if (nxt === "u" && i + 5 < raw.length) {
                const code = parseInt(raw.slice(i + 2, i + 6), 16);
                if (!isNaN(code)) {
                    out += String.fromCharCode(code);
                    i += 6;
                    continue;
                }
            }
            out += (nxt in escapes) ? escapes[nxt] : nxt;
            i += 2;
        } else if (ch === '"') {
            return { value: out, end: i + 1 };
        } else {
            out += ch;
            i++;
        }
    }
    return { value: out, end: i };
}
function saarthiMarkerConfig(raw) {
    try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") return parsed;
    } catch (e) {}
    const cfg = {};
    ["content", "filename", "format"].forEach(function (key) {
        const match = raw.match(
            new RegExp('"' + key + '"\\s*:\\s*"'));
        if (match) {
            cfg[key] = parseSaarthiMarkerString(
                raw, match.index + match[0].length - 1).value;
        }
    });
    return cfg;
}
function extractSaarthiFileMarkers(text) {
    let out = String(text || "");
    const found = [];
    const startRe = /\[\s*FILE\s*:/i;
    let guard = 0;
    while (guard++ < 10) {
        const match = out.match(startRe);
        if (!match) break;
        const start = match.index;
        let i = start + match[0].length;
        while (i < out.length && /\s/.test(out[i])) i++;
        let cfg = null;
        let end = -1;
        if (out[i] === "{") {
            let depth = 0, inStr = false, esc = false;
            for (let j = i; j < out.length; j++) {
                const ch = out[j];
                if (inStr) {
                    if (esc) esc = false;
                    else if (ch === "\\") esc = true;
                    else if (ch === '"') inStr = false;
                } else if (ch === '"') inStr = true;
                else if (ch === "{") depth++;
                else if (ch === "}") {
                    depth--;
                    if (depth === 0) {
                        cfg = saarthiMarkerConfig(out.slice(i, j + 1));
                        end = j + 1;
                        while (end < out.length &&
                                /\s/.test(out[end])) end++;
                        if (out[end] === "]") end++;
                        break;
                    }
                }
            }
            if (end === -1) {
                // Unclosed marker: drop it to the end.
                cfg = saarthiMarkerConfig(out.slice(i));
                end = out.length;
            }
        } else {
            const close = out.indexOf("]", i);
            end = close === -1 ? out.length : close + 1;
        }
        if (cfg && Object.keys(cfg).length) found.push(cfg);
        let before = out.slice(0, start)
            .replace(/```[a-zA-Z]*\s*$/, "").trim();
        let after = out.slice(end).trim().replace(/^```\s*/, "").trim();
        out = [before, after].filter(Boolean).join("\n\n");
    }
    return { text: out.trim(), markers: found };
}
// =====================================================
// GENERATED IMAGES
// The model may reply with an image marker holding a
// short English prompt. That raw marker must
// never be shown: it is turned into a real image here.
// Clear image requests typed by the user are also
// handled directly, without waiting for the model.
// =====================================================

function extractSaarthiImageMarkers(text) {
    const raw = String(text || "");
    const prompts = [];
    let out = raw.replace(
        /\[\s*IMAGE\s*:\s*([^\]]+)\]/gi,
        function (match, prompt) {
            const clean = String(prompt || "")
                .replace(/^["']|["']$/g, "").trim();
            if (clean) prompts.push(clean);
            return " ";
        }
    );
    // An unclosed marker at the end is still a marker:
    // use its prompt and drop the raw text.
    const unclosed = out.match(/\[\s*IMAGE\s*:\s*([^\]\n]+)$/i);
    if (unclosed) {
        const clean = unclosed[1].replace(/^["']|["']$/g, "").trim();
        if (clean) prompts.push(clean);
        out = out.slice(0, unclosed.index);
    }
    out = out
        .replace(/```[a-zA-Z]*\s*```/g, " ")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    return { text: out, prompts: prompts };
}

// Same-language mirroring: the language and script of
// the user's own message decide the reply language.
// English in, English out. Roman Hinglish in, Roman
// Hinglish out (never Devanagari). Devanagari in,
// Devanagari out. A saved Settings language is only a
// fallback for very short or ambiguous messages.
function detectSaarthiMessageLanguage(text) {
    const value = String(text || "");
    const lower = " " + value.toLowerCase()
        .replace(/\s+/g, " ") + " ";

    // An explicit language request in the message wins.
    if (/\b(in|me|mein|main)\s+(english|angrezi)\b|\b(english|angrezi)\s+(me|mein|main)\b/.test(lower)) {
        return { code: "en", label: "English only" };
    }
    if (/\b(in|me|mein|main)\s+(hindi)\b|\bhindi\s+(me|mein|main)\b/.test(lower)) {
        return { code: "devanagari",
            label: "Hindi written in Devanagari script" };
    }
    if (/\b(in|me|mein|main)\s+(hinglish|roman hindi)\b|\b(hinglish|roman hindi)\s+(me|mein|main)\b/.test(lower)) {
        return { code: "hinglish",
            label: "Hindi written in Roman script (Hinglish), " +
                "never Devanagari script" };
    }
    if (/\b(in|me|mein|main)\s+bhojpuri\b|\bbhojpuri\s+(me|mein|main)\b/.test(lower)) {
        return { code: "bhojpuri",
            label: "Bhojpuri in the same script as my message" };
    }

    if (/[\u0900-\u097F]/.test(value)) {
        return { code: "devanagari",
            label: "Hindi written in Devanagari script" };
    }
    if (/[\u0980-\u09FF\u0B80-\u0BFF\u0C00-\u0C7F\u0A80-\u0AFF\u0C80-\u0CFF\u0D00-\u0D7F\u0A00-\u0A7F\u0B00-\u0B7F\u0D80-\u0DFF\u0600-\u06FF\u0400-\u04FF\u3040-\u30FF\uAC00-\uD7AF\u4E00-\u9FFF]/.test(value)) {
        return { code: "other",
            label: "the same language and script as my message" };
    }
    if (/\b(ka haal ba|kaise bani|tohara|hamra|thik ba|kaha ba|ka karat|bani|baani|kaise baadu|kaisan ba)\b/.test(lower)) {
        return { code: "bhojpuri",
            label: "Bhojpuri written in Roman script, " +
                "never Devanagari script" };
    }
    if (/\b(kya|kaise|kaisa|kaisi|kyun|kyo|hai|hain|ho|hu|hun|mera|meri|mere|mujhe|tum|aap|nahi|karna|karo|kar|karke|kar do|kar ke do|chahiye|chaiye|batao|bata|samjhao|samjha|likho|banao|bana|banakar|bana do|bna do|de do|dedo|bhej|bhej do|dikhao|tasveer|tasvir|aaj|kal|abhi|bhi|aur|lekin|matlab|padhai|padhna|jana|khana|paani|ghar|dost|bhai|theek|thik|achha|accha|bahut|ye|yeh|wo|woh|mein|ek|ki|ka|ke|ko|wala|wali|raha|rahi|gaya|gayi|hoga|hogi|sakta|sakti|bolo|suno|namaste|shukriya|dhanyavaad|gaon|pahad)\b/.test(lower)) {
        return { code: "hinglish",
            label: "Hindi written in Roman script (Hinglish), " +
                "never Devanagari script" };
    }
    if (/[A-Za-z]/.test(value)) {
        return { code: "en", label: "English only" };
    }
    return { code: "ambiguous",
        label: "the same language as my message" };
}

// Global language helpers. The fetch wrapper that adds the
// language rule runs before the AUTO LANGUAGE block below,
// so detectLanguage and LANGUAGE_NAMES must exist at top
// level, not only inside that later block.
const LANGUAGE_NAMES = {
    "auto": "Auto Detect",
    "hi-IN": "Hindi",
    "bho-IN": "Bhojpuri",
    "mai-IN": "Maithili",
    "en-IN": "English",
    "bn-IN": "Bengali",
    "ta-IN": "Tamil",
    "te-IN": "Telugu",
    "mr-IN": "Marathi",
    "gu-IN": "Gujarati",
    "kn-IN": "Kannada",
    "ml-IN": "Malayalam",
    "pa-IN": "Punjabi",
    "ur-IN": "Urdu",
    "or-IN": "Odia",
    "as-IN": "Assamese",
    "ne-NP": "Nepali",
    "sa-IN": "Sanskrit",
    "kok-IN": "Konkani",
    "doi-IN": "Dogri",
    "ks-IN": "Kashmiri",
    "sd-IN": "Sindhi",
    "mni-IN": "Manipuri",
    "brx-IN": "Bodo",
    "sat-IN": "Santali",
    "si-LK": "Sinhala",
    "es-ES": "Spanish",
    "fr-FR": "French",
    "de-DE": "German",
    "it-IT": "Italian",
    "pt-BR": "Portuguese",
    "ru-RU": "Russian",
    "ja-JP": "Japanese",
    "ko-KR": "Korean",
    "zh-CN": "Chinese",
    "ar-SA": "Arabic"
};

function detectLanguage(text) {
    const value = String(text || "");
    const lower = " " + value.toLowerCase() + " ";

    // Other scripts keep their own language.
    if (/[\u0980-\u09FF]/.test(value)) return "Bengali";
    if (/[\u0B80-\u0BFF]/.test(value)) return "Tamil";
    if (/[\u0C00-\u0C7F]/.test(value)) return "Telugu";
    if (/[\u0A80-\u0AFF]/.test(value)) return "Gujarati";
    if (/[\u0C80-\u0CFF]/.test(value)) return "Kannada";
    if (/[\u0D00-\u0D7F]/.test(value)) return "Malayalam";
    if (/[\u0A00-\u0A7F]/.test(value)) return "Punjabi";
    if (/[\u0B00-\u0B7F]/.test(value)) return "Odia";
    if (/[\u0D80-\u0DFF]/.test(value)) return "Sinhala";
    if (/[\u0600-\u06FF]/.test(value)) return "Urdu or Arabic";
    if (/[\u0400-\u04FF]/.test(value)) return "Russian";
    if (/[\u3040-\u30FF]/.test(value)) return "Japanese";
    if (/[\uAC00-\uD7AF]/.test(value)) return "Korean";
    if (/[\u4E00-\u9FFF]/.test(value)) return "Chinese";
    if (/\b(hola|gracias|buenos dias|por favor)\b/.test(lower)) return "Spanish";
    if (/\b(bonjour|merci|pourquoi)\b/.test(lower)) return "French";
    if (/\b(hallo|danke|warum|ich)\b/.test(lower)) return "German";
    if (/\b(ciao|grazie|come stai)\b/.test(lower)) return "Italian";
    if (/\b(obrigado|bom dia)\b/.test(lower)) return "Portuguese";

    // English, Roman Hinglish, Bhojpuri and Devanagari
    // are decided by the message itself, exactly.
    return detectSaarthiMessageLanguage(value).label;
}
window.detectLanguage = detectLanguage;
window.LANGUAGE_NAMES = LANGUAGE_NAMES;

function saarthiImageCaptionFor(text) {
    // Image captions are always in English, whatever
    // language the request was written in.
    return "Here is your image:";
}

function saarthiEnhanceImagePrompt(prompt) {
    let text = String(prompt || "beautiful artwork").trim();
    // Animated/cartoon requests keep their own style:
    // photorealistic wording would fight the style the
    // user actually asked for.
    const styled = /\b(animated|animation|cartoon|anime|pixar|disney|pixel art|illustration|painting|drawing|sketch)\b/i
        .test(text);
    if (!styled && !/photorealistic/i.test(text)) {
        text += ", photorealistic";
    }
    if (!/ultra detailed/i.test(text)) {
        text += ", ultra detailed";
    }
    if (!/sharp focus/i.test(text)) {
        text += ", sharp focus";
    }
    if (!styled && !/natural light/i.test(text)) {
        text += ", natural light";
    }
    text += ", fresh vibrant colors, crisp details, " +
        "high resolution, no text, no watermark";
    return text;
}

function saarthiGeneratedImageUrl(prompt, seed, size, model) {
    // Still images: 1024px flux for fresh, sharp quality.
    // Videos pass 768px + "turbo" (fast mode) so creation
    // takes seconds instead of waiting on a big image.
    const px = size || 1024;
    const useModel = model || "flux";
    const useSeed = (seed === undefined || seed === null)
        ? Math.floor(Math.random() * 1000000000) : seed;
    return "https://image.pollinations.ai/prompt/" +
        encodeURIComponent(saarthiEnhanceImagePrompt(prompt)) +
        "?width=" + px + "&height=" + px +
        "&model=" + useModel + "&nologo=true&seed=" +
        encodeURIComponent(useSeed);
}

// The image service prints its name along the bottom edge.
// Crop the bottom 9% away so the name never shows, in the
// chat or in the downloaded file.
const SAARTHI_GENERATED_IMAGE_CROP = 0.91;

async function saarthiCropGeneratedImageBlob(src) {
    // force-cache: reuse the loaded image instead of
    // spending another rate-limited request on it.
    const res = await fetch(src, { cache: "force-cache" });
    if (!res.ok) throw new Error("download failed");
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    try {
        const img = await new Promise(function (resolve, reject) {
            const image = new Image();
            image.onload = function () { resolve(image); };
            image.onerror = reject;
            image.src = objectUrl;
        });
        const width = img.naturalWidth;
        const height = Math.max(1, Math.floor(
            img.naturalHeight * SAARTHI_GENERATED_IMAGE_CROP));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        canvas.getContext("2d").drawImage(
            img, 0, 0, width, height, 0, 0, width, height);
        const cropped = await new Promise(function (resolve) {
            canvas.toBlob(resolve, "image/jpeg", 0.95);
        });
        if (!cropped) throw new Error("crop failed");
        return cropped;
    } finally {
        URL.revokeObjectURL(objectUrl);
    }
}

async function saarthiCroppedGeneratedImageUrl(src) {
    const blob = await saarthiCropGeneratedImageBlob(src);
    return URL.createObjectURL(blob);
}

function saarthiImageProgressText(langText, seconds) {
    // Image progress is always in English, whatever
    // language the request was written in.
    const shown = seconds > 0 ? " " + seconds + "s" : "";
    return "Generating image..." + shown;
}

// The free image service allows one image every 45
// seconds. Asking sooner returns a "Free limit reached"
// placeholder picture instead of the requested subject,
// so every request waits its turn: requests run one at
// a time through this queue, at least 46 seconds apart,
// counting the wait down on screen. The last request
// time is kept in localStorage so a page refresh (or a
// second tab) cannot jump the queue either.
const SAARTHI_IMAGE_MIN_GAP_MS = 46000;
const SAARTHI_IMAGE_LAST_KEY =
    "saarthi_last_image_generation_at";
let saarthiImageQueue = Promise.resolve();

function saarthiImageWaitMs() {
    let last = 0;
    try {
        last = parseInt(localStorage.getItem(
            SAARTHI_IMAGE_LAST_KEY), 10) || 0;
    } catch (e) { last = 0; }
    if (!last) return 0;
    return Math.max(0,
        last + SAARTHI_IMAGE_MIN_GAP_MS - Date.now());
}

function saarthiMarkImageRequest() {
    try {
        localStorage.setItem(SAARTHI_IMAGE_LAST_KEY,
            String(Date.now()));
    } catch (e) { /* queue still works without storage */ }
}

// Queue one image load. onWait(secondsLeft) counts
// down from the moment the request is queued;
// onStart() fires when the request is actually sent.
// Resolves with "loaded", "error", "timeout" or
// "cancelled" (isCurrent() false).
//
// The wait uses a FIXED deadline computed once, when
// the request is queued. It must not re-read the
// stored last-request time while waiting: any other
// image starting meanwhile (another tab, history
// reopening, a retry) refreshes that timestamp and
// pushes the wait back forever, so the screen sat
// stuck on e.g. "wait 10s". The countdown also runs
// from enqueue time, not from when the task reaches
// the front of the queue, and no request ever waits
// longer than one gap (46s) in total.
function saarthiQueueImageLoad(url, timeoutMs, hooks) {
    const onWait = (hooks && hooks.onWait) || function () {};
    const onStart = (hooks && hooks.onStart) || function () {};
    const isCurrent = (hooks && hooks.isCurrent) ||
        function () { return true; };

    const queuedAt = Date.now();
    const deadline = Math.min(
        queuedAt + saarthiImageWaitMs(),
        queuedAt + SAARTHI_IMAGE_MIN_GAP_MS);
    let started = false;

    // Countdown from enqueue time, every 500ms, always
    // decrementing towards the fixed deadline.
    let countdown = null;
    if (deadline > queuedAt) {
        const tick = function () {
            if (started || !isCurrent()) {
                clearInterval(countdown);
                return;
            }
            onWait(Math.max(0, Math.ceil(
                (deadline - Date.now()) / 1000)));
        };
        tick();
        countdown = setInterval(tick, 500);
    }

    const task = saarthiImageQueue.then(async function () {
        // Wait until the fixed deadline (never longer
        // than one gap from queueing, even if earlier
        // queued requests took a long time).
        while (Date.now() < deadline &&
                Date.now() - queuedAt <
                    SAARTHI_IMAGE_MIN_GAP_MS) {
            if (!isCurrent()) {
                clearInterval(countdown);
                return "cancelled";
            }
            await new Promise(function (resolve) {
                setTimeout(resolve, Math.min(500,
                    deadline - Date.now()));
            });
        }
        clearInterval(countdown);
        if (!isCurrent()) return "cancelled";
        started = true;
        // Timestamp is set only now, when the request
        // actually starts - never while waiting.
        saarthiMarkImageRequest();
        onStart();
        return await new Promise(function (resolve) {
            let settled = false;
            const finish = function (result) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(result);
            };
            const timer = setTimeout(function () {
                finish("timeout");
            }, timeoutMs);
            const preload = new Image();
            preload.onload = function () { finish("loaded"); };
            preload.onerror = function () { finish("error"); };
            preload.src = url;
        });
    });
    // The next request waits for this one either way.
    saarthiImageQueue = task.catch(function () {});
    return task;
}

function detectSaarthiImageIntent(message) {
    const raw = String(message || "").trim();
    if (!raw) return null;
    const text = " " + raw.toLowerCase()
        .replace(/[.!?,;:]+/g, " ")
        .replace(/\s+/g, " ") + " ";

    // File/document requests keep their own makers.
    if (/\b(ppt|pptx|presentation|slides?|pdf|excel|xlsx|spreadsheet|report|word|docx|notes?|flowchart|graph|chart|quiz)\b/.test(text)) {
        return null;
    }
    // Questions about images, or about an uploaded photo,
    // stay normal chat.
    if (/\b(what is|whats|meaning of|full form|kya hai|kya hota|kaise banaye|kaise banate|how to (create|make|generate|draw)|how do i|difference between)\b/.test(text) ||
        /\b(is|iss|ye|yeh|this|that)\s+(photo|image|pic|picture|tasveer)\s+(me|mein|main|in)\b/.test(text) ||
        /\b(explain|describe|samjhao|batao)\b[^.]*\b(this|that|is|iss|ye|yeh)\s+(photo|image|pic|picture|tasveer)\b/.test(text)) {
        return null;
    }
    // Editing an existing photo is handled by photo edit.
    if (/\b(edit|background|bg|crop|rotate|blur|enhance|black and white|achha karo|acha karo|accha karo|sundar karo|saaf karo|clear karo|hd karo|badal do|hata do|hatao)\b/.test(text) &&
        !/\b(create|generate|draw|paint|banao|bana do|bna do)\b/.test(text)) {
        return null;
    }

    const hasImageWord =
        /\b(pic|pics|picture|pictures|image|images|photo|photos|tasveer|tasvir|wallpaper|drawing|painting|poster|artwork|illustration)\b/.test(text);
    const hasCreateWord =
        /\b(create|creater|creat|make|generate|draw|paint|design|banao|bana do|bna do|banado|banakar|bana ke do|de do|dedo|bhej do|bhejdo|dikhao|dikha do|chahiye|chaiye|chahie|show me|give me|send me|please)\b/.test(text);
    const hasDrawVerb = /\b(draw|paint|sketch)\b/.test(text);
    const wordCount = text.trim().split(/\s+/).length;
    const bareRequest = hasImageWord && wordCount <= 7 &&
        !/\b(hai|hain|tha|thi|is|are|was|were)\b/.test(text);
    if (!hasDrawVerb && !(hasImageWord && (hasCreateWord || bareRequest))) {
        return null;
    }

    // Subject: drop the request words, keep what the
    // picture should show, in the user's own order.
    // Style words become a style suffix, not part of the
    // subject: "a snake in animated video" is a snake in
    // animated cartoon style, not a video of a snake.
    let styleSuffix = "";
    if (/\b(animated|animation)\b/.test(text)) {
        styleSuffix = ", animated cartoon style";
    } else if (/\bcartoon\b/.test(text)) {
        styleSuffix = ", cartoon style";
    } else if (/\banime\b/.test(text)) {
        styleSuffix = ", anime style";
    }

    const stop = new Set([
        "please", "kindly", "mujhe", "muje", "hame", "hume",
        "ek", "one", "a", "an", "the", "of", "for", "me",
        "meri", "mera", "mere", "my", "liye", "ke", "ka",
        "ki", "ko", "par", "pe", "on", "in", "about", "with",
        "create", "creater", "creat", "make", "generate",
        "draw", "paint", "sketch", "design", "banao",
        "bana", "bna", "banado", "banakar", "karke", "kar",
        "karo", "do", "de", "dedo", "dijiye", "bhej",
        "bhejo", "bhejdo", "dikhao", "dikha", "chahiye",
        "chaiye", "chahie", "show", "give", "send", "pic",
        "pics", "picture", "pictures", "image", "images",
        "photo", "photos", "tasveer", "tasvir", "drawing",
        "painting", "poster", "artwork", "illustration",
        "wallpaper", "video", "animated", "animation",
        "cartoon", "anime", "sundar", "beautiful", "nice",
        "good", "achhi", "achha", "acchi", "badhiya"
    ]);
    let subject = raw.replace(/[.!?,;:]+/g, " ").split(/\s+/)
        .filter(function (word) {
            return word && !stop.has(word.toLowerCase());
        }).join(" ").trim();
    if (subject && styleSuffix) {
        // "a snake, animated cartoon style"
        if (!/\s/.test(subject)) subject = "a " + subject;
        subject += styleSuffix;
    }

    const wantsPhone =
        /\b(phone|mobile|smartphone|wallpaper)\b/.test(text);
    if (!subject || /^(phone|mobile|smartphone)$/i.test(subject)) {
        subject = wantsPhone
            ? "beautiful smartphone wallpaper, aesthetic design"
            : "beautiful colorful digital artwork";
    } else if (wantsPhone &&
            !/\b(phone|mobile|smartphone|wallpaper)\b/i.test(subject)) {
        subject += ", phone wallpaper";
    }
    if (!/\b(high quality|detailed|hd|4k)\b/i.test(subject)) {
        subject += ", high quality, detailed";
    }
    return { prompt: subject };
}

function ensureSaarthiGeneratedImageStyle() {
    if (document.getElementById("saarthi-generated-image-style")) {
        return;
    }
    const style = document.createElement("style");
    style.id = "saarthi-generated-image-style";
    style.textContent =
        ".saarthi-generated-image{max-width:460px;margin-top:10px}" +
        ".saarthi-generated-loading{display:flex;align-items:center;" +
        "gap:12px;min-height:220px;padding:20px;border-radius:14px;" +
        "border:1px solid #cbd5e1;background:#f8fafc;color:#475569;" +
        "font-size:14px;box-sizing:border-box}" +
        "body.saarthi-dark .saarthi-generated-loading{" +
        "background:#1e293b;border-color:#334155;color:#cbd5e1}" +
        ".saarthi-generated-spinner{width:28px;height:28px;flex:none;" +
        "border-radius:50%;border:3px solid #cbd5e1;" +
        "border-top-color:#2563eb;animation:saarthi-spin .8s linear infinite}" +
        "@keyframes saarthi-spin{to{transform:rotate(360deg)}}" +
        ".saarthi-generated-frame{width:100%;overflow:hidden;" +
        "aspect-ratio:100/91;border-radius:14px;" +
        "border:1px solid #cbd5e1;box-sizing:border-box}" +
        ".saarthi-generated-img{width:100%;height:auto;display:block;" +
        "cursor:pointer}" +
        ".saarthi-generated-download{border:none;border-radius:999px;" +
        "padding:8px 16px;background:#2563eb;color:#ffffff;" +
        "font-weight:700;cursor:pointer;font-size:13px;margin-top:10px}" +
        ".saarthi-generated-download:disabled{opacity:.6;cursor:wait}";
    document.head.appendChild(style);
}

function appendSaarthiGeneratedImage(container, prompt, langText) {
    ensureSaarthiGeneratedImageStyle();
    const wrap = document.createElement("div");
    wrap.className = "saarthi-generated-image";

    const loading = document.createElement("div");
    loading.className = "saarthi-generated-loading";
    const spinner = document.createElement("span");
    spinner.className = "saarthi-generated-spinner";
    const loadingText = document.createElement("span");
    loadingText.textContent =
        saarthiImageProgressText(langText, 0);
    loading.appendChild(spinner);
    loading.appendChild(loadingText);

    // The frame hides the bottom strip of the square
    // image, where the service prints its name.
    const frame = document.createElement("div");
    frame.className = "saarthi-generated-frame";
    frame.style.display = "none";
    const img = document.createElement("img");
    img.className = "generated-image saarthi-generated-img";
    img.alt = "Generated image";
    img.title = "Click to enlarge";
    img.loading = "eager";
    img.dataset.saarthiGenerated = "1";
    if ("fetchPriority" in img) img.fetchPriority = "high";
    frame.appendChild(img);

    const downloadBtn = document.createElement("button");
    downloadBtn.type = "button";
    // This class also stops the generic image decorator
    // from adding a second download button.
    downloadBtn.className =
        "saarthi-download-btn saarthi-generated-download";
    downloadBtn.textContent = "\u2B07 Download Image";
    downloadBtn.style.display = "none";
    downloadBtn.onclick = async function () {
        const old = downloadBtn.textContent;
        downloadBtn.disabled = true;
        downloadBtn.textContent = "Downloading...";
        try {
            // Crop the bottom strip on a canvas first, so
            // the downloaded file has no service name on it.
            const blob = await saarthiCropGeneratedImageBlob(img.src);
            const link = document.createElement("a");
            link.href = URL.createObjectURL(blob);
            link.download = "saarthi-image.jpg";
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(function () {
                URL.revokeObjectURL(link.href);
            }, 2000);
        } catch (e) {
            window.open(img.src, "_blank", "noopener");
        }
        downloadBtn.disabled = false;
        downloadBtn.textContent = old;
    };

    // Best quality first (1024px flux). If it has not
    // loaded in 45 seconds, or it errors, retry once at
    // 768px flux. Every attempt goes through the rate
    // limit queue: if the previous image was requested
    // less than 46 seconds ago, this one counts down
    // "wait Xs" first, so the service never answers
    // with its "Free limit reached" placeholder.
    let attemptNo = 0;
    let progressTimer = null;
    let startedAt = 0;
    let waiting = false;

    function stopTimers() {
        if (progressTimer) clearInterval(progressTimer);
        progressTimer = null;
    }

    function showFailure() {
        stopTimers();
        spinner.style.display = "none";
        loadingText.textContent =
            "Image could not be generated. Please try again.";
        if (!loading.querySelector(".saarthi-image-retry")) {
            const retryBtn = document.createElement("button");
            retryBtn.type = "button";
            retryBtn.className =
                "saarthi-generated-download saarthi-image-retry";
            retryBtn.textContent = "Try again";
            retryBtn.onclick = function () {
                retryBtn.remove();
                spinner.style.display = "";
                startAttempt(1024);
            };
            loading.appendChild(retryBtn);
        }
    }

    function startAttempt(size) {
        attemptNo += 1;
        const myAttempt = attemptNo;
        stopTimers();
        waiting = true;
        loading.style.display = "";
        spinner.style.display = "";
        frame.style.display = "none";
        downloadBtn.style.display = "none";
        const initialWait = Math.ceil(
            saarthiImageWaitMs() / 1000);
        loadingText.textContent = initialWait > 0
            ? "Generating image... wait " + initialWait + "s"
            : saarthiImageProgressText(langText, 0);
        progressTimer = setInterval(function () {
            if (myAttempt !== attemptNo || waiting) return;
            const secs = Math.floor(
                (Date.now() - startedAt) / 1000);
            loadingText.textContent =
                saarthiImageProgressText(langText, secs);
        }, 1000);

        const url = saarthiGeneratedImageUrl(
            prompt,
            Math.floor(Math.random() * 1000000000), size);
        // Preload through the queue; the visible img then
        // comes from cache and appears at once, with no
        // half-loaded broken picture in the chat.
        saarthiQueueImageLoad(
            url, size > 768 ? 45000 : 35000, {
                isCurrent: function () {
                    return myAttempt === attemptNo;
                },
                onWait: function (secondsLeft) {
                    if (myAttempt !== attemptNo) return;
                    loadingText.textContent =
                        "Generating image... wait " +
                        secondsLeft + "s";
                },
                onStart: function () {
                    if (myAttempt !== attemptNo) return;
                    waiting = false;
                    startedAt = Date.now();
                    loadingText.textContent =
                        saarthiImageProgressText(langText, 0);
                }
            }).then(function (result) {
            if (myAttempt !== attemptNo ||
                    result === "cancelled") return;
            if (result === "loaded") {
                stopTimers();
                img.src = url;
                loading.style.display = "none";
                frame.style.display = "block";
                downloadBtn.style.display = "";
                const chat = document.getElementById("chat-box");
                if (chat) chat.scrollTop = chat.scrollHeight;
            } else if (size > 768) {
                startAttempt(768);
            } else {
                showFailure();
            }
        });
    }
    startAttempt(1024);

    wrap.appendChild(loading);
    wrap.appendChild(frame);
    wrap.appendChild(downloadBtn);
    container.appendChild(wrap);
    return wrap;
}

function buildSaarthiGeneratedImageMessage(text, prompts) {
    const div = document.createElement("div");
    div.className = "message bot saarthi-has-generated-image";
    const content = document.createElement("div");
    content.className = "bot-content";
    content.innerHTML =
        '<p class="bot-name"><strong>Saarthi AI</strong></p>' +
        "<p>Here is your image:</p>";
    (prompts || []).forEach(function (prompt) {
        appendSaarthiGeneratedImage(content, prompt, text);
    });
    div.appendChild(content);
    return div;
}

function addBotGeneratedImageMessage(text, prompts) {
    const chat = document.getElementById("chat-box");
    if (!chat) return null;
    const div = buildSaarthiGeneratedImageMessage(text, prompts);
    chat.appendChild(div);
    chat.scrollTop = chat.scrollHeight;
    return div;
}



// =====================================================
// REAL PHOTOS FOR VIDEOS
// Animated/story videos use real photographs fetched
// instantly (no 45-second image-service wait) from
// Openverse, with Wikimedia Commons as fallback. Both
// APIs are CORS-friendly; each photo is loaded with
// crossOrigin="anonymous" so the canvas stays clean
// for recording, and photos that refuse CORS are
// skipped for the next result. The generated-image
// service is only a last fallback when no real photo
// can be fetched.
// =====================================================
const SAARTHI_HINDI_PHOTO_WORDS = [
    [/\bgaon\b/g, "village"], [/\bkhet\b/g, "farm field"],
    [/\bnadi\b/g, "river"], [/\bpahad\b/g, "mountain"],
    [/\bjungle\b/g, "forest"], [/\b(?:baarish|barish)\b/g, "rain"],
    [/\braat\b/g, "night"], [/\bsubah\b/g, "sunrise morning"],
    [/\b(?:shaam|saam)\b/g, "sunset evening"],
    [/\bsamundar\b/g, "ocean sea"], [/\bjheel\b/g, "lake"],
    [/\bped\b/g, "tree"], [/\bphool\b/g, "flowers"],
    [/\bghar\b/g, "house home"], [/\bsheher\b/g, "city"],
    [/\bsadak\b/g, "road"], [/\bbazaar\b/g, "market"],
    [/\bmandir\b/g, "temple"], [/\bmasjid\b/g, "mosque"],
    [/\bpul\b/g, "bridge"], [/\bgaadi\b/g, "car"],
    [/\bnaav\b/g, "boat"], [/\b(?:panchhi|pakshi|chidiya)\b/g, "birds"],
    [/\bkutta\b/g, "dog"], [/\bbilli\b/g, "cat"],
    [/\bghoda\b/g, "horse"], [/\bgaay\b/g, "cow"],
    [/\bsaanp\b/g, "snake"], [/\bsher\b/g, "lion"],
    [/\bhathi\b/g, "elephant"], [/\bbandar\b/g, "monkey"],
    [/\bkhargosh\b/g, "rabbit"], [/\bbachcha\b/g, "child"],
    [/\bladka\b/g, "boy"], [/\bladki\b/g, "girl"],
    [/\baadmi\b/g, "man"], [/\baurat\b/g, "woman"],
    [/\bkisan\b/g, "farmer"], [/\bmachhli\b/g, "fish"],
    [/\baasmaan\b/g, "sky"], [/\bbadal\b/g, "clouds"],
    [/\bsuraj\b/g, "sun"], [/\bchaand\b/g, "moon"],
    [/\btaare\b/g, "stars"], [/\bbarf\b/g, "snow"],
    [/\bregistan\b/g, "desert"], [/\bkila\b/g, "fort"],
    [/\bmahal\b/g, "palace"], [/\bkhet\b/g, "farm"],
    [/\bpani\b/g, "water"], [/\baag\b/g, "fire"],
    [/\bhawa\b/g, "wind"], [/\bmitti\b/g, "soil earth"]
];
const SAARTHI_PHOTO_STOP_WORDS = new Set([
    "the","and","with","from","that","this","then","than","into",
    "says","said","bola","boli","kaha","kahi","hai","hain","tha",
    "thi","the","ek","aur","mein","me","par","pe","ko","ka","ki",
    "ke","se","ne","bhi","nahi","bahut","kya","kyon","kyun",
    "animated","animation","cartoon","story","scene","video",
    "characters","character","same","throughout","expressive",
    "colorful","high","quality","detailed","style","main",
    "create","make","generate","banao","bana","photo","picture",
    "image","tasveer","please","mujhe","hame","hume","apna",
    "apni","apne","uska","uski","uske","iska","iski","iske",
    "raha","rahi","rahe","gaya","gayi","gaye","hua","hui",
    "karo","kar","karke","diya","diye","liya","liye","aaya",
    "aayi","aaye","chalo","chalte","chalta","chalti","rehta",
    "rehti","rehete","waha","yaha","kaha","kab","kaise","jaha",
    "wahi","yahi","sab","sabhi","kuch","koi","ek","do","teen"
]);

// Turn scene/request text into photo search keywords:
// common Hindi words become English, filler is dropped,
// and the most meaningful words are kept (max 4).
function saarthiPhotoKeywords(text, fallback) {
    let value = " " + String(text || "").toLowerCase()
        .replace(/[^a-z\u0900-\u097F\s]/g, " ") + " ";
    SAARTHI_HINDI_PHOTO_WORDS.forEach(function (pair) {
        value = value.replace(pair[0], " " + pair[1] + " ");
    });
    const seen = new Set();
    const words = value.split(/\s+/).filter(function (word) {
        if (word.length < 3 || SAARTHI_PHOTO_STOP_WORDS.has(word) ||
                seen.has(word)) {
            return false;
        }
        seen.add(word);
        return true;
    });
    const keywords = words.slice(0, 4).join(" ").trim();
    return keywords || fallback || "beautiful nature landscape";
}

function saarthiLoadPhotoImage(url) {
    return new Promise(function (resolve, reject) {
        const image = new Image();
        const timer = setTimeout(function () {
            reject(new Error("photo load timeout"));
        }, 12000);
        image.crossOrigin = "anonymous";
        image.onload = function () {
            clearTimeout(timer);
            if (image.naturalWidth >= 400) resolve(image);
            else reject(new Error("photo too small"));
        };
        image.onerror = function () {
            clearTimeout(timer);
            reject(new Error("photo load failed"));
        };
        image.src = url;
    });
}

async function saarthiFetchJson(url) {
    const controller = typeof AbortController !== "undefined"
        ? new AbortController() : null;
    const timer = controller
        ? setTimeout(function () { controller.abort(); }, 9000)
        : null;
    try {
        const res = await fetch(url, controller
            ? { signal: controller.signal } : {});
        if (!res.ok) throw new Error("photo api " + res.status);
        return await res.json();
    } finally {
        if (timer) clearTimeout(timer);
    }
}

// Fetch one real photo for the keywords. `index` picks
// a different result per scene so scenes never repeat
// the same photograph. Returns an Image or null.
async function saarthiFetchRealPhoto(keywords, index) {
    const offset = Math.max(0, index || 0);
    // 1) Openverse (CORS-friendly, instant).
    try {
        const data = await saarthiFetchJson(
            "https://api.openverse.org/v1/images/?q=" +
            encodeURIComponent(keywords) +
            "&license_type=all&size=large&page_size=20");
        const results = ((data && data.results) || [])
            .filter(function (item) {
                return item && item.url &&
                    (!item.width || item.width >= 700);
            });
        for (let i = 0; i < Math.min(6, results.length); i++) {
            const item = results[(offset * 3 + i) % results.length];
            try {
                return await saarthiLoadPhotoImage(item.url);
            } catch (e) { /* try the next photo */ }
        }
    } catch (e) { /* fall through to Wikimedia */ }
    // 2) Wikimedia Commons fallback.
    try {
        const data = await saarthiFetchJson(
            "https://commons.wikimedia.org/w/api.php" +
            "?action=query&generator=search&gsrsearch=" +
            encodeURIComponent(keywords + " filetype:bitmap") +
            "&gsrnamespace=6&gsrlimit=20" +
            "&prop=imageinfo&iiprop=url|size&iiurlwidth=1280" +
            "&format=json&origin=*");
        const pages = Object.values(
            (data && data.query && data.query.pages) || {});
        const urls = pages.map(function (page) {
            const info = page.imageinfo && page.imageinfo[0];
            return info && (info.thumburl || info.url);
        }).filter(Boolean);
        for (let i = 0; i < Math.min(6, urls.length); i++) {
            try {
                return await saarthiLoadPhotoImage(
                    urls[(offset * 3 + i) % urls.length]);
            } catch (e) { /* try the next photo */ }
        }
    } catch (e) { /* try the last photo source */ }
    // 3) Picsum: instant real photographs (seeded, so
    // every scene differs), CORS-friendly. Subject is
    // random, but it is a real photo and never waits.
    try {
        const seed = encodeURIComponent(
            keywords.replace(/\s+/g, "-") + "-" + offset);
        return await saarthiLoadPhotoImage(
            "https://picsum.photos/seed/" + seed + "/1280/720");
    } catch (e) { /* no real photo available */ }
    return null;
}

// ANIMATED VIDEO: fetch a real photo instantly,
// then animate it on a canvas (slow zoom, gentle
// pan, natural colour) and record 6 seconds to a
// WebM video the user can play and download. The
// generated-image service is only a fallback.
function detectSaarthiVideoIntent(message) {
    const raw = String(message || "").trim();
    if (!raw) return null;
    const text = " " + raw.toLowerCase()
        .replace(/[.!?,;:]+/g, " ")
        .replace(/\s+/g, " ") + " ";
    if (/\b(ppt|pptx|presentation|slides?|pdf|excel|xlsx|spreadsheet|report|word|docx|notes?|flowchart|graph|chart|quiz)\b/.test(text)) {
        return null;
    }
    if (/\b(what is|whats|meaning of|full form|kya hai|kya hota|kaise banaye|kaise banate|how to (create|make|generate)|how do i|difference between)\b/.test(text)) {
        return null;
    }
    const hasVideoWord =
        /\b(video|videos|reel|reels|shorts|clip|animation|animated|movie|film)\b/.test(text);
    const hasCreateWord =
        /\b(create|creater|creat|make|generate|banao|bana do|bna do|banado|bana ke do|de do|dedo|bhej do|dikhao|chahiye|chaiye|show me|give me|send me)\b/.test(text);
    if (!hasVideoWord || !hasCreateWord) return null;

    // Natural look: no cartoon style suffix, the video
    // is built from a real photograph of the subject.
    let styleSuffix = "";
    const stop = new Set([
        "please", "kindly", "mujhe", "muje", "hame", "hume",
        "ek", "one", "a", "an", "the", "of", "for", "me",
        "meri", "mera", "mere", "my", "liye", "ke", "ka",
        "ki", "ko", "par", "pe", "on", "in", "about", "with",
        "create", "creater", "creat", "make", "generate",
        "banao", "bana", "bna", "banado", "banakar",
        "karke", "kar", "karo", "do", "de", "dedo",
        "dijiye", "bhej", "bhejo", "bhejdo", "dikhao",
        "dikha", "chahiye", "chaiye", "chahie", "show",
        "give", "send", "video", "videos", "reel", "reels",
        "shorts", "clip", "animation", "animated", "movie",
        "film", "cartoon", "anime", "pic", "picture",
        "image", "photo", "tasveer", "wallpaper", "phone",
        "mobile", "smartphone", "sundar", "beautiful",
        "nice", "good", "achhi", "achha", "acchi"
    ]);
    let subject = raw.replace(/[.!?,;:]+/g, " ").split(/\s+/)
        .filter(function (word) {
            return word && !stop.has(word.toLowerCase());
        }).join(" ").trim();
    // A few common Hindi subjects in English for the
    // image model.
    subject = subject
        .replace(/\bpahad\b/gi, "mountain landscape")
        .replace(/\bnadi\b/gi, "river")
        .replace(/\bsaanp\b/gi, "snake")
        .replace(/\bgaon\b/gi, "village")
        .replace(/\bbaarish\b/gi, "rain");
    if (!subject) subject = "beautiful nature scene";
    if (!/\s/.test(subject)) subject = "a " + subject;
    subject += styleSuffix;
    if (!/\b(high quality|detailed|hd|4k)\b/i.test(subject)) {
        subject += ", high quality, detailed";
    }
    const portrait =
        /\b(phone|mobile|smartphone|wallpaper|reel|reels|shorts|status)\b/
            .test(text);
    return { prompt: subject, portrait: portrait };
}

function appendSaarthiAnimatedVideo(container, prompt, portrait) {
    ensureSaarthiGeneratedImageStyle();
    const wrap = document.createElement("div");
    wrap.className = "saarthi-generated-image";
    wrap.style.maxWidth = portrait ? "340px" : "460px";

    const loading = document.createElement("div");
    loading.className = "saarthi-generated-loading";
    const spinner = document.createElement("span");
    spinner.className = "saarthi-generated-spinner";
    const loadingText = document.createElement("span");
    loadingText.textContent = "Creating your animated video...";
    loading.appendChild(spinner);
    loading.appendChild(loadingText);

    const canvas = document.createElement("canvas");
    canvas.width = 720;
    canvas.height = portrait ? 1280 : 720;
    canvas.style.cssText =
        "width:100%;height:auto;display:none;border-radius:14px;" +
        "border:1px solid #cbd5e1;box-sizing:border-box;background:#000";

    const video = document.createElement("video");
    video.controls = true;
    video.autoplay = true;
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.style.cssText =
        "width:100%;height:auto;display:none;border-radius:14px;" +
        "border:1px solid #cbd5e1;box-sizing:border-box;background:#000";

    const note = document.createElement("p");
    note.style.cssText =
        "display:none;font-size:13px;color:#64748b;margin:8px 0 0";

    const downloadBtn = document.createElement("button");
    downloadBtn.type = "button";
    downloadBtn.className =
        "saarthi-download-btn saarthi-generated-download";
    downloadBtn.textContent = "\u2B07 Download Video";
    downloadBtn.style.display = "none";

    wrap.appendChild(loading);
    wrap.appendChild(canvas);
    wrap.appendChild(video);
    wrap.appendChild(note);
    wrap.appendChild(downloadBtn);
    container.appendChild(wrap);

    const startedAt = Date.now();
    let waiting = true;
    const progressTimer = setInterval(function () {
        if (waiting) return;
        const secs = Math.floor((Date.now() - startedAt) / 1000);
        loadingText.textContent =
            "Creating your animated video... " + secs + "s";
    }, 1000);
    function stopProgress() { clearInterval(progressTimer); }

    function showFailure() {
        stopProgress();
        spinner.style.display = "none";
        loadingText.textContent =
            "Animated video could not be created. Please try again.";
        if (!loading.querySelector(".saarthi-video-retry")) {
            const retryBtn = document.createElement("button");
            retryBtn.type = "button";
            retryBtn.className =
                "saarthi-generated-download saarthi-video-retry";
            retryBtn.textContent = "Try again";
            retryBtn.onclick = function () {
                appendSaarthiAnimatedVideo(container, prompt, portrait);
                wrap.remove();
            };
            loading.appendChild(retryBtn);
        }
    }

    // Draw one animation frame: cover-fit real photo
    // with a slow, natural zoom and gentle pan.
    // No sparkles, no glow, no colour filters.
    function drawFrame(img, t) {
        const ctx = canvas.getContext("2d");
        const W = canvas.width, H = canvas.height;
        const zoom = 1.01 + 0.08 * t;
        const scale = Math.max(W / img.naturalWidth,
            H / img.naturalHeight) * zoom * 1.05;
        const dw = img.naturalWidth * scale;
        const dh = img.naturalHeight * scale;
        const panX = (W - dw) / 2 + (t - 0.5) * W * 0.03;
        const panY = (H - dh) / 2 + (0.5 - t) * H * 0.025;
        ctx.fillStyle = "#000";
        ctx.fillRect(0, 0, W, H);
        ctx.drawImage(img, panX, panY, dw, dh);
    }

    async function animateAndRecord(img) {
        const durationMs = 6000;
        const canRecord = typeof MediaRecorder !== "undefined" &&
            typeof canvas.captureStream === "function";
        if (!canRecord) {
            stopProgress();
            loading.style.display = "none";
            canvas.style.display = "block";
            note.textContent =
                "Video recording is not supported in this " +
                "browser, so here is the live animation.";
            note.style.display = "block";
            const loopStart = performance.now();
            (function loop(now) {
                if (!canvas.isConnected) return;
                const t = ((now - loopStart) % durationMs) / durationMs;
                drawFrame(img, t);
                requestAnimationFrame(loop);
            })(loopStart);
            return;
        }
        canvas.style.display = "block";
        const stream = canvas.captureStream(30);
        let mime = "";
        ["video/webm;codecs=vp9", "video/webm;codecs=vp8",
         "video/webm"].forEach(function (candidate) {
            if (!mime && MediaRecorder.isTypeSupported(candidate)) {
                mime = candidate;
            }
        });
        const recorder = new MediaRecorder(stream,
            mime ? { mimeType: mime, videoBitsPerSecond: 5000000 }
                 : { videoBitsPerSecond: 5000000 });
        const chunks = [];
        recorder.ondataavailable = function (event) {
            if (event.data && event.data.size) chunks.push(event.data);
        };
        const done = new Promise(function (resolve) {
            recorder.onstop = resolve;
        });
        recorder.start(200);
        const recordStart = performance.now();
        await new Promise(function (resolve) {
            (function frame(now) {
                const elapsed = now - recordStart;
                const t = Math.min(1, elapsed / durationMs);
                drawFrame(img, t);
                if (elapsed < durationMs) {
                    requestAnimationFrame(frame);
                } else {
                    resolve();
                }
            })(recordStart);
        });
        recorder.stop();
        await done;
        stopProgress();
        const blob = new Blob(chunks, { type: "video/webm" });
        const videoUrl = URL.createObjectURL(blob);
        video.src = videoUrl;
        canvas.style.display = "none";
        loading.style.display = "none";
        video.style.display = "block";
        downloadBtn.style.display = "";
        downloadBtn.onclick = function () {
            const link = document.createElement("a");
            link.href = videoUrl;
            link.download = "saarthi-animated-video.webm";
            document.body.appendChild(link);
            link.click();
            link.remove();
        };
        const chat = document.getElementById("chat-box");
        if (chat) chat.scrollTop = chat.scrollHeight;
    }

    async function loadImageAndAnimate(url) {
        // Cropped blob first: no service name in the video,
        // and no canvas taint from a cross-origin image.
        const blob = await saarthiCropGeneratedImageBlob(url);
        const objectUrl = URL.createObjectURL(blob);
        const img = await new Promise(function (resolve, reject) {
            const image = new Image();
            image.onload = function () { resolve(image); };
            image.onerror = reject;
            image.src = objectUrl;
        });
        await animateAndRecord(img);
    }

    function startAttempt(size) {
        waiting = true;
        const initialWait = Math.ceil(saarthiImageWaitMs() / 1000);
        loadingText.textContent = initialWait > 0
            ? "Creating your animated video... wait " + initialWait + "s"
            : "Creating your animated video...";
        const url = saarthiGeneratedImageUrl(
            prompt, Math.floor(Math.random() * 1000000000),
            size, "turbo");
        saarthiQueueImageLoad(url, 30000, {
            onWait: function (secondsLeft) {
                loadingText.textContent =
                    "Creating your animated video... wait " +
                    secondsLeft + "s";
            },
            onStart: function () {
                waiting = false;
                loadingText.textContent =
                    "Creating your animated video...";
            }
        }).then(async function (result) {
            if (result === "loaded") {
                try {
                    await loadImageAndAnimate(url);
                } catch (e) {
                    showFailure();
                }
            } else if (size > 512) {
                startAttempt(512);
            } else {
                showFailure();
            }
        });
    }
    // Real photo first: instant, natural, and no
    // 45-second image-service wait. The generated
    // image path below is only a fallback.
    (async function startWithRealPhoto() {
        waiting = false;
        loadingText.textContent =
            "Creating your animated video...";
        const keywords = saarthiPhotoKeywords(
            prompt.replace(/,\s*high quality.*$/i, ""),
            "beautiful nature landscape");
        const photo = await saarthiFetchRealPhoto(keywords, 0);
        if (photo) {
            try {
                await animateAndRecord(photo);
                return;
            } catch (e) { /* fall back below */ }
        }
        startAttempt(768);
    })();
    return wrap;
}

function buildSaarthiAnimatedVideoMessage(prompt, portrait) {
    const div = document.createElement("div");
    div.className =
        "message bot saarthi-has-generated-image " +
        "saarthi-has-animated-video";
    const content = document.createElement("div");
    content.className = "bot-content";
    content.innerHTML =
        '<p class="bot-name"><strong>Saarthi AI</strong></p>' +
        "<p>Here is your animated video:</p>";
    appendSaarthiAnimatedVideo(content, prompt, portrait);
    div.appendChild(content);
    return div;
}

function addBotAnimatedVideoMessage(prompt, portrait) {
    const chat = document.getElementById("chat-box");
    if (!chat) return null;
    const div = buildSaarthiAnimatedVideoMessage(prompt, portrait);
    chat.appendChild(div);
    chat.scrollTop = chat.scrollHeight;
    return div;
}

// =====================================================
// STORY TO ANIMATED VIDEO WITH SOUND
// The user sends a story; Saarthi splits it into scenes
// and DRAWS THE BACKGROUND TO MATCH EACH SCENE (gaon
// houses, khet crops, nadi water bank, jungle trees,
// pahad, baarish, raat, ghar, school, bazaar, sadak),
// instantly, with a clear ground strip. Animated
// characters (one per named character, distinct colours
// and hair) walk ON that ground line - feet and contact
// shadow exactly on it, never floating - gesture and
// move their mouth while speaking.
// It animates each scene on a
// canvas with subtitles, and speaks narration/dialogue
// scene by scene. Dialogue lines written as
// "Name: dialogue" are detected as characters (up to 5)
// and every character gets a different voice profile
// (different pitch, speed and male/female voice where
// the browser offers one); the narrator has its own
// voice. Download records the canvas plus generated
// background music to WebM. Browser speech cannot be
// recorded into a file, so the downloaded video carries
// music and subtitles while the voices play in the
// Saarthi player; the UI says this plainly.
// =====================================================

function pickSaarthiVoiceByGender(lang, gender) {
    if (gender !== "male") return pickSaarthiFemaleVoice(lang);
    if (!window.speechSynthesis) return null;
    const voices = speechSynthesis.getVoices() || [];
    if (!voices.length) return null;
    const wanted = String(lang || "en-IN").toLowerCase();
    const wantedBase = wanted.split("-")[0];
    function score(voice) {
        const voiceLang = String(voice.lang || "")
            .toLowerCase().replace("_", "-");
        const name = String(voice.name || "").toLowerCase();
        let points = 0;
        if (voiceLang === wanted) points += 60;
        else if (voiceLang.startsWith(wantedBase)) points += 45;
        else if (wantedBase === "hi" &&
                voiceLang.startsWith("en-in")) points += 8;
        if (saarthiVoiceNameHas(voice, SAARTHI_MALE_VOICE_NAMES)) {
            points += 50;
        }
        if (/google|natural|neural|online/.test(name)) points += 8;
        if (voice.default) points += 2;
        return points;
    }
    const ranked = voices.filter(function (voice) {
        return !saarthiVoiceNameHas(
            voice, SAARTHI_FEMALE_VOICE_NAMES) ||
            saarthiVoiceNameHas(voice, SAARTHI_MALE_VOICE_NAMES);
    }).sort(function (a, b) { return score(b) - score(a); });
    return ranked[0] || voices[0] || null;
}

// One distinct voice profile per character: pitch and
// speed always differ, and male/female voices alternate
// so even a browser with a single voice still sounds
// like different people. The narrator is separate.
const SAARTHI_STORY_VOICE_PROFILES = [
    { gender: "female", pitch: 1.3, rate: 0.98 },
    { gender: "male", pitch: 0.72, rate: 0.94 },
    { gender: "female", pitch: 0.95, rate: 1.06 },
    { gender: "male", pitch: 1.05, rate: 1.03 },
    { gender: "female", pitch: 1.5, rate: 0.9 }
];
const SAARTHI_NARRATOR_PROFILE =
    { gender: "female", pitch: 1.05, rate: 0.95 };

const SAARTHI_FEMALE_CHARACTER_NAMES = new Set([
    "priya", "ananya", "aarohi", "kavya", "meera", "riya",
    "sita", "gita", "geeta", "radha", "pooja", "neha",
    "sneha", "anjali", "divya", "isha", "aisha", "fatima",
    "mary", "anna", "sara", "sarah", "emma", "olivia",
    "mother", "mom", "mummy", "maa", "dadi", "nani",
    "sister", "didi", "rani", "princess", "girl", "woman",
    "queen", "aunty", "bua", "chachi", "mausi"
]);
const SAARTHI_MALE_CHARACTER_NAMES = new Set([
    "rahul", "arjun", "rohit", "amit", "vikas", "karan",
    "ram", "shyam", "mohan", "sohan", "raju", "bittu",
    "john", "jack", "tom", "david", "michael", "alex",
    "father", "dad", "papa", "dada", "nana", "brother",
    "bhaiya", "raja", "king", "prince", "boy", "man",
    "uncle", "chacha", "mama", "fox", "lion", "tiger",
    "rabbit", "tortoise", "monkey", "elephant", "bear",
    "wolf", "dog", "cat", "snake", "saanp", "lomdi",
    "sher", "hathi", "bandar", "khargosh", "kachhua"
]);

function saarthiStoryLineLang(text) {
    const value = String(text || "");
    if (/[\u0900-\u097F]/.test(value)) return "hi-IN";
    const code = detectSaarthiMessageLanguage(value).code;
    if (code === "hinglish" || code === "bhojpuri" ||
            code === "devanagari") {
        return "hi-IN";
    }
    return "en-IN";
}

// Split a story into scenes and spoken lines. Dialogue
// written as "Name: dialogue" (or Name bola, "...")
// becomes that character's line; everything else is
// narration. At most 6 scenes and 5 characters.
function parseSaarthiStory(storyText) {
    const raw = String(storyText || "").trim();
    const units = [];
    const characters = [];

    function addCharacter(name) {
        const clean = String(name || "").trim()
            .replace(/\s+/g, " ");
        if (!clean || /^(narrator|story|scene|note)$/i.test(clean)) {
            return null;
        }
        const found = characters.find(function (item) {
            return item.toLowerCase() === clean.toLowerCase();
        });
        if (found) return found;
        if (characters.length >= 5) return clean;
        characters.push(clean);
        return clean;
    }
    function pushNarration(text) {
        const sentences = String(text || "")
            .match(/[^.!?\u0964]+[.!?\u0964]+|[^.!?\u0964]+$/g) || [];
        sentences.forEach(function (sentence) {
            const clean = sentence.trim();
            if (clean.length >= 3) {
                units.push({ speaker: null, text: clean });
            }
        });
    }
    function pushLine(line) {
        const clean = line.trim()
            .replace(/^[-*\u2022]\s*/, "");
        if (!clean) return;
        const said = clean.match(
            /^([A-Za-z\u0900-\u097F][A-Za-z\u0900-\u097F ]{1,24}?)\s+(?:bola|boli|kaha|kahi|said|says|asked|replied)\s*[:,]?\s*["\u201C](.+)["\u201D]\s*$/i);
        if (said) {
            units.push({
                speaker: addCharacter(said[1]),
                text: said[2].trim()
            });
            return;
        }
        const dialogue = clean.match(
            /^([A-Z][A-Za-z]{0,20}(?:\s[A-Z][A-Za-z]{0,20})?|[\u0900-\u097F]{2,20})\s*:\s*(.+)$/);
        if (dialogue &&
                !/^(https?|note|scene|story|time|date)$/i
                    .test(dialogue[1])) {
            const speaker = /^narrator$/i.test(dialogue[1])
                ? null : addCharacter(dialogue[1]);
            units.push({ speaker: speaker, text: dialogue[2].trim() });
            return;
        }
        pushNarration(clean);
    }

    // Dialogue written in one paragraph still splits:
    // "A: hi. B: hello." becomes two spoken lines.
    raw.replace(/([.!?\u0964])\s+(?=[A-Z][A-Za-z]{0,20}\s*:)/g,
        "$1\n").split(/\n+/).forEach(pushLine);
    if (!units.length && raw) {
        units.push({ speaker: null, text: raw });
    }

    // Voice profile per character, honouring known
    // female/male names where possible.
    const usedProfiles = new Set();
    const characterVoices = {};
    characters.forEach(function (name) {
        const key = name.toLowerCase();
        const first = key.split(" ")[0];
        let preferred = null;
        if (SAARTHI_FEMALE_CHARACTER_NAMES.has(first)) {
            preferred = [0, 2, 4, 1, 3];
        } else if (SAARTHI_MALE_CHARACTER_NAMES.has(first)) {
            preferred = [1, 3, 0, 2, 4];
        } else {
            preferred = [0, 1, 2, 3, 4];
        }
        let index = preferred.find(function (item) {
            return !usedProfiles.has(item);
        });
        if (index === undefined) index = 0;
        usedProfiles.add(index);
        characterVoices[key] =
            SAARTHI_STORY_VOICE_PROFILES[index];
    });

    // Group the spoken lines into at most 6 scenes,
    // keeping the story order.
    const sceneCount = Math.min(6, units.length);
    const scenes = [];
    for (let i = 0; i < sceneCount; i++) {
        const start = Math.floor(i * units.length / sceneCount);
        const end = Math.floor(
            (i + 1) * units.length / sceneCount);
        const lines = units.slice(start, Math.max(end, start + 1));
        const sceneText = lines.map(function (line) {
            return (line.speaker ? line.speaker + " says: " : "") +
                line.text;
        }).join(" ");
        scenes.push({
            lines: lines,
            sceneText: sceneText,
            // Background drawn to match this scene;
            // filled in below with continuity.
            sceneType: null,
            imagePrompt: sceneText
                .replace(/["\u201C\u201D]/g, "").slice(0, 220)
        });
    }
    // Background follows the story: each scene keeps
    // the previous place until the story names a new
    // one (gaon -> khet -> nadi -> ghar ...).
    let lastSceneType = "village";
    scenes.forEach(function (scene) {
        scene.sceneType = detectSaarthiStorySceneType(
            scene.sceneText, lastSceneType);
        lastSceneType = scene.sceneType;
    });
    return {
        characters: characters,
        characterVoices: characterVoices,
        scenes: scenes
    };
}

function detectSaarthiStoryVideoIntent(message) {
    const raw = String(message || "").trim();
    if (!raw) return null;
    const lower = raw.toLowerCase();
    // Questions about making one stay normal chat.
    if (/\b(how to|how do i|kaise banaye|kaise banate|kya hai|what is)\b/
            .test(lower)) {
        return null;
    }
    const hasStoryWord =
        /\b(story|stories|kahani|kahaani)\b/.test(lower) ||
        lower.includes("\u0915\u0939\u093E\u0928\u0940");
    const hasVideoWord =
        /\b(video|videos|reel|reels|animation|animated|movie|film)\b/
            .test(lower);
    const hasCreateWord =
        /\b(create|creater|creat|make|generate|banao|bana do|bna do|banado|bana ke do|de do|dedo|bhej do|dikhao|chahiye|chaiye)\b/
            .test(lower);
    const dialogueLines = raw.split(/\n+/).filter(function (line) {
        return /^[A-Z][A-Za-z]{0,20}\s*:\s*.+/.test(line.trim());
    }).length;
    const sentenceCount =
        (raw.match(/[.!?\u0964]/g) || []).length;
    const looksLikeStory = raw.length >= 280 ||
        dialogueLines >= 3 ||
        (raw.length >= 160 && sentenceCount >= 4);
    const isStoryVideo = hasVideoWord && hasCreateWord &&
        (hasStoryWord || looksLikeStory);
    if (!isStoryVideo) return null;

    // The story itself: text after the first colon when
    // the part before it is the request, otherwise the
    // message with the request sentence removed.
    let story = "";
    const colonAt = raw.indexOf(":");
    if (colonAt > 0 && colonAt < 140) {
        const before = raw.slice(0, colonAt).toLowerCase();
        if (/\b(story|kahani|video|animated|banao|bana|create|make)\b/
                .test(before) &&
                raw.slice(colonAt + 1).trim().length >= 20) {
            story = raw.slice(colonAt + 1).trim();
        }
    }
    if (!story) {
        story = raw
            .replace(/^.*?\b(?:story|kahani|kahaani)\b[^.!?\n]*?\b(?:video|animated|animation|reel)\b[^.!?\n]*?\b(?:banao|bana do|bna do|banado|create|make|generate|de do|chahiye)\b\s*[:\-]?\s*/i, "")
            .replace(/^.*?\b(?:video|animated|animation|reel)\b[^.!?\n]*?\b(?:banao|bana do|bna do|banado|create|make|generate|de do|chahiye)\b\s*[:\-]?\s*/i, "")
            .replace(/\b(?:is|iss|ye|yeh|this)\s+(?:story|kahani)\s+(?:ka|ki|ko)?\s*(?:animated\s+)?(?:video|reel)\s+(?:banao|bana do|bna do|create|make)\b\s*[:\-]?\s*/i, "")
            .trim();
        // A request left at the end, after the story.
        story = story.replace(
            /\s*(?:ab\s+)?(?:is|iss|ye|yeh|this)?\s*(?:story|kahani)?\s*(?:ka|ki|ko)?\s*(?:animated\s+)?(?:video|reel)\s+(?:banao|bana do|bna do|create|make|de do)\s*[.!]?\s*$/i,
            "").trim();
    }
    const portrait =
        /\b(phone|mobile|smartphone|wallpaper|reel|reels|shorts|status)\b/
            .test(lower);
    if (!story || story.length < 25) {
        return { needsStory: true, portrait: portrait };
    }
    return { story: story, portrait: portrait };
}


// Animated story characters: drawn human figures who
// stand and walk in every scene over the real-photo
// background, gesture, and open/close their mouth while
// their own line is being spoken. Drawing them on the
// same canvas means the downloaded recording includes
// the characters too, with no extra image waits.
const SAARTHI_STORY_CHARACTER_COLORS = [
    { shirt: "#2563eb", pants: "#1e3a8a", skin: "#f2c29b",
      hair: "#1f2937" },
    { shirt: "#db2777", pants: "#831843", skin: "#c68642",
      hair: "#2b1608" },
    { shirt: "#059669", pants: "#374151", skin: "#8d5524",
      hair: "#000000" },
    { shirt: "#f59e0b", pants: "#7c2d12", skin: "#ffdbac",
      hair: "#5b3a1e" },
    { shirt: "#7c3aed", pants: "#312e81", skin: "#e0ac69",
      hair: "#111827" }
];

function saarthiStoryCharacterAppearance(name, index, profile) {
    const first = String(name || "").toLowerCase().split(" ")[0];
    let female = false;
    if (SAARTHI_FEMALE_CHARACTER_NAMES.has(first)) female = true;
    else if (SAARTHI_MALE_CHARACTER_NAMES.has(first)) female = false;
    else if (profile && profile.gender) {
        female = profile.gender === "female";
    }
    const colors = SAARTHI_STORY_CHARACTER_COLORS[
        index % SAARTHI_STORY_CHARACTER_COLORS.length];
    return {
        name: String(name || "Character"),
        female: female,
        shirt: colors.shirt,
        pants: colors.pants,
        skin: colors.skin,
        hair: colors.hair,
        hairStyle: female ? "long" : (index % 2 ? "spiky" : "short")
    };
}

function drawSaarthiStoryCharacter(ctx, appearance, options) {
    const o = options || {};
    const h = o.height || 320;
    const x = o.x || 0;
    const groundY = o.groundY || 0;
    const facing = o.facing === -1 ? -1 : 1;
    const phase = o.phase || 0;
    const walking = !!o.walking;
    const speaking = !!o.speaking;
    // Feet stay planted on the ground line;
    // walking shows in the leg/arm swing only.
    const bob = 0;
    const legSwing = walking ? Math.sin(phase) * h * 0.11 : h * 0.035;
    const armSwing = walking ? Math.sin(phase) * h * 0.09 : h * 0.02;

    // Soft ground shadow.
    ctx.save();
    ctx.fillStyle = "rgba(0,0,0,0.35)";
    ctx.beginPath();
    ctx.ellipse(x, groundY, h * 0.20, h * 0.035, 0, 0, Math.PI * 2);
    ctx.fill();
    if (o.highlighted) {
        ctx.strokeStyle = "rgba(250,204,21,0.95)";
        ctx.lineWidth = Math.max(3, h * 0.012);
        ctx.beginPath();
        ctx.ellipse(x, groundY, h * 0.24, h * 0.05, 0, 0, Math.PI * 2);
        ctx.stroke();
    }
    ctx.restore();

    ctx.save();
    ctx.translate(x, groundY - bob);
    ctx.scale(facing, 1);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    const hipY = -h * 0.44;
    const shoulderY = -h * 0.72;
    const headY = -h * 0.865;
    const headR = h * 0.105;

    // Long hair behind the body for female characters.
    if (appearance.female) {
        ctx.fillStyle = appearance.hair;
        ctx.beginPath();
        ctx.ellipse(-h * 0.015, -h * 0.70, h * 0.125, h * 0.27, 0, 0, Math.PI * 2);
        ctx.fill();
    }

    // Legs and shoes; they swing while walking.
    ctx.strokeStyle = appearance.female ? appearance.skin : appearance.pants;
    ctx.lineWidth = h * 0.075;
    [[-1, legSwing], [1, -legSwing]].forEach(function (leg) {
        const hipX = leg[0] * h * 0.055;
        const footX = hipX + leg[1];
        const kneeX = hipX + leg[1] * 0.45;
        ctx.beginPath();
        ctx.moveTo(hipX, hipY);
        ctx.lineTo(kneeX, -h * 0.23);
        ctx.lineTo(footX, -h * 0.025);
        ctx.stroke();
        ctx.fillStyle = "#111827";
        ctx.beginPath();
        ctx.ellipse(footX + h * 0.035, -h * 0.025,
            h * 0.065, h * 0.025, 0, 0, Math.PI * 2);
        ctx.fill();
    });

    // Torso: dress for female, shirt for male.
    ctx.fillStyle = appearance.shirt;
    ctx.beginPath();
    if (appearance.female) {
        ctx.moveTo(-h * 0.105, shoulderY);
        ctx.lineTo(h * 0.105, shoulderY);
        ctx.lineTo(h * 0.19, -h * 0.30);
        ctx.lineTo(-h * 0.19, -h * 0.30);
    } else {
        ctx.moveTo(-h * 0.14, shoulderY);
        ctx.lineTo(h * 0.14, shoulderY);
        ctx.lineTo(h * 0.115, hipY + h * 0.03);
        ctx.lineTo(-h * 0.115, hipY + h * 0.03);
    }
    ctx.closePath();
    ctx.fill();
    // Collar detail.
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    ctx.beginPath();
    ctx.moveTo(-h * 0.045, shoulderY + h * 0.005);
    ctx.lineTo(h * 0.045, shoulderY + h * 0.005);
    ctx.lineTo(0, shoulderY + h * 0.075);
    ctx.closePath();
    ctx.fill();

    // Arms: swing while walking, gesture while speaking.
    [[-1, armSwing], [1, -armSwing]].forEach(function (arm, armIndex) {
        const side = arm[0];
        const shoulderX = side * h * 0.125;
        let handX = shoulderX + arm[1];
        let handY = -h * 0.43;
        if (speaking && armIndex === 1) {
            // Raised talking gesture.
            handX = h * 0.24;
            handY = -h * (0.66 + Math.sin(phase * 2.2) * 0.045);
        } else if (speaking && armIndex === 0) {
            handX = -h * 0.20;
            handY = -h * (0.52 + Math.cos(phase * 2.2) * 0.03);
        }
        const elbowX = (shoulderX + handX) / 2 + side * h * 0.035;
        const elbowY = (shoulderY + handY) / 2 + h * 0.035;
        ctx.strokeStyle = appearance.shirt;
        ctx.lineWidth = h * 0.07;
        ctx.beginPath();
        ctx.moveTo(shoulderX, shoulderY + h * 0.03);
        ctx.lineTo(elbowX, elbowY);
        ctx.stroke();
        ctx.strokeStyle = appearance.skin;
        ctx.lineWidth = h * 0.052;
        ctx.beginPath();
        ctx.moveTo(elbowX, elbowY);
        ctx.lineTo(handX, handY);
        ctx.stroke();
        ctx.fillStyle = appearance.skin;
        ctx.beginPath();
        ctx.arc(handX, handY, h * 0.038, 0, Math.PI * 2);
        ctx.fill();
    });

    // Neck, ears and head.
    ctx.fillStyle = appearance.skin;
    ctx.fillRect(-h * 0.035, -h * 0.78, h * 0.07, h * 0.09);
    [-1, 1].forEach(function (side) {
        ctx.beginPath();
        ctx.arc(side * headR * 0.98, headY, h * 0.028, 0, Math.PI * 2);
        ctx.fill();
    });
    ctx.beginPath();
    ctx.arc(0, headY, headR, 0, Math.PI * 2);
    ctx.fill();

    // Hair.
    ctx.fillStyle = appearance.hair;
    ctx.beginPath();
    if (appearance.hairStyle === "spiky") {
        ctx.moveTo(-headR, headY - headR * 0.25);
        for (let i = 0; i <= 5; i++) {
            const hx = -headR + (i / 5) * headR * 2;
            ctx.lineTo(hx, headY - headR * (i % 2 ? 1.25 : 0.82));
        }
        ctx.lineTo(headR, headY - headR * 0.25);
        ctx.quadraticCurveTo(0, headY - headR * 0.72,
            -headR, headY - headR * 0.25);
    } else {
        ctx.arc(0, headY - headR * 0.18, headR * 1.02,
            Math.PI * 1.02, Math.PI * 1.98);
        ctx.quadraticCurveTo(0, headY - headR * 0.55,
            -headR * 1.02, headY - headR * 0.18);
    }
    ctx.closePath();
    ctx.fill();
    if (appearance.female) {
        // Hair clip in the dress colour.
        ctx.fillStyle = appearance.shirt;
        ctx.beginPath();
        ctx.arc(headR * 0.62, headY - headR * 0.72,
            h * 0.022, 0, Math.PI * 2);
        ctx.fill();
    }

    // Face: blinking eyes, nose, cheeks and a mouth
    // that opens and closes only while speaking.
    const blink = ((o.animMs || 0) + (o.index || 0) * 700) % 3400 < 130;
    ctx.fillStyle = "#111827";
    [-1, 1].forEach(function (side) {
        ctx.beginPath();
        ctx.ellipse(side * h * 0.038, headY + h * 0.008,
            h * 0.012, blink ? h * 0.003 : h * 0.017,
            0, 0, Math.PI * 2);
        ctx.fill();
    });
    ctx.strokeStyle = "rgba(120,72,40,0.8)";
    ctx.lineWidth = Math.max(2, h * 0.008);
    ctx.beginPath();
    ctx.moveTo(h * 0.008, headY + h * 0.025);
    ctx.lineTo(0, headY + h * 0.045);
    ctx.stroke();
    ctx.fillStyle = "rgba(244,114,182,0.35)";
    [-1, 1].forEach(function (side) {
        ctx.beginPath();
        ctx.ellipse(side * h * 0.062, headY + h * 0.045,
            h * 0.022, h * 0.013, 0, 0, Math.PI * 2);
        ctx.fill();
    });
    if (speaking) {
        const open = 0.35 + Math.abs(Math.sin((o.animMs || 0) / 95)) * 0.85;
        ctx.fillStyle = "#7f1d1d";
        ctx.beginPath();
        ctx.ellipse(h * 0.01, headY + h * 0.068,
            h * 0.026, h * 0.03 * open, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#fda4af";
        ctx.beginPath();
        ctx.ellipse(h * 0.01, headY + h * 0.082,
            h * 0.016, h * 0.01 * open, 0, 0, Math.PI * 2);
        ctx.fill();
    } else {
        ctx.strokeStyle = "#7f1d1d";
        ctx.lineWidth = Math.max(2, h * 0.009);
        ctx.beginPath();
        ctx.arc(h * 0.01, headY + h * 0.052, h * 0.032,
            Math.PI * 0.15, Math.PI * 0.85);
        ctx.stroke();
    }
    ctx.restore();
}


// -----------------------------------------------------
// Story-matched background: the scene type is detected
// from the story text itself (gaon, khet, nadi, jungle,
// pahad, baarish, raat, ghar, school, bazaar, sadak)
// and that place is drawn behind the characters, with
// a clear ground strip whose top edge is the exact
// line the characters' feet stand and walk on.
// -----------------------------------------------------
const SAARTHI_STORY_SCENE_KEYWORDS = [
    ["school", ["school", "vidyalay", "pathshala",
        "\u0938\u094d\u0915\u0942\u0932",
        "\u0935\u093f\u0926\u094d\u092f\u093e\u0932\u092f"]],
    ["market", ["bazaar", "bazar", "market", "dukaan",
        "dukan", "shop", "\u092c\u093e\u091c\u093e\u0930",
        "\u0926\u0941\u0915\u093e\u0928"]],
    ["river", ["nadi", "river", "kinara", "kinare",
        "jheel", "lake", "talaab", "talab",
        "\u0928\u0926\u0940", "\u0915\u093f\u0928\u093e\u0930\u093e"]],
    ["field", ["khet", "farm", "field", "fasal", "crop",
        "kheti", "\u0916\u0947\u0924", "\u092b\u0938\u0932"]],
    ["forest", ["jungle", "jangal", "forest", "pedon",
        "ped ke", "van ", "\u091c\u0902\u0917\u0932",
        "\u0935\u0928"]],
    ["mountain", ["pahad", "pahaad", "mountain", "hill",
        "choti", "\u092a\u0939\u093e\u0921\u093c"]],
    ["road", ["sadak", "road", "highway", "gali",
        "\u0938\u0921\u093c\u0915", "\u0917\u0932\u0940"]],
    ["home", ["ghar", "home", "house", "kamra", "room",
        "\u0918\u0930", "\u0915\u092e\u0930\u093e"]],
    ["village", ["gaon", "village", "basti",
        "\u0917\u093e\u0901\u0935", "\u092c\u0938\u094d\u0924\u0940"]]
];

function detectSaarthiStorySceneType(text, previousType) {
    const lower = " " + String(text || "").toLowerCase() + " ";
    // The place named first in the scene wins, so
    // "gaon se khet gaye" starts in the village and
    // the next scene can move to the field.
    let best = null;
    let bestAt = Infinity;
    SAARTHI_STORY_SCENE_KEYWORDS.forEach(function (entry) {
        entry[1].forEach(function (word) {
            const at = lower.indexOf(word);
            if (at >= 0 && at < bestAt) {
                bestAt = at;
                best = entry[0];
            }
        });
    });
    if (best) return best;
    if (/\b(baarish|barish|rain|raining)\b/.test(lower) ||
            lower.includes("\u092c\u093e\u0930\u093f\u0936")) {
        return "rain";
    }
    if (/\b(raat|night|andhera)\b/.test(lower) ||
            lower.includes("\u0930\u093e\u0924")) {
        return "night";
    }
    return previousType || "village";
}

function saarthiStorySceneMood(text, sceneType) {
    const lower = String(text || "").toLowerCase();
    return {
        night: sceneType === "night" ||
            /\b(raat|night|andhera|chaand|chand)\b/.test(lower) ||
            lower.includes("\u0930\u093e\u0924"),
        rain: sceneType === "rain" ||
            /\b(baarish|barish|rain|raining)\b/.test(lower) ||
            lower.includes("\u092c\u093e\u0930\u093f\u0936"),
        sunset: /\b(shaam|sham|evening|sunset|suraj dhal)\b/
            .test(lower) || lower.includes("\u0936\u093e\u092e"),
        morning: /\b(subah|morning|suraj nikla|suraj uga)\b/
            .test(lower) || lower.includes("\u0938\u0941\u092c\u0939")
    };
}

// The one ground line: background ground strip starts
// here and every character's feet/shadow sit exactly
// on it, so nobody floats above the ground.
function saarthiStoryGroundY(H, portrait) {
    return H - (portrait ? 230 : 190);
}

function saarthiStorySeeded(seed) {
    let value = seed * 9301 + 49297;
    return function () {
        value = (value * 9301 + 49297) % 233280;
        return value / 233280;
    };
}

function drawSaarthiStoryHouse(ctx, x, groundY, w, h,
        wall, roof) {
    ctx.fillStyle = wall;
    ctx.fillRect(x, groundY - h, w, h);
    ctx.fillStyle = roof;
    ctx.beginPath();
    ctx.moveTo(x - w * 0.08, groundY - h);
    ctx.lineTo(x + w / 2, groundY - h - h * 0.42);
    ctx.lineTo(x + w * 1.08, groundY - h);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#7c4a21";
    ctx.fillRect(x + w * 0.40, groundY - h * 0.52,
        w * 0.20, h * 0.52);
    ctx.fillStyle = "#fef3c7";
    ctx.fillRect(x + w * 0.10, groundY - h * 0.72,
        w * 0.20, h * 0.24);
    ctx.fillRect(x + w * 0.70, groundY - h * 0.72,
        w * 0.20, h * 0.24);
}

function drawSaarthiStoryTree(ctx, x, groundY, h, sway) {
    ctx.strokeStyle = "#6b4226";
    ctx.lineWidth = Math.max(5, h * 0.07);
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(x, groundY);
    ctx.quadraticCurveTo(x + sway, groundY - h * 0.55,
        x + sway * 1.6, groundY - h * 0.78);
    ctx.stroke();
    const greens = ["#2f7d32", "#43a047", "#66bb6a"];
    greens.forEach(function (green, i) {
        ctx.fillStyle = green;
        ctx.beginPath();
        ctx.arc(x + sway * 1.6 + (i - 1) * h * 0.20,
            groundY - h * (0.82 + (i === 1 ? 0.10 : 0)),
            h * (i === 1 ? 0.30 : 0.23), 0, Math.PI * 2);
        ctx.fill();
    });
}

function drawSaarthiStoryBackground(ctx, W, H, scene,
        animMs, t, portrait, alpha) {
    const type = (scene && scene.sceneType) || "village";
    const mood = saarthiStorySceneMood(
        scene && scene.sceneText, type);
    const groundY = saarthiStoryGroundY(H, portrait);
    const rand = saarthiStorySeeded(
        type.length * 37 + W + (portrait ? 7 : 3));
    ctx.save();
    ctx.globalAlpha = (alpha === undefined ? 1 : alpha);

    // Sky by time of day / weather.
    const sky = ctx.createLinearGradient(0, 0, 0, groundY);
    if (mood.night) {
        sky.addColorStop(0, "#0b1026");
        sky.addColorStop(1, "#26355e");
    } else if (mood.rain) {
        sky.addColorStop(0, "#5b7186");
        sky.addColorStop(1, "#9db4c6");
    } else if (mood.sunset) {
        sky.addColorStop(0, "#7c4dbd");
        sky.addColorStop(0.55, "#f59e6c");
        sky.addColorStop(1, "#ffd9a0");
    } else if (mood.morning) {
        sky.addColorStop(0, "#7ec8f7");
        sky.addColorStop(1, "#fff3c4");
    } else {
        sky.addColorStop(0, "#5db9f5");
        sky.addColorStop(1, "#d8f3ff");
    }
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, groundY + 2);

    // Stars and moon at night; sun otherwise.
    if (mood.night) {
        ctx.fillStyle = "#ffffff";
        for (let i = 0; i < 70; i++) {
            const sx = rand() * W, sy = rand() * groundY * 0.7;
            const tw = 0.5 + 0.5 *
                Math.sin(animMs / 600 + i * 1.7);
            ctx.globalAlpha = (alpha === undefined ? 1 : alpha) *
                (0.35 + tw * 0.65);
            ctx.fillRect(sx, sy, 2.4, 2.4);
        }
        ctx.globalAlpha = (alpha === undefined ? 1 : alpha);
        ctx.fillStyle = "#fef9c3";
        ctx.beginPath();
        ctx.arc(W * 0.82, H * 0.14, 34, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#26355e";
        ctx.beginPath();
        ctx.arc(W * 0.82 + 16, H * 0.14 - 8, 30,
            0, Math.PI * 2);
        ctx.fill();
    } else if (!mood.rain) {
        const sunY = mood.sunset ? groundY - H * 0.20
            : mood.morning ? groundY - H * 0.34 : H * 0.15;
        ctx.fillStyle = "rgba(255,213,79,0.35)";
        ctx.beginPath();
        ctx.arc(W * 0.84, sunY, 58, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#ffd54f";
        ctx.beginPath();
        ctx.arc(W * 0.84, sunY, 38, 0, Math.PI * 2);
        ctx.fill();
    }

    // Moving clouds.
    ctx.fillStyle = mood.night ? "rgba(30,41,70,0.9)"
        : mood.rain ? "rgba(71,85,105,0.95)"
        : "rgba(255,255,255,0.92)";
    for (let i = 0; i < 4; i++) {
        const cx = ((i * 0.29 + 0.08) * W +
            animMs * 0.012 * (1 + i * 0.3)) % (W + 220) - 110;
        const cy = H * (0.09 + i * 0.055);
        [0, 42, 84].forEach(function (off, j) {
            ctx.beginPath();
            ctx.arc(cx + off, cy + (j === 1 ? -12 : 0),
                j === 1 ? 34 : 26, 0, Math.PI * 2);
            ctx.fill();
        });
    }

    // Distant hills / mountains behind the place.
    if (type === "mountain") {
        [[0.02, 0.62, "#7d8aa5"], [0.34, 0.78, "#5d6f8c"],
         [0.66, 0.66, "#8696b3"]].forEach(function (peak) {
            const px = peak[0] * W, pw = W * 0.44;
            const top = groundY - H * peak[1] * 0.62;
            ctx.fillStyle = peak[2];
            ctx.beginPath();
            ctx.moveTo(px, groundY);
            ctx.lineTo(px + pw / 2, top);
            ctx.lineTo(px + pw, groundY);
            ctx.closePath();
            ctx.fill();
            ctx.fillStyle = "#ffffff";
            ctx.beginPath();
            ctx.moveTo(px + pw / 2 - 26, top + 44);
            ctx.lineTo(px + pw / 2, top);
            ctx.lineTo(px + pw / 2 + 26, top + 44);
            ctx.lineTo(px + pw / 2 + 8, top + 34);
            ctx.lineTo(px + pw / 2 - 8, top + 40);
            ctx.closePath();
            ctx.fill();
        });
    } else if (type !== "home" && type !== "school" &&
            type !== "market") {
        ctx.fillStyle = mood.night ? "#1d3a2a" : "#8fce7e";
        ctx.beginPath();
        ctx.moveTo(0, groundY);
        ctx.quadraticCurveTo(W * 0.25, groundY - H * 0.20,
            W * 0.52, groundY);
        ctx.quadraticCurveTo(W * 0.78, groundY - H * 0.15,
            W, groundY);
        ctx.closePath();
        ctx.fill();
    }

    // The place itself, standing on the ground line.
    const sway = Math.sin(animMs / 900) * 4;
    if (type === "village" || type === "rain" ||
            type === "night") {
        drawSaarthiStoryHouse(ctx, W * 0.03, groundY,
            W * 0.24, H * 0.24, "#fde8c8", "#c2410c");
        drawSaarthiStoryHouse(ctx, W * 0.70, groundY,
            W * 0.26, H * 0.27, "#dbeafe", "#1d4ed8");
        drawSaarthiStoryTree(ctx, W * 0.38, groundY,
            H * 0.30, sway);
        drawSaarthiStoryTree(ctx, W * 0.60, groundY,
            H * 0.24, -sway);
    } else if (type === "home") {
        drawSaarthiStoryHouse(ctx, W * 0.22, groundY,
            W * 0.56, H * 0.42, "#fde8c8", "#b45309");
        drawSaarthiStoryTree(ctx, W * 0.08, groundY,
            H * 0.30, sway);
        drawSaarthiStoryTree(ctx, W * 0.92, groundY,
            H * 0.30, -sway);
    } else if (type === "school") {
        ctx.fillStyle = "#fef3c7";
        ctx.fillRect(W * 0.10, groundY - H * 0.40,
            W * 0.80, H * 0.40);
        ctx.fillStyle = "#dc2626";
        ctx.beginPath();
        ctx.moveTo(W * 0.06, groundY - H * 0.40);
        ctx.lineTo(W * 0.50, groundY - H * 0.56);
        ctx.lineTo(W * 0.94, groundY - H * 0.40);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = "#1e3a8a";
        ctx.fillRect(W * 0.34, groundY - H * 0.50,
            W * 0.32, 42);
        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 28px Arial, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText("SCHOOL", W * 0.50, groundY - H * 0.50 + 30);
        ctx.textAlign = "left";
        ctx.fillStyle = "#7c4a21";
        ctx.fillRect(W * 0.45, groundY - H * 0.20,
            W * 0.10, H * 0.20);
        ctx.fillStyle = "#bae6fd";
        [0.16, 0.28, 0.64, 0.76].forEach(function (fx) {
            ctx.fillRect(W * fx, groundY - H * 0.34,
                W * 0.08, H * 0.12);
        });
        // Flag on the roof.
        ctx.strokeStyle = "#374151";
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(W * 0.50, groundY - H * 0.56);
        ctx.lineTo(W * 0.50, groundY - H * 0.68);
        ctx.stroke();
        ctx.fillStyle = "#f97316";
        ctx.beginPath();
        ctx.moveTo(W * 0.50, groundY - H * 0.68);
        ctx.lineTo(W * 0.50 + 52 + Math.sin(animMs / 300) * 5,
            groundY - H * 0.65);
        ctx.lineTo(W * 0.50, groundY - H * 0.62);
        ctx.closePath();
        ctx.fill();
    } else if (type === "market") {
        [0.04, 0.37, 0.70].forEach(function (fx, i) {
            const sx = W * fx, sw = W * 0.28;
            const top = groundY - H * 0.30;
            ctx.fillStyle = ["#fde68a", "#fecdd3", "#bbf7d0"][i];
            ctx.fillRect(sx, top, sw, H * 0.30);
            // Striped awning.
            for (let k = 0; k < 6; k++) {
                ctx.fillStyle = k % 2 ? "#ffffff"
                    : ["#dc2626", "#db2777", "#059669"][i];
                ctx.beginPath();
                ctx.moveTo(sx - 8 + k * (sw + 16) / 6, top);
                ctx.lineTo(sx - 8 + (k + 1) * (sw + 16) / 6, top);
                ctx.lineTo(sx - 16 + (k + 1) * (sw + 16) / 6,
                    top + 34);
                ctx.lineTo(sx - 16 + k * (sw + 16) / 6, top + 34);
                ctx.closePath();
                ctx.fill();
            }
            // Crates of goods on the ground.
            ["#f97316", "#84cc16", "#ef4444"].forEach(
                function (fruit, j) {
                    ctx.fillStyle = "#92400e";
                    ctx.fillRect(sx + 14 + j * sw * 0.30,
                        groundY - 34, sw * 0.26, 34);
                    ctx.fillStyle = fruit;
                    for (let m = 0; m < 3; m++) {
                        ctx.beginPath();
                        ctx.arc(sx + 26 + j * sw * 0.30 + m * 22,
                            groundY - 40, 10, 0, Math.PI * 2);
                        ctx.fill();
                    }
                });
        });
    } else if (type === "field") {
        drawSaarthiStoryTree(ctx, W * 0.06, groundY,
            H * 0.26, sway);
        drawSaarthiStoryTree(ctx, W * 0.94, groundY,
            H * 0.26, -sway);
        // Crop rows rising from the ground line.
        for (let row = 0; row < 3; row++) {
            for (let i = 0; i < 26; i++) {
                const cx = (i / 25) * W +
                    Math.sin(i * 7 + row) * 6;
                const ch = H * (0.10 + row * 0.035);
                ctx.strokeStyle = row % 2 ? "#65a30d" : "#84cc16";
                ctx.lineWidth = 4;
                ctx.beginPath();
                ctx.moveTo(cx, groundY + 4);
                ctx.quadraticCurveTo(cx + sway, groundY - ch * 0.6,
                    cx + sway * 1.6, groundY - ch);
                ctx.stroke();
                ctx.fillStyle = "#facc15";
                ctx.beginPath();
                ctx.ellipse(cx + sway * 1.6, groundY - ch,
                    5, 11, 0.3, 0, Math.PI * 2);
                ctx.fill();
            }
        }
    } else if (type === "river") {
        // Water band behind the bank the characters
        // walk on, with moving waves.
        const waterTop = groundY - H * 0.20;
        const water = ctx.createLinearGradient(
            0, waterTop, 0, groundY);
        water.addColorStop(0, "#38bdf8");
        water.addColorStop(1, "#0369a1");
        ctx.fillStyle = water;
        ctx.fillRect(0, waterTop, W, groundY - waterTop);
        ctx.strokeStyle = "rgba(255,255,255,0.75)";
        ctx.lineWidth = 3;
        for (let row = 0; row < 3; row++) {
            ctx.beginPath();
            for (let x = 0; x <= W; x += 18) {
                const wy = waterTop + 22 + row * H * 0.055 +
                    Math.sin(x / 46 + animMs / 420 + row) * 4;
                if (x === 0) ctx.moveTo(x, wy);
                else ctx.lineTo(x, wy);
            }
            ctx.stroke();
        }
        drawSaarthiStoryTree(ctx, W * 0.05, waterTop + 6,
            H * 0.24, sway);
        drawSaarthiStoryTree(ctx, W * 0.95, waterTop + 6,
            H * 0.24, -sway);
    } else if (type === "forest") {
        for (let i = 0; i < 7; i++) {
            const tx = W * (0.04 + i * 0.155);
            drawSaarthiStoryTree(ctx, tx, groundY,
                H * (0.34 + (i % 3) * 0.07),
                sway * (i % 2 ? 1 : -1));
        }
    } else if (type === "mountain") {
        drawSaarthiStoryTree(ctx, W * 0.07, groundY,
            H * 0.22, sway);
        drawSaarthiStoryTree(ctx, W * 0.93, groundY,
            H * 0.22, -sway);
    } else if (type === "road") {
        drawSaarthiStoryHouse(ctx, W * 0.02, groundY,
            W * 0.20, H * 0.22, "#e0e7ff", "#4338ca");
        drawSaarthiStoryTree(ctx, W * 0.88, groundY,
            H * 0.28, sway);
        // Lamp posts along the road.
        [0.30, 0.66].forEach(function (fx) {
            ctx.strokeStyle = "#374151";
            ctx.lineWidth = 6;
            ctx.beginPath();
            ctx.moveTo(W * fx, groundY);
            ctx.lineTo(W * fx, groundY - H * 0.34);
            ctx.stroke();
            ctx.fillStyle = mood.night ? "#fde68a" : "#e5e7eb";
            ctx.beginPath();
            ctx.arc(W * fx, groundY - H * 0.36, 13,
                0, Math.PI * 2);
            ctx.fill();
        });
    }

    // Ground strip: its top edge is groundY, exactly
    // where the characters' feet and shadows are.
    const groundColors = {
        field: ["#a16207", "#713f12"],
        river: ["#e7c98a", "#c9a45c"],
        road: ["#4b5563", "#374151"],
        market: ["#d6c7ae", "#b8a582"],
        school: ["#cbd5e1", "#94a3b8"],
        home: ["#86c06c", "#5da24a"]
    };
    const gc = groundColors[type] ||
        (mood.night ? ["#2e5d3a", "#1e4028"]
                    : ["#7ec850", "#4e9a3d"]);
    const ground = ctx.createLinearGradient(0, groundY, 0, H);
    ground.addColorStop(0, gc[0]);
    ground.addColorStop(1, gc[1]);
    ctx.fillStyle = ground;
    ctx.fillRect(0, groundY, W, H - groundY);
    // Clear ground line / path edge.
    ctx.fillStyle = "rgba(255,255,255,0.55)";
    ctx.fillRect(0, groundY, W, 4);
    if (type === "road") {
        ctx.fillStyle = "#facc15";
        for (let x = -((animMs / 14) % 90); x < W; x += 90) {
            ctx.fillRect(x, groundY + (H - groundY) * 0.42,
                52, 8);
        }
    } else if (type === "field") {
        ctx.strokeStyle = "rgba(69,26,3,0.55)";
        ctx.lineWidth = 5;
        for (let i = 0; i < 9; i++) {
            ctx.beginPath();
            ctx.moveTo(W * (i / 8), groundY + 6);
            ctx.lineTo(W * (0.5 + (i / 8 - 0.5) * 1.7), H);
            ctx.stroke();
        }
    } else {
        // Grass tufts and stones on the ground.
        for (let i = 0; i < 46; i++) {
            const gx = rand() * W;
            const gy = groundY + 12 + rand() * (H - groundY - 90);
            ctx.strokeStyle = mood.night ? "#3f7d4e" : "#3e8e2f";
            ctx.lineWidth = 3;
            ctx.beginPath();
            ctx.moveTo(gx, gy);
            ctx.lineTo(gx - 5, gy - 13);
            ctx.moveTo(gx, gy);
            ctx.lineTo(gx + 5, gy - 15);
            ctx.stroke();
        }
    }

    // Rain over everything when the story says so.
    if (mood.rain) {
        ctx.strokeStyle = "rgba(191,219,254,0.8)";
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        for (let i = 0; i < 90; i++) {
            const rx = (rand() * W +
                (animMs * 0.35) % W) % W;
            const ry = (rand() * H +
                animMs * 0.75) % H;
            ctx.moveTo(rx, ry);
            ctx.lineTo(rx - 7, ry + 20);
        }
        ctx.stroke();
    }
    ctx.restore();
}

function drawSaarthiStoryCharacters(ctx, W, H, characters,
        characterVoices, currentLine, playing, paused,
        animMs, sceneT, portrait) {
    const names = (characters && characters.length)
        ? characters.slice(0, 5) : ["Hero", "Friend"];
    const speaker = currentLine && currentLine.speaker
        ? String(currentLine.speaker).toLowerCase() : "";
    const narratorScene = !speaker;
    const baseHeight = portrait ? H * 0.40 : H * 0.47;
    const groundY = saarthiStoryGroundY(H, portrait);
    const spacing = Math.min(W * 0.24, (W * 0.78) / Math.max(1, names.length));
    const startX = W / 2 - spacing * (names.length - 1) / 2;
    // During narration everyone walks together across
    // the scene; during dialogue they stand and talk.
    const walkDrift = narratorScene
        ? ((sceneT || 0) - 0.5) * W * 0.14 : 0;

    names.forEach(function (name, index) {
        const isSpeaker = !!speaker &&
            name.toLowerCase() === speaker;
        const profile = characterVoices
            ? characterVoices[name.toLowerCase()] : null;
        const appearance = saarthiStoryCharacterAppearance(
            name, index, profile);
        const scale = isSpeaker ? 1.07 : 1;
        const height = baseHeight * scale;
        const x = startX + index * spacing + walkDrift;
        const y = groundY; // every foot on the same ground line
        // Face the speaker, or face the walking direction.
        let facing = 1;
        if (narratorScene) facing = 1;
        else if (!isSpeaker && speaker) {
            const speakerIndex = names.findIndex(function (item) {
                return item.toLowerCase() === speaker;
            });
            facing = speakerIndex >= index ? 1 : -1;
        } else if (isSpeaker && names.length > 1) {
            facing = index < names.length / 2 ? 1 : -1;
        }
        const phase = animMs / (narratorScene ? 190 : 420) + index * 1.7;
        drawSaarthiStoryCharacter(ctx, appearance, {
            x: x,
            groundY: y,
            height: height,
            facing: facing,
            phase: phase,
            walking: narratorScene && playing && !paused,
            speaking: isSpeaker && playing && !paused,
            highlighted: isSpeaker,
            animMs: animMs,
            index: index
        });
        // Name label above the head (never flipped).
        ctx.save();
        ctx.font = "bold 23px Arial, sans-serif";
        const labelWidth = ctx.measureText(name).width + 26;
        const labelX = Math.max(8, Math.min(W - labelWidth - 8,
            x - labelWidth / 2));
        const labelY = y - height - 48;
        ctx.fillStyle = isSpeaker
            ? "rgba(217,119,6,0.95)" : "rgba(15,23,42,0.78)";
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(labelX, labelY, labelWidth, 36, 18);
        else ctx.rect(labelX, labelY, labelWidth, 36);
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.textBaseline = "middle";
        ctx.fillText(name, labelX + 13, labelY + 19);
        ctx.restore();
    });
}

function appendSaarthiStoryVideo(container, storyText, portrait, options) {
    ensureSaarthiGeneratedImageStyle();
    const parsed = parseSaarthiStory(storyText);
    const wrap = document.createElement("div");
    wrap.className = "saarthi-generated-image";
    wrap.style.maxWidth = portrait ? "340px" : "520px";

    const loading = document.createElement("div");
    loading.className = "saarthi-generated-loading";
    const spinner = document.createElement("span");
    spinner.className = "saarthi-generated-spinner";
    const loadingText = document.createElement("span");
    loading.appendChild(spinner);
    loading.appendChild(loadingText);

    const cast = document.createElement("p");
    cast.style.cssText =
        "font-size:13px;color:#64748b;margin:0 0 8px";
    cast.textContent = parsed.characters.length
        ? "Characters: " + parsed.characters.join(", ") +
          " (each with a different voice) + Narrator"
        : "Narrator voice story";

    const canvas = document.createElement("canvas");
    canvas.width = 720;
    canvas.height = portrait ? 1280 : 720;
    canvas.style.cssText =
        "width:100%;height:auto;display:none;border-radius:14px;" +
        "border:1px solid #cbd5e1;box-sizing:border-box;background:#000";

    const controls = document.createElement("div");
    controls.style.cssText =
        "display:none;gap:8px;flex-wrap:wrap;margin-top:10px";
    const playBtn = document.createElement("button");
    playBtn.type = "button";
    playBtn.className = "saarthi-generated-download";
    playBtn.style.marginTop = "0";
    playBtn.textContent = "\u25B6 Play Story";
    const restartBtn = document.createElement("button");
    restartBtn.type = "button";
    restartBtn.className = "saarthi-generated-download";
    restartBtn.style.marginTop = "0";
    restartBtn.style.background = "#475569";
    restartBtn.textContent = "Restart";
    const downloadBtn = document.createElement("button");
    downloadBtn.type = "button";
    downloadBtn.className =
        "saarthi-download-btn saarthi-generated-download";
    downloadBtn.style.marginTop = "0";
    downloadBtn.textContent = "\u2B07 Download Video";
    downloadBtn.disabled = true;
    controls.appendChild(playBtn);
    controls.appendChild(restartBtn);
    controls.appendChild(downloadBtn);

    const note = document.createElement("p");
    note.style.cssText =
        "font-size:13px;color:#64748b;margin:8px 0 0";
    note.textContent =
        "Voices play in this Saarthi player. The downloaded " +
        "video has background music and subtitles.";

    wrap.appendChild(cast);
    wrap.appendChild(loading);
    wrap.appendChild(canvas);
    wrap.appendChild(controls);
    wrap.appendChild(note);
    container.appendChild(wrap);

    let ready = false;
    let playing = false;
    let paused = false;
    let finished = false;
    let playToken = 0;
    let currentScene = 0;
    let currentLine = null;
    let sceneElapsedMs = 0;
    let sceneEstimateMs = 6000;
    let lastFrameAt = 0;
    let characterAnimMs = 0;
    let audioCtx = null;
    let musicTimer = null;
    let musicStep = 0;
    let recorder = null;
    let recordedChunks = [];
    let recordedUrl = "";
    let recordingDone = null;

    function wrapSubtitle(ctx, text, maxWidth) {
        const words = String(text || "").split(/\s+/);
        const lines = [];
        let line = "";
        words.forEach(function (word) {
            const trial = line ? line + " " + word : word;
            if (ctx.measureText(trial).width > maxWidth && line) {
                lines.push(line);
                line = word;
            } else {
                line = trial;
            }
        });
        if (line) lines.push(line);
        return lines.slice(0, 3);
    }

    // Crossfade state: previous scene background
    // fades out while the new one fades in (~0.9s).
    let transitionFromScene = -1;
    let transitionStartAt = 0;

    function drawScene() {
        const ctx = canvas.getContext("2d");
        const W = canvas.width, H = canvas.height;
        const t = Math.min(1,
            sceneElapsedMs / Math.max(1, sceneEstimateMs));
        // Background drawn to match this scene of the
        // story (gaon/khet/nadi/ghar...), crossfading
        // from the previous scene's place.
        const fadeMs = 900;
        const fadeElapsed = performance.now() - transitionStartAt;
        if (transitionFromScene >= 0 &&
                transitionFromScene !== currentScene &&
                fadeElapsed < fadeMs) {
            const p = Math.max(0, fadeElapsed / fadeMs);
            drawSaarthiStoryBackground(ctx, W, H,
                parsed.scenes[transitionFromScene],
                characterAnimMs, 1, portrait, 1);
            drawSaarthiStoryBackground(ctx, W, H,
                parsed.scenes[currentScene],
                characterAnimMs, t, portrait, p);
        } else {
            drawSaarthiStoryBackground(ctx, W, H,
                parsed.scenes[currentScene],
                characterAnimMs, t, portrait, 1);
        }
        // Animated characters in every scene: they walk
        // together during narration, and the speaking
        // character gestures with a moving mouth.
        drawSaarthiStoryCharacters(ctx, W, H,
            parsed.characters, parsed.characterVoices,
            currentLine, playing, paused,
            characterAnimMs, t, portrait);
        // Scene label.
        ctx.font = "bold 24px Arial, sans-serif";
        const label = "Scene " + (currentScene + 1) + " / " +
            parsed.scenes.length;
        const labelWidth = ctx.measureText(label).width + 28;
        ctx.fillStyle = "rgba(0,0,0,0.55)";
        ctx.beginPath();
        if (ctx.roundRect) {
            ctx.roundRect(16, 16, labelWidth, 42, 21);
        } else {
            ctx.rect(16, 16, labelWidth, 42);
        }
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.textBaseline = "middle";
        ctx.fillText(label, 30, 38);
        // Subtitle: character name plus the spoken line.
        if (currentLine) {
            const speaker = currentLine.speaker || "Narrator";
            ctx.font = "28px Arial, sans-serif";
            const textLines = wrapSubtitle(
                ctx, currentLine.text, W - 72);
            const bandHeight = 46 + textLines.length * 34;
            const bandTop = H - bandHeight;
            const shade = ctx.createLinearGradient(
                0, bandTop, 0, H);
            shade.addColorStop(0, "rgba(0,0,0,0)");
            shade.addColorStop(0.35, "rgba(0,0,0,0.72)");
            shade.addColorStop(1, "rgba(0,0,0,0.88)");
            ctx.fillStyle = shade;
            ctx.fillRect(0, bandTop, W, bandHeight);
            ctx.font = "bold 24px Arial, sans-serif";
            ctx.fillStyle = "#ffffff";
            ctx.fillText(speaker, 36, bandTop + 34);
            ctx.font = "28px Arial, sans-serif";
            ctx.fillStyle = "#ffffff";
            textLines.forEach(function (line, index) {
                ctx.fillText(line, 36, bandTop + 72 + index * 36);
            });
        }
    }

    function animationLoop(now) {
        if (!wrap.isConnected) return;
        if (ready && lastFrameAt && !paused) {
            characterAnimMs += now - lastFrameAt;
            if (playing) sceneElapsedMs += now - lastFrameAt;
        }
        lastFrameAt = now;
        if (ready) {
            // Several reopened players may exist in one
            // chat; only draw the one on screen so the
            // page stays smooth.
            const rect = wrap.getBoundingClientRect();
            if (rect.bottom > 0 &&
                    rect.top < window.innerHeight) {
                drawScene();
            }
        }
        requestAnimationFrame(animationLoop);
    }

    function estimateSpeechMs(text) {
        const words = String(text || "").trim()
            .split(/\s+/).filter(Boolean).length;
        return Math.max(1800, words * 430 + 700);
    }

    function speakLine(line, token) {
        return new Promise(function (resolve) {
            const estimate = estimateSpeechMs(line.text);
            if (!window.speechSynthesis) {
                let waited = 0;
                const timer = setInterval(function () {
                    if (token !== playToken) {
                        clearInterval(timer);
                        resolve();
                        return;
                    }
                    if (!paused) waited += 200;
                    if (waited >= estimate) {
                        clearInterval(timer);
                        resolve();
                    }
                }, 200);
                return;
            }
            const profile = line.speaker
                ? (parsed.characterVoices[
                    line.speaker.toLowerCase()] ||
                    SAARTHI_NARRATOR_PROFILE)
                : SAARTHI_NARRATOR_PROFILE;
            const utterance =
                new SpeechSynthesisUtterance(line.text);
            utterance.lang = saarthiStoryLineLang(line.text);
            utterance.pitch = profile.pitch;
            utterance.rate = profile.rate;
            utterance.volume = 1;
            const voice = pickSaarthiVoiceByGender(
                utterance.lang, profile.gender);
            if (voice) utterance.voice = voice;
            // Keep this character's own pitch/speed: the
            // female-voice safety net must not flatten it.
            utterance.__saarthiStoryVoice = true;
            let settled = false;
            let waited = 0;
            const finish = function () {
                if (settled) return;
                settled = true;
                clearInterval(timer);
                resolve();
            };
            utterance.onend = finish;
            utterance.onerror = finish;
            const timer = setInterval(function () {
                if (token !== playToken) {
                    clearInterval(timer);
                    finish();
                    return;
                }
                if (!paused) waited += 250;
                // Safety net if the browser never fires
                // onend for this line.
                if (waited > estimate + 6000) finish();
            }, 250);
            speechSynthesis.speak(utterance);
        });
    }

    function waitWhilePaused(token) {
        return new Promise(function (resolve) {
            const timer = setInterval(function () {
                if (!paused || token !== playToken) {
                    clearInterval(timer);
                    resolve();
                }
            }, 150);
        });
    }

    // Gentle generated background music. It is audible
    // in the player and mixed into the recording.
    function ensureMusic() {
        if (audioCtx) return audioCtx;
        const AudioCtor = window.AudioContext ||
            window.webkitAudioContext;
        if (!AudioCtor) return null;
        audioCtx = new AudioCtor();
        audioCtx.__saarthiMusicGain = audioCtx.createGain();
        audioCtx.__saarthiMusicGain.gain.value = 0.045;
        audioCtx.__saarthiMusicGain.connect(audioCtx.destination);
        if (typeof audioCtx.createMediaStreamDestination ===
                "function") {
            audioCtx.__saarthiMusicStream =
                audioCtx.createMediaStreamDestination();
            audioCtx.__saarthiMusicGain.connect(
                audioCtx.__saarthiMusicStream);
        }
        return audioCtx;
    }
    function startMusic() {
        const ctx = ensureMusic();
        if (!ctx || musicTimer) return;
        if (ctx.state === "suspended") ctx.resume();
        const notes = [261.63, 329.63, 392.0, 523.25,
            440.0, 392.0, 329.63, 293.66];
        musicTimer = setInterval(function () {
            if (paused || !playing) return;
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = "triangle";
            osc.frequency.value =
                notes[musicStep % notes.length];
            musicStep += 1;
            const at = ctx.currentTime;
            gain.gain.setValueAtTime(0.001, at);
            gain.gain.exponentialRampToValueAtTime(0.7, at + 0.05);
            gain.gain.exponentialRampToValueAtTime(0.001, at + 0.55);
            osc.connect(gain);
            gain.connect(ctx.__saarthiMusicGain);
            osc.start(at);
            osc.stop(at + 0.6);
        }, 520);
    }
    function stopMusic() {
        if (musicTimer) clearInterval(musicTimer);
        musicTimer = null;
    }

    function startRecording() {
        if (typeof MediaRecorder === "undefined" ||
                typeof canvas.captureStream !== "function") {
            note.textContent =
                "Voices play in this Saarthi player. Video " +
                "download is not supported in this browser.";
            return;
        }
        try {
            const ctx = ensureMusic();
            const canvasStream = canvas.captureStream(30);
            const tracks = canvasStream.getVideoTracks().slice();
            if (ctx && ctx.__saarthiMusicStream) {
                ctx.__saarthiMusicStream.stream
                    .getAudioTracks().forEach(function (track) {
                        tracks.push(track);
                    });
            }
            const stream = new MediaStream(tracks);
            let mime = "";
            ["video/webm;codecs=vp9,opus",
             "video/webm;codecs=vp8,opus",
             "video/webm"].forEach(function (candidate) {
                if (!mime &&
                        MediaRecorder.isTypeSupported(candidate)) {
                    mime = candidate;
                }
            });
            recorder = new MediaRecorder(stream, mime
                ? { mimeType: mime, videoBitsPerSecond: 5000000 }
                : { videoBitsPerSecond: 5000000 });
            recordedChunks = [];
            recorder.ondataavailable = function (event) {
                if (event.data && event.data.size) {
                    recordedChunks.push(event.data);
                }
            };
            recordingDone = new Promise(function (resolve) {
                recorder.onstop = resolve;
            });
            recorder.start(250);
        } catch (e) {
            recorder = null;
        }
    }

    async function stopRecording(keep) {
        if (!recorder) return;
        const active = recorder;
        recorder = null;
        try {
            if (active.state !== "inactive") active.stop();
        } catch (e) { /* already stopped */ }
        if (recordingDone) await recordingDone;
        recordingDone = null;
        if (keep && recordedChunks.length) {
            if (recordedUrl) URL.revokeObjectURL(recordedUrl);
            recordedUrl = URL.createObjectURL(
                new Blob(recordedChunks, { type: "video/webm" }));
            downloadBtn.disabled = false;
        }
        recordedChunks = [];
    }

    async function playStory() {
        playToken += 1;
        const token = playToken;
        playing = true;
        paused = false;
        finished = false;
        playBtn.textContent = "\u23F8 Pause";
        if (window.speechSynthesis) speechSynthesis.cancel();
        startMusic();
        startRecording();
        for (let sceneIndex = 0;
                sceneIndex < parsed.scenes.length; sceneIndex++) {
            if (token !== playToken) return;
            if (sceneIndex > 0) {
                transitionFromScene = sceneIndex - 1;
                transitionStartAt = performance.now();
            } else {
                transitionFromScene = -1;
            }
            currentScene = sceneIndex;
            const scene = parsed.scenes[sceneIndex];
            sceneEstimateMs = scene.lines.reduce(
                function (total, line) {
                    return total + estimateSpeechMs(line.text);
                }, 400);
            sceneElapsedMs = 0;
            for (const line of scene.lines) {
                if (token !== playToken) return;
                await waitWhilePaused(token);
                if (token !== playToken) return;
                currentLine = line;
                drawScene();
                await speakLine(line, token);
                await new Promise(function (resolve) {
                    setTimeout(resolve, 250);
                });
            }
        }
        if (token !== playToken) return;
        currentLine = null;
        playing = false;
        finished = true;
        playBtn.textContent = "\u25B6 Play Again";
        stopMusic();
        await stopRecording(true);
        drawScene();
    }

    playBtn.onclick = function () {
        if (!ready) return;
        if (playing && !paused) {
            paused = true;
            playBtn.textContent = "\u25B6 Play";
            if (window.speechSynthesis) speechSynthesis.pause();
            if (recorder && recorder.state === "recording" &&
                    typeof recorder.pause === "function") {
                recorder.pause();
            }
            return;
        }
        if (playing && paused) {
            paused = false;
            playBtn.textContent = "\u23F8 Pause";
            if (window.speechSynthesis) speechSynthesis.resume();
            if (audioCtx && audioCtx.state === "suspended") {
                audioCtx.resume();
            }
            if (recorder && recorder.state === "paused" &&
                    typeof recorder.resume === "function") {
                recorder.resume();
            }
            return;
        }
        playStory();
    };
    restartBtn.onclick = async function () {
        playToken += 1;
        playing = false;
        paused = false;
        finished = false;
        currentScene = 0;
        currentLine = parsed.scenes[0]
            ? parsed.scenes[0].lines[0] : null;
        sceneElapsedMs = 0;
        playBtn.textContent = "\u25B6 Play Story";
        if (window.speechSynthesis) speechSynthesis.cancel();
        stopMusic();
        await stopRecording(false);
        if (ready) drawScene();
    };
    downloadBtn.onclick = function () {
        if (!recordedUrl) return;
        const link = document.createElement("a");
        link.href = recordedUrl;
        link.download = "saarthi-story-video.webm";
        document.body.appendChild(link);
        link.click();
        link.remove();
    };

    // Backgrounds are drawn instantly to match each
    // scene, so creation is fast and never waits on
    // an image service or shows an unrelated photo.
    function createStoryVideo() {
        loadingText.textContent =
            "Creating story video... drawing scenes " +
            "to match your story";
        ready = true;
        currentScene = 0;
        currentLine = parsed.scenes[0]
            ? parsed.scenes[0].lines[0] : null;
        sceneEstimateMs = 6000;
        sceneElapsedMs = 0;
        loading.style.display = "none";
        canvas.style.display = "block";
        controls.style.display = "flex";
        playBtn.textContent = "\u25B6 Play Story";
        drawScene();
        requestAnimationFrame(animationLoop);
        const chat = document.getElementById("chat-box");
        if (chat) chat.scrollTop = chat.scrollHeight;
    }

    // Scenes are drawn instantly on canvas with no
    // image-service wait, so the player is created
    // right away - including when reopened from
    // history, ready to press Play with no extra click.
    createStoryVideo();
    return wrap;
}

function buildSaarthiStoryVideoMessage(storyText, portrait, options) {
    const div = document.createElement("div");
    div.className =
        "message bot saarthi-has-generated-image " +
        "saarthi-has-animated-video saarthi-has-story-video";
    const content = document.createElement("div");
    content.className = "bot-content";
    content.innerHTML =
        '<p class="bot-name"><strong>Saarthi AI</strong></p>' +
        "<p>Here is your story video:</p>";
    appendSaarthiStoryVideo(content, storyText, portrait, options);
    div.appendChild(content);
    return div;
}

function addBotStoryVideoMessage(storyText, portrait, options) {
    const chat = document.getElementById("chat-box");
    if (!chat) return null;
    const div = buildSaarthiStoryVideoMessage(
        storyText, portrait, options);
    chat.appendChild(div);
    chat.scrollTop = chat.scrollHeight;
    return div;
}

function stripSaarthiFileMarkers(text) {
    // Marker content belongs inside the generated file only.
    // It must never be shown or copied as chat text.
    return saarthiCleanCopiedText(text);
}
// Clean any copied/shared text: a file-card copy is the
// filename only, never ready text, sections or the marker.
function saarthiCleanCopiedText(text) {
    // A raw image marker is never copied or saved as text.
    const raw = extractSaarthiImageMarkers(
        String(text || "")).text.trim();
    const extracted = extractSaarthiFileMarkers(raw);
    const markerName = extracted.markers.length
        ? String(extracted.markers[0].filename || "").trim() : "";
    const ready = raw.match(
        /^([^\s]+\.(?:pdf|docx?|pptx?|xlsx?))\s+(?:PDF|Report|PPT|Excel) is ready:/i);
    if (ready) return ready[1];
    if (/^(?:PDF|Report|PPT|Excel) is ready:/i.test(extracted.text)) {
        return markerName;
    }
    return extracted.text;
}
function saarthiFileCardCopyText(card) {
    return saarthiFileCardConfig(card).filename;
}
function saarthiSectionsFromText(rawText, topic) {
    const extracted = extractSaarthiFileMarkers(rawText);
    let body = extracted.text;
    if (!body && extracted.markers.length) {
        body = String(extracted.markers[0].content || "").trim();
    }
    const sections = [];
    let current = null;
    body.split("\n").forEach(function (line) {
        const clean = line.trim();
        const headingMatch = clean.match(/^HEADING:\s*(.+)$/i) ||
            clean.match(/^#{1,3}\s+(.+)$/);
        if (headingMatch) {
            current = { heading: headingMatch[1].trim(), text: "" };
            sections.push(current);
        } else if (current && clean) {
            current.text += (current.text ? "\n" : "") + clean;
        }
    });
    if (sections.length && sections.some(function (x) { return x.text; })) {
        return sections;
    }
    // Plain paragraphs (for example marker content): first
    // short line of each block becomes its heading.
    const blocks = body.split(/\n\s*\n/).map(function (b) {
        return b.trim();
    }).filter(Boolean);
    const parsed = blocks.map(function (block) {
        const lines = block.split("\n").map(function (l) {
            return l.trim();
        }).filter(Boolean);
        if (lines.length >= 2 && lines[0].length <= 80 &&
                !/[.!?]$/.test(lines[0])) {
            return { heading: lines[0], text: lines.slice(1).join("\n") };
        }
        return { heading: topic || "Introduction", text: lines.join("\n") };
    }).filter(function (x) { return x.text; });
    return parsed;
}
function showSaarthiMakingMessage(text) {
    const chat = document.getElementById("chat-box");
    if (!chat) return null;
    const div = document.createElement("div");
    // saarthi-has-file-card stops Copy/Listen decorators.
    div.className = "message bot saarthi-has-file-card saarthi-making";
    div.innerHTML = '<div class="bot-content">' +
        '<p class="bot-name"><strong>Saarthi AI</strong></p>' +
        "<p>" + escapeHTML(text) + "</p></div>";
    chat.appendChild(div);
    chat.scrollTop = chat.scrollHeight;
    return div;
}
function failSaarthiMakingMessage(div, text) {
    if (!div) { addBotMessage(text); return; }
    div.classList.remove("saarthi-making");
    div.innerHTML = '<div class="bot-content">' +
        '<p class="bot-name"><strong>Saarthi AI</strong></p>' +
        "<p>" + escapeHTML(text) + "</p></div>";
}

// Copy / Cut / Delete actions for a file-card message.
// Delete also removes the matching entry from saved history.
function saarthiCopyPlainText(text, button) {
    const oldText = button ? button.textContent : "";
    function done() {
        if (!button) return;
        button.textContent = "Copied";
        setTimeout(function () { button.textContent = oldText; }, 1500);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done).catch(function () {
            saarthiCopyPlainTextFallback(text, done);
        });
    } else {
        saarthiCopyPlainTextFallback(text, done);
    }
}
function saarthiCopyPlainTextFallback(text, done) {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    try { document.execCommand("copy"); } catch (e) {}
    area.remove();
    if (done) done();
}
function deleteSaarthiFileCardMessage(div) {
    const match = div._saarthiHistoryMatch;
    if (match && Array.isArray(currentChat)) {
        for (let i = currentChat.length - 1; i >= 0; i--) {
            if (match(currentChat[i])) {
                currentChat.splice(i, 1);
                break;
            }
        }
        if (typeof saveCurrentChat === "function") saveCurrentChat();
    }
    div.remove();
}
// In-chat file viewer. Clicking a file card opens the file
// in this overlay modal (not a new tab). The header keeps
// the badge, filename and close button; the preview fills
// the rest of the modal with no bottom toolbar.
// options: { filename, badge, badgeColor, div,
//   getBlobUrl: async () => blob URL of the PDF preview }
let saarthiFileViewerOverlay = null;
function closeSaarthiFileViewer() {
    if (!saarthiFileViewerOverlay) return;
    saarthiFileViewerOverlay.remove();
    saarthiFileViewerOverlay = null;
    document.body.style.overflow = "";
    document.removeEventListener("keydown", saarthiFileViewerKeydown);
}
function saarthiFileViewerKeydown(event) {
    if (event.key === "Escape") closeSaarthiFileViewer();
}
function openSaarthiFileViewer(options) {
    ensureSaarthiFileCardStyle();
    closeSaarthiFileViewer();
    const overlay = document.createElement("div");
    overlay.className = "saarthi-file-viewer-overlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-label", options.filename || "File");
    const viewer = document.createElement("div");
    viewer.className = "saarthi-file-viewer";

    const head = document.createElement("div");
    head.className = "saarthi-file-viewer-head";
    const badge = document.createElement("span");
    badge.className = "saarthi-file-badge";
    badge.textContent = options.badge || "PDF";
    badge.style.cssText = "background:" + (options.badgeColor || "#dc2626") +
        ";color:#ffffff;border-radius:6px;padding:3px 8px;" +
        "font-size:12px;font-weight:700;flex:none;";
    const name = document.createElement("span");
    name.className = "saarthi-file-viewer-name";
    name.textContent = options.filename || "File";
    name.title = name.textContent;
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "saarthi-file-viewer-close";
    closeBtn.textContent = "\u2715";
    closeBtn.title = "Close";
    closeBtn.onclick = closeSaarthiFileViewer;
    head.appendChild(badge);
    head.appendChild(name);
    head.appendChild(closeBtn);

    const body = document.createElement("div");
    body.className = "saarthi-file-viewer-body";
    const status = document.createElement("div");
    status.className = "saarthi-file-viewer-status";
    status.textContent = "Opening file...";
    body.appendChild(status);

    viewer.appendChild(head);
    viewer.appendChild(body);
    overlay.appendChild(viewer);
    overlay.addEventListener("click", function (event) {
        if (event.target === overlay) closeSaarthiFileViewer();
    });
    document.body.appendChild(overlay);
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", saarthiFileViewerKeydown);
    saarthiFileViewerOverlay = overlay;
    closeBtn.focus();

    Promise.resolve()
        .then(function () { return options.getBlobUrl(); })
        .then(function (blobUrl) {
            if (saarthiFileViewerOverlay !== overlay) return;
            if (!blobUrl) throw new Error("File is not ready yet.");
            const frame = document.createElement("iframe");
            frame.src = blobUrl;
            frame.title = options.filename || "File preview";
            body.innerHTML = "";
            body.appendChild(frame);
        })
        .catch(function (error) {
            if (saarthiFileViewerOverlay !== overlay) return;
            status.textContent = "Could not open the file: " +
                (error && error.message ? error.message : "Server error");
        });
    return overlay;
}

function saarthiSafeFileName(topic) {
    return String(topic || "saarthi-file")
        .replace(/[^A-Za-z0-9 _-]/g, "")
        .trim()
        .replace(/\s+/g, "-") || "saarthi-file";
}

async function saarthiFetchFileBlob(url, payload) {
    const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
    });
    if (!res.ok) {
        const err = await res.json().catch(function () { return {}; });
        throw new Error(err.error || "Server error");
    }
    return await res.blob();
}

async function saarthiDownloadFromServer(url, payload, filename, button) {
    const oldText = button.textContent;
    button.disabled = true;
    button.textContent = "Downloading...";
    try {
        const blob = await saarthiFetchFileBlob(url, payload);
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = filename;
        link.click();
        setTimeout(function () { URL.revokeObjectURL(link.href); }, 2000);
        button.textContent = "Downloaded";
    } catch (error) {
        addBotMessage("Download failed: " + error.message);
        button.textContent = oldText;
    }
    button.disabled = false;
}

function saarthiFileCardConfig(card) {
    const title = String(card.title || "Saarthi File");
    const base = saarthiSafeFileName(title);
    if (card.kind === "excel") {
        const headers = Array.isArray(card.headers) ? card.headers : [];
        const rows = Array.isArray(card.rows) ? card.rows : [];
        return {
            filename: base + ".xlsx",
            badge: "XLSX",
            badgeColor: "#16a34a",
            pdfUrl: "/make-excel",
            pdfPayload: { title: title, headers: headers, rows: rows, format: "pdf" },
            buttons: [
                {
                    label: "\u2B07 Download Excel (.xlsx)", color: "#16a34a",
                    url: "/make-excel",
                    payload: { title: title, headers: headers, rows: rows, format: "xlsx" },
                    filename: base + ".xlsx"
                },
                {
                    label: "\u2B07 Download PDF", color: "#dc2626",
                    url: "/make-excel",
                    payload: { title: title, headers: headers, rows: rows, format: "pdf" },
                    filename: base + ".pdf"
                }
            ]
        };
    }
    if (card.kind === "pdf") {
        const sections = Array.isArray(card.sections) ? card.sections : [];
        return {
            filename: base + ".pdf",
            badge: "PDF",
            badgeColor: "#dc2626",
            pdfUrl: "/make-report",
            pdfPayload: { title: title, sections: sections, format: "pdf" },
            buttons: [
                {
                    label: "\u2B07 Download PDF", color: "#dc2626",
                    url: "/make-report",
                    payload: { title: title, sections: sections, format: "pdf" },
                    filename: base + ".pdf"
                }
            ]
        };
    }
    if (card.kind === "report") {
        const sections = Array.isArray(card.sections) ? card.sections : [];
        return {
            filename: base + "-report.pdf",
            badge: "PDF",
            badgeColor: "#dc2626",
            pdfUrl: "/make-report",
            pdfPayload: { title: title, sections: sections, format: "pdf" },
            buttons: [
                {
                    label: "\u2B07 Download Word (.docx)", color: "#2563eb",
                    url: "/make-report",
                    payload: { title: title, sections: sections, format: "docx" },
                    filename: base + "-report.docx"
                },
                {
                    label: "\u2B07 Download PDF", color: "#dc2626",
                    url: "/make-report",
                    payload: { title: title, sections: sections, format: "pdf" },
                    filename: base + "-report.pdf"
                }
            ]
        };
    }
    const slides = Array.isArray(card.slides) ? card.slides : [];
    if (card.theme_seed === undefined || card.theme_seed === null) {
        card.theme_seed = Math.floor(Math.random() * 1000000000);
    }
    return {
        filename: base + ".pdf",
        badge: "PDF",
        badgeColor: "#dc2626",
        pdfUrl: "/make-ppt",
        pdfPayload: {
            title: title, slides: slides,
            format: "pdf", theme_seed: card.theme_seed
        },
        buttons: [
            {
                label: "\u2B07 Download PPT (.pptx)", color: "#ea580c",
                url: "/make-ppt",
                payload: {
                    title: title, slides: slides,
                    format: "pptx", theme_seed: card.theme_seed
                },
                filename: base + ".pptx"
            },
            {
                label: "\u2B07 Download PDF", color: "#dc2626",
                url: "/make-ppt",
                payload: {
                    title: title, slides: slides,
                    format: "pdf", theme_seed: card.theme_seed
                },
                filename: base + ".pdf"
            }
        ]
    };
}

function saarthiFileCardText(card) {
    if (card.kind === "excel") {
        const headers = Array.isArray(card.headers) ? card.headers : [];
        const rows = Array.isArray(card.rows) ? card.rows : [];
        return "Excel is ready:\n" + headers.join(" | ") + "\n" +
            rows.map(function (row) { return row.join(" | "); }).join("\n");
    }
    if (card.kind === "pdf" || card.kind === "report") {
        const sections = Array.isArray(card.sections) ? card.sections : [];
        return (card.kind === "pdf" ? "PDF is ready:\n" : "Report is ready:\n") +
            sections.map(function (section) {
            return section.heading + "\n" + section.text;
        }).join("\n\n");
    }
    const slides = Array.isArray(card.slides) ? card.slides : [];
    return "PPT is ready:\n" + slides.map(function (slide, index) {
        return "Slide " + (index + 1) + ": " + slide.heading + "\n" +
            (slide.points || []).map(function (point) {
                return "- " + point;
            }).join("\n");
    }).join("\n\n");
}

async function renderSaarthiFileCard(card, options) {
    options = options || {};
    const chat = document.getElementById("chat-box");
    if (!chat || !card) {
        return null;
    }
    const config = saarthiFileCardConfig(card);
    let blobUrl = "";
    let sizeText = "Click to open";
    if (options.prefetch !== false) {
        const blob = await saarthiFetchFileBlob(
            config.pdfUrl, config.pdfPayload
        );
        blobUrl = URL.createObjectURL(blob);
        sizeText = Math.max(1, Math.round(blob.size / 1024)) + " KB";
    }
    ensureSaarthiFileCardStyle();
    const div = document.createElement("div");
    div.className = "message bot saarthi-has-file-card";
    div.innerHTML =
        '<div class="bot-content">' +
        '<p class="bot-name"><strong>Saarthi AI</strong></p>' +
        '<div class="saarthi-file-card">' +
        '<a class="saarthi-file-card-link" href="' + (blobUrl || "#") + '" ' +
        'target="_blank" rel="noopener" ' +
        'style="display:flex;align-items:center;gap:10px;' +
        'color:#111827;text-decoration:none;">' +
        '<span class="saarthi-file-badge" style="background:' +
        config.badgeColor + ';color:#ffffff;' +
        'border-radius:6px;padding:3px 8px;font-size:12px;font-weight:700;">' +
        escapeHTML(config.badge) + '</span>' +
        '<span class="saarthi-file-name" style="font-weight:700;' +
        'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' +
        escapeHTML(config.filename) + "</span>" +
        '<span class="saarthi-file-size" style="color:#64748b;font-size:13px;' +
        'white-space:nowrap;">' + escapeHTML(sizeText) + "</span></a></div></div>";
    const link = div.querySelector(".saarthi-file-card-link");
    const sizeSpan = div.querySelector(".saarthi-file-size");
    function applyBlob(blob) {
        blobUrl = URL.createObjectURL(blob);
        link.href = blobUrl;
        sizeSpan.textContent =
            Math.max(1, Math.round(blob.size / 1024)) + " KB";
    }
    function openViewer() {
        openSaarthiFileViewer({
            filename: config.filename,
            badge: config.badge,
            badgeColor: config.badgeColor,
            copyText: config.filename,
            div: div,
            getBlobUrl: async function () {
                if (!blobUrl) {
                    const blob = await saarthiFetchFileBlob(
                        config.pdfUrl, config.pdfPayload
                    );
                    applyBlob(blob);
                }
                return blobUrl;
            },
            downloads: config.buttons.map(function (item) {
                return {
                    label: item.label,
                    color: item.color,
                    onClick: function (btn) {
                        saarthiDownloadFromServer(
                            item.url, item.payload, item.filename, btn
                        );
                    }
                };
            })
        });
    }
    link.addEventListener("click", function (event) {
        event.preventDefault();
        openViewer();
    });
    div.querySelector(".saarthi-file-card").addEventListener(
        "click", function (event) {
            if (event.target.closest("button") ||
                    event.target.closest(".saarthi-file-card-link")) {
                return;
            }
            openViewer();
        }
    );
    div._saarthiHistoryMatch = function (entry) {
        return entry && entry.type === "file-card" &&
            (entry.fileCard === card ||
             entry.content === config.filename ||
             entry.content === saarthiFileCardText(card));
    };
    if (options.replace && options.replace.parentNode) {
        options.replace.parentNode.replaceChild(div, options.replace);
    } else {
        chat.appendChild(div);
    }
    chat.scrollTop = chat.scrollHeight;
    if (options.prefetch === false && !blobUrl) {
        saarthiFetchFileBlob(config.pdfUrl, config.pdfPayload)
            .then(applyBlob)
            .catch(function () {
                sizeSpan.textContent = "Click to open";
            });
    }
    return div;
}

function legacyFileCardTitle(previousUserText, fallback) {
    const text = String(previousUserText || "").trim();
    if (!text) {
        return fallback;
    }
    const match =
        text.match(/(?:banao|bana\s*do|bna\s*do|bana\s*ke\s*do|bna\s*ke\s*do)\s+(.+)$/i) ||
        text.match(/(?:excel|spreadsheet|report|ppt|presentation|slides?)\s+(?:on|about|for|par|ke liye)\s+(.+)$/i) ||
        text.match(/^(.+?)\s+(?:ki|ka|ke|par|on)?\s*(?:excel|spreadsheet|report|ppt|presentation)\s+(?:banao|bana|bna)/i);
    let title = match ? match[1].trim() : fallback;
    title = title
        .replace(/^(?:on|about|for|par|ke liye)\s+/i, "")
        .replace(/[.!?]+$/, "")
        .trim();
    if (title.length > 0 && title.length <= 3 &&
            title === title.toLowerCase()) {
        title = title.toUpperCase();
    }
    return title || fallback;
}

// Old history entries only saved plain text, for example
// a ready-file heading followed by pipe separated rows.
// Rebuild the structured card from that text.
function parseLegacyFileCard(content, previousUserText) {
    const text = String(content || "").trim();
    let match = text.match(/^Excel (?:ready hai|is ready):\s*\n?([\s\S]*)$/i);
    if (match) {
        const tableRows = match[1].split("\n")
            .map(function (line) { return line.trim(); })
            .filter(function (line) { return line.includes("|"); })
            .map(function (line) {
                return line.replace(/^\||\|$/g, "").split("|")
                    .map(function (cell) { return cell.trim(); });
            })
            .filter(function (cells) {
                return cells.some(function (cell) {
                    return cell && !/^[-: ]+$/.test(cell);
                });
            });
        if (tableRows.length >= 2) {
            return {
                kind: "excel",
                title: legacyFileCardTitle(
                    previousUserText, "Saarthi Excel"
                ),
                headers: tableRows[0],
                rows: tableRows.slice(1)
            };
        }
        return null;
    }
    match = text.match(/^Report (?:ready hai|is ready):\s*\n?([\s\S]*)$/i);
    if (match) {
        const sections = match[1].trim().split(/\n\s*\n/)
            .map(function (block) {
                const lines = block.split("\n")
                    .map(function (line) { return line.trim(); })
                    .filter(Boolean);
                return {
                    heading: lines[0] || "Section",
                    text: lines.slice(1).join("\n")
                };
            })
            .filter(function (section) {
                return section.heading || section.text;
            });
        if (sections.length) {
            return {
                kind: "report",
                title: legacyFileCardTitle(
                    previousUserText, "Saarthi Report"
                ),
                sections: sections
            };
        }
        return null;
    }
    match = text.match(/^PPT (?:ready hai|is ready):\s*\n?([\s\S]*)$/i);
    if (match) {
        const slides = [];
        let current = null;
        match[1].split("\n").forEach(function (line) {
            const clean = line.trim();
            const slideMatch = clean.match(/^Slide\s+\d+\s*:\s*(.+)$/i);
            if (slideMatch) {
                current = { heading: slideMatch[1].trim(), points: [] };
                slides.push(current);
            } else if (current && clean) {
                current.points.push(clean.replace(/^[-*]\s*/, ""));
            }
        });
        if (slides.length) {
            return {
                kind: "ppt",
                title: legacyFileCardTitle(
                    previousUserText, "Saarthi Presentation"
                ),
                slides: slides,
                theme_seed: Math.floor(Math.random() * 1000000000)
            };
        }
        return null;
    }
    return null;
}

// =====================================================
// REMINDER (Update 9): chat-based reminders, no button.
// Hindi/Hinglish and English requests are accepted, for
// example "remind me at 7 pm to study". Reminders are stored in
// localStorage, so they survive a page refresh. The page
// must be open for the on-time alert; a reminder missed
// while the page was closed is shown on the next open.
// =====================================================

// SAARTHI-REMINDER-PARSER-BEGIN
function formatSaarthiReminderWhen(dueAt, nowMs) {
    const due = new Date(dueAt);
    const now = new Date(nowMs || Date.now());
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
        "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const startOfDay = function (d) {
        return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    };
    const dayDiff = Math.round((startOfDay(due) - startOfDay(now)) / 86400000);
    const hour = due.getHours();
    const hour12 = hour % 12 === 0 ? 12 : hour % 12;
    const minute = String(due.getMinutes()).padStart(2, "0");
    const prefix = dayDiff === 0 ? "today, "
        : (dayDiff === 1 ? "tomorrow, " : "");
    return prefix + months[due.getMonth()] + " " + due.getDate() +
        ", " + hour12 + ":" + minute + " " + (hour >= 12 ? "PM" : "AM");
}

// The reminder speaks back in the language it was set in:
// Hindi/Hinglish in, Hindi out; English in, English out.
function detectSaarthiReminderLang(message) {
    const text = String(message || "").toLowerCase();
    if (/[\u0900-\u097F]/.test(text)) return "hi";
    const hindiWords = ["yaad", "dilan", "dilana", "dilao", "dila",
        "baje", "kal", "aaj", "parso", "subah", "dopahar", "shaam",
        "sham", "raat", "mujhe", "mujhko", "mera", "meri", "mere",
        "main", "hum", "hamara", "hai", "hain", "jana", "karna",
        "karni", "padhna", "padhne", "khana", "khane", "peena",
        "leni", "lena", "dawai", "ghante", "ghanta", "mein", "lagao",
        "karo", "dikhao", "batao", "saare", "paani", "kaam"];
    const englishWords = ["remind", "tomorrow", "today", "morning",
        "afternoon", "evening", "night", "minutes", "minute", "hours",
        "hour", "seconds", "later", "please", "study", "eat", "go",
        "call", "take", "medicine", "homework", "have", "need",
        "must", "will", "my", "show", "list", "cancel", "set"];
    const count = function (words) {
        return words.reduce(function (total, word) {
            const matches = text.match(
                new RegExp("\\b" + word + "\\b", "g"));
            return total + (matches ? matches.length : 0);
        }, 0);
    };
    // Hinglish requests count as Hindi, so Hindi wins ties;
    // a plain English request scores no Hindi words.
    return count(hindiWords) >= count(englishWords) &&
        count(hindiWords) > 0 ? "hi" : "en";
}

// Turns the task into second person, past tense, the way it
// should be spoken when due. Hindi tasks stay in Hindi for
// speech; "I have to go to eat" becomes "you had to go to eat".
function transformSaarthiReminderTask(task, lang) {
    let body = String(task || "").replace(/\s+/g, " ").trim()
        .replace(/[.!?]+$/, "");
    if (!body) return body;
    if (lang === "en") {
        body = body
            .replace(/\bI\s+am\b/gi, "you were")
            .replace(/\bI\s+have\s+to\b/gi, "you had to")
            .replace(/\bI\s+need\s+to\b/gi, "you needed to")
            .replace(/\bI\s+want\s+to\b/gi, "you wanted to")
            .replace(/\bI\s+must\b/gi, "you had to")
            .replace(/\bI\s+will\b/gi, "you had to")
            .replace(/\bI\b/g, "you")
            .replace(/\bme\b/gi, "you")
            .replace(/\bmyself\b/gi, "yourself")
            .replace(/\bmine\b/gi, "yours")
            .replace(/\bmy\b/gi, "your")
            .replace(/\bam\b/gi, "were")
            .replace(/\bis\b/gi, "was")
            .replace(/\bare\b/gi, "were")
            .replace(/\bhave\b/gi, "had")
            .replace(/\bhas\b/gi, "had")
            .replace(/\bneed\s+to\b/gi, "needed to")
            .replace(/\bwant\s+to\b/gi, "wanted to")
            .replace(/\bmust\b/gi, "had to");
        if (!/^you\b/i.test(body)) {
            body = "you had to " + body.charAt(0).toLowerCase() +
                body.slice(1);
        }
        return body;
    }
    body = body
        .replace(/\b(?:mujhe|mujhko|humko|hamein|humein|hamko)\b/gi, "aapko")
        .replace(/\bmaine\b/gi, "aapne")
        .replace(/\bmera\b/gi, "aapka")
        .replace(/\bmeri\b/gi, "aapki")
        .replace(/\bmere\b/gi, "aapke")
        .replace(/\bhamara\b/gi, "aapka")
        .replace(/\bhamari\b/gi, "aapki")
        .replace(/\bhamare\b/gi, "aapke")
        .replace(/\bmain\b/gi, "aap")
        .replace(/\bhum\b/gi, "aap")
        .replace(/\braha\s+(?:hu|hoon|hun)\b/gi, "rahe the")
        .replace(/\brahi\s+(?:hu|hoon|hun)\b/gi, "rahi thi")
        .replace(/\braha\s+hai\b/gi, "raha tha")
        .replace(/\brahi\s+hai\b/gi, "rahi thi")
        .replace(/\brahe\s+hain\b/gi, "rahe the")
        .replace(/(\w*i)\s+hai\b/gi, "$1 thi")
        .replace(/\bhai\b/gi, "tha")
        .replace(/\bhain\b/gi, "the")
        .replace(/\b(?:hu|hoon|hun)\b/gi, "the");
    if (!/^(?:aap|aapko|aapka|aapki|aapke|aapne)\b/i.test(body)) {
        body = "aapko " + body.charAt(0).toLowerCase() + body.slice(1);
    }
    // A bare Hindi infinitive task still needs its past marker.
    if (!/\b(?:tha|thi|the)\s*$/i.test(body)) {
        if (/\w+i\s*$/i.test(body)) body += " thi";
        else if (/\w+(?:na|ne)\s*$/i.test(body)) body += " tha";
    }
    return body;
}

// The full line spoken and shown when the reminder is due,
// in the language the reminder was set in.
function saarthiReminderDuePhrase(reminder) {
    const lang = (reminder && reminder.lang) ||
        detectSaarthiReminderLang(reminder && reminder.text);
    return "Reminder, " +
        transformSaarthiReminderTask(reminder && reminder.text, lang);
}

// Parses one chat message. Returns null when the message is
// not a reminder request, otherwise an action object:
// list / cancel / set (with text and dueAt) / need-text /
// need-time / past.
function parseSaarthiReminder(message, nowMs) {
    const raw = String(message || "").trim();
    const text = raw.toLowerCase();
    if (!text) return null;
    const now = new Date(nowMs || Date.now());
    const nowTime = now.getTime();
    const lang = detectSaarthiReminderLang(raw);

    if (/\b(?:mere|meri|my|saare|sab|all)?\s*reminders?\s+(?:dikhao|dikha\s*do|show|list|batao|bata\s*do)\b/.test(text)
            || /\b(?:show|list|dikhao)\s+(?:me\s+)?(?:mere\s+|my\s+|saare\s+|all\s+)?reminders?\b/.test(text)) {
        return { action: "list", lang: lang };
    }
    if (/\breminders?\s+(?:cancel|hata|band|delete|remove)\b/.test(text)
            || /\b(?:cancel|hata\s*do|delete|remove)\b[^.]*\breminders?\b/.test(text)) {
        return { action: "cancel", lang: lang };
    }

    const hasIntent =
        /\byaad\s*(?:dilana|dilan|dilao|dilaye|dilayega|dilayegi|dila\s*do|dila\s*dena|dila\s*dijiye|dila|kara\s*do|karana|karao|karo)\b/.test(text)
        || /\bremind\s*(?:me|karo|kar\s*do|karna)?\b/.test(text)
        || /\breminder\s+(?:set|lagao|laga\s*do|banao|bana\s*do|add|bhej\s*do|bhejo)\b/.test(text)
        || /\b(?:set|add)\s+(?:a\s+)?reminder\b/.test(text)
        || /\balarm\s*(?:lagao|laga\s*do|set\s*(?:karo|kar\s*do)?|bajao|baja\s*do|karo|kar\s*do)\b/.test(text);
    if (!hasIntent) return null;
    // Questions about reminders are normal chat, not a request.
    if (/\b(?:kya hota|kya hai|what is|kaise kaam|how does)\b/.test(text)) {
        return null;
    }

    let dueAt = null;
    let pastExplicit = false;

    // Relative time, in Hindi/Hinglish or English.
    const wordNumbers = {
        ek: 1, do: 2, teen: 3, char: 4, paanch: 5, das: 10, dus: 10
    };
    let relativeMs = null;
    if (/\b(?:aadha|aadhe)\s+(?:ghanta|ghante|hour)\b/.test(text)) {
        relativeMs = 30 * 60000;
    } else if (/\bin\s+an?\s+hour\b/.test(text)) {
        relativeMs = 60 * 60000;
    } else if (/\bin\s+an?\s+minute\b/.test(text)) {
        relativeMs = 60000;
    } else {
        const rel = text.match(
            /(\d+|ek|do|teen|char|paanch|das|dus)\s*(seconds?|sec|minutes?|mins?|ghante|ghanta|hours?|hrs?)\b/);
        if (rel && /\b(?:me|mein|baad|bad|later|in)\b/.test(text)) {
            const amount = /^\d+$/.test(rel[1])
                ? parseInt(rel[1], 10)
                : wordNumbers[rel[1]];
            const unit = rel[2];
            const unitMs = /^sec/.test(unit) ? 1000
                : (/^(?:minute|min)/.test(unit) ? 60000 : 3600000);
            if (amount > 0) relativeMs = amount * unitMs;
        }
    }
    if (relativeMs !== null) {
        dueAt = nowTime + relativeMs;
    }

    // Clock time, in Hindi/Hinglish or English.
    if (dueAt === null) {
        const dayMatch = text.match(/\b(kal|tomorrow|aaj|today|parso)\b/);
        const periodMatch = text.match(
            /\b(subah|morning|dopahar|afternoon|shaam|sham|evening|raat|night)\b/);
        let clock = null;
        const clockPattern =
            /(?:\bat\s+)?(\d{1,2})(?::(\d{2}))?\s*(baje|a\.?m\.?|p\.?m\.?)?\b/g;
        let found;
        while ((found = clockPattern.exec(text)) !== null) {
            const hasAt = /^at\s/.test(found[0].trim());
            if (found[3] || found[2] !== undefined || hasAt) {
                clock = found;
                break;
            }
        }
        if (clock) {
            const hour = parseInt(clock[1], 10);
            const minute = clock[2] ? parseInt(clock[2], 10) : 0;
            const suffix = (clock[3] || "").replace(/\./g, "");
            const period = periodMatch ? periodMatch[1] : "";
            // Candidate clock readings as [extraDays, hour24].
            // An ambiguous bare hour gives both AM and PM.
            let candidates;
            if (suffix === "am") {
                candidates = [[0, hour === 12 ? 0 : hour]];
            } else if (suffix === "pm") {
                candidates = [[0, hour === 12 ? 12 : hour + 12]];
            } else if (period === "subah" || period === "morning") {
                candidates = [[0, hour === 12 ? 0 : hour]];
            } else if (period === "dopahar" || period === "afternoon"
                    || period === "shaam" || period === "sham"
                    || period === "evening") {
                candidates = [[0, hour === 12 || hour > 12 ? hour : hour + 12]];
            } else if (period === "raat" || period === "night") {
                if (hour === 12) candidates = [[1, 0]];
                else if (hour >= 1 && hour <= 4) candidates = [[1, hour]];
                else if (hour > 12) candidates = [[0, hour]];
                else candidates = [[0, hour + 12]];
            } else if (hour > 12 || hour === 0) {
                candidates = [[0, hour]];
            } else if (hour === 12) {
                candidates = [[0, 12], [1, 0]];
            } else {
                candidates = [[0, hour], [0, hour + 12]];
            }
            const atDay = function (dayOffset, extraDays, hour24) {
                return new Date(now.getFullYear(), now.getMonth(),
                    now.getDate() + dayOffset + extraDays,
                    hour24, minute, 0, 0).getTime();
            };
            if (dayMatch) {
                const dayWord = dayMatch[1];
                const dayOffset = dayWord === "parso" ? 2
                    : (dayWord === "kal" || dayWord === "tomorrow") ? 1 : 0;
                if (candidates.length === 1) {
                    dueAt = atDay(dayOffset, candidates[0][0], candidates[0][1]);
                    if (dayOffset === 0 && dueAt <= nowTime) pastExplicit = true;
                } else if (dayOffset > 0) {
                    // Tomorrow with a bare hour means the morning.
                    dueAt = atDay(dayOffset, candidates[0][0], candidates[0][1]);
                } else {
                    // Today: the next reading still ahead today.
                    for (const candidate of candidates) {
                        const value = atDay(0, candidate[0], candidate[1]);
                        if (value > nowTime) { dueAt = value; break; }
                    }
                    if (dueAt === null) pastExplicit = true;
                }
            } else {
                // Bare hour: the next occurrence from now.
                const options = [];
                for (const candidate of candidates) {
                    options.push(atDay(0, candidate[0], candidate[1]));
                    options.push(atDay(1, candidate[0], candidate[1]));
                }
                const future = options.filter(function (value) {
                    return value > nowTime;
                }).sort(function (a, b) { return a - b; });
                if (future.length) dueAt = future[0];
            }
        }
    }

    if (pastExplicit) return { action: "past", lang: lang };
    if (dueAt === null) return { action: "need-time", lang: lang };

    // Reminder text: the message minus the time and the
    // reminder-request phrase.
    let body = " " + raw + " ";
    body = body.replace(
        /\bremind\s*(?:me|karo|kar\s*do|karna)?\b\s*(?:that|to|ki)?\b/gi, " ");
    body = body.replace(
        /\byaad\s*(?:dilana|dilan|dilao|dilaye|dilayega|dilayegi|dila\s*do|dila\s*dena|dila\s*dijiye|dila|kara\s*do|karana|karao|karo)\b\s*(?:ki|ke|that)?\b/gi, " ");
    body = body.replace(
        /\breminder\s+(?:set|lagao|laga\s*do|banao|bana\s*do|add|bhej\s*do|bhejo)\s*(?:karo|kar\s*do)?\b\s*(?:ki|that)?\b/gi, " ");
    body = body.replace(/\b(?:set|add)\s+(?:a\s+)?reminder\b\s*(?:ki|that)?\b/gi, " ");
    body = body.replace(
        /\balarm\s*(?:lagao|laga\s*do|set\s*(?:karo|kar\s*do)?|bajao|baja\s*do|karo|kar\s*do)\b\s*(?:ki|that)?\b/gi, " ");
    body = body.replace(
        /\b(?:\d+|ek|do|teen|char|paanch|das|dus|aadha|aadhe)\s*(?:seconds?|sec|minutes?|mins?|ghante|ghanta|hours?|hrs?)\s*(?:me|mein|baad|bad|later)?\b/gi, " ");
    body = body.replace(/\bin\s+an?\s+(?:minute|hour)\b/gi, " ");
    body = body.replace(
        /\b(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:baje|a\.?m\.?|p\.?m\.?)\b/i, " ");
    body = body.replace(/\bat\s+\d{1,2}(?::\d{2})?\b/i, " ");
    body = body.replace(/\b(?:kal|aaj|parso|tomorrow|today)\b/gi, " ");
    body = body.replace(
        /\b(?:subah|dopahar|shaam|sham|raat|morning|afternoon|evening|night)\b/gi, " ");
    body = body.replace(/\bplease\b/gi, " ");
    body = body.replace(/[:;]+/g, " ");
    body = body.replace(/\s+/g, " ").trim()
        .replace(/^[.,!?\-–—\s]+/, "")
        .replace(/[.,!?\s]+$/, "");
    let previous;
    do {
        previous = body;
        body = body.replace(
            /^(?:ki|ke|that|ko|par|me|mein|baad|bad|at|in|to|for|aur|and)\s+/i, "");
        body = body.replace(
            /\s+(?:ko|par|me|mein|baad|bad|at|in|to|for)$/i, "");
    } while (body !== previous);
    body = body.trim();

    if (!body || /^(?:kuch|something|reminder)$/i.test(body)) {
        return { action: "need-text", dueAt: dueAt, lang: lang };
    }
    return { action: "set", text: body, dueAt: dueAt, lang: lang };
}
// SAARTHI-REMINDER-PARSER-END

const SAARTHI_REMINDERS_KEY = "saarthi_reminders";

function loadSaarthiReminders() {
    try {
        const list = JSON.parse(
            localStorage.getItem(SAARTHI_REMINDERS_KEY) || "[]");
        return Array.isArray(list) ? list.filter(function (item) {
            return item && item.text && item.dueAt;
        }) : [];
    } catch (error) {
        return [];
    }
}

function saveSaarthiReminders(list) {
    try {
        localStorage.setItem(SAARTHI_REMINDERS_KEY, JSON.stringify(list));
    } catch (error) {
        console.log("Reminder save error:", error);
    }
}

let saarthiReminderAudioCtx = null;

// Browsers only allow sound after a user gesture, so the
// audio context is created/resumed on the Send click that
// sets the reminder; the alarm can then play when due.
function unlockSaarthiReminderAudio() {
    try {
        const AudioCtor = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtor) return null;
        if (!saarthiReminderAudioCtx) {
            saarthiReminderAudioCtx = new AudioCtor();
        }
        if (saarthiReminderAudioCtx.state === "suspended") {
            saarthiReminderAudioCtx.resume();
        }
        return saarthiReminderAudioCtx;
    } catch (error) {
        console.log("Reminder audio unlock error:", error);
        return null;
    }
}

function saarthiReminderBeep() {
    try {
        const ctx = unlockSaarthiReminderAudio();
        if (!ctx) return;
        // Alarm pattern: six beeps in two rounds.
        [0, 0.4, 0.8, 1.7, 2.1, 2.5].forEach(function (offset, index) {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = "sine";
            osc.frequency.value = index % 2 === 0 ? 880 : 1175;
            gain.gain.setValueAtTime(0.001, ctx.currentTime + offset);
            gain.gain.exponentialRampToValueAtTime(
                0.3, ctx.currentTime + offset + 0.03);
            gain.gain.exponentialRampToValueAtTime(
                0.001, ctx.currentTime + offset + 0.3);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(ctx.currentTime + offset);
            osc.stop(ctx.currentTime + offset + 0.32);
        });
    } catch (error) {
        console.log("Reminder beep error:", error);
    }
}

// Speaks the task aloud in the language it was set in.
function speakSaarthiReminder(reminder) {
    try {
        if (!window.speechSynthesis) return;
        const lang = reminder.lang ||
            detectSaarthiReminderLang(reminder.text);
        const speakOnce = function () {
            const utterance = new SpeechSynthesisUtterance(
                saarthiReminderDuePhrase(reminder));
            utterance.lang = lang === "en" ? "en-IN" : "hi-IN";
            utterance.rate = 0.95;
            utterance.pitch = 1.1;
            utterance.volume = 1;
            const voice = pickSaarthiFemaleVoice(utterance.lang);
            if (voice) utterance.voice = voice;
            speechSynthesis.speak(utterance);
        };
        // Let the alarm beeps play first, then speak twice.
        setTimeout(speakOnce, 1400);
        setTimeout(speakOnce, 6500);
    } catch (error) {
        console.log("Reminder speech error:", error);
    }
}

function showSaarthiReminderDue(reminder, missed) {
    const phrase = saarthiReminderDuePhrase(reminder);
    const reply = missed
        ? "⏰ " + phrase.replace(/^Reminder,/, "Reminder (missed),")
        : "⏰ " + phrase;
    addBotMessage(reply);
    try {
        if (Array.isArray(currentChat)
                && currentChat.some(function (item) {
                    return item.role === "user";
                })) {
            currentChat.push({
                role: "assistant", type: "text", content: reply
            });
            saveCurrentChat();
        }
    } catch (error) {
        console.log("Reminder history save error:", error);
    }
    saarthiReminderBeep();
    speakSaarthiReminder(reminder);
    try {
        if (window.Notification && Notification.permission === "granted") {
            new Notification("Saarthi AI Reminder",
                { body: saarthiReminderDuePhrase(reminder) });
        }
    } catch (error) {
        console.log("Reminder notification error:", error);
    }
}

function checkSaarthiReminders() {
    const nowTime = Date.now();
    const all = loadSaarthiReminders();
    const due = all.filter(function (item) { return item.dueAt <= nowTime; });
    if (!due.length) return;
    // Remove first, so a reminder can never fire twice.
    saveSaarthiReminders(all.filter(function (item) {
        return item.dueAt > nowTime;
    }));
    due.sort(function (a, b) { return a.dueAt - b.dueAt; });
    due.forEach(function (reminder) {
        showSaarthiReminderDue(reminder, nowTime - reminder.dueAt > 120000);
    });
}

// =====================================================
// WEB PUSH (closed-page reminders)
// Registers the service worker (/sw.js, scope /),
// subscribes this browser for push, and tells the server
// to send the reminder at the due time. The local alarm
// above stays as a backup while the page is open.
// =====================================================

let saarthiPushReady = null;

function saarthiUrlBase64ToUint8Array(base64String) {
    const padding = "=".repeat((4 - base64String.length % 4) % 4);
    const base64 = (base64String + padding)
        .replace(/-/g, "+").replace(/_/g, "/");
    const raw = window.atob(base64);
    const output = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
        output[i] = raw.charCodeAt(i);
    }
    return output;
}

async function setupSaarthiPush() {
    if (!("serviceWorker" in navigator) ||
            !("PushManager" in window) ||
            !("Notification" in window)) {
        return false;
    }
    try {
        if (Notification.permission === "default") {
            await Notification.requestPermission();
        }
        if (Notification.permission !== "granted") return false;
        const registration = await navigator.serviceWorker.register(
            "/sw.js", { scope: "/" });
        await navigator.serviceWorker.ready;
        let subscription =
            await registration.pushManager.getSubscription();
        if (!subscription) {
            const keyResponse = await fetch("/push-public-key");
            if (!keyResponse.ok) return false;
            const keyData = await keyResponse.json();
            subscription = await registration.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey:
                    saarthiUrlBase64ToUint8Array(keyData.publicKey)
            });
        }
        await fetch("/push-subscribe", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ subscription: subscription.toJSON() })
        });
        return true;
    } catch (error) {
        console.log("Push setup error:", error);
        return false;
    }
}

function scheduleSaarthiPushReminder(reminder) {
    // Fire and forget: the local alarm still works if this fails.
    if (!saarthiPushReady) saarthiPushReady = setupSaarthiPush();
    saarthiPushReady.then(function (ready) {
        if (!ready) return null;
        return fetch("/schedule-reminder", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                id: reminder.id,
                task: saarthiReminderDuePhrase(reminder),
                timestamp: reminder.dueAt
            })
        });
    }).catch(function (error) {
        console.log("Schedule reminder error:", error);
    });
}

// Handles one chat message. Returns the bot reply when the
// message was a reminder request, or null to let normal
// chat continue.
function handleSaarthiReminder(message) {
    const parsed = parseSaarthiReminder(message, Date.now());
    if (!parsed) return null;
    // The spoken reminder keeps the language it was set in;
    // every written confirmation here is in English.
    const lang = parsed.lang || "en";

    if (parsed.action === "list") {
        const pending = loadSaarthiReminders()
            .sort(function (a, b) { return a.dueAt - b.dueAt; });
        if (!pending.length) {
            return "No reminder is set right now. Example: " +
                "\"remind me in 2 minutes to drink water\" or " +
                "\"remind me tomorrow at 7 am to study maths\".";
        }
        const lines = pending.map(function (item, index) {
            return (index + 1) + ". " +
                formatSaarthiReminderWhen(item.dueAt, Date.now()) +
                " \u2014 " + item.text;
        });
        return "Your reminders:\n" + lines.join("\n");
    }

    if (parsed.action === "cancel") {
        const pending = loadSaarthiReminders();
        if (!pending.length) {
            return "There is no reminder to cancel.";
        }
        saveSaarthiReminders([]);
        return "All reminders cancelled (" + pending.length +
            "). No reminder is pending now.";
    }

    if (parsed.action === "need-text") {
        return "I understood the time (" +
            formatSaarthiReminderWhen(parsed.dueAt, Date.now()) +
            "), but not what to remind you about. Write it fully, " +
            "like: \"remind me tomorrow at 7 am to study maths\".";
    }

    if (parsed.action === "need-time") {
        return "I understood the reminder, but no time was given. " +
            "Write it with a time, like: \"remind me in 2 minutes " +
            "to drink water\" or \"remind me tomorrow at 7 am to " +
            "study maths\".";
    }

    if (parsed.action === "past") {
        return "That time has already passed today, so the reminder " +
            "was not set. Write it for tomorrow, like: \"remind me " +
            "tomorrow at 9 pm to take my medicine\".";
    }

    const reminder = {
        id: String(Date.now()) + "-" +
            Math.floor(Math.random() * 1000000),
        text: parsed.text,
        lang: lang,
        dueAt: parsed.dueAt,
        createdAt: Date.now()
    };
    const pending = loadSaarthiReminders();
    pending.push(reminder);
    saveSaarthiReminders(pending);
    // This runs inside the Send click, so it unlocks the
    // alarm sound for when the reminder becomes due.
    unlockSaarthiReminderAudio();
    // Ask for notification permission and set up Web Push
    // only when a reminder is actually set, never on load.
    // Push makes the reminder arrive even if this page is
    // closed; the local alarm above is the backup.
    scheduleSaarthiPushReminder(reminder);
    return "Reminder set for " +
        formatSaarthiReminderWhen(reminder.dueAt, Date.now()) +
        " \u2014 " + reminder.text + ".\n" +
        "At that time the alarm will ring and I will say: \"" +
        saarthiReminderDuePhrase(reminder) + "\". Even if this " +
        "page is closed, a notification will arrive (the server " +
        "must keep running).";
}
let saarthiReminderTimer = null;

function startSaarthiReminders() {
    // Register the service worker quietly; permission is
    // still asked only when a reminder is set.
    try {
        if ("serviceWorker" in navigator) {
            navigator.serviceWorker.register("/sw.js", { scope: "/" })
                .catch(function (error) {
                    console.log("Service worker error:", error);
                });
        }
    } catch (error) {
        console.log("Service worker error:", error);
    }
    checkSaarthiReminders();
    if (!saarthiReminderTimer) {
        saarthiReminderTimer = setInterval(checkSaarthiReminders, 1000);
    }
}

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () {
        setTimeout(startSaarthiReminders, 800);
    });
} else {
    setTimeout(startSaarthiReminders, 800);
}




// =====================================================
// PDF FILES: MERGE + EDIT
// The + menu "PDF file" option can select 2 or more PDFs.
// Selected PDFs show as small chips above the ONE main
// input. Write "merge these PDFs" to merge them, or
// "replace OLD LINE with NEW LINE" to edit one PDF.
// =====================================================

let saarthiPdfFiles = [];

function isSaarthiPdfFile(file) {
    return !!file && ((file.type || "") === "application/pdf" ||
        /\.pdf$/i.test(file.name || ""));
}

function renderSaarthiPdfChips() {
    const preview = document.getElementById("image-preview");
    if (!preview) return;
    preview.innerHTML = "";
    if (!saarthiPdfFiles.length) {
        preview.style.display = "none";
        return;
    }
    const row = document.createElement("div");
    row.style.cssText = "display:flex;gap:8px;flex-wrap:wrap;margin:10px 4px 4px;";
    saarthiPdfFiles.forEach(function (file, index) {
        const chip = document.createElement("span");
        chip.className = "saarthi-pdf-chip";
        chip.style.cssText = "display:inline-flex;align-items:center;gap:8px;" +
            "border:1px solid #cbd5e1;border-radius:999px;padding:6px 8px 6px 12px;" +
            "background:#f8fafc;color:#111827;font-size:13px;max-width:320px;";
        const badge = document.createElement("span");
        badge.textContent = "PDF";
        badge.style.cssText = "background:#dc2626;color:#ffffff;border-radius:6px;" +
            "padding:2px 7px;font-size:11px;font-weight:700;";
        const name = document.createElement("span");
        name.textContent = file.name + " (" +
            Math.max(1, Math.round(file.size / 1024)) + " KB)";
        name.style.cssText = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
        const removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.textContent = "\u2715";
        removeBtn.title = "Remove PDF";
        removeBtn.style.cssText = "border:none;border-radius:50%;width:22px;height:22px;" +
            "background:#ef4444;color:#fff;font-size:11px;font-weight:bold;cursor:pointer;" +
            "display:flex;align-items:center;justify-content:center;padding:0;flex:none;";
        removeBtn.onclick = function () {
            saarthiPdfFiles.splice(index, 1);
            renderSaarthiPdfChips();
        };
        chip.appendChild(badge);
        chip.appendChild(name);
        chip.appendChild(removeBtn);
        row.appendChild(chip);
    });
    preview.appendChild(row);
    preview.style.display = "block";
}

function clearSaarthiPdfFiles() {
    saarthiPdfFiles = [];
    const preview = document.getElementById("image-preview");
    if (preview) {
        preview.innerHTML = "";
        preview.style.display = "none";
    }
}

function addUserPdfMessage(message, names) {
    const chat = document.getElementById("chat-box");
    if (!chat) return;
    const div = document.createElement("div");
    div.className = "message user";
    let html = "<b>You:</b>";
    (names || []).forEach(function (name) {
        html += '<div style="margin-top:6px;"><span style="background:#dc2626;' +
            'color:#ffffff;border-radius:6px;padding:2px 7px;font-size:11px;' +
            'font-weight:700;">PDF</span> ' + escapeHTML(name) + "</div>";
    });
    if (message) {
        html += '<div style="margin-top:6px;">' +
            escapeHTML(message).replace(/\n/g, "<br>") + "</div>";
    }
    div.innerHTML = html;
    chat.appendChild(div);
    chat.scrollTop = chat.scrollHeight;
}

function renderPdfBlobCard(note, blobUrl, filename, sizeBytes) {
    const chat = document.getElementById("chat-box");
    if (!chat) return null;
    ensureSaarthiFileCardStyle();
    const div = document.createElement("div");
    div.className = "message bot saarthi-has-file-card";
    const sizeText = sizeBytes
        ? Math.max(1, Math.round(sizeBytes / 1024)) + " KB"
        : "Click to open";
    div.innerHTML =
        '<div class="bot-content">' +
        '<p class="bot-name"><strong>Saarthi AI</strong></p>' +
        '<div class="saarthi-file-card">' +
        '<a class="saarthi-file-card-link" href="' + blobUrl +
        '" target="_blank" rel="noopener" ' +
        'style="display:flex;align-items:center;gap:10px;' +
        'color:#111827;text-decoration:none;">' +
        '<span class="saarthi-file-badge" style="background:#dc2626;' +
        'color:#ffffff;border-radius:6px;padding:3px 8px;font-size:12px;' +
        'font-weight:700;">PDF</span>' +
        '<span class="saarthi-file-name" style="font-weight:700;' +
        'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' +
        escapeHTML(filename) + "</span>" +
        '<span class="saarthi-file-size" style="color:#64748b;' +
        'font-size:13px;white-space:nowrap;">' +
        escapeHTML(sizeText) + "</span></a></div></div>";
    div._saarthiHistoryMatch = function (entry) {
        return entry && entry.type === "pdf-file" &&
            entry.filename === filename;
    };
    function openViewer() {
        openSaarthiFileViewer({
            filename: filename,
            badge: "PDF",
            badgeColor: "#dc2626",
            copyText: filename,
            div: div,
            getBlobUrl: function () { return blobUrl; },
            downloads: [{
                label: "\u2B07 Download PDF",
                color: "#dc2626",
                onClick: function () {
                    const link = document.createElement("a");
                    link.href = blobUrl;
                    link.download = filename;
                    link.click();
                }
            }]
        });
    }
    div.querySelector(".saarthi-file-card-link").addEventListener(
        "click", function (event) {
            event.preventDefault();
            openViewer();
        }
    );
    div.querySelector(".saarthi-file-card").addEventListener(
        "click", function (event) {
            if (event.target.closest("button") ||
                    event.target.closest(".saarthi-file-card-link")) {
                return;
            }
            openViewer();
        }
    );
    chat.appendChild(div);
    chat.scrollTop = chat.scrollHeight;
    return div;
}

function blobToDataURL(blob) {
    return new Promise(function (resolve) {
        try {
            const reader = new FileReader();
            reader.onload = function () { resolve(reader.result || ""); };
            reader.onerror = function () { resolve(""); };
            reader.readAsDataURL(blob);
        } catch (e) { resolve(""); }
    });
}

// Understand edit instructions in English and Hinglish, for
// example: replace OLD with NEW / OLD -> NEW /
// "is line ko hata kar ye line daal do: OLD -> NEW".
function parseSaarthiPdfEdit(message) {
    const text = String(message || "").trim();
    let match = text.match(
        /replace\s+["'\u201c](.+?)["'\u201d]\s+with\s+["'\u201c](.*?)["'\u201d]\s*$/i);
    if (match) return { oldText: match[1].trim(), newText: match[2].trim() };
    match = text.match(/replace\s+(.+?)\s+with\s+(.+)$/i);
    if (match) return { oldText: match[1].trim(), newText: match[2].trim() };
    // Natural Hinglish: "isme X likha hai uske jagah sirf Y kar do",
    // "X ke jagah Y likh do", "X hata kar Y daal do", "X ko Y se badal do".
    const cleanEditPart = function (value) {
        return String(value || "").trim()
            .replace(/^(?:isme|is\s+pdf\s+me|is\s+file\s+me|pdf\s+me)\s+/i, "")
            .replace(/^(?:sirf|only)\s+/i, "")
            .replace(/^["'\u201c]|["'\u201d]$/g, "")
            .replace(/\s+(?:kar\s*do|likh\s*do|daal\s*do|dal\s*do|bana\s*do)\s*$/i, "")
            .trim();
    };
    match = text.match(
        /^(?:isme\s+|is\s+pdf\s+me\s+|pdf\s+me\s+)?["']?(.+?)["']?\s+likha\s+hai\s+(?:uske|uski|iski|iske)\s+jagah\s+(?:sirf\s+)?["']?(.+?)["']?\s*(?:kar\s*do|likh\s*do|daal\s*do|dal\s*do)?\s*$/i);
    if (match) return { oldText: cleanEditPart(match[1]), newText: cleanEditPart(match[2]) };
    match = text.match(
        /^["']?(.+?)["']?\s+(?:ke|ki)\s+jagah\s+(?:sirf\s+)?["']?(.+?)["']?\s*(?:kar\s*do|likh\s*do|daal\s*do|dal\s*do|likho)?\s*$/i);
    if (match) return { oldText: cleanEditPart(match[1]), newText: cleanEditPart(match[2]) };
    match = text.match(
        /^["']?(.+?)["']?\s+(?:ko\s+)?hata\s*kar\s+(?:sirf\s+)?["']?(.+?)["']?\s+(?:daal|dal|likh)\s*do\s*$/i);
    if (match) return { oldText: cleanEditPart(match[1]), newText: cleanEditPart(match[2]) };
    match = text.match(
        /^["']?(.+?)["']?\s+ko\s+["']?(.+?)["']?\s+se\s+badal\s*do\s*$/i);
    if (match) return { oldText: cleanEditPart(match[1]), newText: cleanEditPart(match[2]) };
    match = text.match(
        /^["']?(.+?)["']?\s+badal\s*kar\s+(?:sirf\s+)?["']?(.+?)["']?\s*(?:kar\s*do|likh\s*do)?\s*$/i);
    if (match) return { oldText: cleanEditPart(match[1]), newText: cleanEditPart(match[2]) };
    match = text.match(/change\s+["']?(.+?)["']?\s+to\s+["']?(.+?)["']?\s*$/i);
    if (match) return { oldText: cleanEditPart(match[1]), newText: cleanEditPart(match[2]) };
    match = text.match(/(.+?)\s*(?:->|=>)\s*(.*)$/);
    if (match && match[1].trim()) {
        const oldText = match[1].trim()
            .replace(/^.*?(?:daal do|dal do|likh do|replace)\s*:\s*/i, "")
            .trim();
        if (oldText) return { oldText: oldText, newText: match[2].trim() };
    }
    match = text.match(
        /^["']?(.+?)["']?\s+ko\s+hata\s*kar\s+["']?(.+?)["']?\s+(?:daal|dal|likh)\s*do\s*$/i);
    if (match) return { oldText: match[1].trim(), newText: match[2].trim() };
    match = text.match(
        /(?:remove|delete|hata\s*do|hatado)\s+(?:this\s+line\s*:?\s*)?["'](.+?)["']\s*$/i);
    if (match) return { oldText: match[1].trim(), newText: "" };
    match = text.match(/(?:is\s+line\s+ko\s+hata\s*do|remove\s+this\s+line)\s*:\s*(.+)$/i);
    if (match) return { oldText: match[1].trim(), newText: "" };
    return null;
}


// =====================================================
// PHOTO MESSAGE HELPERS
// One user bubble holds the photo thumbnail + caption.
// Photos are stored in history as compressed data URLs so
// they still show when the chat is reopened later.
// =====================================================

function clearPhotoSelection() {
    const upload = document.getElementById("imageUpload");
    if (upload) upload.value = "";
    saarthiPdfFiles = [];
    const previewBox = document.getElementById("saarthiPhotoPreviewBox");
    if (previewBox) previewBox.remove();
    const preview = document.getElementById("image-preview");
    if (preview) {
        preview.innerHTML = "";
        preview.style.display = "none";
    }
    const input = document.getElementById("message");
    if (input) {
        input.value = "";
        // There is only ONE writing box, and its placeholder
        // always stays the same.
        input.placeholder = "Ask anything...";
    }
}

function compressPhotoToDataURL(source, maxSize, quality) {
    maxSize = maxSize || 900;
    quality = quality || 0.78;
    return new Promise(function (resolve) {
        try {
            const url = typeof source === "string"
                ? source : URL.createObjectURL(source);
            const img = new Image();
            img.onload = function () {
                try {
                    const scale = Math.min(1,
                        maxSize / Math.max(img.naturalWidth, img.naturalHeight));
                    const canvas = document.createElement("canvas");
                    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
                    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
                    canvas.getContext("2d").drawImage(
                        img, 0, 0, canvas.width, canvas.height);
                    resolve(canvas.toDataURL("image/jpeg", quality));
                } catch (e) { resolve(""); }
            };
            img.onerror = function () { resolve(""); };
            img.src = url;
        } catch (e) { resolve(""); }
    });
}

function addUserPhotoMessage(message, photoSrc) {
    const chat = document.getElementById("chat-box");
    if (!chat) return;
    const div = document.createElement("div");
    div.className = "message user image-message";
    let html = "<b>You:</b>";
    if (photoSrc) {
        html += '<br><img src="' + photoSrc + '" class="chat-image" ' +
            'alt="Uploaded photo" style="max-width:320px;width:100%;' +
            'border-radius:12px;display:block;margin-top:6px;cursor:pointer;">';
    }
    if (message) {
        html += '<div style="margin-top:6px;">' +
            escapeHTML(message).replace(/\n/g, "<br>") + "</div>";
    }
    div.innerHTML = html;
    chat.appendChild(div);
    chat.scrollTop = chat.scrollHeight;
}

function addBotPhotoMessage(note, photoSrc) {
    const chat = document.getElementById("chat-box");
    if (!chat) return null;
    const div = document.createElement("div");
    div.className = "message bot";
    div.innerHTML =
        '<div class="bot-content">' +
        '<p class="bot-name"><strong>Saarthi AI</strong></p>' +
        "<p>" + escapeHTML(note) + "</p>" +
        (photoSrc
            ? '<img src="' + photoSrc + '" alt="Edited photo" ' +
              'style="max-width:420px;width:100%;border-radius:14px;' +
              'border:1px solid #cbd5e1;display:block;margin-top:8px;cursor:pointer;">'
            : "") +
        "</div>";
    if (photoSrc) {
        const row = document.createElement("div");
        row.style.cssText = "display:flex;gap:8px;flex-wrap:wrap;";
        const downloadBtn = document.createElement("button");
        downloadBtn.type = "button";
        downloadBtn.textContent = "\u2B07 Download Photo";
        downloadBtn.style.cssText = "border:none;border-radius:999px;padding:8px 14px;" +
            "background:#7c3aed;color:#ffffff;font-weight:700;cursor:pointer;font-size:13px;";
        downloadBtn.onclick = function () {
            const link = document.createElement("a");
            link.href = photoSrc;
            link.download = "saarthi-edited-photo.jpg";
            link.click();
        };
        row.appendChild(downloadBtn);
        div.querySelector(".bot-content").appendChild(row);
    }
    chat.appendChild(div);
    chat.scrollTop = chat.scrollHeight;
    return div;
}

// =====================================================
// FILE INTENT (broad): however the user phrases it, a
// request for a file/PDF/Word/PPT/Excel must produce a
// file card, never typed text. Any word order, English,
// Hinglish or Hindi roman. Returns { format, topic }
// where format is pdf, word, report, ppt or excel, or
// null when the message is not a file request.
// =====================================================

function detectSaarthiFileIntent(message) {
    const raw = String(message || "").trim();
    if (!raw) return null;
    const text = " " + raw.toLowerCase()
        .replace(/[.!?,;]+/g, " ")
        .replace(/\s+/g, " ") + " ";

    // Requests for an existing official document go to
    // normal chat / live search, not file generation.
    if (/\b(sample|previous|question|model)\s+paper\b/.test(text) ||
        /\b(admit\s+card|result|vacancy|official\s+link|download\s+link)\b/.test(text) ||
        /\bpaper\s+(download|link|chahiye|de\s+do|bhej)/.test(text)) {
        return null;
    }
    // Merge/edit of uploaded PDFs is handled separately.
    if (/\b(merge|combine|join)\b/.test(text) &&
        /\b(pdf|file)/.test(text)) {
        return null;
    }
    if (/\breplace\b/.test(text) && /\bline\b/.test(text)) {
        return null;
    }
    // Statements about already having a file.
    if (/\b(mere\s+paas|i\s+have|i\s+got|already|pehle\s+se)\b/.test(text)) {
        return null;
    }

    const hasPpt = /\b(ppt|pptx|presentation|presenation|powerpoint|power\s+point|slides?)\b/.test(text);
    const hasExcel = /\b(excel|exel|xlsx|xls|spreadsheet)\b/.test(text);
    const hasWord = /\b(word|docx|doc)\b/.test(text);
    const hasPdf = /\b(pdf|p\.d\.f)\b/.test(text);
    const hasReport = /\breport\b/.test(text);
    const hasNotes = /\bnotes?\b/.test(text);
    const hasFileWord = /\b(file|document|download)\b/.test(text);
    if (!hasPpt && !hasExcel && !hasWord && !hasPdf &&
        !hasReport && !hasNotes && !hasFileWord) {
        return null;
    }

    const explicitAsk =
        /\b(de\s+do|dedo|de\s+dijiye|bhej\s+do|bhejdo|bana\s+do|banado|bna\s+do|bana\s+ke\s+do|bana\s+doge|bana\s+sakte|bana\s+sakta|de\s+doge|chahiye|chaiye|chahie|give\s+me|send\s+me|make\s+me|please\s+(make|give|send|create))\b/.test(text);

    // Questions about the format itself stay normal chat,
    // unless the user clearly asks us to make/give it.
    const formatQuestion =
        /\b(what\s+is|whats|meaning|full\s+form|kya\s+hai|kya\s+hota|kaise\s+(khol|khole|open|download|banaye|banate|convert)|how\s+to\s+(open|convert|edit|make|create|download)|open\s+(a\s+|the\s+)?(pdf|file|word|ppt|excel)|convert|nahi\s+ho\s+raha|not\s+opening)\b/.test(text) ||
        /^\s*(pdf|word|ppt|excel|file|presentation)\s+(kya|kaise|what|how)\b/.test(text);
    if (formatQuestion && !explicitAsk) {
        return null;
    }
    if (/^\s*(what|why|when|where|who|which|kya|kaun|kab|kahan)\b/.test(text) &&
        !explicitAsk) {
        return null;
    }

    const hasAction =
        /\b(banao|bana|bna|banakar|banake|de|do|dedo|dijiye|bhej|bhejo|bhejdo|chahiye|chaiye|chahie|give|send|make|create|generate|prepare|design|write|likho|likh|explain|describe|teach|samjhao|samjha|batao|bata|download|notes?|report|milega|mile|sakta|sakte|sakti|kar\s+do|kardo|karke)\b/.test(text);
    const wordCount = text.trim().split(/\s+/).length;
    const bareNounRequest = wordCount <= 7;
    if (!hasAction && !bareNounRequest) {
        return null;
    }
    // A plain statement ending in "hai" is not a request.
    if (/\bhai\s*$/.test(text.trim()) && !explicitAsk &&
        !/\b(banao|bana|give|send|make|create|explain|samjhao)\b/.test(text)) {
        return null;
    }

    let format = "pdf";
    if (hasPpt) format = "ppt";
    else if (hasExcel) format = "excel";
    else if (hasWord) format = "word";
    else if (hasReport) format = "report";
    else if (hasPdf) format = "pdf";
    else format = "pdf"; // file / download / notes

    // Topic: drop format, intent and filler words, keep
    // the rest in the user's own order.
    const stop = new Set([
        "please", "kindly", "mujhe", "muje", "hame", "hume", "humein",
        "main", "mai", "mein", "me", "a", "an", "the", "is", "this",
        "that", "ye", "yeh", "wo", "woh", "iska", "iski", "uska",
        "uski", "topic", "par", "pe", "on", "about", "for", "ko",
        "se", "in", "as", "form", "format", "file", "document",
        "download", "notes", "note", "report", "pdf", "word",
        "docx", "doc", "ppt", "pptx", "presentation", "presenation",
        "powerpoint", "slide", "slides", "excel", "exel", "xlsx",
        "xls", "spreadsheet", "sheet", "explain", "describe",
        "teach", "tell", "samjhao", "samjha", "samjhakar",
        "samjhaakar", "batao", "bata", "batakar", "likho", "likh",
        "likhkar", "give", "send", "de", "do", "dedo", "dijiye",
        "bhej", "bhejo", "bhejdo", "chahiye", "chaiye", "chahie",
        "make", "create", "generate", "prepare", "design", "write",
        "banao", "bana", "bna", "banado", "banake", "banakar",
        "karke", "kar", "karo", "kardo", "karna", "hai", "hain",
        "ho", "jaye", "jayega", "milega", "mile", "sakta",
        "sakte", "sakti", "can", "you", "could", "will", "would",
        "kya", "tum", "aap", "ap", "baare", "bare", "liye", "ek",
        "one", "kuch", "doge", "dogi",
        "ke", "ka", "ki", "of", "and", "aur"
    ]);
    const words = raw.replace(/[.!?,;:]+/g, " ").split(/\s+/)
        .filter(function (word) { return word.length > 0; });
    const keep = words.map(function (word) {
        return !stop.has(word.toLowerCase());
    });
    // Keep small joining words inside a real topic,
    // like "students ke marks" or "history of india".
    words.forEach(function (word, index) {
        const lower = word.toLowerCase();
        if ((lower === "ke" || lower === "ka" || lower === "ki" ||
             lower === "of" || lower === "and" || lower === "aur") &&
            index > 0 && index < words.length - 1 &&
            keep[index - 1] && keep[index + 1]) {
            keep[index] = true;
        }
    });
    let topic = words.filter(function (word, index) {
        return keep[index];
    }).join(" ").replace(/^[\s:,-]+|[\s:,-]+$/g, "").trim();
    if (!topic || /^(pdf|word|ppt|excel|file|notes?|report)$/i.test(topic)) {
        topic = "Saarthi File";
    }
    if (topic.length <= 3 && topic === topic.toLowerCase()) {
        topic = topic.toUpperCase();
    }
    return { format: format, topic: topic };
}

// =====================================================
// SEND MESSAGE
// =====================================================

async function sendMessageInternal() {

    const input = document.getElementById("message");
    const chat = document.getElementById("chat-box");
    const imageUpload = document.getElementById("imageUpload");

    if (!input || !chat) {
        console.error("Message input or chat box not found.");
        return;
    }

    // ONE input only: the instruction is typed in the main
    // "Ask anything..." box.
    const message = input.value.trim();

    const pdfFiles = saarthiPdfFiles.slice();
    const image =
        imageUpload && imageUpload.files.length > 0
            ? imageUpload.files[0]
            : (pdfFiles.length ? pdfFiles[0] : null);


    if (message === "" && !image) {
        return;
    }



    // Shared topic cleanup for PPT/report requests: strip filler words.
    const cleanFileTopic = function (text) {
        let topic = (text || "").trim()
            .replace(/^[\s:,-]+/, "")
            .replace(/^(?:please|kindly)\s+/i, "")
            .replace(/^(?:on|about|for|par|ke liye|topic)\s+/i, "")
            .replace(/^(?:a|an|the)\s+/i, "")
            .replace(/\s+(?:please|for me|ke liye)$/i, "")
            .replace(/[.!?]+$/, "")
            .trim();
        if (topic.length > 0 && topic.length <= 3 && topic === topic.toLowerCase()) topic = topic.toUpperCase();
        return topic;
    };
    const isQuestionOnly = /^\s*(?:what|why|when|where|who|which|kya|kaun|kab|kahan)\b/i.test(message)
        || /^\s*how\s+(?:to|do|can|is)\b/i.test(message);

    // REMINDER (Update 9): clear reminder requests are
    // handled here in the browser and never reach the server.
    if (!image && message) {
        const reminderReply = handleSaarthiReminder(message);
        if (reminderReply !== null) {
            addUserMessage(message);
            currentChat.push({ role: "user", type: "text", content: message });
            input.value = "";
            addBotMessage(reminderReply);
            currentChat.push({
                role: "assistant", type: "text", content: reminderReply
            });
            saveCurrentChat();
            return;
        }
    }



    // PDF MERGE / EDIT: PDFs selected with the + menu.
    // Merge copies pages as they are, so layout, diagrams,
    // photos and flowcharts stay exactly in place.
    const pdfMergeWords = /\b(merge|combine|join|jod\s*do|jodo|jodna|ek\s+saath|ek\s+sath|ek\s+kar\s*do|mila\s*do)\b/i;
    const pdfEdit = pdfFiles.length ? parseSaarthiPdfEdit(message) : null;
    if (pdfFiles.length && message &&
            (pdfMergeWords.test(message) || pdfEdit)) {
        const names = pdfFiles.map(function (file) { return file.name; });
        if (pdfMergeWords.test(message) && pdfFiles.length < 2) {
            addUserPdfMessage(message, names);
            addBotMessage("Select at least 2 PDF files with the + menu, " +
                "then write: merge these PDFs.");
            currentChat.push({ role: "user", type: "pdf-files",
                content: message, names: names });
            currentChat.push({ role: "assistant", type: "text",
                content: "Select at least 2 PDF files with the + menu, " +
                    "then write: merge these PDFs." });
            saveCurrentChat();
            return;
        }
        const isMerge = pdfMergeWords.test(message) && pdfFiles.length >= 2;
        addUserPdfMessage(message, names);
        clearPhotoSelection();
        addBotMessage(isMerge ? "Merging your PDFs..." : "Editing your PDF...");
        try {
            const form = new FormData();
            let filename = "merged.pdf";
            let note = "";
            let res = null;
            if (isMerge) {
                pdfFiles.forEach(function (file) {
                    form.append("pdfs", file);
                });
                res = await fetch("/merge-pdf", { method: "POST", body: form });
            } else {
                form.append("pdf", pdfFiles[0]);
                form.append("instruction", message);
                form.append("old_text", pdfEdit.oldText);
                form.append("new_text", pdfEdit.newText);
                filename = pdfFiles[0].name.replace(/\.pdf$/i, "") + "-edited.pdf";
                res = await fetch("/edit-pdf", { method: "POST", body: form });
            }
            if (!res.ok) {
                const err = await res.json().catch(function () { return {}; });
                throw new Error(err.error || "Server error");
            }
            const blob = await res.blob();
            if (isMerge) {
                const pages = res.headers.get("X-Saarthi-Pages") || "";
                note = "Your merged PDF is ready" +
                    (pages ? " (" + pages + " pages)" : "") + ":";
            } else {
                const count = res.headers.get("X-Saarthi-Replacements") || "";
                note = "Your edited PDF is ready" +
                    (count ? " (" + count + " change" +
                        (count === "1" ? "" : "s") + ")" : "") + ":";
            }
            renderPdfBlobCard(note, URL.createObjectURL(blob), filename, blob.size);
            currentChat.push({
                role: "user", type: "pdf-files",
                content: message, names: names
            });
            currentChat.push({
                role: "assistant", type: "pdf-file",
                content: filename, filename: filename,
                pdfData: blob.size <= 1500000 ? await blobToDataURL(blob) : ""
            });
            saveCurrentChat();
        } catch (error) {
            addBotMessage((isMerge ? "PDF merge failed: " : "PDF edit failed: ") +
                error.message);
            currentChat.push({
                role: "user", type: "pdf-files",
                content: message, names: names
            });
            saveCurrentChat();
        }
        return;
    }
    if (pdfFiles.length && message &&
            /\b(replace|hata|remove|delete|edit|jagah|badal)\b/i.test(message)) {
        addUserPdfMessage(
            message, pdfFiles.map(function (file) { return file.name; }));
        addBotMessage("Write the edit like this: replace OLD LINE with " +
            "NEW LINE, or OLD LINE -> NEW LINE. Copy the old line " +
            "exactly as it is written in the PDF.");
        currentChat.push({ role: "user", type: "pdf-files",
            content: message,
            names: pdfFiles.map(function (file) { return file.name; }) });
        currentChat.push({ role: "assistant", type: "text",
            content: "Write the edit like this: replace OLD LINE with " +
                "NEW LINE, or OLD LINE -> NEW LINE. Copy the old line " +
                "exactly as it is written in the PDF." });
        saveCurrentChat();
        return;
    }

    // PHOTO EDIT (Update 8): photo selected + edit words in the
    // message. Hindi/Hinglish edit phrases are also accepted.
    // Normal questions about a photo still go to normal chat.
    const photoEditWords = /\b(edit|background|bg|black and white|black & white|b\/w|grayscale|bright|dark|blur|enhance|improve|vintage|retro|warm|cool|rotate|ghuma|ghumao|ulta|crop|square|sharp|contrast|vibrant|achha karo|acha karo|accha karo|sundar karo|saaf karo|clear karo|hd karo|rang bhar|color karo|colour karo|badal do|badlo|change kar|hata do|hatao|kar do|karo|bana do|lagao|remove|replace|add kar)\b/i;
    if (image && message && photoEditWords.test(message)
            && /^image\//.test(image.type || "")) {
        // ONE user bubble: photo thumbnail + caption together.
        const userPhotoURL = URL.createObjectURL(image);
        const userPhotoDataPromise = compressPhotoToDataURL(image);
        addUserPhotoMessage(message, userPhotoURL);
        // Clear preview and input IMMEDIATELY on send,
        // not after the answer arrives.
        clearPhotoSelection();
        addBotMessage("Editing your photo... 0s");
        const editProgressEl = document.querySelector(
            "#chat-box .message.bot:last-of-type .bot-content");
        const editStartedAt = Date.now();
        const editProgressTimer = setInterval(function () {
            const secs = Math.round(
                (Date.now() - editStartedAt) / 1000);
            if (editProgressEl) {
                editProgressEl.innerHTML =
                    "<p class=\"bot-name\"><strong>Saarthi AI</strong></p>" +
                    "<p>Editing your photo... " + secs + "s" +
                    (secs >= 8
                        ? " (first time may download a small " +
                          "model, please wait)"
                        : "") + "</p>";
            }
        }, 1000);
        try {
            const form = new FormData();
            form.append("image", image);
            form.append("instruction", message);
            const res = await fetch("/edit-photo", { method: "POST", body: form });
            if (!res.ok) {
                const err = await res.json().catch(function () { return {}; });
                throw new Error(err.error || "Server error");
            }
            const editKind = res.headers.get("X-Saarthi-Edit") || "";
            const blob = await res.blob();
            const editError = res.headers.get("X-Saarthi-Edit-Error") || "";
            const editColor = res.headers.get("X-Saarthi-Edit-Color") || "white";
            const editPlace = res.headers.get("X-Saarthi-Edit-Place") || "";
            const note = editKind === "background-place"
                ? "Background changed to " + (editPlace || "place") + ":"
                : editKind === "background-place-fallback"
                ? "Place background could not be applied. Run " +
                  "pip install \"rembg[cpu]\" once, restart the " +
                  "server, then try again. Photo enhanced instead:"
                : editKind === "background-local"
                    || editKind === "background-rembg"
                ? "Background changed to " + editColor + ":"
                : editKind === "background-fallback"
                ? (editError === "quota-429"
                    ? "AI background edit quota is finished (429), so " +
                      "background could not be changed. " +
                      "Photo enhanced instead:"
                    : "AI background edit could not be done, so " +
                      "background could not be changed. " +
                      "Photo enhanced instead:")
                : editKind === "gemini"
                ? "Background changed:"
                : "Your edited photo is ready:";
            clearInterval(editProgressTimer);
            if (editProgressEl && editProgressEl.parentElement) {
                editProgressEl.parentElement.remove();
            }
            const editedDataURL = await compressPhotoToDataURL(blob, 1100, 0.85);
            const editedSrc = editedDataURL || URL.createObjectURL(blob);
            addBotPhotoMessage(note, editedSrc);
            currentChat.push({
                role: "user", type: "photo", content: message,
                photo: await userPhotoDataPromise, name: image.name
            });
            currentChat.push({
                role: "assistant", type: "photo",
                content: note, photo: editedDataURL
            });
            saveCurrentChat();
        } catch (error) {
            clearInterval(editProgressTimer);
            if (editProgressEl && editProgressEl.parentElement) {
                editProgressEl.parentElement.remove();
            }
            addBotMessage("Photo editing failed: " + error.message);
            currentChat.push({
                role: "user", type: "photo", content: message,
                photo: await userPhotoDataPromise, name: image.name
            });
            saveCurrentChat();
        }
        return;
    }

    // IMAGE GENERATION: "Create a picture for my phone",
    // "tasveer banao pahad ki", "wallpaper chahiye".
    // Rendered directly as a real image with a download
    // button; the raw marker text never reaches the chat.
    // ANIMATED VIDEO: "Make an animated video of a snake",
    // "create animated video of a river". Checked before
    // image generation so a video request is never
    // answered with a still picture.
    // STORY VIDEO: a sent story becomes an animated
    // video with narrator and per-character voices.
    // Checked before plain animated video.
    const storyIntent = (!image && message)
        ? detectSaarthiStoryVideoIntent(message) : null;
    if (storyIntent) {
        addUserMessage(message);
        currentChat.push({ role: "user", type: "text", content: message });
        input.value = "";
        if (storyIntent.needsStory) {
            const askText =
                "Please send your story with the request, " +
                "for example: story ka animated video banao: " +
                "Ek gaon me ek ladka rehta tha... " +
                "For different character voices, write " +
                "dialogue like this: Rahul: Main aa gaya! " +
                "Priya: Bahut badhiya!";
            addBotMessage(askText);
            currentChat.push({
                role: "assistant", type: "text", content: askText
            });
        } else {
            addBotStoryVideoMessage(
                storyIntent.story, storyIntent.portrait);
            currentChat.push({
                role: "assistant", type: "story-video",
                content: "Here is your story video:",
                storyText: storyIntent.story,
                storyPortrait: storyIntent.portrait
            });
        }
        saveCurrentChat();
        return;
    }

    const videoIntent = (!image && message)
        ? detectSaarthiVideoIntent(message) : null;
    if (videoIntent) {
        addUserMessage(message);
        currentChat.push({ role: "user", type: "text", content: message });
        input.value = "";
        addBotAnimatedVideoMessage(
            videoIntent.prompt, videoIntent.portrait);
        currentChat.push({
            role: "assistant", type: "animated-video",
            content: "Here is your animated video:",
            videoPrompt: videoIntent.prompt,
            videoPortrait: videoIntent.portrait
        });
        saveCurrentChat();
        return;
    }

    const imageIntent = (!image && message)
        ? detectSaarthiImageIntent(message) : null;
    if (imageIntent) {
        addUserMessage(message);
        currentChat.push({ role: "user", type: "text", content: message });
        input.value = "";
        const imageCaption = saarthiImageCaptionFor(message);
        addBotGeneratedImageMessage(
            imageCaption, [imageIntent.prompt]);
        currentChat.push({
            role: "assistant", type: "generated-image",
            content: imageCaption,
            imagePrompt: imageIntent.prompt,
            imagePrompts: [imageIntent.prompt],
            imageUrl: saarthiGeneratedImageUrl(imageIntent.prompt)
        });
        saveCurrentChat();
        return;
    }

    // BROAD FILE INTENT: any phrasing that asks for a file
    // routes to a maker below. Only when nothing is selected
    // for merge/edit/photo.
    const fileIntent = (!image && message)
        ? detectSaarthiFileIntent(message) : null;

    // EXCEL MAKER: "excel banao <topic>" / "make excel on <topic>".
    const excelPatterns = [
        /^(?:please\s+)?(?:make|create|generate|prepare)\s+(?:me\s+)?(?:a|an|the)?\s*(?:excel(?:\s+(?:file|sheet))?|spreadsheet)\s*(?:on|about|for|par|ke liye|:|-)?\s*(.*)$/i,
        /^(?:excel|spreadsheet)\s+(?:on|about|for|par|ke liye|:|-)\s*(.+)$/i,
        /(?:excel|spreadsheet)\s+(?:banao|bana\s*do|bna\s*do|bana\s*ke\s*do|bna\s*ke\s*do)\s*(?:on|about|for|par|ke liye|:|-)?\s*(.*)$/i,
        /^(.+?)\s+(?:ki|ka|ke|par|on)?\s*(?:excel|spreadsheet)\s+(?:banao|bana\s*do|bna\s*do|bana\s*ke\s*do|bna\s*ke\s*do)\s*$/i,
        /(?:table|chart)\s+(?:banao|bana\s*do|bna\s*do|bana\s*ke\s*do|bna\s*ke\s*do)\s+(?:excel\s+(?:me|mein|par)\s*)?(?:on|about|for|par|ke liye|:|-)?\s*(.*)$/i,
        /^(.+?)\s+(?:ka|ki|ke)?\s*(?:table|chart)\s+(?:excel\s+(?:me|mein|par)\s*)?(?:banao|bana\s*do|bna\s*do|bana\s*ke\s*do|bna\s*ke\s*do)\s*$/i
    ];
    let excelTopic = (fileIntent && fileIntent.format === "excel")
        ? fileIntent.topic : null;
    if (!isQuestionOnly && !fileIntent) {
        for (const pattern of excelPatterns) {
            const match = message.match(pattern);
            if (match) {
                const cleaned = cleanFileTopic(match[1]);
                if (cleaned) { excelTopic = cleaned; break; }
                if (excelTopic === null) excelTopic = "";
            }
        }
    }
    if (excelTopic !== null && !image) {
        const topic = excelTopic || "Saarthi Excel";
        addUserMessage(message);
        currentChat.push({ role: "user", type: "text", content: message });
        input.value = "";
        const makingDiv = showSaarthiMakingMessage("Making your Excel file: " + topic + " ...");
        try {
            const form = new FormData();
            form.append("message", "Make a data table on this topic: " + topic +
                ". Give one header row and 8 to 12 data rows. Format only like this:\n" +
                "Column1 | Column2 | Column3 | Column4\nValue | Value | Value | Value\n" +
                "Use pipe | between columns. No extra text, no markdown.");
            const chatRes = await fetch("/chat", { method: "POST", body: form });
            const chatData = await chatRes.json();
            const excelReply = extractSaarthiFileMarkers(chatData.reply || "");
            const tableRows = (excelReply.text || (excelReply.markers[0] || {}).content || "").split("\n")
                .map(function (line) { return line.trim(); })
                .filter(function (line) { return line.includes("|"); })
                .map(function (line) {
                    return line.replace(/^\||\|$/g, "").split("|")
                        .map(function (cell) { return cell.trim().replace(/\*\*/g, ""); });
                })
                .filter(function (cells) {
                    return cells.some(function (cell) { return cell && !/^[-: ]+$/.test(cell); });
                });
            const headers = tableRows.length ? tableRows[0] : ["Item", "Details", "Value"];
            const rows = tableRows.length > 1 ? tableRows.slice(1) : [
                [topic, "Main point", ""], ["", "Important fact", ""], ["", "Example", ""]
            ];
            const card = {
                kind: "excel", title: topic,
                headers: headers, rows: rows
            };
            await renderSaarthiFileCard(card, { replace: makingDiv });
            currentChat.push({
                role: "assistant", type: "file-card",
                content: saarthiFileCardCopyText(card), fileCard: card
            });
            saveCurrentChat();
        } catch (error) {
            failSaarthiMakingMessage(makingDiv,
                "Excel could not be created: " + error.message);
        }
        return;
    }

    // PDF MAKER: "explain <topic> in pdf form" / "<topic> ka pdf banao".
    // The answer must come as a PDF file card, not typed text.
    // Questions about PDF itself stay normal chat.
    const pdfPatterns = [
        /^(?:please\s+)?(?:explain|describe|teach|tell\s+me\s+about)\s+(.+?)\s+(?:in|as)\s+(?:a\s+)?pdf(?:\s+(?:form|format|file))?\s*$/i,
        /^(?:please\s+)?(?:explain|describe)\s+(?:in|as)\s+(?:a\s+)?pdf(?:\s+(?:form|format|file))?\s*(?:on|about|for|:|-)?\s*(.+)$/i,
        /^(?:notes?)\s+(?:in|as)\s+(?:a\s+)?pdf\s*(?:on|about|for|par|ke liye|:|-)?\s*(.+)$/i,
        /^notes?\s+(?:on|about|for|par|ke liye)\s+(.+?)\s+(?:in|as)\s+(?:a\s+)?pdf(?:\s+(?:form|format|file))?\s*$/i,
        /^(.+?)\s+(?:ke\s+)?notes?\s+(?:in|as)\s+(?:a\s+)?pdf(?:\s+(?:form|format|file))?\s*$/i,
        /^(.+?)\s+(?:in|as)\s+(?:a\s+)?pdf(?:\s+(?:form|format|file))?\s*$/i,
        /^(?:please\s+)?(?:make|create|generate|prepare|give|send)\s+(?:me\s+)?(?:a|an|the)?\s*pdf(?:\s+(?:file|notes?))?\s*(?:on|about|for|par|ke liye|:|-)?\s*(.*)$/i,
        /^pdf\s+(?:on|about|for|par|ke liye|:|-)\s*(.+)$/i,
        /pdf\s+(?:banao|bana\s*do|bna\s*do|bana\s*ke\s*do|bna\s*ke\s*do)\s*(?:on|about|for|par|ke liye|:|-)?\s*(.*)$/i,
        /^(.+?)\s+(?:ka|ki|ke|par|on)?\s*pdf\s+(?:banao|bana\s*do|bna\s*do|bana\s*ke\s*do|bna\s*ke\s*do)\s*$/i,
        /^pdf\s+(?:me|mein)\s+(?:samjhao|samjha\s*do|batao|likho|do|bhejo)\s*(?:on|about|for|:|-)?\s*(.+)$/i,
        /^(.+?)\s+(?:ko\s+)?pdf\s+(?:me|mein)\s+(?:samjhao|samjha\s*do|batao|likho|do|bhejo|bhej\s*do)\s*$/i,
        /^(?:give|send)\s+(.+?)\s+(?:in|as)\s+(?:a\s+)?pdf(?:\s+(?:form|format|file))?\s*$/i
    ];
    let pdfTopic = (fileIntent && fileIntent.format === "pdf")
        ? fileIntent.topic : null;
    if (!isQuestionOnly && !fileIntent && !/^\s*pdf\s+(?:kya|what|kaise|how)\b/i.test(message)) {
        for (const pattern of pdfPatterns) {
            const match = message.match(pattern);
            if (match) {
                const cleaned = cleanFileTopic(match[1])
                    .replace(/\s+(?:in|as)\s+(?:a\s+)?pdf(?:\s+(?:form|format|file))?$/i, "")
                    .trim();
                if (cleaned && !/^(?:pdf|file|form|format)$/i.test(cleaned)) {
                    pdfTopic = cleaned;
                    break;
                }
                if (pdfTopic === null) pdfTopic = "";
            }
        }
    }

    // REPORT MAKER: "report banao <topic>" / "make a report on <topic>".
    const reportPatterns = [
        /^(?:please\s+)?(?:make|create|generate|prepare|write)\s+(?:me\s+)?(?:a|an|the)?\s*report\s*(?:on|about|for|par|ke liye|:|-)?\s*(.*)$/i,
        /^report\s+(?:on|about|for|par|ke liye|:|-)\s*(.+)$/i,
        /report\s+(?:banao|bana\s*do|bna\s*do|bana\s*ke\s*do|bna\s*ke\s*do)\s*(?:on|about|for|par|ke liye|:|-)?\s*(.*)$/i,
        /^(.+?)\s+(?:ki|ka|ke|par|on)?\s*report\s+(?:banao|bana\s*do|bna\s*do|bana\s*ke\s*do|bna\s*ke\s*do)\s*$/i
    ];
    let reportTopic = pdfTopic;
    if (fileIntent && (fileIntent.format === "word" ||
            fileIntent.format === "report")) {
        reportTopic = fileIntent.topic;
    }
    const isPdfRequest = pdfTopic !== null;
    if (!isQuestionOnly && !isPdfRequest && !fileIntent) {
        for (const pattern of reportPatterns) {
            const match = message.match(pattern);
            if (match) {
                const cleaned = cleanFileTopic(match[1]);
                if (cleaned) { reportTopic = cleaned; break; }
                if (reportTopic === null) reportTopic = "";
            }
        }
    }
    if (reportTopic !== null && !image) {
        const topic = reportTopic || (isPdfRequest ? "Saarthi PDF" : "Saarthi Report");
        addUserMessage(message);
        currentChat.push({ role: "user", type: "text", content: message });
        input.value = "";
        const makingDiv = showSaarthiMakingMessage((isPdfRequest ? "Making your PDF: " : "Making your report: ") + topic + " ...");
        try {
            const form = new FormData();
            form.append("message", (isPdfRequest
                ? "Explain this topic in detail for a PDF document: "
                : "Write a report on this topic: ") + topic +
                ". Give exactly 5 sections. Format only like this:\nHEADING: section title\nParagraph text for this section.\nRepeat for each section. No extra text.");
            const chatRes = await fetch("/chat", { method: "POST", body: form });
            const chatData = await chatRes.json();
            const sections = saarthiSectionsFromText(chatData.reply || "", topic);
            const finalSections = sections.length ? sections : [
                { heading: "Introduction", text: topic },
                { heading: "Main Points", text: "Key idea. Important facts. Examples." },
                { heading: "Conclusion", text: "Summary of the topic." }
            ];
            const card = {
                kind: isPdfRequest ? "pdf" : "report", title: topic,
                sections: finalSections
            };
            await renderSaarthiFileCard(card, { replace: makingDiv });
            currentChat.push({
                role: "assistant", type: "file-card",
                content: saarthiFileCardCopyText(card), fileCard: card
            });
            saveCurrentChat();
        } catch (error) {
            failSaarthiMakingMessage(makingDiv,
                (isPdfRequest ? "PDF" : "Report") +
                " could not be created: " + error.message);
        }
        return;
    }

    // PPT MAKER: "ppt banao <topic>" / "make a ppt for <topic>".
    const pptPatterns = [
        /^(?:please\s+)?(?:make|create|generate|prepare|design)\s+(?:me\s+)?(?:a|an|the)?\s*(?:ppt|presentation|slides?|powerpoint)\s*(?:on|about|for|par|ke liye|:|-)?\s*(.*)$/i,
        /^(?:ppt|presentation|slides?|powerpoint)\s+(?:on|about|for|par|ke liye|:|-)\s*(.+)$/i,
        /(?:ppt|presentation|slides?|powerpoint)\s+(?:banao|bana\s*do|bna\s*do|bana\s*ke\s*do|bna\s*ke\s*do)\s*(?:on|about|for|par|ke liye|:|-)?\s*(.*)$/i,
        /^(.+?)\s+(?:ki|ka|ke|par|on)?\s*(?:ppt|presentation|slides?|powerpoint)\s+(?:banao|bana\s*do|bna\s*do|bana\s*ke\s*do|bna\s*ke\s*do)\s*$/i,
        /^(?:make|create|generate)\s+(.+?)\s+(?:ppt|presentation|slides?|powerpoint)\s*$/i
    ];
    let pptTopic = (fileIntent && fileIntent.format === "ppt")
        ? fileIntent.topic : null;
    if (!isQuestionOnly && !fileIntent) {
        for (const pattern of pptPatterns) {
            const match = message.match(pattern);
            if (match) {
                const cleaned = cleanFileTopic(match[1]);
                if (cleaned) { pptTopic = cleaned; break; }
                if (pptTopic === null) pptTopic = "";
            }
        }
    }
    if (pptTopic !== null && !image) {
        const topic = pptTopic || "Saarthi Presentation";
        const themeSeed = Math.floor(Math.random() * 1000000000);
        addUserMessage(message);
        currentChat.push({ role: "user", type: "text", content: message });
        input.value = "";
        const makingDiv = showSaarthiMakingMessage("Making your PPT: " + topic + " ...");
        try {
            const form = new FormData();
            form.append("message", "Make presentation content on this topic: " + topic +
                ". Give exactly 6 slides. Format only like this:\nHEADING: slide title\n- point one\n- point two\n- point three\nRepeat for each slide. No extra text.");
            const chatRes = await fetch("/chat", { method: "POST", body: form });
            const chatData = await chatRes.json();
            const pptReply = extractSaarthiFileMarkers(chatData.reply || "");
            const replyText = pptReply.text || (pptReply.markers[0] || {}).content || "";
            const slides = [];
            let current = null;
            replyText.split("\n").forEach(function (line) {
                const clean = line.trim();
                if (/^HEADING:/i.test(clean)) {
                    current = { heading: clean.replace(/^HEADING:/i, "").trim(), points: [] };
                    slides.push(current);
                } else if (current && /^[-*]/.test(clean)) {
                    current.points.push(clean.replace(/^[-*]\s*/, ""));
                }
            });
            const finalSlides = slides.length ? slides : [
                { heading: "Introduction", points: [topic] },
                { heading: "Main Points", points: ["Key idea", "Important facts", "Examples"] },
                { heading: "Conclusion", points: ["Summary", "Thank you"] }
            ];
            const card = {
                kind: "ppt", title: topic,
                slides: finalSlides, theme_seed: themeSeed
            };
            await renderSaarthiFileCard(card, { replace: makingDiv });
            currentChat.push({
                role: "assistant", type: "file-card",
                content: saarthiFileCardCopyText(card), fileCard: card
            });
            saveCurrentChat();
        } catch (error) {
            failSaarthiMakingMessage(makingDiv,
                "PPT could not be created: " + error.message);
        }
        return;
    }

    // Show ONE user message: photo thumbnail + caption together.
    let userPhotoDataPromise = null;
    if (image && /^image\//.test(image.type || "")) {
        userPhotoDataPromise = compressPhotoToDataURL(image);
        addUserPhotoMessage(message, URL.createObjectURL(image));
    } else if (pdfFiles.length) {
        addUserPdfMessage(
            message, pdfFiles.map(function (file) { return file.name; }));
    } else if (message !== "") {
        addUserMessage(message);
        if (image) addUserImage(image);
    } else if (image) {
        addUserImage(image);
    }

    // Clear preview and input IMMEDIATELY on send.
    clearPhotoSelection();


    // Typing indicator

    const typing = document.createElement("div");

    typing.className =
        "message bot typing";

    typing.innerHTML = image
        ? "Saarthi AI is analyzing the image..."
        : "Saarthi AI is typing...";

    chat.appendChild(typing);

    chat.scrollTop = chat.scrollHeight;


    try {

       const formData = new FormData();

formData.append(
    "message",
    message
);

if (currentChatId) {
    formData.append("chat_id", currentChatId);
}

if (image) {
    formData.append(
        "image",
        image
    );
}


        const response = await fetch(
            "/chat",
            {
                method: "POST",
                body: formData
            }
        );


        const contentType =
            response.headers.get("content-type") || "";


        let data = {};


        if (contentType.includes("application/json")) {

            data = await response.json();

        }


        if (!response.ok) {

            throw new Error(
                data.error ||
                data.reply ||
                "Server Error: " + response.status
            );

        }


        typing.remove();


        let reply =
            data.reply ||
            "No response received.";

        // The image caption is always in English,
        // whatever language the request or the model
        // reply used.
        const earlyImages = extractSaarthiImageMarkers(reply);
        if (earlyImages.prompts.length) {
            reply = saarthiImageCaptionFor(message) +
                "\n\n[" + "IMAGE: " +
                earlyImages.prompts.join("]\n[" + "IMAGE: ") +
                "]";
        }

        addBotMessage(reply);


        const replyImages = extractSaarthiImageMarkers(reply);
        if (replyImages.prompts.length) {
            // Save the prompt, not the raw marker, so the
            // image shows again when the chat is reopened.
            currentChat.push({
                role: "assistant",
                type: "generated-image",
                content: saarthiImageCaptionFor(message),
                imagePrompt: replyImages.prompts[0],
                imagePrompts: replyImages.prompts,
                imageUrl: saarthiGeneratedImageUrl(
                    replyImages.prompts[0])
            });
        } else {
            currentChat.push({
                role: "assistant",
                type: "text",
                content: stripSaarthiFileMarkers(reply)
            });
        }

        if (data.chat_id) {
    currentChatId = data.chat_id;
}

        if (userPhotoDataPromise) {
            currentChat.splice(currentChat.length - 1, 0, {
                role: "user", type: "photo", content: message,
                photo: await userPhotoDataPromise, name: image.name
            });
        } else if (pdfFiles.length) {
            currentChat.splice(currentChat.length - 1, 0, {
                role: "user", type: "pdf-files", content: message,
                names: pdfFiles.map(function (file) {
                    return file.name;
                })
            });
        } else if (message !== "") {
            currentChat.splice(currentChat.length - 1, 0, {
                role: "user", type: "text", content: message
            });
        }

        saveCurrentChat();


        // Clear image

        if (imageUpload) {

            imageUpload.value = "";

        }


        const preview =
            document.getElementById(
                "image-preview"
            );


        if (preview) {

            preview.innerHTML = "";

            preview.style.display = "none";

        }


        chat.scrollTop =
            chat.scrollHeight;


    } catch (error) {

        console.error(
            "Chat Error:",
            error
        );


        typing.remove();


        addBotMessage(
            "Sorry, something went wrong. " +
            error.message
        );

    }

}



// =====================================================
// SEND BUTTON LOADING ANIMATION
// While the answer is being generated, the Send button
// shows an animated spinner with bouncing dots and stays
// disabled. When the answer is complete (or an error
// happens), the original Send button comes back.
// =====================================================

let saarthiSendBusy = false;

function findSendButton() {
    const input = document.getElementById("message");
    const area = input
        ? (input.closest("form") || input.parentElement)
        : null;
    const scopes = area ? [area, document] : [document];
    for (const scope of scopes) {
        const direct = scope.querySelector(
            "#sendBtn, .send-btn, button[type='submit']"
        );
        if (direct) return direct;
        const buttons = scope.querySelectorAll("button");
        for (const btn of buttons) {
            if ((btn.textContent || "").trim().startsWith("Send")) {
                return btn;
            }
        }
    }
    return null;
}

function setSendLoading(on) {
    const btn = findSendButton();
    if (!btn) return;
    if (on) {
        if (!document.getElementById("saarthi-send-loading-style")) {
            const style = document.createElement("style");
            style.id = "saarthi-send-loading-style";
            style.textContent =
                "@keyframes saarthiSpin{to{transform:rotate(360deg)}}" +
                "@keyframes saarthiBounce{0%,80%,100%{transform:translateY(0);opacity:.5}" +
                "40%{transform:translateY(-5px);opacity:1}}" +
                ".saarthi-spinner{display:inline-block;width:16px;height:16px;" +
                "border:3px solid rgba(255,255,255,.4);border-top-color:#ffffff;" +
                "border-radius:50%;animation:saarthiSpin .7s linear infinite;" +
                "vertical-align:middle;margin-right:8px;}" +
                ".saarthi-dot{display:inline-block;font-size:20px;line-height:1;" +
                "animation:saarthiBounce 1s infinite;}" +
                ".saarthi-dot:nth-child(3){animation-delay:.15s;}" +
                ".saarthi-dot:nth-child(4){animation-delay:.3s;}";
            document.head.appendChild(style);
        }
        if (btn.dataset.saarthiOriginal === undefined) {
            btn.dataset.saarthiOriginal = btn.innerHTML;
        }
        btn.style.minWidth = btn.offsetWidth + "px";
        btn.innerHTML =
            '<span class="saarthi-spinner"></span>' +
            '<span class="saarthi-dot">.</span>' +
            '<span class="saarthi-dot">.</span>' +
            '<span class="saarthi-dot">.</span>';
        btn.disabled = true;
        btn.style.opacity = "0.85";
        btn.style.cursor = "wait";
    } else {
        if (btn.dataset.saarthiOriginal !== undefined) {
            btn.innerHTML = btn.dataset.saarthiOriginal;
            delete btn.dataset.saarthiOriginal;
        }
        btn.disabled = false;
        btn.style.opacity = "";
        btn.style.cursor = "";
        btn.style.minWidth = "";
    }
}

async function sendMessage() {
    unlockSaarthiReminderAudio();
    if (saarthiSendBusy) {
        return;
    }
    const input = document.getElementById("message");
    const imageUpload = document.getElementById("imageUpload");
    const hasText = input && input.value.trim() !== "";
    const hasImage =
        (imageUpload && imageUpload.files && imageUpload.files.length > 0) ||
        saarthiPdfFiles.length > 0;
    if (!hasText && !hasImage) {
        return sendMessageInternal();
    }
    saarthiSendBusy = true;
    setSendLoading(true);
    try {
        await sendMessageInternal();
    } finally {
        saarthiSendBusy = false;
        setSendLoading(false);
    }
}

// =====================================================
// ADD USER MESSAGE
// =====================================================

function addUserMessage(message) {

    const chat =
        document.getElementById(
            "chat-box"
        );

    if (!chat) {
        return;
    }


    const div =
        document.createElement(
            "div"
        );


    div.className =
        "message user";


    div.innerHTML = `
        <b>You:</b>
        ${escapeHTML(message)}
    `;


    chat.appendChild(div);

    chat.scrollTop =
        chat.scrollHeight;

}


// =====================================================
// ADD USER IMAGE
// =====================================================

function addUserImage(image) {

    const chat =
        document.getElementById(
            "chat-box"
        );

    if (!chat) {
        return;
    }


    const div =
        document.createElement(
            "div"
        );


    div.className =
        "message user image-message";


    const imageURL =
        URL.createObjectURL(image);


    div.innerHTML = `
        <b>You:</b>
        <br>

        <img
            src="${imageURL}"
            class="chat-image"
            alt="Uploaded Image"
        >
    `;


    chat.appendChild(div);

}


// =====================================================
// ADD BOT MESSAGE
// =====================================================

function addBotMessage(reply) {
    const imageInfo = extractSaarthiImageMarkers(reply);
    reply = stripSaarthiFileMarkers(imageInfo.text);

    const chat =
        document.getElementById(
            "chat-box"
        );

    if (!chat) {
        return;
    }

    // An image marker becomes a real image in the chat,
    // never raw marker text.
    if (imageInfo.prompts.length) {
        return addBotGeneratedImageMessage(
            reply, imageInfo.prompts);
    }

    const div =
        document.createElement(
            "div"
        );


    div.className =
        "message bot";


    div.innerHTML = `
        <div class="bot-content">

            <p class="bot-name">
                <strong>Saarthi AI</strong>
            </p>

            ${formatResponse(reply)}

        </div>
    `;


    chat.appendChild(div);

    chat.scrollTop =
        chat.scrollHeight;


if (window.MathJax && MathJax.typesetPromise) {
    MathJax.typesetPromise([div]).catch(function (error) {
        console.log("MathJax error:", error);
    });
}
}


// =====================================================
// FORMAT AI RESPONSE
// =====================================================

function formatResponse(text) {

    if (!text) {

        return `
            <p>
                No response received.
            </p>
        `;

    }


    text = stripSaarthiFileMarkers(
        extractSaarthiImageMarkers(String(text)).text);

    text = escapeHTML(text);


    // Code blocks. Clean Python at render time too, so an
    // explanation line, a repeated copy or shifted indentation
    // from the model never shows inside the displayed code.
    // Other languages are left exactly as written.
    text = text.replace(
        /```([\s\S]*?)```/g,
        function (whole, code) {
            const firstLine = code.split("\n")[0].trim()
                .toLowerCase();
            const isPython = /^(python|py|python3)$/.test(firstLine) ||
                (!/^[a-z+#-]+$/.test(firstLine) &&
                    /^\s*(def |class |import |from |for\s+\w+\s+in\s|print\()/m
                        .test(code));
            if (isPython &&
                    typeof window !== "undefined" &&
                    window.saarthiCleanRunnableCode) {
                code = window.saarthiCleanRunnableCode(code);
            }
            return "<pre><code>" + code + "</code></pre>";
        }
    );


    // Headings

    text = text.replace(
        /^###\s+(.*)$/gm,
        "<h3>$1</h3>"
    );


    text = text.replace(
        /^##\s+(.*)$/gm,
        "<h2>$1</h2>"
    );


    text = text.replace(
        /^#\s+(.*)$/gm,
        "<h2>$1</h2>"
    );


    // Bold

    text = text.replace(
        /\*\*(.*?)\*\*/g,
        "<strong>$1</strong>"
    );


    // Numbered list

    text = text.replace(
        /^\s*(\d+)\.\s+(.*)$/gm,
        "<br><strong>$1.</strong> $2"
    );


    // Bullet list

    text = text.replace(
        /^\s*[-*]\s+(.*)$/gm,
        "<br>• $1"
    );


    // Paragraphs

    const paragraphs =
        text.split(/\n\s*\n/);


    text = paragraphs
        .map(function (paragraph) {

            paragraph =
                paragraph.trim();


            if (!paragraph) {
                return "";
            }


            if (
                paragraph.startsWith("<h2>") ||
                paragraph.startsWith("<h3>") ||
                paragraph.startsWith("<pre>") ||
                paragraph.startsWith("<br>")
            ) {

                return paragraph;

            }


            paragraph =
                paragraph.replace(
                    /\n/g,
                    "<br>"
                );


            return `
                <p>
                    ${paragraph}
                </p>
            `;

        })
        .join("");


    return text;

}


// =====================================================
// ESCAPE HTML
// =====================================================

function escapeHTML(text) {

    const div =
        document.createElement(
            "div"
        );

    div.textContent =
        String(text ?? "");

    return div.innerHTML;

}


// =====================================================
// IMAGE PREVIEW
// =====================================================

function setupImagePreview() {
    const imageUpload =
        document.getElementById("imageUpload");
    const preview =
        document.getElementById("image-preview");

    if (!imageUpload || !preview) {
        return;
    }

    imageUpload.setAttribute(
        "accept",
        "image/*,.pdf,video/mp4,video/quicktime," +
        "video/webm,video/x-msvideo,video/mpeg"
    );

    imageUpload.addEventListener("change", function () {
        const chosen = Array.from(this.files || []);
        const chosenPdfs = chosen.filter(isSaarthiPdfFile);
        if (chosenPdfs.length) {
            // Keep adding PDFs: the user can select 2 or more
            // at once, or one by one from the + menu.
            chosenPdfs.forEach(function (file) {
                const exists = saarthiPdfFiles.some(function (old) {
                    return old.name === file.name &&
                        old.size === file.size &&
                        old.lastModified === file.lastModified;
                });
                if (!exists) saarthiPdfFiles.push(file);
            });
            const oldBox = document.getElementById("saarthiPhotoPreviewBox");
            if (oldBox) oldBox.remove();
            renderSaarthiPdfChips();
            this.value = "";
            const input = document.getElementById("message");
            if (input) {
                input.placeholder = "Ask anything...";
                setTimeout(function () { input.focus(); }, 50);
            }
            return;
        }
        const file = chosen[0];

        if (!file) {
            if (!saarthiPdfFiles.length) {
                preview.innerHTML = "";
                preview.style.display = "none";
            }
            return;
        }
        // A photo or video replaces the selected PDFs.
        saarthiPdfFiles = [];

        const ok =
            file.type.startsWith("image/") ||
            file.type === "application/pdf" ||
            file.type.startsWith("video/");

        if (!ok) {
            alert("Please select an image, PDF, or video.");
            this.value = "";
            return;
        }

        let icon = "📎";
        if (file.type.startsWith("image/")) icon = "📷";
        if (file.type === "application/pdf") icon = "📄";
        if (file.type.startsWith("video/")) icon = "🎬";

        if (file.type.startsWith("image/")) {
            // The thumbnail preview box is the preview for
            // photos; writing happens in the one main input.
            preview.innerHTML = "";
            preview.style.display = "block";
            return;
        }
        preview.innerHTML = `
            <div class="image-name">
                ${icon} ${escapeHTML(file.name)}
                <button type="button" id="remove-upload"
                    style="margin-left:10px;background:#ef4444;
                    color:#fff;border:none;border-radius:50%;
                    width:24px;height:24px;cursor:pointer;
                    font-weight:bold;">✕</button>
            </div>
        `;
        preview.style.display = "block";

        document.getElementById("remove-upload")
            .addEventListener("click", function () {
                imageUpload.value = "";
                preview.innerHTML = "";
                preview.style.display = "none";
            });
    });
}

// =====================================================
// ENTER KEY
// =====================================================

function setupEnterKey() {

    const input =
        document.getElementById(
            "message"
        );


    if (!input) {
        return;
    }


    input.addEventListener(
        "keydown",
        function (event) {

            if (
                event.key === "Enter" &&
                !event.shiftKey
            ) {

                event.preventDefault();

                sendMessage();

            }

        }
    );

}


// =====================================================
// NEW CHAT
// =====================================================

function newChat() {

    const chat =
        document.getElementById(
            "chat-box"
        );


    if (!chat) {
        return;
    }


    if (currentChat.length > 0) {

        saveCurrentChat();

    }


    currentChat = [];
    currentChatId = null;


    chat.innerHTML = `

        <div class="message bot">

            <div class="bot-content">

                <p class="welcome">
                    👋 Welcome to
                    <strong>Saarthi AI</strong>
                </p>

                <p>
                    How can I help you today?
                </p>

            </div>

        </div>

    `;


    const input =
        document.getElementById(
            "message"
        );


    if (input) {
        input.value = "";
    }


    const imageUpload =
        document.getElementById(
            "imageUpload"
        );


    if (imageUpload) {
        imageUpload.value = "";
    }


    clearSaarthiPdfFiles();

}


// =====================================================
// SAVE CHAT HISTORY
// =====================================================

function saveCurrentChat() {
    if (currentChat.length === 0) {
        return;
    }
    // Raw file markers must never be saved to history.
    currentChat.forEach(function (item) {
        if (item && item.role === "assistant" &&
                typeof item.content === "string") {
            if (item.type === "file-card" && item.fileCard) {
                item.content = saarthiFileCardCopyText(item.fileCard);
            } else if (item.type === "pdf-file" && item.filename) {
                item.content = item.filename;
            } else {
                item.content = saarthiCleanCopiedText(item.content);
            }
        }
    });

    let history = [];
    try {
        history = JSON.parse(localStorage.getItem(HISTORY_KEY)) || [];
    } catch (error) {
        history = [];
    }

    const firstUserMessage = currentChat.find(
        item => item.role === "user" && item.type === "text"
    );

    let title = firstUserMessage ? firstUserMessage.content : "New Chat";
    title = title.substring(0, 40);

    if (!currentChatId) {
        currentChatId = String(Date.now());
    }

    const existingIndex = history.findIndex(
        chat => String(chat.id) === String(currentChatId)
    );
    const existingChat = existingIndex !== -1
        ? history[existingIndex] : null;

    // Keep a renamed title instead of resetting it on save.
    if (existingChat && existingChat.title &&
            existingChat.title !== "New Chat") {
        title = existingChat.title;
    }

    const now = Date.now();
    const chatData = {
        id: currentChatId,
        title: title,
        messages: [...currentChat],
        date: new Date().toLocaleString(),
        createdAt: (existingChat &&
            saarthiParseChatDate(existingChat.createdAt)) ||
            saarthiChatUpdatedAt(existingChat) || now,
        updatedAt: now
    };

    // The chat just used always goes to the top.
    if (existingIndex !== -1) {
        history.splice(existingIndex, 1);
    }
    history.unshift(chatData);
    history = saarthiSortHistory(history);

    // Keep the newest 30, but never drop a pinned chat.
    let pinnedIds = [];
    try {
        pinnedIds = JSON.parse(
            localStorage.getItem("saarthi_pinned_chats")
        ) || [];
    } catch (error) {
        pinnedIds = [];
    }
    history = history.filter(function (chat, index) {
        return index < 30 ||
            pinnedIds.includes(String(chat.id));
    });
    try {
        localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
    } catch (quotaError) {
        // Photo data URLs can fill localStorage: drop the oldest
        // stored photos first, then retry, so saving never crashes.
        let saved = false;
        for (let attempt = 0; attempt < 40 && !saved; attempt++) {
            let stripped = false;
            for (let h = history.length - 1; h >= 0 && !stripped; h--) {
                const msgs = history[h].messages || [];
                for (let m = 0; m < msgs.length; m++) {
                    if (msgs[m].photo || msgs[m].pdfData) {
                        delete msgs[m].photo;
                        delete msgs[m].pdfData;
                        stripped = true;
                        break;
                    }
                }
            }
            if (!stripped) break;
            try {
                localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
                saved = true;
            } catch (e) { /* keep stripping older photos */ }
        }
        if (!saved) {
            try {
                const light = history.map(function (chat) {
                    return Object.assign({}, chat, {
                        messages: (chat.messages || []).map(function (msg) {
                            const copy = Object.assign({}, msg);
                            delete copy.photo;
                            delete copy.pdfData;
                            return copy;
                        })
                    });
                });
                localStorage.setItem(HISTORY_KEY, JSON.stringify(light));
            } catch (e) { console.log("History save error:", e); }
        }
    }
    loadHistory();
}


// =====================================================
// LOAD HISTORY
// =====================================================

function loadHistory() {

    const historyList =
        document.getElementById(
            "history-list"
        );


    if (!historyList) {
        return;
    }


    let history = [];
    try {
        history = JSON.parse(
            localStorage.getItem(HISTORY_KEY)
        ) || [];
    } catch (error) {
        history = [];
    }
    if (!Array.isArray(history)) history = [];

    // Newest first; give old entries a real updatedAt from
    // their saved date so the order stays stable.
    let orderChanged = false;
    history.forEach(function (chat) {
        if (chat && !saarthiParseChatDate(chat.updatedAt)) {
            const inferred = saarthiChatUpdatedAt(chat);
            if (inferred) {
                chat.updatedAt = inferred;
                orderChanged = true;
            }
        }
    });
    const sortedHistory = saarthiSortHistory(history);
    if (sortedHistory.some(function (chat, index) {
        return chat !== history[index];
    })) {
        orderChanged = true;
    }
    history = sortedHistory;
    if (orderChanged) {
        try {
            localStorage.setItem(
                HISTORY_KEY, JSON.stringify(history)
            );
        } catch (error) { /* order still applies on screen */ }
    }


    historyList.innerHTML =
        "";


    if (history.length === 0) {

        historyList.innerHTML = `

            <div class="history-empty">
                No previous chats
            </div>

        `;

        return;

    }


    history.forEach(
        function (chat) {

            const item =
                document.createElement(
                    "div"
                );


            item.className =
                "history-item";


            item.title =
                chat.title;


            item.innerHTML = `
                💬 ${escapeHTML(chat.title)}
            `;

            // No per-item handler: one delegated listener on
            // the document (below) opens chats by data-chat-id,
            // so Pinned/Recents rebuilds that move these nodes
            // can never lose or mis-wire the click.
            item.dataset.chatId = String(chat.id);


            historyList.appendChild(
                item
            );

        }
    );

}


// =====================================================
// HISTORY CLICK - ONE DELEGATED LISTENER
// Survives every sidebar rebuild/node move. Menu button,
// chat menu and section headings are not chat opens.
// =====================================================

if (!window.__saarthiHistoryClickReady) {
    window.__saarthiHistoryClickReady = true;
    document.addEventListener("click", function (event) {
        const target = event.target;
        if (!target || !target.closest) return;
        if (target.closest(
                ".saarthi-menu-btn, .saarthi-chat-menu, " +
                ".saarthi-section-title")) {
            return;
        }
        const item = target.closest(
            "#history-list .history-item");
        if (!item) return;
        const chatId = item.dataset.chatId;
        if (chatId === undefined || chatId === "") return;
        openHistoryChat(chatId);
    });
}


// =====================================================
// OPEN HISTORY CHAT
// =====================================================

function openHistoryChat(id) {

    // A stuck overlay or selection bar must never block
    // the page after opening a chat from history.
    function clearBlockingLayers() {
        document.querySelectorAll(
            ".saarthi-file-viewer-overlay, " +
            "#saarthi-photo-lightbox, .saarthi-select-bar"
        ).forEach(function (el) { el.remove(); });
        document.querySelectorAll(
            "#saarthi-settings-overlay.open, " +
            ".saarthi-modal-overlay.open"
        ).forEach(function (el) {
            el.classList.remove("open");
        });
        document.body.style.overflow = "";
        document.body.style.pointerEvents = "";
        const input = document.getElementById("message");
        if (input) {
            input.disabled = false;
            input.readOnly = false;
            input.style.pointerEvents = "auto";
        }
        const toggle =
            document.getElementById("sidebarToggleBtn");
        if (toggle) {
            toggle.style.pointerEvents = "auto";
            toggle.style.zIndex = "10001";
        }
    }

    // Old chats may use other field names (bot/text/sender)
    // or hold a broken entry. Normalise everything first so
    // one bad entry can never blank the whole chat.
    function normalizeMessages(raw) {
        let list = raw;
        if (typeof list === "string") {
            try { list = JSON.parse(list); } catch (e) { list = []; }
        }
        if (list && !Array.isArray(list) &&
                typeof list === "object") {
            list = Object.values(list);
        }
        if (!Array.isArray(list)) return [];
        return list.map(function (entry) {
            if (!entry) return null;
            if (typeof entry === "string") {
                return { role: "assistant", type: "text",
                    content: entry };
            }
            if (typeof entry !== "object") return null;
            const msg = Object.assign({}, entry);
            const rawRole = String(
                msg.role || msg.sender || msg.from || ""
            ).toLowerCase();
            if (["user", "human", "you", "customer"]
                    .includes(rawRole)) {
                msg.role = "user";
            } else {
                // assistant/bot/ai/model/saarthi/unknown
                msg.role = "assistant";
            }
            if (typeof msg.content !== "string") {
                const alt = msg.text || msg.message ||
                    msg.body || msg.value || "";
                msg.content = typeof alt === "string"
                    ? alt : String(alt || "");
            }
            if (!msg.type) msg.type = "text";
            return msg;
        }).filter(Boolean);
    }

    function plainFallback(chat, message) {
        const div = document.createElement("div");
        div.className = "message " +
            (message.role === "user" ? "user" : "bot");
        div.dataset.streamDone = "yes";
        div.style.display = "block";
        div.style.visibility = "visible";
        div.style.opacity = "1";
        div.style.color = message.role === "user"
            ? "" : "#111827";
        div.style.whiteSpace = "pre-wrap";
        div.textContent = (message.role === "user"
            ? "You: " : "Saarthi AI: ") +
            (message.content || message.filename || "");
        chat.appendChild(div);
        return div;
    }

    let history = [];
    try {
        history = JSON.parse(
            localStorage.getItem(HISTORY_KEY)) || [];
    } catch (error) {
        history = [];
    }
    if (!Array.isArray(history)) history = [];

    const selected = history.find(
        chat => chat && String(chat.id) === String(id)
    );
    if (!selected) return;

    // Opening a chat makes it the most recent one.
    selected.updatedAt = Date.now();
    try {
        localStorage.setItem(
            HISTORY_KEY,
            JSON.stringify(saarthiSortHistory(history))
        );
    } catch (error) { /* sidebar order updates on next save */ }

    const chat = document.getElementById("chat-box");
    if (!chat) return;

    clearBlockingLayers();
    chat.innerHTML = "";

    // History must appear at once, fully written. Without
    // this flag the streaming typing effect blanks every
    // old answer and re-types it word by word, which
    // freezes the page and blocks typing in the input.
    window.__saarthiOpeningHistory = true;
    setTimeout(function () {
        window.__saarthiOpeningHistory = false;
        clearBlockingLayers();
        const input = document.getElementById("message");
        if (input) input.focus();
    }, 600);

    currentChatId = selected.id;
    currentChat = normalizeMessages(selected.messages);

    let historyMigrated = false;
    // Old entries saved the user PDF message as plain text:
    // restore its chip from the following edited/merged card.
    currentChat.forEach(function (message, index) {
        try {
            if (message.role === "assistant" &&
                    message.type === "pdf-file" &&
                    message.filename) {
                for (let i = index - 1; i >= 0; i--) {
                    const prev = currentChat[i];
                    if (prev.role !== "user") continue;
                    if (prev.type === "text" && !prev.names) {
                        prev.type = "pdf-files";
                        prev.names = [message.filename
                            .replace(/-edited\.pdf$/i, ".pdf")];
                        historyMigrated = true;
                    }
                    break;
                }
            }
            if (message.role === "user" && message.names &&
                    message.type !== "pdf-files") {
                message.type = "pdf-files";
                historyMigrated = true;
            }
        } catch (error) { /* skip broken migration entry */ }
    });

    function renderOne(message, messageIndex) {
        const before = chat.children.length;
        try {
            if (message.role === "user") {
                if (message.type === "pdf-files") {
                    addUserPdfMessage(
                        message.content || "",
                        message.names || []);
                } else if (message.type === "photo") {
                    addUserPhotoMessage(
                        message.content || "",
                        message.photo || "");
                    if (!message.photo && message.name) {
                        addUserMessage("📷 " + message.name);
                    }
                } else if (message.type === "image") {
                    const div = document.createElement("div");
                    div.className = "message user";
                    div.innerHTML = "<b>You:</b><br>📷 " +
                        escapeHTML(message.content);
                    chat.appendChild(div);
                } else {
                    addUserMessage(message.content);
                }
            } else {
                const imageInfo = extractSaarthiImageMarkers(
                    message.content || "");
                if (imageInfo.prompts.length &&
                        message.type !== "file-card") {
                    message.type = "generated-image";
                    message.imagePrompts = imageInfo.prompts;
                    message.imagePrompt = imageInfo.prompts[0];
                    message.imageUrl =
                        saarthiGeneratedImageUrl(
                            imageInfo.prompts[0]);
                    let prevUserForCaption = "";
                    for (let i = messageIndex - 1; i >= 0; i--) {
                        if (currentChat[i].role === "user") {
                            prevUserForCaption =
                                currentChat[i].content || "";
                            break;
                        }
                    }
                    message.content = imageInfo.text ||
                        saarthiImageCaptionFor(prevUserForCaption);
                    historyMigrated = true;
                }
                const markerInfo = extractSaarthiFileMarkers(
                    message.content || "");
                if (markerInfo.markers.length) {
                    const markerContent =
                        markerInfo.markers[0].content || "";
                    if (!message.fileCard && markerContent) {
                        const markerSections =
                            saarthiSectionsFromText(
                                message.content, "Saarthi PDF");
                        if (markerSections.length) {
                            message.type = "file-card";
                            message.fileCard = {
                                kind: "pdf",
                                title: "Saarthi PDF",
                                sections: markerSections
                            };
                        }
                    }
                    message.content = message.fileCard
                        ? saarthiFileCardCopyText(message.fileCard)
                        : markerInfo.text;
                    historyMigrated = true;
                }
                let card = message.fileCard || null;
                if (!card) {
                    let previousUserText = "";
                    for (let i = messageIndex - 1; i >= 0; i--) {
                        if (currentChat[i].role === "user" &&
                                currentChat[i].type === "text") {
                            previousUserText =
                                currentChat[i].content;
                            break;
                        }
                    }
                    card = parseLegacyFileCard(
                        message.content, previousUserText);
                    if (card) {
                        message.type = "file-card";
                        message.fileCard = card;
                        historyMigrated = true;
                    }
                }
                if (card && message.content !==
                        saarthiFileCardCopyText(card)) {
                    message.content =
                        saarthiFileCardCopyText(card);
                    historyMigrated = true;
                }
                if (message.type === "story-video" &&
                        message.storyText) {
                    addBotStoryVideoMessage(
                        message.storyText,
                        !!message.storyPortrait);
                } else if (message.type === "animated-video" &&
                        message.videoPrompt) {
                    addBotAnimatedVideoMessage(
                        message.videoPrompt,
                        !!message.videoPortrait);
                } else if (message.type === "generated-image" &&
                        (message.imagePrompts ||
                         message.imagePrompt)) {
                    let prevUserText2 = "";
                    for (let i = messageIndex - 1; i >= 0; i--) {
                        if (currentChat[i].role === "user") {
                            prevUserText2 =
                                currentChat[i].content || "";
                            break;
                        }
                    }
                    addBotGeneratedImageMessage(
                        saarthiImageCaptionFor(prevUserText2),
                        message.imagePrompts ||
                            [message.imagePrompt]);
                } else if (message.type === "pdf-file") {
                    renderPdfBlobCard(
                        message.filename || "saarthi.pdf",
                        message.pdfData || "#",
                        message.filename || "saarthi.pdf", 0);
                } else if (message.type === "photo" &&
                        message.photo) {
                    addBotPhotoMessage(
                        message.content ||
                            "Your edited photo is ready:",
                        message.photo);
                } else if (card) {
                    renderSaarthiFileCard(
                        card, { prefetch: false });
                } else {
                    addBotMessage(message.content);
                }
            }
        } catch (renderError) {
            console.log("History message fallback:",
                renderError);
        }
        // Rich render produced nothing: plain text instead,
        // never a blank chat.
        if (chat.children.length === before) {
            plainFallback(chat, message);
        }
    }

    // Plain messages first, in ONE fragment append, so the
    // chat paints immediately and typing/sidebar stay alive.
    // Rich versions (file cards, photos, code, video) upgrade
    // in place later, a few at a time while the page is idle.
    // Rendering every message richly in one synchronous loop
    // fired every decorator/observer per append and froze
    // the page on long chats (blank chat, no typing).
    function needsRichRender(message) {
        if (message.type && message.type !== "text") return true;
        const text = message.content || "";
        return text.includes("```") ||
            /\[\s*(FILE|IMAGE|QUIZ)\s*:/i.test(text) ||
            /\*\*|^#{1,3}\s/m.test(text);
    }

    function plainNode(message) {
        const div = document.createElement("div");
        div.className = "message " +
            (message.role === "user" ? "user" : "bot");
        div.dataset.streamDone = "yes";
        div.style.display = "block";
        div.style.visibility = "visible";
        div.style.opacity = "1";
        div.style.whiteSpace = "pre-wrap";
        if (message.role === "user") {
            div.innerHTML = "<b>You:</b> " +
                escapeHTML(message.content || "");
        } else {
            div.innerHTML =
                '<div class="bot-content">' +
                '<p class="bot-name"><strong>Saarthi AI' +
                "</strong></p>" +
                escapeHTML(
                    stripSaarthiFileMarkers(
                        extractSaarthiImageMarkers(
                            message.content || "").text)) +
                "</div>";
        }
        return div;
    }

    const upgradeQueue = [];
    function renderPlainRange(from, to, beforeNode) {
        const frag = document.createDocumentFragment();
        for (let i = from; i < to; i++) {
            const message = currentChat[i];
            let node;
            try {
                node = plainNode(message);
            } catch (error) {
                node = plainFallback(
                    document.createElement("div"), message);
            }
            frag.appendChild(node);
            if (needsRichRender(message)) {
                upgradeQueue.push(
                    { node: node, message: message, index: i });
            }
        }
        if (beforeNode && beforeNode.parentElement === chat) {
            chat.insertBefore(frag, beforeNode);
        } else {
            chat.appendChild(frag);
        }
    }

    function scheduleUpgrades() {
        if (!upgradeQueue.length) return;
        const run = function () {
            // Chat changed meanwhile: drop stale upgrades.
            if (currentChatId !== selected.id) return;
            let count = 0;
            while (upgradeQueue.length && count < 3) {
                const job = upgradeQueue.shift();
                count++;
                if (!job.node.parentElement) continue;
                const before = chat.children.length;
                try {
                    renderOne(job.message, job.index);
                } catch (error) { /* plain node stays */ }
                const added = Array.from(chat.children)
                    .slice(before);
                if (added.length) {
                    const frag =
                        document.createDocumentFragment();
                    added.forEach(function (node) {
                        node.dataset.streamDone = "yes";
                        frag.appendChild(node);
                    });
                    chat.insertBefore(frag, job.node);
                    job.node.remove();
                }
            }
            if (upgradeQueue.length) scheduleUpgrades();
        };
        if (window.requestIdleCallback) {
            window.requestIdleCallback(run, { timeout: 800 });
        } else {
            setTimeout(run, 60);
        }
    }

    try {
        if (!currentChat.length) {
            plainFallback(chat, {
                role: "assistant",
                content: "This chat is empty."
            });
        } else if (currentChat.length > 80) {
            let shownFrom = currentChat.length - 80;
            const moreBtn = document.createElement("button");
            moreBtn.type = "button";
            moreBtn.className = "saarthi-show-older";
            moreBtn.textContent =
                "Show older messages (" + shownFrom + ")";
            moreBtn.style.cssText =
                "display:block;margin:8px auto;padding:8px 16px;" +
                "border:1px solid #cbd5e1;border-radius:999px;" +
                "background:#ffffff;color:#111827;cursor:pointer;" +
                "font-weight:600;";
            moreBtn.addEventListener("click", function () {
                const from = Math.max(0, shownFrom - 80);
                renderPlainRange(from, shownFrom,
                    moreBtn.nextSibling);
                shownFrom = from;
                if (shownFrom <= 0) {
                    moreBtn.remove();
                } else {
                    moreBtn.textContent =
                        "Show older messages (" +
                        shownFrom + ")";
                }
                scheduleUpgrades();
            });
            chat.appendChild(moreBtn);
            renderPlainRange(shownFrom, currentChat.length, null);
        } else {
            renderPlainRange(0, currentChat.length, null);
        }
    } catch (error) {
        console.log("History open fallback:", error);
        if (!chat.children.length) {
            currentChat.forEach(function (message) {
                plainFallback(chat, message);
            });
        }
    }
    // Let the plain chat paint and the user type first;
    // rich upgrades follow while idle.
    setTimeout(scheduleUpgrades, 120);

    // Old answers are already complete: never stream them.
    chat.querySelectorAll(".message.bot").forEach(function (msg) {
        msg.dataset.streamDone = "yes";
        msg.style.visibility = "visible";
        msg.style.opacity = "1";
    });
    chat.querySelectorAll(".message.user").forEach(function (msg) {
        msg.style.visibility = "visible";
        msg.style.opacity = "1";
    });

    if (historyMigrated) {
        saveCurrentChat();
    } else {
        loadHistory();
    }

    clearBlockingLayers();
    chat.scrollTop = chat.scrollHeight;
}


// =====================================================
// CLEAR HISTORY
// =====================================================

function clearHistory() {

    const confirmDelete =
        confirm(
            "Are you sure you want to delete all chat history?"
        );


    if (!confirmDelete) {
        return;
    }


    localStorage.removeItem(
        HISTORY_KEY
    );


    currentChat = [];
    currentChatId = null;


    loadHistory();


    newChat();

}


// =====================================================
// GENERATE PDF
// =====================================================

async function generatePDF() {

    const input =
        document.getElementById(
            "message"
        );


    if (!input) {
        return;
    }


    const topic =
        input.value.trim();


    if (!topic) {

        alert(
            "Please enter a topic first to make a PDF."
        );

        input.focus();

        return;

    }


    const chat =
        document.getElementById(
            "chat-box"
        );


    addUserMessage(
        "Create PDF: " + topic
    );


    input.value =
        "";


    const typing =
        document.createElement(
            "div"
        );


    typing.className =
        "message bot typing";


    typing.innerHTML =
        "Saarthi AI is creating your PDF...";


    chat.appendChild(
        typing
    );


    chat.scrollTop =
        chat.scrollHeight;


    try {

        const response =
            await fetch(
                "/generate-pdf",
                {
                    method: "POST",

                    headers: {
                        "Content-Type":
                            "application/json"
                    },

                    body:
                        JSON.stringify({
                            topic: topic
                        })
                }
            );


        const data =
            await response.json();


        typing.remove();


        if (!response.ok) {

            throw new Error(
                data.error ||
                data.reply ||
                "PDF generation failed."
            );

        }


        if (data.pdf) {

            addPDFDownload(
                data.pdf,
                data.filename ||
                    "Saarthi_AI.pdf",
                data.reply ||
                    "PDF successfully created."
            );

        } else {

            addBotMessage(
                data.reply ||
                "PDF created successfully."
            );

        }


    } catch (error) {

        typing.remove();


        console.error(
            "PDF Error:",
            error
        );


        addBotMessage(
            "PDF could not be generated: " +
            error.message
        );

    }

}


// =====================================================
// PDF DOWNLOAD
// =====================================================

function addPDFDownload(
    pdfURL,
    filename,
    message
) {

    const chat =
        document.getElementById(
            "chat-box"
        );


    const div =
        document.createElement(
            "div"
        );


    div.className =
        "message bot";


    div.innerHTML = `

        <div class="bot-content">

            <p class="bot-name">
                <strong>Saarthi AI</strong>
            </p>

            <p>
                ${escapeHTML(message)}
            </p>

            <div class="generated-actions pdf-actions">

                <a
                    href="${pdfURL}"
                    download="${escapeHTML(filename)}"
                    class="download-btn"
                >
                    ⬇ Download PDF
                </a>

            </div>

        </div>

    `;


    chat.appendChild(div);


    chat.scrollTop =
        chat.scrollHeight;

}


// =====================================================
// GENERATE FLOWCHART
// =====================================================

async function generateFlowchart() {

    const input =
        document.getElementById(
            "message"
        );


    if (!input) {
        return;
    }


    const topic =
        input.value.trim();


    if (!topic) {

        alert(
            "Enter a topic for the flowchart first."
        );

        input.focus();

        return;

    }


    addUserMessage(
        "Create a flowchart for: " +
        topic
    );


    input.value =
        "";


    const chat =
        document.getElementById(
            "chat-box"
        );


    const typing =
        document.createElement(
            "div"
        );


    typing.className =
        "message bot typing";


    typing.innerHTML =
        "Saarthi AI is creating your flowchart...";


    chat.appendChild(
        typing
    );


    try {

        const response =
            await fetch(
                "/generate-flowchart",
                {
                    method: "POST",

                    headers: {
                        "Content-Type":
                            "application/json"
                    },

                    body:
                        JSON.stringify({
                            topic: topic
                        })
                }
            );


        const data =
            await response.json();


        typing.remove();


        if (!response.ok) {

            throw new Error(
                data.error ||
                data.reply ||
                "Flowchart generation failed."
            );

        }


        if (data.reply) {

            addBotMessage(
                data.reply
            );

        }


        if (data.image) {

            addGeneratedImage(
                data.image,
                "Generated Flowchart"
            );

        }


    } catch (error) {

        typing.remove();


        console.error(
            "Flowchart Error:",
            error
        );


        addBotMessage(
            "Unable to generate the flowchart: " +
            error.message
        );

    }

}


// =====================================================
// GENERATE IMAGE
// =====================================================

async function generateImage() {

    const input = document.getElementById("message");
    if (!input) return;

    const prompt = input.value.trim();
    if (!prompt) {
        alert("Please enter a description first to generate an image.");
        input.focus();
        return;
    }

    addUserMessage("Generate image: " + prompt);
    currentChat.push({
        role: "user", type: "text",
        content: "Generate image: " + prompt
    });
    input.value = "";

    const imageCaption = saarthiImageCaptionFor(prompt);
    addBotGeneratedImageMessage(imageCaption, [prompt]);
    currentChat.push({
        role: "assistant", type: "generated-image",
        content: imageCaption,
        imagePrompt: prompt,
        imagePrompts: [prompt],
        imageUrl: saarthiGeneratedImageUrl(prompt)
    });
    saveCurrentChat();
}

// =====================================================
// SHOW GENERATED IMAGE
// =====================================================

function addGeneratedImage(
    imageURL,
    title
) {

    const chat =
        document.getElementById(
            "chat-box"
        );


    const div =
        document.createElement(
            "div"
        );


    div.className =
        "message bot";


    div.innerHTML = `

        <div class="bot-content">

            <p>
                <strong>
                    ${escapeHTML(title)}
                </strong>
            </p>

            <div class="generated-image-container">

                <img
                    src="${imageURL}"
                    class="generated-image"
                    alt="${escapeHTML(title)}"
                    loading="lazy"
                    onerror="this.parentElement.innerHTML='<p>Unable to display the generated image.</p>'"
                >

            </div>

            <div class="generated-actions">

                <a
                    href="${imageURL}"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="download-btn"
                >
                    🔍 Open
                </a>

                <a
                    href="${imageURL}"
                    download
                    class="download-btn"
                >
                    ⬇ Download
                </a>

            </div>

        </div>

    `;


    chat.appendChild(div);


    chat.scrollTop =
        chat.scrollHeight;

}


// =====================================================
// VOICE INPUT
// =====================================================

function startVoice() {

    const input =
        document.getElementById(
            "message"
        );


    if (!input) {
        return;
    }


    const SpeechRecognition =
        window.SpeechRecognition ||
        window.webkitSpeechRecognition;


    if (!SpeechRecognition) {

        alert(
            "Voice input is not supported in this browser."
        );

        return;

    }


    const recognition =
        new SpeechRecognition();


    // en-IN writes Hindi/Hinglish speech in Roman script.
    recognition.lang = "en-IN";


    recognition.continuous =
        false;


    recognition.interimResults =
        false;


    recognition.start();


    recognition.onresult =
        function (event) {

            input.value =
                event.results[0][0]
                    .transcript;

        };


    recognition.onerror =
        function (event) {

            console.error(
                "Voice error:",
                event.error
            );

        };

}


// =====================================================
// EXPORT FUNCTIONS
// =====================================================

window.sendMessage =
    sendMessage;

window.startVoice =
    startVoice;

window.newChat =
    newChat;

window.clearHistory =
    clearHistory;

window.generatePDF =
    generatePDF;

window.generateFlowchart =
    generateFlowchart;

window.generateImage =
    generateImage;

window.addPDFDownload =
    addPDFDownload;

    // =====================================================
// SIDEBAR HIDE / SHOW (slide)
// =====================================================

document.addEventListener("DOMContentLoaded", function () {
    const historyList = document.getElementById("history-list");
    const chatBox = document.getElementById("chat-box");
    if (!historyList || !chatBox) return;

    function appChildOf(el) {
        let node = el;
        while (node.parentElement &&
               !node.parentElement.classList.contains("app")) {
            node = node.parentElement;
        }
        return node;
    }

    const sidebar =
        document.querySelector(".sidebar, aside") ||
        appChildOf(historyList);
    const mainArea = appChildOf(chatBox);

    const style = document.createElement("style");
    style.textContent = `
       #sidebarToggleBtn {
    position: fixed;
    top: 12px;
    left: 12px;
    z-index: 9999;
    width: 38px;
    height: 38px;
    border: none;
    border-radius: 10px;
    background: #111827;
    color: #ffffff;
    font-size: 20px;
    cursor: pointer;
    transition: left 0.35s ease;
    box-shadow: 0 2px 8px rgba(0,0,0,0.4);
}
    `;
    document.head.appendChild(style);

    if (getComputedStyle(mainArea).position === "static") {
        mainArea.style.position = "relative";
    }
    mainArea.style.flex = "1";
    mainArea.style.minWidth = "0";

    const btn = document.createElement("button");
    btn.id = "sidebarToggleBtn";
    btn.type = "button";
    btn.textContent = "☰";
    btn.title = "Chat history hide/show";
    mainArea.appendChild(btn);

    sidebar.style.transition = "margin-left 0.35s ease";
    sidebar.style.flexShrink = "0";

    let hidden =
        localStorage.getItem("saarthi_sidebar_hidden") === "1";

    function applySidebar(animate) {
        if (!animate) sidebar.style.transition = "none";
        sidebar.style.marginLeft =
            hidden ? (-sidebar.offsetWidth) + "px" : "0px";
        btn.style.left =
         hidden ? "12px" : (sidebar.offsetWidth + 12) + "px";    
        if (!animate) {
            requestAnimationFrame(function () {
                sidebar.style.transition = "margin-left 0.35s ease";
            });
        }
        localStorage.setItem(
            "saarthi_sidebar_hidden", hidden ? "1" : "0"
        );
    }

    btn.addEventListener("click", function () {
        hidden = !hidden;
        applySidebar(true);
    });

    applySidebar(false);
});


// =====================================================
// COPY BUTTON + IMAGE DOWNLOAD
// =====================================================

document.addEventListener("DOMContentLoaded", function () {
    const chatBox = document.getElementById("chat-box");
    if (!chatBox) return;

    const style = document.createElement("style");
    style.textContent = `
        .saarthi-copy-btn, .saarthi-download-btn {
            margin-top: 10px;
            margin-right: 8px;
            padding: 6px 14px;
            border: 1px solid #d1d5db;
            border-radius: 8px;
            background: #f3f4f6;
            color: #111827;
            font-size: 13px;
            cursor: pointer;
        }
        .saarthi-copy-btn:hover, .saarthi-download-btn:hover {
            background: #e5e7eb;
        }
        .saarthi-code-wrap { position: relative; }
        .saarthi-code-wrap .saarthi-copy-btn {
            position: absolute;
            top: 6px;
            right: 6px;
            margin: 0;
        }
    `;
    document.head.appendChild(style);

    async function copyText(text, btn) {
        try {
            await navigator.clipboard.writeText(text);
        } catch (e) {
            const ta = document.createElement("textarea");
            ta.value = text;
            document.body.appendChild(ta);
            ta.select();
            document.execCommand("copy");
            ta.remove();
        }
        const old = btn.textContent;
        btn.textContent = "✅ Copied";
        setTimeout(function () { btn.textContent = old; }, 1500);
    }

    async function downloadImage(url, btn) {
        const old = btn.textContent;
        btn.textContent = "⏳ Downloading...";
        try {
            const res = await fetch(url);
            if (!res.ok) throw new Error("fetch failed");
            const blob = await res.blob();
            const ext = (blob.type.split("/")[1] || "png")
                .replace("jpeg", "jpg");
            const a = document.createElement("a");
            a.href = URL.createObjectURL(blob);
            a.download = "saarthi-image." + ext;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(function () {
                URL.revokeObjectURL(a.href);
            }, 2000);
            btn.textContent = "✅ Downloaded";
        } catch (e) {
            window.open(url, "_blank");
            btn.textContent = old;
            return;
        }
        setTimeout(function () { btn.textContent = old; }, 1500);
    }

    function decorate(root) {
        // Har bot jawab ke neeche Copy button
        root.querySelectorAll(".message.bot").forEach(function (msg) {
            if (msg.dataset.copyDone) return;
            if (msg.classList.contains("typing")) return;
            if (msg.classList.contains("saarthi-welcome")) { msg.dataset.copyDone = "1"; return; }
            if (msg.classList.contains("saarthi-has-file-card")) { msg.dataset.copyDone = "1"; return; }
            if (msg.querySelector(":scope > .saarthi-copy-btn, " +
                ".saarthi-action-row > .saarthi-copy-btn")) return;
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "saarthi-copy-btn";
            btn.textContent = "📋 Copy";
            btn.addEventListener("click", function () {
                const clone = msg.cloneNode(true);
                clone.querySelectorAll(
                    ".saarthi-copy-btn, .saarthi-download-btn, .bot-name"
                ).forEach(function (el) { el.remove(); });
                copyText(saarthiCleanCopiedText(clone.innerText.trim()), btn);
            });
            msg.appendChild(btn);
            msg.dataset.copyDone = "1";
        });

        // Code block par alag Copy Code button
        root.querySelectorAll("pre").forEach(function (pre) {
            if (pre.parentElement.classList.contains("saarthi-code-wrap")) return;
            const wrap = document.createElement("div");
            wrap.className = "saarthi-code-wrap";
            pre.parentNode.insertBefore(wrap, pre);
            wrap.appendChild(pre);
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "saarthi-copy-btn";
            btn.textContent = "📋 Copy Code";
            btn.addEventListener("click", function () {
                let text = pre.innerText.trim();
                if (window.saarthiCleanRunnableCode &&
                        /^\s*(python|py|def |class |import |from |for\s+\w+\s+in\s|print\()/m
                            .test(text)) {
                    text = window.saarthiCleanRunnableCode(text) || text;
                }
                copyText(text, btn);
            });
            wrap.appendChild(btn);
        });

        // Generated image/graph ke neeche Download button
        root.querySelectorAll("img.generated-image").forEach(function (img) {
            const box = img.closest(".message") || img.parentElement;
            if (!box || box.querySelector(".saarthi-download-btn")) return;
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "saarthi-download-btn";
            btn.textContent = "⬇ Download Image";
            btn.addEventListener("click", function () {
                downloadImage(img.src, btn);
            });
            img.insertAdjacentElement("afterend", btn);
        });
    }

    decorate(chatBox);
    new MutationObserver(window.saarthiCoalesced(function () { decorate(chatBox); }))
        .observe(chatBox, { childList: true, subtree: true });

    // Purane Download link ko bhi asli download banao
    chatBox.addEventListener("click", function (e) {
        const link = e.target.closest("a.download-btn");
        if (!link) return;
        const href = link.getAttribute("href") || "";
        if (href.startsWith("http")) {
            e.preventDefault();
            downloadImage(href, link);
        }
    });
});

// =====================================================
// GRAPH + IMAGE IN ANSWER (with download)
// =====================================================

document.addEventListener("DOMContentLoaded", function () {
    const chatBox = document.getElementById("chat-box");
    if (!chatBox) return;

    // Chart.js load karo (graph banane ke liye)
    let chartReady = false;
    const chartScript = document.createElement("script");
    chartScript.src =
        "https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js";
    chartScript.onload = function () {
        chartReady = true;
        scan();
    };
    document.head.appendChild(chartScript);

    function makeDownloadBtn(label, onClick) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "saarthi-download-btn";
        btn.textContent = label;
        btn.addEventListener("click", onClick);
        return btn;
    }

    function drawGraph(msg, cfg) {
        const wrap = document.createElement("div");
        wrap.style.maxWidth = "640px";
        wrap.style.marginTop = "12px";
        const canvas = document.createElement("canvas");
        wrap.appendChild(canvas);
        msg.appendChild(wrap);

        const colors = [
            "#2563eb", "#16a34a", "#f59e0b", "#dc2626",
            "#7c3aed", "#0891b2", "#db2777", "#65a30d"
        ];
        new Chart(canvas, {
            type: cfg.type || "bar",
            data: {
                labels: cfg.labels || [],
                datasets: [{
                    label: cfg.title || "Graph",
                    data: cfg.data || [],
                    backgroundColor: colors,
                    borderColor: "#2563eb",
                    borderWidth: 2,
                    fill: cfg.type === "line" ? false : true,
                    tension: 0.3
                }]
            },
            options: {
                responsive: true,
                plugins: {
                    title: {
                        display: !!cfg.title,
                        text: cfg.title || ""
                    }
                }
            }
        });

        const btn = makeDownloadBtn("⬇ Download Graph", function () {
            const a = document.createElement("a");
            a.href = canvas.toDataURL("image/png");
            a.download = "saarthi-graph.png";
            document.body.appendChild(a);
            a.click();
            a.remove();
        });
        msg.appendChild(btn);
    }

    function drawImage(msg, prompt) {
        appendSaarthiGeneratedImage(msg, prompt);
    }

    function scan() {
        chatBox.querySelectorAll(".message.bot").forEach(function (msg) {
            if (msg.classList.contains("typing")) return;
            if (msg.classList.contains("saarthi-has-file-card")) return;
            if (msg.dataset.streaming) return;

            const text = msg.innerText || "";

            // Safety net: any raw image marker that reached
            // the page becomes a real image, never raw text.
            if (!msg.dataset.imageDone &&
                    !msg.classList.contains(
                        "saarthi-has-generated-image")) {
                const imageInfo = extractSaarthiImageMarkers(text);
                if (imageInfo.prompts.length) {
                    msg.dataset.imageDone = "1";
                    msg.classList.add("saarthi-has-generated-image");
                    const cleanText = imageInfo.text
                        .replace(/^Saarthi AI\s*/i, "").trim();
                    const body =
                        msg.querySelector(".bot-content") || msg;
                    body.innerHTML =
                        '<p class="bot-name"><strong>Saarthi AI</strong></p>' +
                        "<p>Here is your image:</p>";
                    imageInfo.prompts.forEach(function (prompt) {
                        appendSaarthiGeneratedImage(
                            body, prompt, "");
                    });
                    return;
                }
            }

            if (msg.dataset.fileDone) return;
            if (!/\[\s*FILE\s*:/i.test(text)) {
                msg.dataset.fileDone = "1";
                return;
            }
            msg.dataset.fileDone = "1";

            const extracted = extractSaarthiFileMarkers(text);
            const cfg = extracted.markers[0] || {};
            const format = String(cfg.format || "pdf").toLowerCase();
            const filename = cfg.filename || ("saarthi-file." + format);
            const content = extracted.text ||
                String(cfg.content || "").trim();

            // Rebuild the message without any marker text.
            const body = msg.querySelector(".bot-content") || msg;
            body.innerHTML =
                '<p class="bot-name"><strong>Saarthi AI</strong></p>' +
                formatResponse(content);

            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "saarthi-download-btn";
            btn.textContent = "Download " + filename;
            btn.style.display = "block";
            btn.style.marginTop = "12px";
            btn.style.background = "#2563eb";
            btn.style.color = "#fff";
            btn.style.border = "none";
            btn.style.padding = "10px 18px";
            btn.style.fontWeight = "600";
            btn.addEventListener("click", function () {
                makeFile(format, filename, content);
            });
            body.appendChild(btn);
        });
    }

    scan();
    new MutationObserver(window.saarthiCoalesced(scan))
        .observe(chatBox, { childList: true, subtree: true });
});

// =====================================================
// PRO CODE BLOCK: language bar + Copy + Download
// =====================================================

document.addEventListener("DOMContentLoaded", function () {
    const chatBox = document.getElementById("chat-box");
    if (!chatBox) return;

    const style = document.createElement("style");
    style.textContent =
        ".saarthi-pro-head{display:flex;align-items:center;gap:6px;" +
        "background:#1f2937;color:#e5e7eb;padding:3px 10px;" +
        "border-radius:8px 8px 0 0;font-size:12px;line-height:1.3;" +
        "margin-top:6px}" +
        ".saarthi-pro-lang{flex:1;font-weight:600;" +
        "text-transform:capitalize}" +
        ".saarthi-pro-btn{background:transparent;color:#e5e7eb;" +
        "border:1px solid #4b5563;border-radius:6px;" +
        "padding:1px 8px;font-size:11px;cursor:pointer;" +
        "line-height:1.4}" +
        ".saarthi-pro-btn:hover{background:#374151}" +
        ".saarthi-pro-pre{margin:0 0 6px!important;" +
        "border-radius:0 0 8px 8px!important}";
    document.head.appendChild(style);

    const extMap = {
        python: "py", javascript: "js", js: "js",
        html: "html", css: "css", java: "java",
        c: "c", cpp: "cpp", "c++": "cpp",
        json: "json", sql: "sql", bash: "sh",
        powershell: "ps1", text: "txt"
    };

    function guessLang(pre) {
        const code = pre.querySelector("code");
        const cls = code ? code.className : "";
        const m = cls.match(/language-([\w+#-]+)/);
        if (m) return m[1].toLowerCase();
        const t = pre.innerText;
        if (/^\s*(def |import |from |print\()/m.test(t)) return "python";
        if (/function |const |let |console\.log/.test(t)) return "javascript";
        if (/<html|<!DOCTYPE|<div/.test(t)) return "html";
        return "text";
    }

    async function copyText(text, btn) {
        try {
            await navigator.clipboard.writeText(text);
        } catch (e) {
            const ta = document.createElement("textarea");
            ta.value = text;
            document.body.appendChild(ta);
            ta.select();
            document.execCommand("copy");
            ta.remove();
        }
        const old = btn.textContent;
        btn.textContent = "✅ Copied";
        setTimeout(function () { btn.textContent = old; }, 1500);
    }

    function downloadText(text, filename) {
        const blob = new Blob([text], { type: "text/plain" });
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
    }

    function cleanCodeText(pre, lang) {
        const raw = pre.innerText.replace(/\n+$/, "");
        if (lang === "python" && window.saarthiCleanRunnableCode) {
            return window.saarthiCleanRunnableCode(raw) || raw;
        }
        return raw;
    }

    function decorate() {
        // Code block ke upar language bar + Copy + Download
        chatBox.querySelectorAll("pre").forEach(function (pre) {
            if (pre.dataset.proDone) return;
            pre.dataset.proDone = "1";
            pre.classList.add("saarthi-pro-pre");

            const lang = guessLang(pre);
            // Display only clean code: no explanation line, no
            // repeated copy, indentation rebuilt. This also
            // covers history and any path that bypassed
            // formatResponse.
            if (lang === "python" &&
                    window.saarthiCleanRunnableCode) {
                const cleaned = window.saarthiCleanRunnableCode(
                    pre.innerText);
                if (cleaned &&
                        cleaned !== pre.innerText.replace(/\n+$/, "")) {
                    const codeEl = pre.querySelector("code") || pre;
                    codeEl.textContent = cleaned;
                }
            }
            const head = document.createElement("div");
            head.className = "saarthi-pro-head";

            const label = document.createElement("span");
            label.className = "saarthi-pro-lang";
            label.textContent = lang;
            head.appendChild(label);

            const copyBtn = document.createElement("button");
            copyBtn.type = "button";
            copyBtn.className = "saarthi-pro-btn";
            copyBtn.textContent = "📋 Copy";
            copyBtn.addEventListener("click", function () {
                copyText(cleanCodeText(pre, lang), copyBtn);
            });
            head.appendChild(copyBtn);

            const dlBtn = document.createElement("button");
            dlBtn.type = "button";
            dlBtn.className = "saarthi-pro-btn";
            dlBtn.textContent = "⬇ Download";
            dlBtn.addEventListener("click", function () {
                const ext = extMap[lang] || "txt";
                downloadText(
                    cleanCodeText(pre, lang),
                    "saarthi-code." + ext
                );
            });
            head.appendChild(dlBtn);

            pre.parentNode.insertBefore(head, pre);

            // Purana floating Copy Code button hatao
            const wrap = pre.closest(".saarthi-code-wrap");
            if (wrap) {
                wrap.querySelectorAll(".saarthi-copy-btn")
                    .forEach(function (b) { b.remove(); });
            }
        });

    }

    decorate();
    new MutationObserver(window.saarthiCoalesced(decorate))
        .observe(chatBox, { childList: true, subtree: true });
});

// =====================================================
// CODE BLOCK DARK BACKGROUND (sirf code ka, poori page ka nahi)
// =====================================================

document.addEventListener("DOMContentLoaded", function () {
    const chatBox = document.getElementById("chat-box");
    if (!chatBox) return;

    const style = document.createElement("style");
    style.textContent =
        ".saarthi-pro-pre{background:#0f172a!important;" +
        "color:#e2e8f0!important;padding:8px 12px!important;" +
        "overflow:auto;line-height:1.35;font-size:13px;" +
        "max-height:320px}" +
        ".saarthi-pro-pre code{background:transparent!important;" +
        "color:#e2e8f0!important;font-family:Consolas,monospace;" +
        "line-height:1.35;padding:0!important;margin:0!important}";
    document.head.appendChild(style);

    function clean() {
        chatBox.querySelectorAll("pre.saarthi-pro-pre")
            .forEach(function (pre) {
                // No one-time flag: if the block text is replaced
                // later it is cleaned again. Writing only when
                // the text actually changes stops observer loops.
                const current = pre.innerText.replace(/\n+$/, "");
                if (pre.dataset.saarthiCleanedFor === current) return;
                const head = pre.previousElementSibling;
                const label = head &&
                    head.classList.contains("saarthi-pro-head")
                    ? head.querySelector(".saarthi-pro-lang")
                    : null;
                const lang = label
                    ? label.textContent.trim().toLowerCase() : "";
                let compact;
                if (lang === "python" &&
                        window.saarthiCleanRunnableCode) {
                    // Same cleaning as Run: explanation lines and
                    // a repeated copy removed, indentation rebuilt,
                    // blank lines trimmed.
                    compact = window.saarthiCleanRunnableCode(current);
                } else {
                    // Compact: drop a lone language-name first
                    // line, trim blank lines at both ends and
                    // collapse repeated blank lines.
                    const lines = current.split("\n");
                    const langs = ["python", "javascript", "js",
                        "html", "css", "java", "c", "cpp", "c++",
                        "json", "sql"];
                    if (langs.includes(
                            lines[0].trim().toLowerCase())) {
                        lines.shift();
                    }
                    compact = lines.join("\n")
                        .replace(/\n{3,}/g, "\n\n")
                        .replace(/^\n+/, "")
                        .replace(/\n+$/, "");
                }
                if (compact && compact !== current) {
                    const code = pre.querySelector("code") || pre;
                    code.textContent = compact;
                    pre.dataset.saarthiCleanedFor = compact;
                } else {
                    pre.dataset.saarthiCleanedFor = current;
                }
            });
    }

    clean();
    new MutationObserver(window.saarthiCoalesced(clean))
        .observe(chatBox, { childList: true, subtree: true });
});

// =====================================================
// FILE BANAKAR DO: PDF / Word / TXT / code file download
// =====================================================

document.addEventListener("DOMContentLoaded", function () {
    const chatBox = document.getElementById("chat-box");
    if (!chatBox) return;

    // PDF banane ke liye jsPDF load karo
    const pdfScript = document.createElement("script");
    pdfScript.src =
        "https://cdn.jsdelivr.net/npm/jspdf@2.5.2/dist/jspdf.umd.min.js";
    document.head.appendChild(pdfScript);

    function saveBlob(blob, filename) {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
    }

    function makePdf(text, filename) {
        if (!window.jspdf) {
            alert("The PDF library is loading, please try again in 2 seconds.");
            return;
        }
        const doc = new window.jspdf.jsPDF();
        doc.setFontSize(12);
        const lines = doc.splitTextToSize(text, 180);
        let y = 15;
        lines.forEach(function (line) {
            if (y > 280) {
                doc.addPage();
                y = 15;
            }
            doc.text(line, 15, y);
            y += 7;
        });
        doc.save(filename);
    }

    function makeFile(format, filename, text) {
        if (format === "pdf") {
            makePdf(text, filename);
            return;
        }
        if (format === "doc" || format === "docx") {
            const html = "<html><head><meta charset='utf-8'></head>" +
                "<body><pre style='font-family:Calibri;font-size:12pt;" +
                "white-space:pre-wrap'>" +
                text.replace(/&/g, "&amp;").replace(/</g, "&lt;") +
                "</pre></body></html>";
            saveBlob(new Blob(["\ufeff" + html],
                { type: "application/msword" }), filename);
            return;
        }
        saveBlob(new Blob([text], { type: "text/plain;charset=utf-8" }),
            filename);
    }

    function scan() {
        chatBox.querySelectorAll(".message.bot").forEach(function (msg) {
            if (msg.classList.contains("typing")) return;
            if (msg.classList.contains("saarthi-has-file-card")) return;
            if (msg.dataset.streaming) return;
            if (msg.dataset.fileDone) return;

            const mark = "[" + "FILE:";
            const text = msg.innerText || "";
            if (!text.includes(mark)) {
                msg.dataset.fileDone = "1";
                return;
            }
            msg.dataset.fileDone = "1";

            let cfg = {};
            try {
                const part = text.split(mark)[1].split("]")[0];
                cfg = JSON.parse(part);
            } catch (e) {
                cfg = { format: "pdf", filename: "saarthi-file.pdf" };
            }
            const format = (cfg.format || "pdf").toLowerCase();
            const filename = cfg.filename || ("saarthi-file." + format);

            // Marker hatao
            const walker = document.createTreeWalker(
                msg, NodeFilter.SHOW_TEXT
            );
            let node;
            while ((node = walker.nextNode())) {
                node.textContent = node.textContent.split(mark)[0];
            }

            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "saarthi-download-btn";
            btn.textContent = "Download " + filename;
            btn.style.display = "block";
            btn.style.marginTop = "12px";
            btn.style.background = "#2563eb";
            btn.style.color = "#fff";
            btn.style.border = "none";
            btn.style.padding = "10px 18px";
            btn.style.fontWeight = "600";
            btn.addEventListener("click", function () {
                const clone = msg.cloneNode(true);
                clone.querySelectorAll(
                    ".saarthi-copy-btn, .saarthi-download-btn, " +
                    ".saarthi-pro-head, .bot-name"
                ).forEach(function (el) { el.remove(); });
                let content = clone.innerText.trim();
                // Code file ho to sirf code do
                const codeFormats = ["py", "js", "html", "css", "java",
                    "c", "cpp", "json", "sql"];
                const pre = msg.querySelector("pre");
                if (pre && codeFormats.includes(format)) {
                    content = pre.innerText.trim();
                }
                makeFile(format, filename, content);
            });
            msg.appendChild(btn);
        });
    }

    scan();
    new MutationObserver(window.saarthiCoalesced(scan))
        .observe(chatBox, { childList: true, subtree: true });
});

// =====================================================
// FILE FALLBACK: Saarthi marker bhool jaye tab bhi button
// =====================================================

document.addEventListener("DOMContentLoaded", function () {
    const chatBox = document.getElementById("chat-box");
    if (!chatBox) return;

    function saveBlob(blob, filename) {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
    }

    function makeFile(format, filename, text) {
        if (format === "pdf") {
            if (!window.jspdf) {
                alert("The PDF library is loading, please try again in 2 seconds.");
                return;
            }
            const doc = new window.jspdf.jsPDF();
            doc.setFontSize(12);
            const lines = doc.splitTextToSize(text, 180);
            let y = 15;
            lines.forEach(function (line) {
                if (y > 280) { doc.addPage(); y = 15; }
                doc.text(line, 15, y);
                y += 7;
            });
            doc.save(filename);
            return;
        }
        if (format === "doc") {
            const html = "<html><head><meta charset='utf-8'></head>" +
                "<body><pre style='font-family:Calibri;font-size:12pt;" +
                "white-space:pre-wrap'>" +
                text.replace(/&/g, "&amp;").replace(/</g, "&lt;") +
                "</pre></body></html>";
            saveBlob(new Blob(["\ufeff" + html],
                { type: "application/msword" }), filename);
            return;
        }
        saveBlob(new Blob([text], { type: "text/plain;charset=utf-8" }),
            filename);
    }

    function detectFormat(userText) {
        const t = userText.toLowerCase();
        if (!/(pdf|word|file|download|\.py|\.js|\.html|\.txt|\.doc)/.test(t)) {
            return null;
        }
        if (t.includes("pdf")) return "pdf";
        if (t.includes("word") || t.includes(".doc")) return "doc";
        if (t.includes(".py")) return "py";
        if (t.includes(".js")) return "js";
        if (t.includes(".html")) return "html";
        if (t.includes(".txt")) return "txt";
        return "pdf";
    }

    function scan() {
        // Generic blue file-download button removed by user request.
        // The Download menu still offers PDF / Word / Markdown / code.
        return;
        const msgs = chatBox.querySelectorAll(".message");
        msgs.forEach(function (msg, i) {
            if (!msg.classList.contains("bot")) return;
            if (msg.classList.contains("typing")) return;
            if (msg.classList.contains("saarthi-has-file-card")) return;
            if (msg.dataset.fileDone) return;
            if (msg.querySelector(".saarthi-file-fallback")) return;

            // Pichhla user message dhoondho
            let userText = "";
            for (let j = i - 1; j >= 0; j--) {
                if (msgs[j].classList.contains("user")) {
                    userText = msgs[j].innerText || "";
                    break;
                }
            }
            const format = detectFormat(userText);
            if (!format) return;

            const filename = "saarthi-file." + format;
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "saarthi-download-btn saarthi-file-fallback";
            btn.textContent = "Download " + filename;
            btn.style.display = "block";
            btn.style.marginTop = "12px";
            btn.style.background = "#2563eb";
            btn.style.color = "#fff";
            btn.style.border = "none";
            btn.style.padding = "10px 18px";
            btn.style.fontWeight = "600";
            btn.addEventListener("click", function () {
                const clone = msg.cloneNode(true);
                clone.querySelectorAll(
                    ".saarthi-copy-btn, .saarthi-download-btn, " +
                    ".saarthi-pro-head, .bot-name"
                ).forEach(function (el) { el.remove(); });
                let content = clone.innerText.trim();
                const pre = msg.querySelector("pre");
                if (pre && ["py", "js", "html"].includes(format)) {
                    content = pre.innerText.trim();
                }
                makeFile(format, filename, content);
            });
            msg.appendChild(btn);
        });
    }

    scan();
    new MutationObserver(window.saarthiCoalesced(scan))
        .observe(chatBox, { childList: true, subtree: true });
});

// =====================================================
// DOWNLOAD MENU: PDF / Word / TXT / MD / code options
// =====================================================

document.addEventListener("DOMContentLoaded", function () {
    const chatBox = document.getElementById("chat-box");
    if (!chatBox) return;

    const style = document.createElement("style");
    style.textContent =
        ".saarthi-menu-wrap{position:relative;display:inline-block;" +
        "margin-top:10px;margin-right:8px}" +
        ".saarthi-menu-btn{background:#2563eb;color:#fff;border:none;" +
        "border-radius:8px;padding:8px 16px;font-size:13px;" +
        "font-weight:600;cursor:pointer}" +
        ".saarthi-menu-list{display:none;position:absolute;bottom:110%;" +
        "left:0;background:#fff;border:1px solid #d1d5db;" +
        "border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.18);" +
        "padding:6px;z-index:999;min-width:190px}" +
        ".saarthi-menu-list button{display:block;width:100%;" +
        "text-align:left;background:none;border:none;padding:9px 12px;" +
        "border-radius:7px;font-size:14px;cursor:pointer;color:#111827}" +
        ".saarthi-menu-list button:hover{background:#eff6ff}";
    document.head.appendChild(style);

    function saveBlob(blob, filename) {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
    }

    function makeFile(format, text) {
        const filename = "saarthi-answer." + format;
        if (format === "pdf") {
            if (!window.jspdf) {
                alert("The PDF library is loading, please try again in 2 seconds.");
                return;
            }
            const doc = new window.jspdf.jsPDF();
            doc.setFontSize(12);
            const lines = doc.splitTextToSize(text, 180);
            let y = 15;
            lines.forEach(function (line) {
                if (y > 280) { doc.addPage(); y = 15; }
                doc.text(line, 15, y);
                y += 7;
            });
            doc.save(filename);
            return;
        }
        if (format === "doc") {
            const html = "<html><head><meta charset='utf-8'></head>" +
                "<body><pre style='font-family:Calibri;font-size:12pt;" +
                "white-space:pre-wrap'>" +
                text.replace(/&/g, "&amp;").replace(/</g, "&lt;") +
                "</pre></body></html>";
            saveBlob(new Blob(["\ufeff" + html],
                { type: "application/msword" }), filename);
            return;
        }
        saveBlob(new Blob([text], { type: "text/plain;charset=utf-8" }),
            filename);
    }

    function answerText(msg) {
        const clone = msg.cloneNode(true);
        clone.querySelectorAll(
            ".saarthi-copy-btn, .saarthi-download-btn, " +
            ".saarthi-pro-head, .saarthi-menu-wrap, .bot-name"
        ).forEach(function (el) { el.remove(); });
        return clone.innerText.trim();
    }

    function scan() {
        chatBox.querySelectorAll(".message.bot").forEach(function (msg) {
            if (msg.classList.contains("typing")) return;
            if (msg.classList.contains("saarthi-has-file-card")) return;
            if (msg.querySelector(".saarthi-menu-wrap")) return;

            // Purane neele single-format button hatao, menu aayega
            msg.querySelectorAll(".saarthi-file-fallback")
                .forEach(function (b) { b.remove(); });

            const wrap = document.createElement("span");
            wrap.className = "saarthi-menu-wrap";

            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "saarthi-menu-btn";
            btn.textContent = "⬇ Download ▾";
            wrap.appendChild(btn);

            const list = document.createElement("div");
            list.className = "saarthi-menu-list";
            wrap.appendChild(list);

            const options = [
                ["pdf", "📄 PDF file"],
                ["doc", "📝 Word file (.doc)"],
                ["md", "⬇ Markdown (.md)"]
            ];
            if (msg.querySelector("pre")) {
                options.push(["py", "🐍 Python code (.py)"]);
                options.push(["js", "🟨 JavaScript code (.js)"]);
                options.push(["html", "🌐 HTML code (.html)"]);
            }

            options.forEach(function (opt) {
                const item = document.createElement("button");
                item.type = "button";
                item.textContent = opt[1];
                item.addEventListener("click", function () {
                    list.style.display = "none";
                    let content = answerText(msg);
                    const pre = msg.querySelector("pre");
                    if (pre && ["py", "js", "html"].includes(opt[0])) {
                        content = pre.innerText.trim();
                        if (opt[0] === "py" &&
                                window.saarthiCleanRunnableCode) {
                            content = window.saarthiCleanRunnableCode(
                                content) || content;
                        }
                    }
                    makeFile(opt[0], content);
                });
                list.appendChild(item);
            });

            btn.addEventListener("click", function (e) {
                e.stopPropagation();
                const open = list.style.display === "block";
                chatBox.querySelectorAll(".saarthi-menu-list")
                    .forEach(function (l) { l.style.display = "none"; });
                list.style.display = open ? "none" : "block";
            });

            msg.appendChild(wrap);
        });
    }

    document.addEventListener("click", function () {
        chatBox.querySelectorAll(".saarthi-menu-list")
            .forEach(function (l) { l.style.display = "none"; });
    });

    scan();
    new MutationObserver(window.saarthiCoalesced(scan))
        .observe(chatBox, { childList: true, subtree: true });
});
// =====================================================
// NICHE WALE ICON BUTTON HATAO (PDF/Flowchart/Generate Image)
// Image upload wala button rehne do
// =====================================================

document.addEventListener("DOMContentLoaded", function () {
    const hideNames = ["PDF", "Flowchart", "Generate Image"];
    document.querySelectorAll("button").forEach(function (btn) {
        const name = btn.innerText.trim();
        if (hideNames.includes(name)) {
            btn.style.display = "none";
        }
    });
});

// Upload button: image + PDF + video
document.addEventListener("DOMContentLoaded", function () {
    document.querySelectorAll('input[type="file"]')
        .forEach(function (input) {
            input.accept = "image/*,.pdf,video/*";
        });
    document.querySelectorAll("button").forEach(function (btn) {
        if (btn.innerText.trim() === "Image") {
            btn.innerText = "📎 Upload";
        }
    });
});

// =====================================================
// TEEN FIX: welcome par button nahi, icon hatao,
// upload me image + PDF + video
// =====================================================

(function () {
    const style = document.createElement("style");
    style.textContent =
        ".saarthi-welcome .saarthi-copy-btn," +
        ".saarthi-welcome .saarthi-download-btn," +
        ".saarthi-welcome .saarthi-menu-wrap," +
        ".saarthi-welcome .saarthi-file-fallback" +
        "{display:none !important}";
    document.head.appendChild(style);

    function fixAll() {
        // 1. Welcome message par Copy/Download nahi
        document.querySelectorAll(".message.bot").forEach(function (msg) {
            if (msg.dataset.welcomeChecked) return;
            msg.dataset.welcomeChecked = "1";
            if ((msg.textContent || "")
                    .includes("Welcome to Saarthi")) {
                msg.classList.add("saarthi-welcome");
            }
        });

        // 2 + 3. Icon hatao, Image ko Upload banao
        document.querySelectorAll("button").forEach(function (btn) {
            if (btn.dataset.saarthiIconChecked) return;
            const name = (btn.textContent || "").trim();
            if (name.includes("Flowchart") ||
                name.includes("Generate Image") ||
                name === "PDF" || name.endsWith(" PDF")) {
                btn.style.display = "none";
            }
            if (name === "Image" || name.endsWith(" Image")) {
                btn.innerText = "📎 Upload";
            }
            btn.dataset.saarthiIconChecked = "1";
        });

        // 3. File picker me image + PDF + video
        document.querySelectorAll('input[type="file"]')
            .forEach(function (input) {
                input.accept =
                    "image/*,.pdf,video/mp4,video/quicktime," +
                    "video/webm,video/x-msvideo,video/mpeg";
            });
    }

    fixAll();
    setInterval(fixAll, 5000);
})();

// =====================================================
// UPLOAD PICKER FIX: camera icon se bhi PDF/video mile
// =====================================================

(function () {
    const ACCEPT =
        "image/*,.pdf,video/mp4,video/quicktime," +
        "video/webm,video/x-msvideo,video/mpeg";

    // File picker khulne se just pehle accept badal do,
    // chahe purana code use image-only set karta ho.
    const originalClick = HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click = function () {
        if (this.type === "file") {
            /* keep chosen accept */
        }
        return originalClick.call(this);
    };

    // Camera/Upload icon dabte hi bhi set kar do
    document.addEventListener("click", function () {
        document.querySelectorAll('input[type="file"]')
            .forEach(function (input) {
                input.setAttribute("accept", ACCEPT);
            });
    }, true);

    setInterval(function () {
        document.querySelectorAll('input[type="file"]')
            .forEach(function (input) {
                if (input.getAttribute("accept") !== ACCEPT) {
                    input.setAttribute("accept", ACCEPT);
                }
            });
    }, 5000);
})();

// =====================================================
// UPLOAD MENU REMOVED: upload options are in the plus menu.
// Only hide the old tool buttons and the old upload label.
// =====================================================

document.addEventListener("DOMContentLoaded", function () {
    const input = document.getElementById("imageUpload");
    const label = document.querySelector(
        'label[for="imageUpload"]'
    );
    if (!input || !label) return;
    document.querySelectorAll(".tools .tool-btn")
        .forEach(function (el) {
            if (el !== label) el.style.display = "none";
        });
    label.style.display = "none";
});

// =====================================================
// CAMERA: open the webcam, take a photo, upload it
// =====================================================

document.addEventListener("click", async function (e) {
    const btn = e.target.closest("button");
    if (!btn || !btn.innerText.includes("Camera")) return;

    e.preventDefault();
    e.stopPropagation();

    const input = document.getElementById("imageUpload");
    if (!input) return;

    let stream;
    try {
        stream = await navigator.mediaDevices.getUserMedia({
            video: true,
            audio: false
        });
    } catch (err) {
        alert("Camera could not open. Please allow camera permission in the browser.");
        return;
    }

    const overlay = document.createElement("div");
    overlay.style.cssText =
        "position:fixed;inset:0;background:rgba(0,0,0,.75);" +
        "z-index:99999;display:flex;flex-direction:column;" +
        "align-items:center;justify-content:center;gap:16px";

    const video = document.createElement("video");
    video.autoplay = true;
    video.playsInline = true;
    video.srcObject = stream;
    video.style.cssText =
        "max-width:90vw;max-height:70vh;border-radius:14px;" +
        "background:#000";
    overlay.appendChild(video);

    const row = document.createElement("div");
    row.style.cssText = "display:flex;gap:12px";

    const shot = document.createElement("button");
    shot.type = "button";
    shot.textContent = "📸 Take Photo";
    shot.style.cssText =
        "background:#2563eb;color:#fff;border:none;" +
        "border-radius:10px;padding:12px 22px;font-size:15px;" +
        "font-weight:600;cursor:pointer";

    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "✕ Close";
    close.style.cssText =
        "background:#ef4444;color:#fff;border:none;" +
        "border-radius:10px;padding:12px 22px;font-size:15px;" +
        "font-weight:600;cursor:pointer";

    row.appendChild(shot);
    row.appendChild(close);
    overlay.appendChild(row);
    document.body.appendChild(overlay);

    function stop() {
        stream.getTracks().forEach(function (t) { t.stop(); });
        overlay.remove();
    }
    close.addEventListener("click", stop);

    shot.addEventListener("click", function () {
        const canvas = document.createElement("canvas");
        canvas.width = video.videoWidth || 1280;
        canvas.height = video.videoHeight || 720;
        canvas.getContext("2d").drawImage(
            video, 0, 0, canvas.width, canvas.height
        );
        canvas.toBlob(function (blob) {
            const file = new File(
                [blob], "camera-photo.jpg",
                { type: "image/jpeg" }
            );
            const transfer = new DataTransfer();
            transfer.items.add(file);
            input.files = transfer.files;
            input.dispatchEvent(
                new Event("change", { bubbles: true })
            );
            stop();
        }, "image/jpeg", 0.9);
    });
}, true);

// =====================================================
// FEATURE 1 V2: LISTEN IN HINDI OR ENGLISH
// Reads only the main text, skips symbols and dots
// =====================================================

(function () {
    function cleanText(text) {
        return text
            .replace(/\.{2,}/g, ". ")
            .replace(/[*#_`~>|\\]/g, " ")
            .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, " ")
            .replace(/\s+/g, " ")
            .trim();
    }

    async function speak(msg, lang, btn) {
        const clone = msg.cloneNode(true);
        clone.querySelectorAll(
            "button, .bot-name, .saarthi-pro-head, pre"
        ).forEach(function (el) { el.remove(); });

        let text = cleanText(clone.innerText);
        btn.textContent = "⏳ Wait...";

        try {
            const response = await fetch("/translate", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ text: text, lang: lang })
            });
            const data = await response.json();
            if (data.text) text = cleanText(data.text);
        } catch (error) {
            console.log("Translate failed, reading original text.");
        }

        const speech = new SpeechSynthesisUtterance(text);
        speech.lang = lang === "english" ? "en-IN" : "hi-IN";
        speech.rate = 0.98;
        speech.pitch = 1.1;
        const femaleVoice = pickSaarthiFemaleVoice(speech.lang);
        if (femaleVoice) speech.voice = femaleVoice;
        speech.onend = function () {
            btn.textContent = "🔊 Listen ▾";
        };
        btn.textContent = "⏹ Stop";
        speechSynthesis.cancel();
        speechSynthesis.speak(speech);
    }

    function addListenButtons() {
        document.querySelectorAll(".message.bot")
            .forEach(function (msg) {
                if (msg.dataset.listenDone) return;
                if (msg.classList.contains("typing")) return;
                if (msg.classList.contains("saarthi-has-file-card")) {
                    msg.dataset.listenDone = "1";
                    return;
                }
                if (msg.querySelector(".saarthi-listen-wrap")) {
                    msg.dataset.listenDone = "1";
                    return;
                }
                if (msg.classList.contains("saarthi-welcome")) return;
                if ((msg.textContent || "")
                        .includes("Welcome to Saarthi")) return;

                const wrap = document.createElement("span");
                wrap.className = "saarthi-listen-wrap";
                wrap.style.cssText =
                    "position:relative;display:inline-block;" +
                    "margin-top:10px;margin-right:8px";

                const btn = document.createElement("button");
                btn.type = "button";
                btn.className = "saarthi-listen-btn";
                btn.textContent = "🔊 Listen ▾";
                btn.style.cssText =
                    "background:#fff;border:1px solid #d1d5db;" +
                    "border-radius:8px;padding:7px 14px;" +
                    "font-size:13px;cursor:pointer";
                wrap.appendChild(btn);

                const menu = document.createElement("div");
                menu.style.cssText =
                    "display:none;position:absolute;bottom:115%;" +
                    "left:0;background:#fff;border:1px solid #d1d5db;" +
                    "border-radius:10px;padding:6px;z-index:999;" +
                    "box-shadow:0 8px 24px rgba(0,0,0,.18);" +
                    "min-width:170px";
                wrap.appendChild(menu);

                [["hindi", "🇮🇳 Listen in Hindi"],
                 ["english", "🌐 Listen in English"]]
                .forEach(function (opt) {
                    const item = document.createElement("button");
                    item.type = "button";
                    item.textContent = opt[1];
                    item.style.cssText =
                        "display:block;width:100%;text-align:left;" +
                        "background:none;border:none;padding:9px 12px;" +
                        "border-radius:7px;font-size:14px;cursor:pointer";
                    item.addEventListener("click", function () {
                        menu.style.display = "none";
                        speak(msg, opt[0], btn);
                    });
                    menu.appendChild(item);
                });

                btn.addEventListener("click", function (e) {
                    e.stopPropagation();
                    if (speechSynthesis.speaking) {
                        speechSynthesis.cancel();
                        btn.textContent = "🔊 Listen ▾";
                        return;
                    }
                    menu.style.display =
                        menu.style.display === "block"
                            ? "none" : "block";
                });
                document.addEventListener("click", function () {
                    menu.style.display = "none";
                });

                msg.appendChild(wrap);
                msg.dataset.listenDone = "1";
            });
    }

    addListenButtons();
    setInterval(addListenButtons, 4000);
})();

// =====================================================
// FEATURE 2: STREAMING TYPING EFFECT
// New answers appear word by word, like typing
// =====================================================

(function () {
    const chatBox = document.getElementById("chat-box");
    if (!chatBox) return;

    // Old messages already on the page stay as they are
    chatBox.querySelectorAll(".message.bot").forEach(function (msg) {
        msg.dataset.streamDone = "yes";
    });

    function typeAnswer(msg) {
        if (window.__saarthiOpeningHistory) {
            msg.dataset.streamDone = "yes";
            return;
        }
        if (msg.dataset.streamDone) return;
        if (msg.classList.contains("typing")) return;
        if (msg.classList.contains("saarthi-has-file-card")) return;
        if (msg.classList.contains("saarthi-has-generated-image")) return;
        if (msg.innerText.includes("Welcome to Saarthi")) return;
        msg.dataset.streamDone = "yes";

        const content = msg.querySelector(".bot-content") || msg;
        const fullHTML = content.innerHTML;
        const fullText = content.innerText.trim();
        if (!fullText) return;

        const words = fullText.split(/\s+/);
        let shown = 0;
        // Lets other decorators wait until the full
        // answer HTML is restored below.
        msg.dataset.streaming = "yes";
        content.textContent = "";

        const timer = setInterval(function () {
            shown += 3;
            content.textContent = words.slice(0, shown).join(" ");
            chatBox.scrollTop = chatBox.scrollHeight;

            if (shown >= words.length) {
                clearInterval(timer);
                content.innerHTML = fullHTML;
                delete msg.dataset.streaming;
                chatBox.scrollTop = chatBox.scrollHeight;
            }
        }, 30);
    }

    new MutationObserver(function (mutations) {
        mutations.forEach(function (mutation) {
            mutation.addedNodes.forEach(function (node) {
                if (node.nodeType !== 1) return;
                if (node.classList &&
                    node.classList.contains("message") &&
                    node.classList.contains("bot")) {
                    typeAnswer(node);
                }
            });
        });
    }).observe(chatBox, { childList: true });
})();
// =====================================================
// FEATURE 3: DARK MODE
// =====================================================

(function () {
    const style = document.createElement("style");
    style.textContent =
        "body.saarthi-dark{background:#0f172a !important;" +
        "color:#e2e8f0 !important}" +
        "body.saarthi-dark .main," +
        "body.saarthi-dark .header," +
        "body.saarthi-dark .chat-box" +
        "{background:#0f172a !important;color:#e2e8f0 !important}" +
        "body.saarthi-dark .message.bot" +
        "{background:#1e293b !important;color:#e2e8f0 !important;" +
        "border-color:#334155 !important}" +
        "body.saarthi-dark .message.user" +
        "{background:#2563eb !important;color:#fff !important}" +
        "body.saarthi-dark input[type='text']," +
        "body.saarthi-dark textarea" +
        "{background:#1e293b !important;color:#e2e8f0 !important;" +
        "border-color:#334155 !important}" +
        "body.saarthi-dark .tool-btn" +
        "{background:#1e293b !important;color:#e2e8f0 !important;" +
        "border-color:#334155 !important}" +
        "body.saarthi-dark h1,body.saarthi-dark h2," +
        "body.saarthi-dark h3,body.saarthi-dark p" +
        "{color:#e2e8f0 !important}";
    document.head.appendChild(style);

    const btn = document.createElement("button");
    btn.type = "button";
    btn.style.cssText =
        "position:fixed;top:14px;right:16px;z-index:9999;" +
        "background:#111827;color:#fff;border:none;" +
        "border-radius:10px;padding:9px 16px;font-size:14px;" +
        "font-weight:600;cursor:pointer;" +
        "box-shadow:0 4px 14px rgba(0,0,0,.25)";

    function apply(dark) {
        document.body.classList.toggle("saarthi-dark", dark);
        btn.textContent = dark ? "☀️ Light Mode" : "🌙 Dark Mode";
        localStorage.setItem("saarthi_dark_mode", dark ? "yes" : "no");
    }

    btn.addEventListener("click", function () {
        apply(!document.body.classList.contains("saarthi-dark"));
    });

    document.body.appendChild(btn);
    apply(localStorage.getItem("saarthi_dark_mode") === "yes");
})();
// =====================================================
// FEATURE 4: LONG-TERM MEMORY
// Say "remember: ..." and Saarthi keeps it forever
// =====================================================

(function () {
    const KEY = "saarthi_long_memory";

    function loadMemory() {
        try {
            return JSON.parse(localStorage.getItem(KEY)) || [];
        } catch (error) {
            return [];
        }
    }

    function saveMemory(list) {
        localStorage.setItem(KEY, JSON.stringify(list.slice(-30)));
    }

    function learnFromMessage(message) {
        const text = message.trim();
        const lower = text.toLowerCase();
        let fact = "";

        if (lower.startsWith("remember:")) {
            fact = text.slice(9).trim();
        } else if (lower.startsWith("remember ")) {
            fact = text.slice(9).trim();
        } else if (lower.includes("my name is")) {
            fact = text;
        } else if (lower.includes("i study in") ||
                   lower.includes("i am in class")) {
            fact = text;
        }

        if (fact) {
            const list = loadMemory();
            if (!list.includes(fact)) {
                list.push(fact);
                saveMemory(list);
            }
        }

        if (lower === "forget everything") {
            localStorage.removeItem(KEY);
        }
    }

    const originalFetch = window.fetch;
    window.fetch = function (url, options) {
        if (String(url).includes("/chat") &&
            options && options.body instanceof FormData) {
            const message = options.body.get("message") || "";

            // Internal maker prompts are not user messages:
            // do not force a language on file content.
            const internalPrompt =
                /^(Make a data table|Explain this topic in detail for a PDF|Write a report on this topic|Make presentation content)/.test(message);
            if (!internalPrompt) {
                const selected =
                    localStorage.getItem("saarthi_voice_language") || "auto";
                const detected = detectLanguage(message);
                const trimmed = String(message).trim();
                // Very short or content-free messages cannot
                // show a language, so the saved Settings
                // language is the fallback for those only.
                const ambiguous =
                    trimmed.length < 3 ||
                    !/[A-Za-z\u0900-\u097F]/.test(trimmed) ||
                    /^(ok|okay|yes|no|ha|haan|hmm|thanks|thank you|please)$/i.test(trimmed);

                let language = detected;
                if (ambiguous && selected === "bho-IN") {
                    language =
                        "Bhojpuri. Use natural everyday Bhojpuri " +
                        "words like ham, tohara, ka haal ba, " +
                        "kaise bani and thik ba. Keep the same " +
                        "script as my message";
                } else if (ambiguous && selected !== "auto") {
                    language = LANGUAGE_NAMES[selected] || detected;
                }
                // Otherwise the message language always wins
                // over the saved Settings language: an English
                // message gets an English reply even if Hindi
                // is saved in Settings, and the other way too.

                options.body.set(
                    "message",
                    message +
                    "\n\nLanguage rule (most important): Reply only in " +
                    language + ". Match my message exactly: " +
                    "English message means English reply only, " +
                    "never Hindi or Devanagari. Roman Hinglish " +
                    "message means Roman Hinglish reply only, " +
                    "never Devanagari script. Devanagari message " +
                    "means Devanagari Hindi reply. Do not switch " +
                    "language or script unless I clearly ask you to."
                );
            }
        }
        return originalFetch.apply(this, arguments);
    };
})();
// =====================================================
// FEATURE 4 V2: LEARN FROM OLD CHATS TOO
// =====================================================

(function () {
    const KEY = "saarthi_long_memory";
    const PATTERNS = [
        "my name is", "my favourite", "my favorite",
        "i like", "i love", "i study", "i am in class",
        "i live in", "my school", "my college",
        "my hobby", "remember",
        "mera naam", "mera favourite", "meri favourite",
        "mera pasandeeda", "meri pasandeeda", "pasand hai",
        "mera gaon", "mera ghar", "gao se", "gaon se",
        "meri class", "main class", "padhta hu",
        "padhti hu", "mera college", "mera school",
        "meri hobby", "yaad rakho", "yaad rakhna",
        "bhoolna mat", "note kar lo",
        "\u092e\u0947\u0930\u093e \u0928\u093e\u092e",
        "\u092e\u0947\u0930\u093e \u0917\u093e\u0901\u0935",
        "\u092f\u093e\u0926 \u0930\u0916\u094b"
    ];

    function loadMemory() {
        try {
            return JSON.parse(localStorage.getItem(KEY)) || [];
        } catch (error) {
            return [];
        }
    }

    function learn(text) {
        const clean = String(text).trim();
        if (/^(forget everything|sab bhool jao|sab kuch bhool jao|meri memory (delete|saaf) kar( do)?)$/i.test(clean)) {
            localStorage.removeItem(KEY);
            return;
        }
        const lower = clean.toLowerCase();
        const isFact = PATTERNS.some(function (pattern) {
            return lower.includes(pattern);
        });
        if (!isFact) return;
        const fact = String(text).trim();
        const list = loadMemory();
        if (!list.includes(fact)) {
            list.push(fact);
            localStorage.setItem(
                KEY, JSON.stringify(list.slice(-30))
            );
        }
    }

    // Scan all old chats saved in this browser
    try {
        const history = JSON.parse(
            localStorage.getItem("saarthi_ai_history")
        ) || [];
        history.forEach(function (chat) {
            (chat.messages || []).forEach(function (message) {
                if (message.role === "user" &&
                    message.type === "text") {
                    learn(message.content);
                }
            });
        });
    } catch (error) {
        console.log("Old chat scan failed.");
    }

    // Learn from every new message as well
    const originalFetch = window.fetch;
    window.fetch = function (url, options) {
        if (String(url).includes("/chat") &&
            options && options.body instanceof FormData) {
            learn(options.body.get("message") || "");
            const memory = loadMemory();
            if (memory.length > 0 &&
                !options.body.get("memory")) {
                options.body.append("memory", memory.join("\n"));
            }
        }
        return originalFetch(url, options);
    };
})();

// =====================================================
// FEATURE 6: QUIZ MODE
// =====================================================

(function () {
    const MARKER = "[" + "QUIZ:";

    function renderQuiz(message) {
        if (message.dataset.quizDone) return;
        if (message.dataset.streaming) return;
        const text = message.textContent || "";
        const start = text.indexOf(MARKER);
        if (start === -1) {
            message.dataset.quizDone = "yes";
            return;
        }
        const end = text.lastIndexOf("]");
        if (end <= start) return;
        let quiz;
        try {
            quiz = JSON.parse(
                text.slice(start + MARKER.length, end)
            );
        } catch (error) {
            return;
        }
        message.dataset.quizDone = "yes";
        const content = message.querySelector(".bot-content");
if (content) {
    content.innerHTML = "";
}

        const walker = document.createTreeWalker(
            message, NodeFilter.SHOW_TEXT
        );
        let node;
        while ((node = walker.nextNode())) {
            const at = node.nodeValue.indexOf(MARKER);
            if (at !== -1) {
                node.nodeValue = node.nodeValue.slice(0, at);
            }
        }

        const box = document.createElement("div");
        box.style.cssText =
            "margin-top:12px;padding:16px;border:2px solid #2563eb;" +
            "border-radius:12px;background:#eff6ff;color:#111827;";
        const title = document.createElement("div");
        title.textContent = "📝 " + (quiz.title || "Quiz");
        title.style.cssText = "font-weight:700;font-size:18px;";
        box.appendChild(title);

        const scoreLine = document.createElement("div");
        scoreLine.style.cssText = "margin:8px 0;font-weight:600;";
        box.appendChild(scoreLine);

        let answered = 0;
        let score = 0;
        const total = quiz.questions.length;
        function updateScore() {
            scoreLine.textContent =
                "Score: " + score + " / " + total +
                "   Answered: " + answered + " / " + total;
            if (answered === total) {
                scoreLine.textContent += "   🎉 Quiz complete!";
            }
        }
        updateScore();

        quiz.questions.forEach(function (item, qIndex) {
            const qDiv = document.createElement("div");
            qDiv.style.marginTop = "14px";
            const qText = document.createElement("div");
            qText.textContent =
                "Q" + (qIndex + 1) + ". " + item.q;
            qText.style.fontWeight = "600";
            qDiv.appendChild(qText);

            const explain = document.createElement("div");
            explain.style.cssText =
                "margin-top:6px;font-size:14px;display:none;";

            item.options.forEach(function (option, oIndex) {
                const btn = document.createElement("button");
                btn.type = "button";
                btn.textContent =
                    String.fromCharCode(65 + oIndex) + ". " + option;
                btn.style.cssText =
                    "display:block;width:100%;text-align:left;" +
                    "margin-top:6px;padding:9px 12px;cursor:pointer;" +
                    "border:1px solid #93c5fd;border-radius:8px;" +
                    "background:#ffffff;color:#111827;";
                btn.addEventListener("click", function () {
                    const buttons = qDiv.querySelectorAll("button");
                    buttons.forEach(function (b) {
                        b.disabled = true;
                    });
                    const correctBtn = buttons[item.answer];
                    correctBtn.style.background = "#bbf7d0";
                    correctBtn.style.borderColor = "#16a34a";
                    if (oIndex === item.answer) {
                        score++;
                        explain.textContent =
                            "✅ Correct! " + (item.why || "");
                    } else {
                        btn.style.background = "#fecaca";
                        btn.style.borderColor = "#dc2626";
                        explain.textContent =
                            "❌ Wrong. " + (item.why || "");
                    }
                    explain.style.display = "block";
                    answered++;
                    updateScore();
                });
                qDiv.appendChild(btn);
            });
            const revealBtn = document.createElement("button");
revealBtn.type = "button";
revealBtn.textContent = "👁 Show Answer";
revealBtn.style.cssText =
    "margin-top:8px;padding:6px 12px;cursor:pointer;" +
    "border:1px solid #f59e0b;border-radius:8px;" +
    "background:#fffbeb;color:#92400e;font-weight:600;";
let revealed = false;
revealBtn.addEventListener("click", function () {
    revealed = !revealed;
    if (revealed) {
        explain.textContent =
            "👁 Correct answer: " +
            String.fromCharCode(65 + item.answer) +
            ". " + item.options[item.answer] +
            " — " + (item.why || "");
        explain.style.display = "block";
        revealBtn.textContent = "🙈 Hide Answer";
    } else {
        explain.style.display = "none";
        revealBtn.textContent = "👁 Show Answer";
    }
});
qDiv.appendChild(revealBtn);
            qDiv.appendChild(explain);
            box.appendChild(qDiv);
        });

        message.appendChild(box);
    }

    function scan() {
        document.querySelectorAll(".message.bot")
            .forEach(renderQuiz);
    }
    scan();
    setInterval(scan, 4000);
})();

// =====================================================
// FEATURE 7: HINDI / ENGLISH ANSWER TOGGLE
// =====================================================

(function () {
    const KEY = "saarthi_answer_language";
    const MODES = ["auto", "hindi", "english"];
    const LABELS = {
        auto: "🌐 Language: Auto",
        hindi: "🇮🇳 Language: Hindi",
        english: "🌐 Language: English"
    };
    let mode = localStorage.getItem(KEY) || "auto";
    if (!MODES.includes(mode)) mode = "auto";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.style.cssText =
        "position:fixed;top:64px;right:16px;z-index:9998;" +
        "padding:9px 14px;border:none;border-radius:10px;" +
        "background:#2563eb;color:#ffffff;font-weight:600;" +
        "cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,0.25);";

    function showMode() {
        btn.textContent = LABELS[mode];
    }
    btn.addEventListener("click", function () {
        const next = (MODES.indexOf(mode) + 1) % MODES.length;
        mode = MODES[next];
        localStorage.setItem(KEY, mode);
        showMode();
    });
    document.body.appendChild(btn);
    showMode();

    const originalFetch = window.fetch;
    window.fetch = function (url, options) {
        if (String(url).includes("/chat") &&
            options && options.body instanceof FormData &&
            mode !== "auto") {
            const message = options.body.get("message") || "";
            const instruction = mode === "hindi"
                ? "\n\n[Reply in simple Hindi written in Devanagari script.]"
                : "\n\n[Reply in simple English only.]";
            options.body.set("message", message + instruction);
        }
        return originalFetch(url, options);
    };
})();

// =====================================================
// FEATURE 8 V3: PINNED + RECENTS, CLEAN MENU STYLE
// =====================================================

(function () {
    const style = document.createElement("style");
    style.textContent =
        "#history-list .history-item{position:relative;display:flex;" +
        "align-items:center;gap:6px;padding:9px 10px;border-radius:9px;" +
        "white-space:nowrap;overflow:visible;}" +
        "#history-list .history-item:hover{background:#1e293b;}" +
        ".saarthi-chat-title{flex:1;min-width:0;overflow:hidden;" +
        "text-overflow:ellipsis;white-space:nowrap;}" +
        ".saarthi-menu-btn{flex:none;border:none;background:transparent;" +
        "color:#cbd5e1;font-size:17px;cursor:pointer;padding:0 4px;" +
        "opacity:0;}" +
        "#history-list .history-item:hover .saarthi-menu-btn{opacity:1;}" +
        ".saarthi-chat-menu{position:absolute;right:6px;top:34px;z-index:9999;" +
        "background:#1f2937;border:1px solid #374151;border-radius:10px;" +
        "padding:5px;min-width:145px;box-shadow:0 10px 28px rgba(0,0,0,.45);}" +
        ".saarthi-chat-menu button{display:block;width:100%;text-align:left;" +
        "border:none;background:transparent;color:#f9fafb;padding:8px 10px;" +
        "border-radius:7px;cursor:pointer;font-size:14px;}" +
        ".saarthi-chat-menu button:hover{background:#374151;}" +
        ".saarthi-section-title{color:#cbd5e1;font-size:15px;font-weight:600;" +
        "margin:8px 8px 6px;}" +
        ".saarthi-pinned-head,.saarthi-recents-head{cursor:pointer;" +
        "user-select:none;display:flex;align-items:center;" +
        "justify-content:space-between;gap:8px;padding:2px 2px;" +
        "border-radius:6px;}" +
        ".saarthi-pinned-head:hover,.saarthi-recents-head:hover{" +
        "color:#52525b;}" +
        ".saarthi-section-chevron{display:inline-flex;flex:none;" +
        "align-items:center;justify-content:center;width:18px;" +
        "height:18px;color:#a1a1aa;transition:transform .25s ease," +
        "color .2s ease;transform:rotate(-90deg);}" +
        ".saarthi-section-chevron svg{display:block;}" +
        ".saarthi-pinned-head.saarthi-open .saarthi-section-chevron," +
        ".saarthi-recents-head.saarthi-open .saarthi-section-chevron{" +
        "transform:rotate(0deg);}" +
        ".saarthi-pinned-head:hover .saarthi-section-chevron," +
        ".saarthi-recents-head:hover .saarthi-section-chevron{" +
        "color:#71717a;}" +
        "body.saarthi-dark .saarthi-section-chevron{color:#71717a;}" +
        "body.saarthi-dark .saarthi-pinned-head:hover," +
        "body.saarthi-dark .saarthi-recents-head:hover{color:#d4d4d8;}" +
        "body.saarthi-dark .saarthi-pinned-head:hover " +
        ".saarthi-section-chevron,body.saarthi-dark " +
        ".saarthi-recents-head:hover .saarthi-section-chevron{" +
        "color:#a1a1aa;}" +
        ".saarthi-no-projects{color:#64748b;font-size:14px;" +
        "margin:2px 8px 6px;}";
    document.head.appendChild(style);

    function loadJson(key) {
        try {
            return JSON.parse(localStorage.getItem(key)) || [];
        } catch (error) {
            return [];
        }
    }

    function closeMenus() {
        document.querySelectorAll(".saarthi-chat-menu")
            .forEach(function (menu) { menu.remove(); });
    }
    document.addEventListener("click", closeMenus);

    function makeSectionHead(className, label, open) {
        const head = document.createElement("div");
        head.className = className + (open ? " saarthi-open" : "");
        head.setAttribute("role", "button");
        head.setAttribute("aria-expanded", open ? "true" : "false");
        const text = document.createElement("span");
        text.textContent = label;
        const chevron = document.createElement("span");
        chevron.className = "saarthi-section-chevron";
        chevron.setAttribute("aria-hidden", "true");
        chevron.innerHTML =
            '<svg width="14" height="14" viewBox="0 0 24 24" ' +
            'fill="none" stroke="currentColor" stroke-width="2.4" ' +
            'stroke-linecap="round" stroke-linejoin="round">' +
            '<path d="m6 9 6 6 6-6"/></svg>';
        head.appendChild(text);
        head.appendChild(chevron);
        return head;
    }

    function setSectionOpen(head, open) {
        head.classList.toggle("saarthi-open", open);
        head.setAttribute("aria-expanded", open ? "true" : "false");
    }

    function decorate() {
        const list = document.getElementById("history-list");
        if (!list) return;
        const history = saarthiSortHistory(
            loadJson("saarthi_ai_history")
        );
        const pins = loadJson("saarthi_pinned_chats");
        const items = Array.from(
            list.querySelectorAll(".history-item")
        );

        items.forEach(function (item, index) {
            const entry = history[index];
            if (item.dataset.cleanDone) return;
            if (!entry) {
                item.dataset.cleanDone = "yes";
                item.dataset.pinned = "no";
                return;
            }
            item.dataset.cleanDone = "yes";
            item.dataset.chatId = String(entry.id);
            item.dataset.updatedAt =
                String(saarthiChatUpdatedAt(entry));
            item.dataset.pinned =
                pins.includes(String(entry.id)) ? "yes" : "no";

            const title = document.createElement("span");
            title.className = "saarthi-chat-title";
            title.textContent = entry.title;
            item.innerHTML = "";
            item.appendChild(title);

            const menuBtn = document.createElement("button");
            menuBtn.type = "button";
            menuBtn.className = "saarthi-menu-btn";
            menuBtn.textContent = "⋯";
            menuBtn.addEventListener("click", function (event) {
                event.stopPropagation();
                const already = item.querySelector(
                    ".saarthi-chat-menu"
                );
                closeMenus();
                if (already) return;

                const menu = document.createElement("div");
                menu.className = "saarthi-chat-menu";
                const isPinned =
                    pins.includes(String(entry.id));

                const pinItem = document.createElement("button");
                pinItem.type = "button";
                pinItem.textContent =
                    isPinned ? "📌 Unpin chat" : "📌 Pin chat";
                pinItem.addEventListener("click", function (e) {
                    e.stopPropagation();
                    let current = loadJson("saarthi_pinned_chats");
                    const id = String(entry.id);
                    current = current.includes(id)
                        ? current.filter(function (x) {
                            return x !== id;
                        })
                        : [id].concat(current);
                    localStorage.setItem(
                        "saarthi_pinned_chats",
                        JSON.stringify(current)
                    );
                    location.reload();
                });

                const renameItem = document.createElement("button");
                renameItem.type = "button";
                renameItem.textContent = "✏️ Rename";
                renameItem.addEventListener("click", function (e) {
                    e.stopPropagation();
                    const newTitle = prompt(
                        "New chat name:", entry.title
                    );
                    if (!newTitle || !newTitle.trim()) return;
                    const all = loadJson("saarthi_ai_history");
                    const target = all.find(function (x) {
                        return String(x.id) === String(entry.id);
                    });
                    if (target) {
                        target.title = newTitle.trim();
                        localStorage.setItem(
                            "saarthi_ai_history",
                            JSON.stringify(all)
                        );
                        location.reload();
                    }
                });

                menu.appendChild(pinItem);
                menu.appendChild(renameItem);
                item.appendChild(menu);
            });
            item.appendChild(menuBtn);
        });

        // Build Pinned and Recents sections whenever the headings
        // are missing (history re-render wipes them). Both headings
        // always show, even with no pinned chats.
        if (!list.querySelector(".saarthi-pinned-head") &&
            items.every(function (item) {
                return item.dataset.cleanDone;
            })) {
            const pinned = items.filter(function (item) {
                return item.dataset.pinned === "yes";
            }).sort(function (a, b) {
                return pins.indexOf(a.dataset.chatId) -
                    pins.indexOf(b.dataset.chatId);
            });
            const recents = items.filter(function (item) {
                return item.dataset.pinned !== "yes";
            }).sort(function (a, b) {
                return Number(b.dataset.updatedAt || 0) -
                    Number(a.dataset.updatedAt || 0);
            });

            list.innerHTML = "";
            const head = makeSectionHead(
                "saarthi-section-title saarthi-pinned-head",
                "Pinned", false);
            list.appendChild(head);
            const pinnedBox = document.createElement("div");
            pinnedBox.className = "saarthi-pinned-box";
            pinnedBox.style.display = "none";
            pinned.forEach(function (item) {
                pinnedBox.appendChild(item);
            });
            list.appendChild(pinnedBox);
            head.addEventListener("click", function () {
                const hidden = pinnedBox.style.display === "none";
                pinnedBox.style.display = hidden ? "" : "none";
                setSectionOpen(head, hidden);
            });
            const recentHead = makeSectionHead(
                "saarthi-section-title saarthi-recents-head",
                "Recents", true);
            list.appendChild(recentHead);
            const recentsBox = document.createElement("div");
            recentsBox.className = "saarthi-recents-box";
            recents.forEach(function (item) {
                recentsBox.appendChild(item);
            });
            list.appendChild(recentsBox);
            recentHead.addEventListener("click", function () {
                const hidden = recentsBox.style.display === "none";
                recentsBox.style.display = hidden ? "" : "none";
                setSectionOpen(recentHead, hidden);
            });
        }

        const pinnedBox = list.querySelector(".saarthi-pinned-box");
        const recentsBox = list.querySelector(".saarthi-recents-box");
        // Settled sidebar: skip the per-second re-sort work.
        const sig = items.length + "|" +
            items.map(function (i) {
                return i.dataset.chatId || "";
            }).join(",") + "|" + pins.join(",");
        if (pinnedBox && recentsBox &&
                list.dataset.decorateSig === sig &&
                items.every(function (i) {
                    return i.parentElement !== list;
                })) {
            return;
        }
        list.dataset.decorateSig = sig;
        if (pinnedBox && recentsBox) {
            items.forEach(function (item) {
                if (item.parentElement === list) {
                    (item.dataset.pinned === "yes"
                        ? pinnedBox : recentsBox).appendChild(item);
                }
            });
            // Keep both boxes sorted even if an item was
            // appended at the end above.
            [[pinnedBox, function (a, b) {
                return pins.indexOf(a.dataset.chatId) -
                    pins.indexOf(b.dataset.chatId);
            }], [recentsBox, function (a, b) {
                return Number(b.dataset.updatedAt || 0) -
                    Number(a.dataset.updatedAt || 0);
            }]].forEach(function (pair) {
                const box = pair[0];
                const current = Array.from(box.children)
                    .filter(function (el) {
                        return el.classList &&
                            el.classList.contains("history-item");
                    });
                const desired = current.slice().sort(pair[1]);
                const alreadySorted = desired.every(
                    function (el, index) {
                        return el === current[index];
                    }
                );
                if (!alreadySorted) {
                    desired.forEach(function (el) {
                        box.appendChild(el);
                    });
                }
            });
        }
    }

    decorate();
    setInterval(decorate, 4000);
})();

// =====================================================
// PROFILE MENU (BOTTOM OF SIDEBAR)
// =====================================================

(function () {
    const sidebar = document.querySelector(".sidebar");
    if (!sidebar || document.getElementById("saarthi-profile")) return;

    const style = document.createElement("style");
    style.textContent =
        "#saarthi-profile{position:relative;margin-top:auto;" +
        "padding:12px;border-top:1px solid #1e293b;}" +
        "#saarthi-profile-btn{display:flex;align-items:center;gap:10px;" +
        "width:100%;background:transparent;border:none;cursor:pointer;" +
        "color:#f1f5f9;text-align:left;padding:6px;border-radius:10px;}" +
        "#saarthi-profile-btn:hover{background:#1e293b;}" +
        ".saarthi-avatar{width:36px;height:36px;border-radius:50%;" +
        "background:#0f766e;color:white;display:flex;align-items:center;" +
        "justify-content:center;font-weight:700;font-size:14px;flex:none;}" +
        ".saarthi-profile-name{font-size:15px;font-weight:600;}" +
        ".saarthi-profile-plan{font-size:12px;color:#94a3b8;}" +
        "#saarthi-profile-menu{position:absolute;left:12px;right:12px;" +
        "bottom:78px;background:#1f2937;border:1px solid #374151;" +
        "border-radius:14px;padding:8px;display:none;z-index:9999;" +
        "box-shadow:0 16px 40px rgba(0,0,0,.5);}" +
        "#saarthi-profile-menu.open{display:block;}" +
        "#saarthi-profile-menu button{display:block;width:100%;" +
        "text-align:left;background:transparent;border:none;color:#f9fafb;" +
        "padding:11px 12px;border-radius:9px;cursor:pointer;font-size:15px;}" +
        "#saarthi-profile-menu button:hover{background:#374151;}" +
        ".saarthi-menu-head{padding:10px 12px;border-bottom:1px solid #374151;" +
        "margin-bottom:6px;display:flex;gap:10px;align-items:center;}" +
        ".saarthi-avatar img{width:100%;height:100%;object-fit:cover;" +
        "border-radius:50%;display:block;}";
    document.head.appendChild(style);

    const wrap = document.createElement("div");
    wrap.id = "saarthi-profile";
    wrap.innerHTML =
        '<div id="saarthi-profile-menu">' +
        '<div class="saarthi-menu-head">' +
        '<span class="saarthi-avatar" id="saarthi-menu-avatar">U</span>' +
        '<div><div class="saarthi-profile-name" id="saarthi-menu-name">User</div>' +
        '<div class="saarthi-profile-plan" id="saarthi-menu-email"></div>' +
        '<div class="saarthi-profile-plan">Free plan</div></div></div>' +
        '<button type="button" id="saarthi-menu-profile">👤 Profile</button>' +
        '<button type="button" id="saarthi-menu-settings">⚙️ Settings</button>' +
        '<button type="button" id="saarthi-menu-help">❓ Help</button>' +
        '<button type="button" id="saarthi-menu-logout">↪ Log out</button>' +
        "</div>" +
        '<button type="button" id="saarthi-profile-btn">' +
        '<span class="saarthi-avatar" id="saarthi-avatar">U</span>' +
        "<span>" +
        '<div class="saarthi-profile-name" id="saarthi-profile-name">User</div>' +
        '<div class="saarthi-profile-plan">Free</div>' +
        "</span></button>";
    sidebar.appendChild(wrap);

    const menu = document.getElementById("saarthi-profile-menu");
    document.getElementById("saarthi-profile-btn")
        .addEventListener("click", function (event) {
            event.stopPropagation();
            menu.classList.toggle("open");
        });
    document.addEventListener("click", function () {
        menu.classList.remove("open");
    });

    let myName = "";
    let myEmail = "";
    fetch("/me")
        .then(function (res) { return res.json(); })
        .then(function (data) {
            myName = data.name || "User";
            myEmail = data.email || "";
            document.getElementById("saarthi-profile-name")
                .textContent = myName;
            document.getElementById("saarthi-menu-name")
                .textContent = myName;
            document.getElementById("saarthi-menu-email")
                .textContent = myEmail;
            window.__saarthiMe = { name: myName, email: myEmail };
            if (window.applySaarthiProfile) window.applySaarthiProfile();
            const parts = myName.trim().split(/\s+/);
            document.getElementById("saarthi-avatar").textContent =
                (parts[0][0] || "U") +
                (parts[1] ? parts[1][0] : "");
        })
        .catch(function () {});

    document.getElementById("saarthi-menu-profile")
        .addEventListener("click", function () {
            menu.classList.remove("open");
            if (window.openSaarthiSettings) {
                window.openSaarthiSettings();
            }
        });
    document.getElementById("saarthi-menu-settings")
        .addEventListener("click", function () {
            menu.classList.remove("open");
            if (window.openSaarthiSettings) {
                window.openSaarthiSettings();
            }
        });
    document.getElementById("saarthi-menu-help")
        .addEventListener("click", function () {
            menu.classList.remove("open");
            if (window.openSaarthiHelp) window.openSaarthiHelp();
        });
    document.getElementById("saarthi-menu-logout")
        .addEventListener("click", function () {
            menu.classList.remove("open");
            if (window.openSaarthiAccount) {
                window.openSaarthiAccount();
            }
        });
})();

// =====================================================
// CHAT SEARCH + DELETE
// =====================================================

(function () {
    function loadJson(key) {
        try {
            return JSON.parse(localStorage.getItem(key)) || [];
        } catch (error) {
            return [];
        }
    }

    function addSearchBox() {
        const list = document.getElementById("history-list");
        if (!list || document.getElementById("saarthiChatSearch")) return;

        const box = document.createElement("input");
        box.id = "saarthiChatSearch";
        box.type = "text";
        box.placeholder = "Search chats...";
        box.style.cssText =
            "width:calc(100% - 16px);margin:8px;padding:9px 11px;" +
            "border:1px solid #334155;border-radius:9px;" +
            "background:#0f172a;color:#f8fafc;outline:none;" +
            "box-sizing:border-box;font-size:14px;";

        box.addEventListener("input", function () {
            const query = box.value.trim().toLowerCase();
            document
                .querySelectorAll("#history-list .history-item")
                .forEach(function (item) {
                    const title = item.textContent.toLowerCase();
                    item.style.display =
                        !query || title.includes(query) ? "" : "none";
                });
            document
                .querySelectorAll("#history-list .saarthi-section-title")
                .forEach(function (head) {
                    head.style.display = query ? "none" : "";
                });
        });

        list.parentNode.insertBefore(box, list);
    }

    function addDeleteButtons() {
        document
            .querySelectorAll(".saarthi-chat-menu")
            .forEach(function (menu) {
                if (menu.dataset.deleteDone) return;
                menu.dataset.deleteDone = "yes";

                const item = menu.closest(".history-item");
                if (!item) return;
                const chatId = item.dataset.chatId || "";

                const deleteItem = document.createElement("button");
                deleteItem.type = "button";
                deleteItem.textContent = "Delete chat";
                deleteItem.style.color = "#f87171";
                deleteItem.addEventListener("click", function (event) {
                    event.stopPropagation();
                    if (!confirm("Delete this chat?")) return;

                    const history = loadJson("saarthi_ai_history")
                        .filter(function (entry) {
                            return String(entry.id) !== String(chatId);
                        });
                    localStorage.setItem(
                        "saarthi_ai_history",
                        JSON.stringify(history)
                    );

                    const pins = loadJson("saarthi_pinned_chats")
                        .filter(function (id) {
                            return String(id) !== String(chatId);
                        });
                    localStorage.setItem(
                        "saarthi_pinned_chats",
                        JSON.stringify(pins)
                    );

                    fetch("/history/" + encodeURIComponent(chatId), {
                        method: "DELETE"
                    }).catch(function () {});

                    location.reload();
                });

                menu.appendChild(deleteItem);
            });
    }

    addSearchBox();
    setInterval(function () {
        addSearchBox();
        addDeleteButtons();
    }, 4000);
})();

// =====================================================
// VOICE CHAT - LISTEN, SPEAK REPLY, LISTEN AGAIN
// Recognition always uses en-IN so Hindi/Hinglish speech
// is written in Roman script, never Devanagari. The reply
// is spoken aloud in the language the user spoke, then
// listening starts again until Voice Chat is turned off.
// =====================================================

(function () {
    const Recognition =
        window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) return;

    let voiceMode = false;
    let recognition = null;
    let listening = false;
    let waitingForReply = false;
    let spokenForTurn = false;
    let spokenLanguage = "en";
    let replyWatcher = null;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "Voice Chat";
    btn.style.cssText =
        "position:fixed;right:18px;bottom:96px;z-index:9999;" +
        "border:none;border-radius:999px;padding:11px 16px;" +
        "background:#2563eb;color:#ffffff;font-weight:700;" +
        "cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,.35);";
    document.body.appendChild(btn);

    function setButton(text, color) {
        btn.textContent = text;
        btn.style.background = color;
    }

    // Hindi/Hinglish words spoken in Roman script.
    const HINGLISH_WORDS =
        /\b(kya|kaise|kaisa|kaisi|hai|hain|ho|hu|hun|mera|meri|mere|mujhe|tum|aap|karo|kar|batao|bata|chahiye|nahi|kyo|kyon|kab|kahan|kaun|kitna|kitni|aaj|kal|abhi|bhi|aur|lekin|matlab|samjhao|samjha|likho|banao|bana|de|do|dijiye|please|namaste|hello saarthi|shukriya|dhanyavaad|padhai|padhna|seekhna|jana|aana|khana|paani|ghar|school|college|dost|bhai|theek|thik|achha|accha|bahut|sab|ye|yeh|wo|woh|mein|par|se|ko|ka|ki|ke|wala|wali|raha|rahi|gaya|gayi|hoga|hogi|sakta|sakti|bol|bolo|suno|sunao)\b/i;

    function detectSpokenLanguage(text) {
        if (/[\u0900-\u097F]/.test(text)) return "hi";
        return HINGLISH_WORDS.test(text) ? "hi" : "en";
    }

    // Ask the server to answer in the spoken language, in
    // Roman script, short enough to speak aloud. Also read
    // the reply straight from the /chat response so speaking
    // never depends on watching the chat DOM.
    const originalFetch = window.fetch;
    window.fetch = function (url, options) {
        const isChat = voiceMode && String(url).includes("/chat") &&
            options && options.body instanceof FormData;
        if (isChat) {
            const message = options.body.get("message") || "";
            const languageRule = spokenLanguage === "hi"
                ? "Reply in Hinglish (Roman Hindi mixed with English), " +
                  "the same language I spoke. Never use Devanagari script."
                : "Reply in English, the same language I spoke.";
            options.body.set("voice", "1");
            options.body.set(
                "message",
                message +
                "\n\nVoice conversation mode: " + languageRule +
                " Reply in 1-2 short spoken sentences only."
            );
        }
        const result = originalFetch.apply(this, arguments);
        if (isChat) {
            result.then(function (response) {
                return response.clone().json();
            }).then(function (data) {
                if (data && data.reply) speakOnce(data.reply);
            }).catch(function () {});
        }
        return result;
    };

    function cleanSpokenText(text) {
        return extractSaarthiImageMarkers(String(text || "")).text
            .replace(/Saarthi AI/g, " ")
            .replace(/\b(Copy|Listen|Download|Show Answer|Hide Answer)\b/g, " ")
            .replace(/\d{1,2} [A-Z][a-z]{2} \d{4}, \d{1,2}:\d{2} [ap]m/g, " ")
            .replace(/[*#`_>~|]/g, " ")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 500);
    }

    function speakOnce(text) {
        if (!voiceMode || spokenForTurn) return;
        spokenForTurn = true;
        waitingForReply = false;
        if (replyWatcher) {
            clearInterval(replyWatcher);
            replyWatcher = null;
        }
        speak(text);
    }

    function speak(text) {
        const clean = cleanSpokenText(text);
        if (!clean || !window.speechSynthesis) {
            startListening();
            return;
        }
        speechSynthesis.cancel();
        setButton("Saarthi is speaking... tap to stop", "#059669");

        const lang = spokenLanguage === "hi" ? "hi-IN" : "en-IN";
        const femaleVoice = pickSaarthiFemaleVoice(lang);
        const sentences =
            clean.match(/[^.!?।]+[.!?।]?/g) || [clean];
        let finished = 0;

        function sentenceDone() {
            finished++;
            if (finished >= sentences.length && voiceMode) {
                setTimeout(startListening, 350);
            }
        }

        sentences.forEach(function (sentence) {
            const utterance =
                new SpeechSynthesisUtterance(sentence.trim());
            utterance.lang = lang;
            if (femaleVoice) utterance.voice = femaleVoice;
            utterance.rate = 0.95;
            utterance.pitch = 1.1;
            utterance.volume = 0.95;
            utterance.onend = sentenceDone;
            utterance.onerror = sentenceDone;
            speechSynthesis.speak(utterance);
        });
    }

    // Fallback for replies that never call /chat (reminder,
    // date/time, file makers): watch for a NEW bot message
    // that is not the typing indicator. Existing messages
    // are snapshotted before sending, so the typing bubble
    // can never hide the real reply.
    function watchReply(existingBots) {
        const chatBox = document.getElementById("chat-box");
        if (!chatBox) return;
        let stableText = "";
        let stableSince = 0;

        replyWatcher = setInterval(function () {
            if (!voiceMode || spokenForTurn) {
                clearInterval(replyWatcher);
                replyWatcher = null;
                return;
            }
            const bots = chatBox.querySelectorAll(
                ".message.bot:not(.typing)"
            );
            for (let i = bots.length - 1; i >= 0; i--) {
                if (existingBots.has(bots[i])) continue;
                const text = cleanSpokenText(bots[i].innerText || "");
                if (text.length < 3) break;
                // Wait until the streaming typing effect settles.
                if (text !== stableText) {
                    stableText = text;
                    stableSince = Date.now();
                } else if (Date.now() - stableSince > 900) {
                    speakOnce(text);
                }
                break;
            }
        }, 400);

        setTimeout(function () {
            if (replyWatcher) {
                clearInterval(replyWatcher);
                replyWatcher = null;
            }
            if (voiceMode && waitingForReply && !spokenForTurn) {
                // No reply in 15 seconds: speak a short fallback
                // and listen again instead of staying silent.
                speakOnce(spokenLanguage === "hi"
                    ? "Sorry, abhi jawab nahi mil raha. Ek baar phir bolo."
                    : "Sorry, I could not get a reply. Please say it once more.");
            }
        }, 15000);
    }

    function sendText(text) {
        const input = document.getElementById("message");
        if (!input) return;
        spokenLanguage = detectSpokenLanguage(text);
        spokenForTurn = false;
        waitingForReply = true;

        const chatBox = document.getElementById("chat-box");
        const existingBots = new Set(
            chatBox
                ? chatBox.querySelectorAll(".message.bot")
                : []
        );

        input.focus();
        input.value = text;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        watchReply(existingBots);
        if (typeof window.sendMessage === "function") {
            window.sendMessage();
        }
    }

    function startListening() {
        if (!voiceMode || waitingForReply || listening) return;
        if (window.speechSynthesis && speechSynthesis.speaking) return;
        try {
            recognition = new Recognition();
            // en-IN writes Hindi/Hinglish speech in Roman
            // script. hi-IN would write Devanagari.
            recognition.lang = "en-IN";
            recognition.interimResults = false;
            recognition.maxAlternatives = 1;
            recognition.continuous = false;
            listening = true;
            setButton("Listening... tap to stop", "#dc2626");

            recognition.onresult = function (event) {
                listening = false;
                const text =
                    event.results[0][0].transcript.trim();
                setButton("Voice Chat", "#2563eb");
                if (text) sendText(text);
                else if (voiceMode) setTimeout(startListening, 500);
            };
            recognition.onerror = function (event) {
                listening = false;
                setButton("Voice Chat", "#2563eb");
                if (voiceMode &&
                        event.error !== "not-allowed" &&
                        event.error !== "service-not-allowed") {
                    setTimeout(startListening, 1200);
                }
            };
            recognition.onend = function () {
                listening = false;
                if (voiceMode && !waitingForReply &&
                        !(window.speechSynthesis &&
                          speechSynthesis.speaking)) {
                    setTimeout(startListening, 600);
                }
            };
            recognition.start();
        } catch (error) {
            listening = false;
            setButton("Voice Chat", "#2563eb");
            if (voiceMode) setTimeout(startListening, 1200);
        }
    }

    btn.addEventListener("click", function () {
        voiceMode = !voiceMode;
        if (voiceMode) {
            // Voice Chat on means spoken replies are wanted,
            // even if the Settings voice switch was off.
            localStorage.setItem("saarthi_voice_enabled", "on");
            spokenForTurn = false;
            waitingForReply = false;
            startListening();
        } else {
            waitingForReply = false;
            listening = false;
            if (replyWatcher) {
                clearInterval(replyWatcher);
                replyWatcher = null;
            }
            if (window.speechSynthesis) speechSynthesis.cancel();
            if (recognition) {
                try { recognition.stop(); } catch (error) {}
            }
            setButton("Voice Chat", "#2563eb");
        }
    });
})();

// =====================================================
// STUDY PLANNER
// =====================================================

(function () {
    const KEY = "saarthi_study_planner";

    function loadTasks() {
        try {
            return JSON.parse(localStorage.getItem(KEY)) || [];
        } catch (error) {
            return [];
        }
    }

    function saveTasks(tasks) {
        localStorage.setItem(KEY, JSON.stringify(tasks));
    }

    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "Study Planner";
    btn.style.cssText =
        "position:fixed;right:18px;bottom:146px;z-index:9999;" +
        "border:none;border-radius:999px;padding:11px 16px;" +
        "background:#7c3aed;color:#ffffff;font-weight:700;" +
        "cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,.35);";
    document.body.appendChild(btn);

    const panel = document.createElement("div");
    panel.style.cssText =
        "display:none;position:fixed;right:18px;bottom:196px;" +
        "z-index:10000;width:330px;max-width:calc(100vw - 36px);" +
        "max-height:70vh;overflow:auto;background:#111827;" +
        "color:#f8fafc;border:1px solid #374151;border-radius:16px;" +
        "padding:16px;box-shadow:0 18px 45px rgba(0,0,0,.5);" +
        "font-family:Arial,sans-serif;";
    panel.innerHTML =
        "<h3 style='margin:0 0 12px;'>Study Planner</h3>" +
        "<input id='plannerSubject' placeholder='Subject, example: Maths' " +
        "style='width:100%;box-sizing:border-box;margin-bottom:8px;" +
        "padding:10px;border-radius:9px;border:1px solid #374151;" +
        "background:#0f172a;color:#fff;'>" +
        "<input id='plannerTopic' placeholder='Topic, example: Integration' " +
        "style='width:100%;box-sizing:border-box;margin-bottom:8px;" +
        "padding:10px;border-radius:9px;border:1px solid #374151;" +
        "background:#0f172a;color:#fff;'>" +
        "<input id='plannerDate' type='date' " +
        "style='width:100%;box-sizing:border-box;margin-bottom:10px;" +
        "padding:10px;border-radius:9px;border:1px solid #374151;" +
        "background:#0f172a;color:#fff;'>" +
        "<button id='plannerAdd' type='button' " +
        "style='width:100%;padding:11px;border:none;border-radius:9px;" +
        "background:#2563eb;color:#fff;font-weight:700;cursor:pointer;'>" +
        "Add Task</button>" +
        "<div id='plannerList' style='margin-top:14px;'></div>";
    document.body.appendChild(panel);

    function render() {
        const list = panel.querySelector("#plannerList");
        const tasks = loadTasks().sort(function (a, b) {
            return String(a.date).localeCompare(String(b.date));
        });
        list.innerHTML = "";

        if (!tasks.length) {
            list.innerHTML =
                "<p style='color:#94a3b8;'>No study tasks yet.</p>";
            return;
        }

        tasks.forEach(function (task) {
            const row = document.createElement("div");
            row.style.cssText =
                "display:flex;gap:9px;align-items:flex-start;" +
                "padding:10px;border:1px solid #374151;" +
                "border-radius:10px;margin-bottom:8px;";

            const check = document.createElement("input");
            check.type = "checkbox";
            check.checked = !!task.done;
            check.addEventListener("change", function () {
                const all = loadTasks();
                const target = all.find(function (x) {
                    return x.id === task.id;
                });
                if (target) target.done = check.checked;
                saveTasks(all);
                render();
            });

            const text = document.createElement("div");
            text.style.flex = "1";
            text.innerHTML =
                "<b></b><br><span></span><br>" +
                "<small style='color:#94a3b8;'></small>";
            text.querySelector("b").textContent = task.subject;
            text.querySelector("span").textContent = task.topic;
            text.querySelector("small").textContent = task.date;
            if (task.done) {
                text.style.opacity = "0.55";
                text.style.textDecoration = "line-through";
            }

            const remove = document.createElement("button");
            remove.type = "button";
            remove.textContent = "Delete";
            remove.style.cssText =
                "border:none;background:transparent;color:#f87171;" +
                "cursor:pointer;font-weight:700;";
            remove.addEventListener("click", function () {
                saveTasks(loadTasks().filter(function (x) {
                    return x.id !== task.id;
                }));
                render();
            });

            row.appendChild(check);
            row.appendChild(text);
            row.appendChild(remove);
            list.appendChild(row);
        });
    }

    btn.addEventListener("click", function () {
        panel.style.display =
            panel.style.display === "none" ? "block" : "none";
        render();
    });

    panel.querySelector("#plannerAdd")
        .addEventListener("click", function () {
            const subject =
                panel.querySelector("#plannerSubject").value.trim();
            const topic =
                panel.querySelector("#plannerTopic").value.trim();
            const date =
                panel.querySelector("#plannerDate").value;
            if (!subject || !topic || !date) {
                alert("Please fill subject, topic and date.");
                return;
            }
            const tasks = loadTasks();
            tasks.push({
                id: Date.now(),
                subject: subject,
                topic: topic,
                date: date,
                done: false
            });
            saveTasks(tasks);
            panel.querySelector("#plannerTopic").value = "";
            render();
        });

    render();
})();

// =====================================================
// NOTES SAVER
// =====================================================

(function () {
    const KEY = "saarthi_saved_notes";

    function loadNotes() {
        try {
            return JSON.parse(localStorage.getItem(KEY)) || [];
        } catch (error) {
            return [];
        }
    }

    function saveNotes(notes) {
        localStorage.setItem(KEY, JSON.stringify(notes));
    }

    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "My Notes";
    btn.style.cssText =
        "position:fixed;right:18px;bottom:196px;z-index:9999;" +
        "border:none;border-radius:999px;padding:11px 16px;" +
        "background:#059669;color:#ffffff;font-weight:700;" +
        "cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,.35);";
    document.body.appendChild(btn);

    const panel = document.createElement("div");
    panel.style.cssText =
        "display:none;position:fixed;right:18px;bottom:246px;" +
        "z-index:10000;width:350px;max-width:calc(100vw - 36px);" +
        "max-height:72vh;overflow:auto;background:#111827;" +
        "color:#f8fafc;border:1px solid #374151;border-radius:16px;" +
        "padding:16px;box-shadow:0 18px 45px rgba(0,0,0,.5);" +
        "font-family:Arial,sans-serif;";
    panel.innerHTML =
        "<h3 style='margin:0 0 12px;'>My Notes</h3>" +
        "<input id='noteTitle' placeholder='Note title' " +
        "style='width:100%;box-sizing:border-box;margin-bottom:8px;" +
        "padding:10px;border-radius:9px;border:1px solid #374151;" +
        "background:#0f172a;color:#fff;'>" +
        "<textarea id='noteBody' rows='5' " +
        "placeholder='Write or paste your note here...' " +
        "style='width:100%;box-sizing:border-box;margin-bottom:10px;" +
        "padding:10px;border-radius:9px;border:1px solid #374151;" +
        "background:#0f172a;color:#fff;resize:vertical;'></textarea>" +
        "<button id='noteSave' type='button' " +
        "style='width:100%;padding:11px;border:none;border-radius:9px;" +
        "background:#059669;color:#fff;font-weight:700;cursor:pointer;'>" +
        "Save Note</button>" +
        "<div id='notesList' style='margin-top:14px;'></div>";
    document.body.appendChild(panel);

    function downloadNote(note) {
        const blob = new Blob(
            [note.title + "\n\n" + note.body],
            { type: "text/plain" }
        );
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download =
            note.title.replace(/[^\w\- ]/g, "").trim() + ".txt";
        link.click();
        URL.revokeObjectURL(link.href);
    }

    function render() {
        const list = panel.querySelector("#notesList");
        const notes = loadNotes().slice().reverse();
        list.innerHTML = "";

        if (!notes.length) {
            list.innerHTML =
                "<p style='color:#94a3b8;'>No saved notes yet.</p>";
            return;
        }

        notes.forEach(function (note) {
            const card = document.createElement("div");
            card.style.cssText =
                "padding:11px;border:1px solid #374151;" +
                "border-radius:10px;margin-bottom:9px;";

            const title = document.createElement("b");
            title.textContent = note.title;

            const body = document.createElement("p");
            body.textContent = note.body;
            body.style.cssText =
                "white-space:pre-wrap;color:#cbd5e1;" +
                "margin:7px 0;font-size:14px;";

            const actions = document.createElement("div");
            actions.style.cssText =
                "display:flex;gap:12px;";

            const download = document.createElement("button");
            download.type = "button";
            download.textContent = "Download";
            download.style.cssText =
                "border:none;background:transparent;color:#60a5fa;" +
                "cursor:pointer;font-weight:700;padding:0;";
            download.addEventListener("click", function () {
                downloadNote(note);
            });

            const remove = document.createElement("button");
            remove.type = "button";
            remove.textContent = "Delete";
            remove.style.cssText =
                "border:none;background:transparent;color:#f87171;" +
                "cursor:pointer;font-weight:700;padding:0;";
            remove.addEventListener("click", function () {
                saveNotes(loadNotes().filter(function (x) {
                    return x.id !== note.id;
                }));
                render();
            });

            actions.appendChild(download);
            actions.appendChild(remove);
            card.appendChild(title);
            card.appendChild(body);
            card.appendChild(actions);
            list.appendChild(card);
        });
    }

    btn.addEventListener("click", function () {
        panel.style.display =
            panel.style.display === "none" ? "block" : "none";
        render();
    });

    panel.querySelector("#noteSave")
        .addEventListener("click", function () {
            const title =
                panel.querySelector("#noteTitle").value.trim();
            const body =
                panel.querySelector("#noteBody").value.trim();
            if (!title || !body) {
                alert("Please write note title and note text.");
                return;
            }
            const notes = loadNotes();
            notes.push({
                id: Date.now(),
                title: title,
                body: body
            });
            saveNotes(notes);
            panel.querySelector("#noteTitle").value = "";
            panel.querySelector("#noteBody").value = "";
            render();
        });

    render();
})();

// =====================================================
// GUEST LOGIN OPTION IN PROFILE MENU
// =====================================================

(function () {
    function addGuestLogin() {
        const menu = document.getElementById("saarthi-profile-menu");
        const logout = document.getElementById("saarthi-menu-logout");
        const nameBox = document.getElementById("saarthi-profile-name");
        if (!menu || !logout || !nameBox) return;
        if (document.getElementById("saarthi-menu-login")) return;
        if (nameBox.textContent.trim() !== "Guest") return;

        const login = document.createElement("button");
        login.type = "button";
        login.id = "saarthi-menu-login";
        login.textContent = "Login";
        login.style.cssText =
            "background:#2563eb !important;font-weight:700;" +
            "text-align:center !important;margin:4px 0;";
        login.addEventListener("click", function () {
            window.location.href = "/login";
        });

        const register = document.createElement("button");
        register.type = "button";
        register.id = "saarthi-menu-register";
        register.textContent = "Create account";
        register.style.cssText =
            "text-align:center !important;font-weight:600;";
        register.addEventListener("click", function () {
            window.location.href = "/register";
        });

        menu.insertBefore(login, logout);
        menu.insertBefore(register, logout);
    }

    addGuestLogin();
    setInterval(addGuestLogin, 5000);
})();

// =====================================================
// AUTO LANGUAGE - 35 LANGUAGES
// =====================================================

(function () {
    const LANGUAGES = [
        ["auto", "Auto Detect"],
        ["hi-IN", "Hindi"],
        ["bho-IN", "Bhojpuri"],
        ["mai-IN", "Maithili"],
        ["en-IN", "English"],
        ["bn-IN", "Bengali"],
        ["ta-IN", "Tamil"],
        ["te-IN", "Telugu"],
        ["mr-IN", "Marathi"],
        ["gu-IN", "Gujarati"],
        ["kn-IN", "Kannada"],
        ["ml-IN", "Malayalam"],
        ["pa-IN", "Punjabi"],
        ["ur-IN", "Urdu"],
        ["or-IN", "Odia"],
        ["as-IN", "Assamese"],
        ["ne-NP", "Nepali"],
        ["sa-IN", "Sanskrit"],
        ["kok-IN", "Konkani"],
        ["doi-IN", "Dogri"],
        ["ks-IN", "Kashmiri"],
        ["sd-IN", "Sindhi"],
        ["mni-IN", "Manipuri"],
        ["brx-IN", "Bodo"],
        ["sat-IN", "Santali"],
        ["si-LK", "Sinhala"],
        ["es-ES", "Spanish"],
        ["fr-FR", "French"],
        ["de-DE", "German"],
        ["it-IT", "Italian"],
        ["pt-BR", "Portuguese"],
        ["ru-RU", "Russian"],
        ["ja-JP", "Japanese"],
        ["ko-KR", "Korean"],
        ["zh-CN", "Chinese"],
        ["ar-SA", "Arabic"]
    ];

    const LANGUAGE_NAMES = {};
    LANGUAGES.forEach(function (item) {
        LANGUAGE_NAMES[item[0]] = item[1];
    });

    // Language is chosen in Settings only. This select stays
    // hidden in the DOM because Settings clones its options
    // and the language logic reads the saved value.
    const select = document.createElement("select");
    select.id = "saarthiVoiceLanguage";
    select.title = "Language";
    select.setAttribute("aria-hidden", "true");
    select.tabIndex = -1;
    select.style.cssText = "display:none !important;";

    LANGUAGES.forEach(function (item) {
        const option = document.createElement("option");
        option.value = item[0];
        option.textContent = item[1];
        select.appendChild(option);
    });

    select.value =
        localStorage.getItem("saarthi_voice_language") || "auto";
    if (!LANGUAGE_NAMES[select.value]) select.value = "auto";

    select.addEventListener("change", function () {
        localStorage.setItem("saarthi_voice_language", select.value);
    });
    document.body.appendChild(select);

    function detectLanguage(text) {
        const value = String(text || "");
        const lower = " " + value.toLowerCase() + " ";

        // Other scripts keep their own language.
        if (/[\u0980-\u09FF]/.test(value)) return "Bengali";
        if (/[\u0B80-\u0BFF]/.test(value)) return "Tamil";
        if (/[\u0C00-\u0C7F]/.test(value)) return "Telugu";
        if (/[\u0A80-\u0AFF]/.test(value)) return "Gujarati";
        if (/[\u0C80-\u0CFF]/.test(value)) return "Kannada";
        if (/[\u0D00-\u0D7F]/.test(value)) return "Malayalam";
        if (/[\u0A00-\u0A7F]/.test(value)) return "Punjabi";
        if (/[\u0B00-\u0B7F]/.test(value)) return "Odia";
        if (/[\u0D80-\u0DFF]/.test(value)) return "Sinhala";
        if (/[\u0600-\u06FF]/.test(value)) return "Urdu or Arabic";
        if (/[\u0400-\u04FF]/.test(value)) return "Russian";
        if (/[\u3040-\u30FF]/.test(value)) return "Japanese";
        if (/[\uAC00-\uD7AF]/.test(value)) return "Korean";
        if (/[\u4E00-\u9FFF]/.test(value)) return "Chinese";
        if (/\b(hola|gracias|buenos dias|por favor)\b/.test(lower)) return "Spanish";
        if (/\b(bonjour|merci|pourquoi)\b/.test(lower)) return "French";
        if (/\b(hallo|danke|warum|ich)\b/.test(lower)) return "German";
        if (/\b(ciao|grazie|come stai)\b/.test(lower)) return "Italian";
        if (/\b(obrigado|bom dia)\b/.test(lower)) return "Portuguese";

        // English, Roman Hinglish, Bhojpuri and Devanagari
        // are decided by the message itself, exactly.
        return detectSaarthiMessageLanguage(value).label;
    }

    // No fetch wrapper here: the earlier wrapper already
    // adds the language rule from the user's own message.
    // A second wrapper here used to override it with the
    // saved Settings language, so replies came back in
    // the wrong language.
})();

// =====================================================
// CHAT SHARE
// =====================================================

(function () {
    function getChatText() {
        const chatBox = document.getElementById("chat-box");
        if (!chatBox) return "";

        const lines = [];
        chatBox.querySelectorAll(".message").forEach(function (msg) {
            const clone = msg.cloneNode(true);
            clone.querySelectorAll("button").forEach(function (b) {
                b.remove();
            });
            if (msg.classList.contains("typing")) return;
            const text = (clone.innerText || "").trim();
            if (!text) return;
            const who = msg.classList.contains("user") ? "You" : "Saarthi AI";
            lines.push(who + ": " + text);
        });
        return lines.join("\n\n");
    }

    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "Share Chat"; btn.style.display = "none";
    btn.style.cssText =
        "display:none !important;position:fixed;right:18px;bottom:296px;z-index:9999;" +
        "border:none;border-radius:999px;padding:11px 16px;" +
        "background:#7c3aed;color:#ffffff;font-weight:700;" +
        "cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,.35);";
    document.body.appendChild(btn);

    const panel = document.createElement("div");
    panel.style.cssText =
        "display:none;position:fixed;right:18px;bottom:346px;" +
        "z-index:10000;width:260px;background:#111827;color:#f8fafc;" +
        "border:1px solid #374151;border-radius:16px;padding:14px;" +
        "box-shadow:0 18px 45px rgba(0,0,0,.5);font-family:Arial,sans-serif;";
    panel.innerHTML =
        "<h3 style='margin:0 0 10px;'>Share Chat</h3>" +
        "<button id='shareCopy' type='button' style='width:100%;padding:10px;margin-bottom:8px;border:none;border-radius:9px;background:#2563eb;color:#fff;font-weight:700;cursor:pointer;'>Copy Chat Text</button>" +
        "<button id='shareWhatsApp' type='button' style='width:100%;padding:10px;margin-bottom:8px;border:none;border-radius:9px;background:#16a34a;color:#fff;font-weight:700;cursor:pointer;'>Share on WhatsApp</button>" +
        "<button id='shareDownload' type='button' style='width:100%;padding:10px;border:none;border-radius:9px;background:#374151;color:#fff;font-weight:700;cursor:pointer;'>Download Chat (.txt)</button>";
    document.body.appendChild(panel);

    btn.addEventListener("click", function () {
        panel.style.display =
            panel.style.display === "none" ? "block" : "none";
    });

    panel.querySelector("#shareCopy").addEventListener("click", function () {
        const text = getChatText();
        if (!text) {
            alert("No chat to share yet.");
            return;
        }
        navigator.clipboard.writeText(text).then(function () {
            alert("Chat copied. Paste it anywhere to share.");
        });
    });

    panel.querySelector("#shareWhatsApp").addEventListener("click", function () {
        const text = getChatText();
        if (!text) {
            alert("No chat to share yet.");
            return;
        }
        window.open(
            "https://wa.me/?text=" + encodeURIComponent(text.slice(0, 3000)),
            "_blank"
        );
    });

    panel.querySelector("#shareDownload").addEventListener("click", function () {
        const text = getChatText();
        if (!text) {
            alert("No chat to share yet.");
            return;
        }
        const blob = new Blob([text], { type: "text/plain" });
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = "saarthi-chat.txt";
        link.click();
        URL.revokeObjectURL(link.href);
    });
})();

// =====================================================
// TOOLS IN SIDEBAR
// =====================================================

(function () {
    function moveTools() {
        const sidebar = document.querySelector(".sidebar");
        if (!sidebar) return;

        let box = document.getElementById("saarthi-tools-box");
        if (!box) {
            box = document.createElement("div");
            box.id = "saarthi-tools-box";
            box.style.cssText =
                "margin:18px 12px 12px;padding-top:14px;" +
                "border-top:1px solid #1e293b;";
            box.innerHTML =
                "<div style='color:#94a3b8;font-size:13px;" +
                "font-weight:700;letter-spacing:.08em;" +
                "margin:0 4px 10px;'>TOOLS</div>";
        }

        const historyList = document.getElementById("history-list");
        if (historyList && box.nextElementSibling !== historyList) {
            historyList.insertAdjacentElement("beforebegin", box);
        }

        const names = ["Study Planner", "My Notes"];

        names.forEach(function (name) {
            document.querySelectorAll("button").forEach(function (btn) {
                if (btn.textContent.trim() === name &&
                    btn.parentElement !== box) {
                    btn.style.display = "";
                    btn.style.position = "static";
                    btn.style.width = "100%";
                    btn.style.margin = "0 0 8px";
                    btn.style.textAlign = "left";
                    btn.style.borderRadius = "10px";
                    box.appendChild(btn);
                }
            });
        });

        // Language lives in Settings, not in TOOLS. Keep the
        // hidden select out of the sidebar so it never shows
        // here; Settings still clones its options.
        const language = document.getElementById("saarthiVoiceLanguage");
        if (language) {
            language.style.setProperty(
                "display", "none", "important");
            if (language.parentElement === box) {
                document.body.appendChild(language);
            }
        }
    }

    moveTools();
    setInterval(moveTools, 5000);
})();

// =====================================================
// TOOLS HIDE / SHOW
// =====================================================

(function () {
    function addToggle() {
        const box = document.getElementById("saarthi-tools-box");
        if (!box) return;
        const existing = document.getElementById("saarthi-tools-toggle");
        if (existing) {
            const hidden =
                localStorage.getItem("saarthi_tools_hidden") === "1";
            Array.from(box.children).forEach(function (child) {
                if (child !== existing &&
                    !child.textContent.startsWith("TOOLS") &&
                    !child.textContent.startsWith("Voice Chat") &&
                    !child.textContent.startsWith("Listening")) {
                    child.style.display = hidden ? "none" : "";
                }
            });
            existing.textContent = hidden ? "Show" : "Hide";
            return;
        }

        const toggle = document.createElement("button");
        toggle.type = "button";
        toggle.id = "saarthi-tools-toggle";
        toggle.style.cssText =
            "float:right;background:transparent;border:1px solid #334155;" +
            "color:#cbd5e1;border-radius:999px;padding:3px 10px;" +
            "font-size:12px;font-weight:700;cursor:pointer;";

        function apply(hidden) {
            Array.from(box.children).forEach(function (child) {
                if (child !== toggle &&
                    !child.textContent.startsWith("TOOLS") &&
                    !child.textContent.startsWith("Voice Chat") &&
                    !child.textContent.startsWith("Listening")) {
                    child.style.display = hidden ? "none" : "";
                }
            });
            toggle.textContent = hidden ? "Show" : "Hide";
            localStorage.setItem(
                "saarthi_tools_hidden",
                hidden ? "1" : "0"
            );
        }

        toggle.addEventListener("click", function () {
            const hidden =
                localStorage.getItem("saarthi_tools_hidden") !== "1";
            apply(hidden);
        });

        box.insertBefore(toggle, box.firstChild);
        apply(localStorage.getItem("saarthi_tools_hidden") === "1");
    }

    addToggle();
    setInterval(addToggle, 5000);
})();

// =====================================================
// EXTRA TOOLS: IMAGE COMPRESSOR, QR GENERATOR, RECORDER
// =====================================================

(function () {
    const qrScript = document.createElement("script");
    qrScript.src =
        "https://cdn.jsdelivr.net/npm/qrcodejs@1.0.0/qrcode.min.js";
    document.head.appendChild(qrScript);

    const panel = document.createElement("div");
    panel.id = "saarthi-extra-tool-panel";
    panel.style.cssText =
        "display:none;position:fixed;left:50%;top:50%;" +
        "transform:translate(-50%,-50%);z-index:10001;width:min(440px,92vw);" +
        "background:#111827;color:#f8fafc;border:1px solid #374151;" +
        "border-radius:18px;padding:20px;box-shadow:0 24px 60px rgba(0,0,0,.55);" +
        "font-family:Arial,sans-serif;";
    document.body.appendChild(panel);

    function closePanel() {
        panel.style.display = "none";
    }

    function header(title) {
        return "<div style='display:flex;justify-content:space-between;" +
            "align-items:center;margin-bottom:14px;'>" +
            "<h3 style='margin:0;'>" + title + "</h3>" +
            "<button id='toolClose' type='button' style='border:none;" +
            "background:#374151;color:#fff;border-radius:50%;width:32px;" +
            "height:32px;cursor:pointer;font-size:16px;'>x</button></div>";
    }

    function openCompressor() {
        panel.innerHTML = header("Image Compressor") +
            "<input id='compressFile' type='file' accept='image/*' " +
            "style='width:100%;margin-bottom:12px;'>" +
            "<label>Quality: <span id='qualityValue'>70</span>%</label>" +
            "<input id='compressQuality' type='range' min='10' max='95' " +
            "value='70' style='width:100%;margin:8px 0 14px;'>" +
            "<div style='display:flex;gap:8px;margin-bottom:14px;'>" +
            "<input id='targetSize' type='number' min='1' value='100' " +
            "style='flex:1;padding:10px;border-radius:10px;border:1px solid #374151;'>" +
            "<select id='targetUnit' style='padding:10px;border-radius:10px;'>" +
            "<option value='KB'>KB</option><option value='MB'>MB</option></select></div>" +
            "<button id='compressBtn' type='button' style='width:100%;" +
            "padding:11px;border:none;border-radius:10px;background:#2563eb;" +
            "color:#fff;font-weight:700;cursor:pointer;'>Compress and Download</button>" +
            "<p id='compressInfo' style='color:#cbd5e1;font-size:14px;'></p>";
        panel.style.display = "block";
        panel.querySelector("#toolClose").onclick = closePanel;

        const quality = panel.querySelector("#compressQuality");
        quality.oninput = function () {
            panel.querySelector("#qualityValue").textContent = quality.value;
        };

        panel.querySelector("#compressBtn").onclick = function () {
            const file = panel.querySelector("#compressFile").files[0];
            const info = panel.querySelector("#compressInfo");
            if (!file) {
                info.textContent = "Please select an image first.";
                return;
            }
            const img = new Image();
            img.onload = function () {
                const maxWidth = 1600;
                const scale = Math.min(1, maxWidth / img.width);
                const canvas = document.createElement("canvas");
                canvas.width = Math.round(img.width * scale);
                canvas.height = Math.round(img.height * scale);
                canvas.getContext("2d").drawImage(
                    img, 0, 0, canvas.width, canvas.height
                );
                const targetValue =
    Number(panel.querySelector("#targetSize").value) || 100;
const unit = panel.querySelector("#targetUnit").value;
const targetBytes = unit === "MB"
    ? targetValue * 1024 * 1024
    : targetValue * 1024;
let q = Number(quality.value) / 100;
let currentCanvas = canvas;

function tryCompress() {
    currentCanvas.toBlob(function (blob) {
        if (blob.size > targetBytes && q > 0.12) {
            q -= 0.08;
            tryCompress();
            return;
        }
        if (blob.size > targetBytes &&
            currentCanvas.width > 320) {
            const smaller = document.createElement("canvas");
            smaller.width = Math.round(currentCanvas.width * 0.8);
            smaller.height = Math.round(currentCanvas.height * 0.8);
            smaller.getContext("2d").drawImage(
                currentCanvas, 0, 0, smaller.width, smaller.height
            );
            currentCanvas = smaller;
            q = 0.7;
            tryCompress();
            return;
        }
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = "compressed-image.jpg";
        link.click();
        URL.revokeObjectURL(link.href);
        info.textContent =
            "Original: " + Math.round(file.size / 1024) +
            " KB | Compressed: " +
            Math.round(blob.size / 1024) + " KB";
    }, "image/jpeg", q);
}
tryCompress();
            };
            img.src = URL.createObjectURL(file);
        };
    }

    function openQr() {
        panel.innerHTML = header("QR Code Generator") +
            "<input id='qrText' type='text' placeholder='Enter link, UPI ID or text' " +
            "style='width:100%;box-sizing:border-box;padding:11px;border-radius:10px;" +
            "border:1px solid #374151;margin-bottom:12px;'>" +
            "<button id='qrBtn' type='button' style='width:100%;padding:11px;" +
            "border:none;border-radius:10px;background:#16a34a;color:#fff;" +
            "font-weight:700;cursor:pointer;'>Generate QR Code</button>" +
            "<div id='qrBox' style='background:#fff;padding:14px;margin:16px auto;" +
            "width:fit-content;border-radius:12px;'></div>" +
            "<button id='qrDownload' type='button' style='display:none;width:100%;" +
            "padding:11px;border:none;border-radius:10px;background:#374151;" +
            "color:#fff;font-weight:700;cursor:pointer;'>Download QR Code</button>";
        panel.style.display = "block";
        panel.querySelector("#toolClose").onclick = closePanel;

        panel.querySelector("#qrBtn").onclick = function () {
            const text = panel.querySelector("#qrText").value.trim();
            const box = panel.querySelector("#qrBox");
            if (!text) {
                alert("Please enter a link or text.");
                return;
            }
            if (typeof QRCode === "undefined") {
                alert("QR library is loading. Please try again in a few seconds.");
                return;
            }
            box.innerHTML = "";
            new QRCode(box, { text: text, width: 220, height: 220 });
            panel.querySelector("#qrDownload").style.display = "block";
        };

        panel.querySelector("#qrDownload").onclick = function () {
            const canvas = panel.querySelector("#qrBox canvas");
            const image = panel.querySelector("#qrBox img");
            const link = document.createElement("a");
            link.href = canvas ? canvas.toDataURL("image/png") : image.src;
            link.download = "saarthi-qr-code.png";
            link.click();
        };
    }

    let recorder = null;
    let chunks = [];
    let stream = null;

    function openRecorder() {
        panel.innerHTML = header("Screen Recorder") +
            "<p style='color:#cbd5e1;'>Record your screen and download " +
            "the video after stopping.</p>" +
            "<button id='recordStart' type='button' style='width:100%;" +
            "padding:11px;border:none;border-radius:10px;background:#dc2626;" +
            "color:#fff;font-weight:700;cursor:pointer;margin-bottom:10px;'>" +
            "Start Recording</button>" +
            "<button id='recordStop' type='button' disabled style='width:100%;" +
            "padding:11px;border:none;border-radius:10px;background:#374151;" +
            "color:#fff;font-weight:700;cursor:pointer;'>Stop and Download</button>" +
            "<p id='recordInfo' style='color:#cbd5e1;font-size:14px;'></p>";
        panel.style.display = "block";
        panel.querySelector("#toolClose").onclick = closePanel;

        const startBtn = panel.querySelector("#recordStart");
        const stopBtn = panel.querySelector("#recordStop");
        const info = panel.querySelector("#recordInfo");

        startBtn.onclick = async function () {
            try {
                stream = await navigator.mediaDevices.getDisplayMedia({
                    video: true,
                    audio: true
                });
                chunks = [];
                recorder = new MediaRecorder(stream);
                recorder.ondataavailable = function (event) {
                    if (event.data.size) chunks.push(event.data);
                };
                recorder.onstop = function () {
                    const blob = new Blob(chunks, { type: "video/webm" });
                    const link = document.createElement("a");
                    link.href = URL.createObjectURL(blob);
                    link.download = "saarthi-screen-recording.webm";
                    link.click();
                    URL.revokeObjectURL(link.href);
                    stream.getTracks().forEach(function (track) {
                        track.stop();
                    });
                    info.textContent = "Recording downloaded.";
                };
                recorder.start();
                startBtn.disabled = true;
                stopBtn.disabled = false;
                info.textContent = "Recording...";
            } catch (error) {
                info.textContent = "Screen recording was cancelled or blocked.";
            }
        };

        stopBtn.onclick = function () {
            if (recorder && recorder.state !== "inactive") {
                recorder.stop();
            }
            startBtn.disabled = false;
            stopBtn.disabled = true;
        };
    }

    function addButtons() {
        const box = document.getElementById("saarthi-tools-box");
        if (!box || document.getElementById("toolImageCompressor")) return;

        const tools = [
            ["toolImageCompressor", "Image Compressor", "#0f766e", openCompressor],
            ["toolScreenRecorder", "Screen Recorder", "#dc2626", openRecorder]
        ];

        tools.forEach(function (tool) {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.id = tool[0];
            btn.textContent = tool[1];
            btn.style.cssText =
                "width:100%;margin:0 0 8px;padding:11px 16px;border:none;" +
                "border-radius:10px;background:" + tool[2] + ";color:#fff;" +
                "font-weight:700;text-align:left;cursor:pointer;";
            btn.onclick = tool[3];
            box.appendChild(btn);
        });
    }

    addButtons();
    setInterval(addButtons, 5000);
})();

// =====================================================
// QR IN CHAT
// =====================================================

(function () {
    const jsQrScript = document.createElement("script");
    jsQrScript.src =
        "https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js";
    document.head.appendChild(jsQrScript);

    function scanChatForQr() {
        document.querySelectorAll(".message.user").forEach(function (msg) {
            if (msg.dataset.qrDone) return;
            const text = (msg.textContent || "").trim();
            const match = text.match(/qr(?:\s*code)?\s*(?:banao|bana do|generate|make)?\s*[:\-]?\s*(.+)/i);
            if (!match) { msg.dataset.qrDone = "1"; return; }
            if (typeof QRCode === "undefined") return;
            msg.dataset.qrDone = "1";
            const box = document.createElement("div");
            box.style.cssText =
                "background:#fff;padding:12px;margin-top:10px;" +
                "width:fit-content;border-radius:12px;";
            msg.appendChild(box);
            new QRCode(box, {
                text: match[1].trim(),
                width: 200,
                height: 200
            });
            const download = document.createElement("button");
            download.type = "button";
            download.textContent = "Download QR Code";
            download.style.cssText =
                "display:block;margin-top:10px;padding:9px 14px;border:none;" +
                "border-radius:9px;background:#16a34a;color:#fff;" +
                "font-weight:700;cursor:pointer;";
            download.onclick = function () {
                const canvas = box.querySelector("canvas");
                const image = box.querySelector("img");
                const link = document.createElement("a");
                link.href = canvas
                    ? canvas.toDataURL("image/png")
                    : image.src;
                link.download = "saarthi-qr-code.png";
                link.click();
            };
            msg.appendChild(download);
        });
    }
    setInterval(scanChatForQr, 4000);

    document.addEventListener("change", function (event) {
        const input = event.target;
        if (!input.files || !input.files[0]) return;
        const file = input.files[0];
        if (!file.type.startsWith("image/")) return;
        const img = new Image();
        img.onload = function () {
            if (typeof jsQR === "undefined") return;
            const canvas = document.createElement("canvas");
            canvas.width = img.width;
            canvas.height = img.height;
            const ctx = canvas.getContext("2d");
            ctx.drawImage(img, 0, 0);
            const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const result = jsQR(data.data, canvas.width, canvas.height);
            if (result && result.data) {
                alert("QR link found:\n" + result.data);
            }
        };
        img.src = URL.createObjectURL(file);
    });
})();

// =====================================================
// MOBILE RESPONSIVE DESIGN
// =====================================================

(function () {
    const style = document.createElement("style");
    style.textContent = `
@media (max-width: 768px) {
    .sidebar {
        position: fixed !important;
        top: 0;
        left: 0;
        z-index: 9998;
        width: 78vw !important;
        max-width: 320px;
        height: 100dvh !important;
        overflow-y: auto;
        box-shadow: 8px 0 30px rgba(0,0,0,.35);
    }
    .main {
        width: 100% !important;
        min-width: 0 !important;
    }
    .header {
        padding-left: 64px !important;
        padding-right: 10px !important;
    }
    .header h1, .header h2 {
        font-size: 24px !important;
        white-space: nowrap;
    }
    #chat-box {
        padding: 12px !important;
    }
    .message {
        max-width: 96% !important;
        font-size: 16px !important;
        line-height: 1.55 !important;
    }
    textarea, input[type="text"] {
        font-size: 16px !important;
    }
}
`;
    document.head.appendChild(style);

    function fixTopButtons() {
        if (window.innerWidth > 768) return;
        document.querySelectorAll("button").forEach(function (btn) {
            const text = btn.textContent || "";
            if (text.includes("Dark Mode") || text.includes("Light Mode")) {
                btn.style.top = "74px";
                btn.style.right = "10px";
                btn.style.padding = "8px 12px";
                btn.style.fontSize = "14px";
            }
            if (text.includes("Language:")) {
                btn.style.top = "118px";
                btn.style.right = "10px";
                btn.style.padding = "8px 12px";
                btn.style.fontSize = "14px";
            }
        });
    }

    fixTopButtons();
    setInterval(fixTopButtons, 5000);
})();

// =====================================================
// DARK MODE TEXT FIX
// =====================================================

(function () {
    const style = document.createElement("style");
    style.textContent = `
body.saarthi-dark .message,
body.saarthi-dark .message p,
body.saarthi-dark .message li,
body.saarthi-dark .message h1,
body.saarthi-dark .message h2,
body.saarthi-dark .message h3,
body.saarthi-dark .message h4,
body.saarthi-dark .message strong,
body.saarthi-dark .message span,
body.saarthi-dark .message div {
    color: #f1f5f9 !important;
}
body.saarthi-dark .message.bot {
    background: #1e293b !important;
}
body.saarthi-dark .header,
body.saarthi-dark .header h1,
body.saarthi-dark .header h2,
body.saarthi-dark .header p {
    color: #f8fafc !important;
}
body.saarthi-dark textarea,
body.saarthi-dark input[type="text"] {
    background: #1e293b !important;
    color: #f8fafc !important;
}
body.saarthi-dark textarea::placeholder,
body.saarthi-dark input::placeholder {
    color: #94a3b8 !important;
}
`;
    document.head.appendChild(style);
})();

// =====================================================
// CLOSE SIDEBAR ON OUTSIDE CLICK
// =====================================================

(function () {
    document.addEventListener("click", function (event) {
        const sidebar = document.querySelector(".sidebar");
        const toggle = document.getElementById("sidebarToggleBtn");
        if (!sidebar || !toggle) return;

        const rect = sidebar.getBoundingClientRect();
        const isOpen = rect.right > 40;
        if (!isOpen) return;

        if (sidebar.contains(event.target)) return;
        if (toggle.contains(event.target)) return;

        toggle.click();
    });
})();

// =====================================================
// PWA SERVICE WORKER
// =====================================================

if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/static/sw.js");
}


// CLOSE BUTTON FOR STUDY PLANNER, MY NOTES AND SHARE PANELS
(function () {
    function addCloseButtons() {
        document.querySelectorAll("h3").forEach(function (heading) {
            const title = heading.textContent.trim();
            if (
                title !== "Study Planner" &&
                title !== "My Notes" &&
                title !== "Share Chat"
            ) {
                return;
            }

            const panel = heading.parentElement;
            if (!panel || panel.querySelector(".saarthi-panel-close")) {
                return;
            }

            panel.style.position = "fixed";
            const closeBtn = document.createElement("button");
            closeBtn.type = "button";
            closeBtn.className = "saarthi-panel-close";
            closeBtn.textContent = "✕";
            closeBtn.style.cssText =
                "position:absolute;top:10px;right:12px;width:32px;" +
                "height:32px;border:none;border-radius:50%;" +
                "background:#dc2626;color:white;font-size:16px;" +
                "font-weight:800;cursor:pointer;line-height:1;";
            closeBtn.onclick = function () {
                panel.style.display = "none";
            };
            panel.appendChild(closeBtn);
        });
    }

    addCloseButtons();
    setInterval(addCloseButtons, 5000);
})();

// REMOVE DUPLICATE UPLOAD BUTTON
(function () {
    setInterval(function () {
        document.querySelectorAll("button, label, a").forEach(function (item) {
            const text = (item.textContent || "").trim();
            if (text === "📎 Upload" || text === "Upload") {
                item.style.setProperty("display", "none", "important");
            }
        });
    }, 5000);
})();

// =====================================================
// CLICKABLE LINKS IN ANSWERS
// =====================================================

(function () {
    function linkify(root) {
        const walker = document.createTreeWalker(
            root, NodeFilter.SHOW_TEXT, null
        );
        const nodes = [];
        while (walker.nextNode()) nodes.push(walker.currentNode);
        nodes.forEach(function (node) {
            if (!node.parentElement) return;
            if (node.parentElement.closest("a, pre, code, button")) return;
            const parts = node.textContent.split(
                /(https?:\/\/[^\s<]+|www\.[^\s<]+)/g
            );
            if (parts.length < 2) return;
            const frag = document.createDocumentFragment();
            parts.forEach(function (part) {
                if (/^(https?:\/\/|www\.)/.test(part)) {
                    const clean = part.replace(/[.,;:!?)]+$/, "");
                    const rest = part.slice(clean.length);
                    const a = document.createElement("a");
                    a.href = clean.startsWith("www.")
                        ? "https://" + clean : clean;
                    a.target = "_blank";
                    a.rel = "noopener noreferrer";
                    a.textContent = clean;
                    a.style.color = "#2563eb";
                    a.style.textDecoration = "underline";
                    frag.appendChild(a);
                    if (rest) {
                        frag.appendChild(document.createTextNode(rest));
                    }
                } else if (part) {
                    frag.appendChild(document.createTextNode(part));
                }
            });
            node.parentNode.replaceChild(frag, node);
        });
    }

    function scan() {
        document.querySelectorAll(".message.bot")
            .forEach(function (msg) {
                if (msg.dataset.linkified) return;
                if (msg.dataset.streaming) return;
                msg.dataset.linkified = "1";
                const text = msg.textContent || "";
                if (text.includes("http") ||
                        text.includes("www.")) {
                    linkify(msg);
                }
            });
    }

    scan();
    setInterval(scan, 4000);
})();

// =====================================================
// MESSAGE DATE TIME + 3-DOT EDIT, COPY, SELECT AND SHARE MENU
// =====================================================

(function () {
    function stampText() {
        const now = new Date();
        return now.toLocaleDateString("en-IN", {
            day: "2-digit", month: "short", year: "numeric"
        }) + ", " + now.toLocaleTimeString("en-IN", {
            hour: "2-digit", minute: "2-digit"
        });
    }


    // ----- Select and share helpers -----
    let selectActive = false;
    let selectBar = null;

    function messageText(msg) {
        if (msg.classList.contains("saarthi-has-file-card")) {
            const nameEl = msg.querySelector(".saarthi-file-name");
            const who = msg.classList.contains("user") ? "You" : "Saarthi AI";
            return nameEl ? who + ": " + nameEl.textContent.trim() : "";
        }
        const clone = msg.cloneNode(true);
        clone.querySelectorAll(
            "button, textarea, .saarthi-msg-stamp, .saarthi-select-check"
        ).forEach(function (item) { item.remove(); });
        let text = saarthiCleanCopiedText(
            clone.innerText || clone.textContent || "");
        text = text.replace(/^You:\s*/, "")
                   .replace(/^Saarthi AI\s*/, "").trim();
        const who = msg.classList.contains("user") ? "You" : "Saarthi AI";
        return text ? who + ": " + text : "";
    }

    function copyText(text) {
        function fallback() {
            const area = document.createElement("textarea");
            area.value = text;
            area.style.cssText =
                "position:fixed;opacity:0;pointer-events:none;";
            document.body.appendChild(area);
            area.select();
            try { document.execCommand("copy"); } catch (e) {}
            area.remove();
        }
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).catch(fallback);
        } else {
            fallback();
        }
    }

    // Copy the text, then offer WhatsApp sharing in a small bar.
    function shareText(text) {
        if (!text) return;
        copyText(text);
        let bar = document.getElementById("saarthiShareOffer");
        if (bar) bar.remove();
        bar = document.createElement("div");
        bar.id = "saarthiShareOffer";
        bar.style.cssText =
            "position:fixed;left:50%;transform:translateX(-50%);" +
            "bottom:90px;z-index:10002;display:flex;gap:10px;" +
            "align-items:center;background:#111827;color:#fff;" +
            "padding:10px 14px;border-radius:999px;" +
            "box-shadow:0 10px 30px rgba(0,0,0,.45);font-size:14px;";
        const label = document.createElement("span");
        label.textContent = "Copied to clipboard";
        const wa = document.createElement("button");
        wa.type = "button";
        wa.textContent = "Share on WhatsApp";
        wa.style.cssText =
            "border:none;border-radius:999px;padding:8px 14px;" +
            "background:#16a34a;color:#fff;font-weight:700;cursor:pointer;";
        wa.onclick = function () {
            window.open(
                "https://wa.me/?text=" +
                encodeURIComponent(text.slice(0, 3000)),
                "_blank"
            );
            bar.remove();
        };
        const close = document.createElement("button");
        close.type = "button";
        close.textContent = "Close";
        close.style.cssText =
            "border:none;border-radius:999px;padding:8px 14px;" +
            "background:#374151;color:#fff;font-weight:700;cursor:pointer;";
        close.onclick = function () { bar.remove(); };
        bar.appendChild(label);
        bar.appendChild(wa);
        bar.appendChild(close);
        document.body.appendChild(bar);
    }

    function updateSelectCount() {
        if (!selectBar) return;
        const count = document.querySelectorAll(
            ".saarthi-select-check input:checked"
        ).length;
        selectBar.querySelector(".saarthi-select-count").textContent =
            count + " selected";
        selectBar.querySelector(".saarthi-select-share").disabled =
            count === 0;
    }

    function addCheckbox(msg) {
        if (msg.classList.contains("typing")) return;
        if (msg.querySelector(":scope > .saarthi-select-check")) return;
        const label = document.createElement("label");
        label.className = "saarthi-select-check";
        label.style.cssText =
            "float:left;margin:2px 10px 6px 0;cursor:pointer;";
        const box = document.createElement("input");
        box.type = "checkbox";
        box.style.cssText =
            "width:20px;height:20px;cursor:pointer;accent-color:#2563eb;";
        box.onchange = updateSelectCount;
        label.appendChild(box);
        msg.insertBefore(label, msg.firstChild);
        msg._saarthiSelectClick = function (e) {
            if (e.target.closest("button, a, input, textarea, label")) {
                return;
            }
            box.checked = !box.checked;
            updateSelectCount();
        };
        msg.addEventListener("click", msg._saarthiSelectClick);
    }

    function exitSelectMode() {
        selectActive = false;
        document.querySelectorAll(".message").forEach(function (msg) {
            const check =
                msg.querySelector(":scope > .saarthi-select-check");
            if (check) check.remove();
            if (msg._saarthiSelectClick) {
                msg.removeEventListener("click", msg._saarthiSelectClick);
                delete msg._saarthiSelectClick;
            }
        });
        if (selectBar) {
            selectBar.remove();
            selectBar = null;
        }
    }

    function enterSelectMode(startMsg) {
        if (selectActive) return;
        selectActive = true;
        document.querySelectorAll(".message").forEach(addCheckbox);
        const startBox = startMsg.querySelector(
            ":scope > .saarthi-select-check input"
        );
        if (startBox) startBox.checked = true;

        selectBar = document.createElement("div");
        selectBar.style.cssText =
            "position:fixed;left:50%;transform:translateX(-50%);" +
            "bottom:90px;z-index:10002;display:flex;gap:10px;" +
            "align-items:center;background:#111827;color:#fff;" +
            "padding:10px 14px;border-radius:999px;" +
            "box-shadow:0 10px 30px rgba(0,0,0,.45);font-size:14px;";
        const count = document.createElement("span");
        count.className = "saarthi-select-count";
        const shareBtn = document.createElement("button");
        shareBtn.type = "button";
        shareBtn.className = "saarthi-select-share";
        shareBtn.textContent = "Share selected";
        shareBtn.style.cssText =
            "border:none;border-radius:999px;padding:8px 14px;" +
            "background:#2563eb;color:#fff;font-weight:700;cursor:pointer;";
        shareBtn.onclick = function () {
            const lines = [];
            document.querySelectorAll(".message").forEach(function (msg) {
                const box = msg.querySelector(
                    ":scope > .saarthi-select-check input"
                );
                if (box && box.checked) {
                    const line = messageText(msg);
                    if (line) lines.push(line);
                }
            });
            exitSelectMode();
            shareText(lines.join("\n\n"));
        };
        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.textContent = "Cancel";
        cancelBtn.style.cssText =
            "border:none;border-radius:999px;padding:8px 14px;" +
            "background:#374151;color:#fff;font-weight:700;cursor:pointer;";
        cancelBtn.onclick = exitSelectMode;
        selectBar.appendChild(count);
        selectBar.appendChild(shareBtn);
        selectBar.appendChild(cancelBtn);
        document.body.appendChild(selectBar);
        updateSelectCount();
    }

    function decorate() {
        document.querySelectorAll(".message").forEach(function (msg) {
            if (msg.classList.contains("saarthi-welcome")) return;
            if (selectActive) addCheckbox(msg);
            if (msg.dataset.stamped) return;
            msg.dataset.stamped = "1";

            const stamp = document.createElement("div");
            stamp.className = "saarthi-msg-stamp";
            stamp.textContent = stampText();
            stamp.style.cssText =
                "font-size:11px;opacity:.65;margin-top:4px;text-align:right;";
            msg.appendChild(stamp);

            if (!msg.classList.contains("user")) return;

            const wrap = document.createElement("span");
            wrap.style.cssText = "float:right;position:relative;";

            const dots = document.createElement("button");
            dots.textContent = "⋮";
            dots.title = "Options";
            dots.style.cssText =
                "font-size:22px;font-weight:900;cursor:pointer;border:none;line-height:1;padding:2px 6px;" +
                "background:transparent;color:inherit;";

            const menu = document.createElement("span");
            menu.style.cssText =
                "display:none;position:absolute;right:0;bottom:22px;" +
                "background:#fff;color:#111;border:1px solid #ccc;" +
                "border-radius:10px;padding:6px;" +
                "box-shadow:0 4px 14px rgba(0,0,0,.2);z-index:50;" +
                "white-space:nowrap;";

            function cleanText() {
                return saarthiCleanCopiedText(msg.textContent)
                    .replace(/^\s*You:\s*/, "")
                    .replace(stamp.textContent, "")
                    .replace(/[⋮✎⧉☑↗]/g, "")
                    .replace(/Edit|Copy|Copied|Select|Share/g, "")
                    .trim();
            }

            const pen = document.createElement("button");
            pen.textContent = "✎ Edit";
            pen.style.cssText =
                "display:block;width:100%;border:none;" +
                "background:transparent;cursor:pointer;" +
                "padding:6px 10px;text-align:left;";
            pen.onclick = function () {
                menu.style.display = "none";
                const box = document.createElement("textarea");
                box.value = cleanText();
                box.style.cssText = "width:100%;min-height:60px;border-radius:10px;padding:8px;color:#111;";
                const sendBtn = document.createElement("button");
                sendBtn.textContent = "Send";
                sendBtn.style.cssText = "margin:6px 6px 0 0;padding:6px 16px;border-radius:16px;cursor:pointer;";
                const cancelBtn = document.createElement("button");
                cancelBtn.textContent = "Cancel";
                cancelBtn.style.cssText = sendBtn.style.cssText;
                msg.appendChild(box);
                msg.appendChild(sendBtn);
                msg.appendChild(cancelBtn);
                box.focus();
                cancelBtn.onclick = function () {
                    box.remove(); sendBtn.remove(); cancelBtn.remove();
                };
                sendBtn.onclick = function () {
                    const input = document.getElementById("message");
                    let next = msg.nextElementSibling;
                    while (next) {
                        const after = next.nextElementSibling;
                        next.remove();
                        next = after;
                    }
                    msg.remove();
                    if (input) {
                        input.value = box.value;
                        sendMessage();
                    }
                };
            };

            const copy = document.createElement("button");
            copy.textContent = "⧉ Copy";
            copy.style.cssText = pen.style.cssText;
            copy.onclick = function () {
                navigator.clipboard.writeText(cleanText());
                copy.textContent = "Copied";
                setTimeout(function () {
                    menu.style.display = "none";
                    copy.textContent = "⧉ Copy";
                }, 700);
            };

            dots.onclick = function (e) {
                e.stopPropagation();
                menu.style.display =
                    menu.style.display === "none" ? "block" : "none";
            };

            document.addEventListener("click", function () {
                menu.style.display = "none";
            });

            const select = document.createElement("button");
            select.type = "button";
            select.textContent = "☑ Select";
            select.style.cssText = pen.style.cssText;
            select.onclick = function () {
                menu.style.display = "none";
                enterSelectMode(msg);
            };

            const share = document.createElement("button");
            share.type = "button";
            share.textContent = "↗ Share";
            share.style.cssText = pen.style.cssText;
            share.onclick = function () {
                menu.style.display = "none";
                shareText(messageText(msg));
            };

            menu.appendChild(pen);
            menu.appendChild(copy);
            menu.appendChild(select);
            menu.appendChild(share);
            wrap.appendChild(menu);
            wrap.appendChild(dots);
            msg.appendChild(wrap);
        });
    }

    decorate();
    let stampTimer = null;
    new MutationObserver(function () {
        if (stampTimer) return;
        stampTimer = setTimeout(function () {
            stampTimer = null;
            decorate();
        }, 1500);
    }).observe(document.body, {
        childList: true,
        subtree: true
    });
})();

// =====================================================
// RUN BUTTON FOR PYTHON CODE BLOCKS
// =====================================================
(function () {
    // The model sometimes puts an explanation line inside the
    // code block, or repeats the code twice. Strip prose lines
    // and dedupe before sending, so Run executes only real code.
    // The server cleans again as a safety net.
    function looksLikePython(line) {
        const text = line.trim();
        if (!text) return true;
        if (text[0] === "#" || text[0] === "@") return true;
        if (/^(```|~~~)/.test(text)) return false;
        if (/^(python|py|python3)$/i.test(text)) return false;
        const first = text.split(/[\s(:]/)[0];
        const keywords = ["import", "from", "def", "class",
            "return", "if", "elif", "else", "for", "while", "try",
            "except", "finally", "with", "pass", "break",
            "continue", "raise", "yield", "assert", "del",
            "global", "nonlocal", "async", "await", "lambda"];
        if (keywords.indexOf(first) !== -1) return true;
        if (/^[A-Za-z_][\w\s,\.\[\]]*(:[^=]+)?(\+|-|\*|\/|%|\*\*|\/\/)?=(?!=)/.test(text)) return true;
        if (/^[A-Za-z_][\w\.]*\s*\(.*\)\s*:?$/.test(text)) return true;
        if (/^([rbfuRBFU]{0,2})('''|"""|'|")/.test(text)) return true;
        if (/^[\]\)\},]/.test(text)) return true;
        if (/[=<>!]=|\+=|-=|\*\*|\/\/|->/.test(text) &&
                /^[A-Za-z_0-9\(\[\{]/.test(text)) return true;
        // Plain words in any language = explanation, not code.
        if (/^[^\W\d_][\w\s\.\,\:\-\(\)]*$/.test(text) &&
                !/[=\+\-\*\/%<>_]/.test(text)) return false;
        if (/[\u0900-\u097F]/.test(text)) return false;
        return /[\(\)\[\]\{\}=:]/.test(text);
    }
    // Rebuild indentation from block structure. A common-prefix
    // dedent is not enough when the model shifts lines unevenly
    // (for example the "for" line far right, its body at the
    // left), so opener lines (ending in ":") push the next line
    // one level in, elif/else/except/finally pull one level
    // back, and the original indent ranks handle dedents after
    // a block. Triple-quoted text is preserved exactly.
    function normalizePythonIndent(lines) {
        const expanded = lines.map(function (ln) {
            return ln.replace(/\t/g, "    ");
        });
        const indents = [];
        expanded.forEach(function (ln) {
            if (!ln.trim()) return;
            const indent = ln.length - ln.replace(/^ +/, "").length;
            if (indents.indexOf(indent) === -1) indents.push(indent);
        });
        indents.sort(function (a, b) { return a - b; });

        const out = [];
        let prevLevel = 0;
        let prevOpener = false;
        let seenCode = false;
        let depth = 0;
        let contLevel = 1;
        let openerLevel = 0;
        let inTriple = null;

        expanded.forEach(function (ln) {
            const text = ln.trim();
            if (!text) { out.push(""); return; }
            if (inTriple) {
                out.push(ln.replace(/\s+$/, ""));
                if (text.indexOf(inTriple) !== -1) inTriple = null;
                return;
            }
            const indent = ln.length - ln.replace(/^ +/, "").length;
            const rank = indents.indexOf(indent);
            const first = text.split(/[\s(:]/)[0];
            const dedentKw = ["elif", "else", "except", "finally"]
                .indexOf(first) !== -1;
            const isComment = text[0] === "#";
            let level;
            if (!seenCode) {
                level = 0;
            } else if (depth > 0) {
                level = /^[\]\)}]/.test(text) ? openerLevel
                    : contLevel;
            } else if (dedentKw) {
                level = Math.max(0,
                    prevLevel - (prevOpener ? 0 : 1));
            } else if (prevOpener) {
                level = prevLevel + 1;
            } else {
                level = Math.min(rank, prevLevel);
            }
            out.push("    ".repeat(level) + text);
            if (isComment) return;

            const triple = text.match(/^([rbfuRBFU]{0,2})('''|""")/);
            if (triple &&
                    text.split(triple[2]).length - 1 === 1) {
                inTriple = triple[2];
            }
            const before = depth;
            depth += (text.match(/[\(\[\{]/g) || []).length;
            depth -= (text.match(/[\)\]\}]/g) || []).length;
            if (depth < 0) depth = 0;
            if (before === 0 && depth > 0) {
                openerLevel = level;
                contLevel = level + 1;
            }
            prevOpener = depth === 0 && /:\s*(#.*)?$/.test(text) &&
                ["def", "class", "if", "elif", "else", "for",
                    "while", "with", "try", "except", "finally",
                    "async", "match", "case"].indexOf(first) !== -1;
            prevLevel = level;
            seenCode = true;
        });
        return out;
    }
    function cleanRunnableCode(raw) {
        const lines = String(raw || "").replace(/\r\n/g, "\n")
            .split("\n");
        let kept = [];
        let depth = 0;
        let inTriple = null;
        lines.forEach(function (line) {
            const text = line.trim();
            if (inTriple) {
                kept.push(line.replace(/\s+$/, ""));
                if (text.indexOf(inTriple) !== -1) inTriple = null;
                return;
            }
            const triple = text.match(/^([rbfuRBFU]{0,2})('''|""")/);
            if (depth > 0 || looksLikePython(line)) {
                kept.push(line.replace(/\s+$/, ""));
                if (triple &&
                        text.split(triple[2]).length - 1 === 1) {
                    inTriple = triple[2];
                }
                depth += (text.match(/[\(\[\{]/g) || []).length;
                depth -= (text.match(/[\)\]\}]/g) || []).length;
                if (depth < 0) depth = 0;
            }
        });
        // Dedupe: whole block repeated -> keep one copy.
        const real = kept.filter(function (ln) {
            return ln.trim();
        });
        const norm = real.map(function (ln) { return ln.trim(); });
        const n = norm.length;
        for (let size = 1; size <= n / 2; size++) {
            if (n % size !== 0) continue;
            let same = true;
            for (let i = size; i < n; i++) {
                if (norm[i] !== norm[i % size]) {
                    same = false;
                    break;
                }
            }
            if (same) { kept = real.slice(0, size); break; }
        }
        while (kept.length && !kept[0].trim()) kept.shift();
        while (kept.length && !kept[kept.length - 1].trim()) {
            kept.pop();
        }
        // Collapse repeated blank lines.
        kept = kept.filter(function (ln, i) {
            return ln.trim() || (i > 0 && kept[i - 1].trim());
        });
        return normalizePythonIndent(kept).join("\n")
            .replace(/^\n+|\n+$/g, "");
    }
    window.saarthiCleanRunnableCode = cleanRunnableCode;
    function decorate() {
        document.querySelectorAll(".message.bot pre").forEach(function (pre) {
            if (pre.dataset.runAdded) return;
            pre.dataset.runAdded = "1";
            const codeEl = pre.querySelector("code");
            const cls = codeEl ? codeEl.className : "";
            const langMatch = cls.match(/language-([\w+#-]+)/);
            if (langMatch && !/^(python|py)$/i.test(langMatch[1])) return;
            if (!langMatch && /^\s*(<!DOCTYPE|<html|function\s|const\s|let\s|var\s|console\.log)/.test(pre.innerText)) return;
            // Final display safety net: the shown code is the
            // same clean code Run executes.
            const cleanedDisplay = cleanRunnableCode(pre.innerText);
            if (cleanedDisplay &&
                    cleanedDisplay !== pre.innerText.replace(/\n+$/, "")) {
                (codeEl || pre).textContent = cleanedDisplay;
            }
            const btn = document.createElement("button");
            btn.textContent = "\u25B6 Run";
            btn.style.cssText = "margin:2px 0 6px;padding:3px 14px;border:none;border-radius:14px;background:#16a34a;color:#fff;cursor:pointer;font-weight:bold;font-size:13px;";
            const out = document.createElement("div");
            out.dataset.runAdded = "1";
            out.dataset.proDone = "1";
            out.style.cssText = "display:none;background:#111827;color:#a7f3d0;padding:10px;border-radius:10px;white-space:pre-wrap;";
            btn.onclick = async function () {
                btn.textContent = "Running...";
                out.style.display = "block";
                out.textContent = "Running code...";
                try {
                    const res = await fetch("/run-code", {
                        method: "POST",
                        headers: {"Content-Type": "application/json"},
                        body: JSON.stringify({
                            code: cleanRunnableCode(pre.innerText)
                        })
                    });
                    const data = await res.json();
                    out.textContent = data.output || "No output.";
                } catch (e) {
                    out.textContent = "Could not run code. Please check the server.";
                }
                btn.textContent = "\u25B6 Run";
            };
            pre.after(out);
            pre.after(btn);
        });
    }
    decorate();
    let timer = null;
    new MutationObserver(function () {
        if (timer) return;
        timer = setTimeout(function () { timer = null; decorate(); }, 1500);
    }).observe(document.body, {childList: true, subtree: true});
})();

// =====================================================
// CHATGPT STYLE PLUS MENU
// =====================================================
(function () {
    if (document.getElementById("saarthiPlusBtn")) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = "saarthiPlusBtn";
    btn.textContent = "+";
    btn.title = "Add";
    // Absolute inside the input container (not fixed to the window), so the
    // button moves with the input when the sidebar opens or closes, and the
    // sidebar can cover it instead of the button floating over the profile.
    btn.style.cssText = "position:absolute;width:36px;height:36px;border-radius:50%;border:none;background:transparent;color:#6b7280;font-size:24px;font-weight:400;line-height:1;cursor:pointer;z-index:5;box-shadow:none;transform:translateY(-50%);display:flex;align-items:center;justify-content:center;padding:0;transition:background .15s ease,color .15s ease;";
    const plusStyle = document.createElement("style");
    plusStyle.textContent =
        "#saarthiPlusBtn:hover{background:#f3f4f6 !important;color:#374151 !important;}" +
        "#saarthiPlusBtn:active{background:#e5e7eb !important;}" +
        "body.saarthi-dark #saarthiPlusBtn{color:#9ca3af !important;}" +
        "body.saarthi-dark #saarthiPlusBtn:hover{background:rgba(255,255,255,.08) !important;color:#e5e7eb !important;}" +
        "body.saarthi-dark #saarthiPlusBtn:active{background:rgba(255,255,255,.14) !important;}";
    document.head.appendChild(plusStyle);
    function placePlus() {
        const input = document.getElementById("message");
        if (!input || !input.parentElement) return;
        input.style.paddingLeft = "56px";
        const parent = input.parentElement;
        if (getComputedStyle(parent).position === "static") {
            parent.style.position = "relative";
        }
        if (btn.parentElement !== parent) parent.appendChild(btn);
        btn.style.left = (input.offsetLeft + 8) + "px";
        btn.style.top = (input.offsetTop + input.offsetHeight / 2) + "px";
    }
    function placeMenu() {
        const input = document.getElementById("message");
        if (!input) return;
        const rect = input.getBoundingClientRect();
        menu.style.left = rect.left + "px";
        menu.style.bottom = (window.innerHeight - rect.top + 10) + "px";
    }
    const menu = document.createElement("div");
    menu.id = "saarthiPlusMenu";
    menu.style.cssText = "display:none;position:fixed;left:18px;bottom:80px;width:300px;max-width:88vw;background:#2f2f2f;color:#fff;border:1px solid #444;border-radius:18px;padding:8px;z-index:9999;box-shadow:0 10px 30px rgba(0,0,0,.45);font-family:inherit;";
    function prefixInput(text) {
        const input = document.getElementById("message");
        if (input) {
            input.value = text + input.value;
            input.focus();
        }
        menu.style.display = "none";
    }
    function pickFile(accept, capture, multiple) {
        const upload = document.getElementById("imageUpload");
        menu.style.display = "none";
        if (!upload) return;
        upload.setAttribute("accept", accept);
        if (multiple) {
            upload.setAttribute("multiple", "multiple");
        } else {
            upload.removeAttribute("multiple");
        }
        if (capture) {
            upload.setAttribute("capture", capture);
        } else {
            upload.removeAttribute("capture");
        }
        upload.click();
    }
    function clickTopButton(words) {
        menu.style.display = "none";
        const buttons = document.querySelectorAll("button");
        for (const button of buttons) {
            if (menu.contains(button)) continue;
            const text = button.textContent || "";
            if (words.some(function (word) { return text.includes(word); })) {
                button.click();
                return;
            }
        }
    }
    // Hide the top Dark Mode and Language buttons; Dark Mode lives in this menu, Language in Settings.
    const hideStyle = document.createElement("style");
    hideStyle.textContent = ".saarthi-top-hidden{display:none !important;}";
    document.head.appendChild(hideStyle);
    document.querySelectorAll("button").forEach(function (button) {
        const text = button.textContent || "";
        if (text.includes("Dark Mode") || text.includes("Light Mode") ||
            text.includes("Language:")) {
            button.classList.add("saarthi-top-hidden");
        }
    });
    const items = [
        ["Camera", function () { pickFile("image/*", "environment"); }],
        ["Image / JPG / PNG", function () { pickFile("image/*", ""); }],
        ["PDF files", function () { pickFile(".pdf,application/pdf", "", true); }],
        ["Video file", function () { pickFile("video/*", ""); }],
        ["Web search", function () { prefixInput("Search the web for latest: "); }],
        ["Deep research", function () { prefixInput("Do deep research with details and sources: "); }],
        ["Thinking", function () { prefixInput("Think step by step carefully: "); }],
        ["Dark Mode", function () { clickTopButton(["Dark Mode", "Light Mode"]); }]
    ];
    items.forEach(function (item) {
        const row = document.createElement("button");
        row.textContent = item[0];
        row.style.cssText = "display:block;width:100%;text-align:left;border:none;background:transparent;color:#fff;padding:12px 14px;border-radius:12px;cursor:pointer;font-size:15px;";
        row.onmouseenter = function () { row.style.background = "#424242"; };
        row.onmouseleave = function () { row.style.background = "transparent"; };
        row.onclick = item[1];
        menu.appendChild(row);
    });
    btn.onclick = function (e) {
        e.stopPropagation();
        placeMenu();
        menu.style.display = menu.style.display === "none" ? "block" : "none";
    };
    document.addEventListener("click", function (e) {
        if (!menu.contains(e.target)) menu.style.display = "none";
    });
    document.body.appendChild(menu);
    placePlus();
    setTimeout(placePlus, 500);
    window.addEventListener("resize", function () {
        placePlus();
        if (menu.style.display !== "none") placeMenu();
    });
})();




// =====================================================
// PHOTO THUMBNAIL PREVIEW + IMAGE LIGHTBOX (copy/download/crop)
// =====================================================
(function () {
    // ---- Thumbnail preview above the ONE main input ----
    // No second writing box: when a photo is selected only a
    // small thumbnail shows above the main input.
    function setupPhotoPreview() {
        const upload = document.getElementById("imageUpload");
        const preview = document.getElementById("image-preview");
        const input = document.getElementById("message");
        if (!upload || !preview || upload.dataset.photoPreviewReady) return;
        upload.dataset.photoPreviewReady = "1";
        upload.addEventListener("change", function () {
            const file = upload.files && upload.files[0];
            const old = document.getElementById("saarthiPhotoPreviewBox");
            if (old) old.remove();
            if (!file || !/^image\//.test(file.type || "")) {
                if (input) input.placeholder = "Ask anything...";
                return;
            }
            const box = document.createElement("div");
            box.id = "saarthiPhotoPreviewBox";
            box.style.cssText = "position:relative;display:inline-block;margin:10px 4px 4px;line-height:0;";
            const thumb = document.createElement("img");
            thumb.src = URL.createObjectURL(file);
            thumb.alt = "Selected photo";
            thumb.style.cssText = "width:72px;height:72px;object-fit:cover;border-radius:12px;cursor:pointer;display:block;";
            thumb.title = "Click to enlarge";
            thumb.onclick = function () { openLightbox(thumb.src); };
            const removeBtn = document.createElement("button");
            removeBtn.type = "button";
            removeBtn.textContent = "\u2715";
            removeBtn.title = "Remove photo";
            removeBtn.style.cssText = "position:absolute;top:-8px;right:-8px;border:2px solid #fff;border-radius:50%;width:24px;height:24px;background:#ef4444;color:#fff;font-size:12px;font-weight:bold;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0;box-shadow:0 2px 6px rgba(0,0,0,.35);";
            removeBtn.onclick = function () {
                if (typeof clearPhotoSelection === "function") {
                    clearPhotoSelection();
                } else {
                    upload.value = "";
                    box.remove();
                }
            };
            box.appendChild(thumb);
            box.appendChild(removeBtn);
            preview.appendChild(box);
            preview.style.display = "block";
            if (input) {
                input.placeholder = "Ask anything...";
                setTimeout(function () { input.focus(); }, 50);
            }
        });
    }

    // ---- Lightbox ----
    let overlay = null, bigImg = null, cropRect = null, cropBox = null;
    let cropMode = false, dragStart = null, currentSrc = "";

    function toast(text) {
        const note = document.createElement("div");
        note.textContent = text;
        note.style.cssText = "position:fixed;left:50%;bottom:96px;transform:translateX(-50%);background:#111827;color:#fff;padding:10px 16px;border-radius:999px;z-index:100001;font-size:14px;box-shadow:0 8px 24px rgba(0,0,0,.4);";
        document.body.appendChild(note);
        setTimeout(function () { note.remove(); }, 2600);
    }

    function toolButton(label, handler) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = label;
        btn.style.cssText = "border:none;border-radius:999px;padding:9px 16px;background:#334155;color:#fff;font-weight:700;cursor:pointer;font-size:14px;";
        btn.onclick = handler;
        return btn;
    }

    async function imageBlob(src) {
        const res = await fetch(src);
        return await res.blob();
    }

    async function copyImage() {
        try {
            const blob = await imageBlob(currentSrc);
            let pngBlob = blob;
            if (blob.type !== "image/png") {
                pngBlob = await new Promise(function (resolve, reject) {
                    const img = new Image();
                    img.onload = function () {
                        const canvas = document.createElement("canvas");
                        canvas.width = img.naturalWidth;
                        canvas.height = img.naturalHeight;
                        canvas.getContext("2d").drawImage(img, 0, 0);
                        canvas.toBlob(resolve, "image/png");
                    };
                    img.onerror = reject;
                    img.src = currentSrc;
                });
            }
            await navigator.clipboard.write([
                new ClipboardItem({ "image/png": pngBlob })
            ]);
            toast("Photo copied");
        } catch (e) {
            toast("Copy failed, please use Download");
        }
    }

    function downloadImage(src, name) {
        const link = document.createElement("a");
        link.href = src;
        link.download = name || "saarthi-photo.jpg";
        link.click();
    }

    function setCropMode(on) {
        cropMode = on;
        cropRect = null;
        if (cropBox) cropBox.style.display = "none";
        const applyBtn = document.getElementById("saarthiCropApply");
        if (applyBtn) applyBtn.style.display = "none";
        if (bigImg) bigImg.style.cursor = on ? "crosshair" : "default";
        if (on) toast("Drag on the photo to select the crop area");
    }

    function applyCrop() {
        if (!cropRect || cropRect.width < 8 || cropRect.height < 8) {
            toast("Drag to select an area first");
            return;
        }
        const imgRect = bigImg.getBoundingClientRect();
        const scaleX = bigImg.naturalWidth / imgRect.width;
        const scaleY = bigImg.naturalHeight / imgRect.height;
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(cropRect.width * scaleX);
        canvas.height = Math.round(cropRect.height * scaleY);
        canvas.getContext("2d").drawImage(
            bigImg,
            cropRect.left * scaleX, cropRect.top * scaleY,
            canvas.width, canvas.height,
            0, 0, canvas.width, canvas.height
        );
        canvas.toBlob(function (blob) {
            if (!blob) { toast("Crop failed"); return; }
            const url = URL.createObjectURL(blob);
            currentSrc = url;
            bigImg.src = url;
            setCropMode(false);
            const chat = document.getElementById("chat-box");
            if (chat) {
                const div = document.createElement("div");
                div.className = "message bot";
                div.innerHTML = '<div class="bot-content">' +
                    '<p class="bot-name"><strong>Saarthi AI</strong></p>' +
                    "<p>Your cropped photo is ready:</p>" +
                    '<img src="' + url + '" alt="Cropped photo" ' +
                    'style="max-width:420px;width:100%;border-radius:14px;display:block;margin-top:8px;cursor:pointer;"></div>';
                const row = document.createElement("div");
                row.style.cssText = "display:flex;gap:8px;margin-top:10px;";
                const dl = toolButton("\u2B07 Download Photo", function () {
                    downloadImage(url, "saarthi-cropped-photo.jpg");
                });
                dl.style.background = "#7c3aed";
                row.appendChild(dl);
                div.querySelector(".bot-content").appendChild(row);
                chat.appendChild(div);
                chat.scrollTop = chat.scrollHeight;
                try {
                    if (typeof currentChat !== "undefined" &&
                            typeof saveCurrentChat === "function") {
                        compressPhotoToDataURL(blob, 1100, 0.85)
                            .then(function (dataURL) {
                                currentChat.push({
                                    role: "assistant", type: "photo",
                                    content: "Your cropped photo is ready:",
                                    photo: dataURL
                                });
                                saveCurrentChat();
                            });
                    }
                } catch (e) { console.log("Crop history save error:", e); }
            }
            toast("Crop done, the photo was added to the chat");
        }, "image/jpeg", 0.92);
    }

    function openLightbox(src) {
        currentSrc = src;
        if (overlay) overlay.remove();
        overlay = document.createElement("div");
        overlay.id = "saarthiLightbox";
        overlay.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.92);z-index:100000;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:18px;box-sizing:border-box;";
        const wrap = document.createElement("div");
        wrap.style.cssText = "position:relative;max-width:96vw;max-height:78vh;line-height:0;";
        bigImg = document.createElement("img");
        bigImg.src = src;
        bigImg.alt = "Photo";
        bigImg.draggable = false;
        bigImg.style.cssText = "max-width:96vw;max-height:78vh;border-radius:12px;user-select:none;touch-action:none;";
        cropBox = document.createElement("div");
        cropBox.style.cssText = "display:none;position:absolute;border:2px dashed #fff;background:rgba(124,58,237,.25);pointer-events:none;box-sizing:border-box;";
        wrap.appendChild(bigImg);
        wrap.appendChild(cropBox);

        function pointInImage(event) {
            const rect = bigImg.getBoundingClientRect();
            return {
                x: Math.min(Math.max(event.clientX - rect.left, 0), rect.width),
                y: Math.min(Math.max(event.clientY - rect.top, 0), rect.height)
            };
        }
        bigImg.addEventListener("pointerdown", function (event) {
            if (!cropMode) return;
            event.preventDefault();
            bigImg.setPointerCapture(event.pointerId);
            dragStart = pointInImage(event);
            cropRect = { left: dragStart.x, top: dragStart.y, width: 0, height: 0 };
        });
        bigImg.addEventListener("pointermove", function (event) {
            if (!cropMode || !dragStart) return;
            const point = pointInImage(event);
            cropRect = {
                left: Math.min(dragStart.x, point.x),
                top: Math.min(dragStart.y, point.y),
                width: Math.abs(point.x - dragStart.x),
                height: Math.abs(point.y - dragStart.y)
            };
            cropBox.style.display = "block";
            cropBox.style.left = cropRect.left + "px";
            cropBox.style.top = cropRect.top + "px";
            cropBox.style.width = cropRect.width + "px";
            cropBox.style.height = cropRect.height + "px";
        });
        bigImg.addEventListener("pointerup", function () {
            if (!cropMode) return;
            dragStart = null;
            const applyBtn = document.getElementById("saarthiCropApply");
            if (applyBtn && cropRect && cropRect.width >= 8) {
                applyBtn.style.display = "";
            }
        });

        const bar = document.createElement("div");
        bar.style.cssText = "display:flex;gap:8px;flex-wrap:wrap;justify-content:center;";
        const applyBtn = toolButton("Apply Crop", applyCrop);
        applyBtn.id = "saarthiCropApply";
        applyBtn.style.display = "none";
        applyBtn.style.background = "#16a34a";
        bar.appendChild(toolButton("Copy", copyImage));
        bar.appendChild(toolButton("Download", function () {
            downloadImage(currentSrc, "saarthi-photo.jpg");
        }));
        bar.appendChild(toolButton("Crop", function () { setCropMode(!cropMode); }));
        bar.appendChild(applyBtn);
        bar.appendChild(toolButton("Close", closeLightbox));
        overlay.appendChild(wrap);
        overlay.appendChild(bar);
        overlay.addEventListener("click", function (event) {
            if (event.target === overlay) closeLightbox();
        });
        document.body.appendChild(overlay);
        cropMode = false;
    }

    function closeLightbox() {
        if (overlay) overlay.remove();
        overlay = null;
        cropMode = false;
    }

    document.addEventListener("keydown", function (event) {
        if (event.key === "Escape" && overlay) closeLightbox();
    });

    // Clicking any photo in chat opens it enlarged.
    // A generated image opens from a cropped copy, so
    // the service name on its bottom edge never shows
    // enlarged, copied or downloaded from here either.
    document.addEventListener("click", async function (event) {
        const img = event.target.closest ? event.target.closest("img") : null;
        if (!img || !img.src) return;
        if (overlay && overlay.contains(img)) return;
        const chat = document.getElementById("chat-box");
        if (chat && chat.contains(img)) {
            img.style.cursor = "pointer";
            if (img.dataset.saarthiGenerated === "1" &&
                    typeof saarthiCroppedGeneratedImageUrl ===
                        "function") {
                try {
                    if (!img.dataset.saarthiCroppedSrc) {
                        img.dataset.saarthiCroppedSrc =
                            await saarthiCroppedGeneratedImageUrl(
                                img.src);
                    }
                    openLightbox(img.dataset.saarthiCroppedSrc);
                    return;
                } catch (e) { /* fall through to the image */ }
            }
            openLightbox(img.src);
        }
    });

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", setupPhotoPreview);
    } else {
        setupPhotoPreview();
    }
    setTimeout(setupPhotoPreview, 600);
})();

// =====================================================
// SIDEBAR CLEAN NEUTRAL DESIGN
// Soft grey sidebar, uniform tool buttons, color only
// as a small dot. Appearance only; nothing moves.
// =====================================================

(function () {
    const style = document.createElement("style");
    style.id = "saarthi-sidebar-clean-style";
    style.textContent = `
body .sidebar {
    background: #f4f4f5 !important;
    color: #27272a !important;
    border-right: 1px solid #e4e4e7 !important;
    font-family: Inter, "Segoe UI", Arial, sans-serif !important;
    scrollbar-width: thin;
    scrollbar-color: #d4d4d8 transparent;
}
body .sidebar h1, body .sidebar h2, body .sidebar h3,
body .sidebar h4, body .sidebar p, body .sidebar span,
body .sidebar div, body .sidebar label {
    color: inherit;
}
body .sidebar button {
    font-family: inherit !important;
    box-shadow: none !important;
}
body .sidebar .saarthi-new-chat-btn {
    background: #27272a !important;
    color: #fafafa !important;
    border: 1px solid #27272a !important;
    border-radius: 10px !important;
    font-weight: 600 !important;
    font-size: 14.5px !important;
    padding: 11px 14px !important;
}
body .sidebar .saarthi-new-chat-btn:hover {
    background: #3f3f46 !important;
}
body .sidebar input[type="text"],
body .sidebar input[type="search"],
body .sidebar input:not([type]) {
    background: #ffffff !important;
    color: #27272a !important;
    border: 1px solid #e4e4e7 !important;
    border-radius: 10px !important;
    padding: 10px 12px !important;
    font-size: 14px !important;
    outline: none !important;
    box-shadow: none !important;
}
body .sidebar input::placeholder { color: #a1a1aa !important; }
body .sidebar input:focus {
    border-color: #a1a1aa !important;
}
#saarthi-tools-box {
    border-top: 1px solid #e4e4e7 !important;
}
#saarthi-tools-box > div:first-of-type {
    color: #71717a !important;
    font-size: 11.5px !important;
    letter-spacing: .09em !important;
}
#saarthi-tools-toggle {
    background: transparent !important;
    border: 1px solid #e4e4e7 !important;
    color: #71717a !important;
    font-weight: 500 !important;
}
#saarthi-tools-box > button:not(#saarthi-tools-toggle),
#saarthi-tools-box > select {
    background: #ffffff !important;
    color: #27272a !important;
    border: 1px solid #e4e4e7 !important;
    border-radius: 10px !important;
    font-weight: 500 !important;
    font-size: 14px !important;
    padding: 10px 12px 10px 30px !important;
    position: relative;
    text-align: left !important;
    cursor: pointer;
    transition: background .15s ease, border-color .15s ease;
}
#saarthi-tools-box > button:not(#saarthi-tools-toggle)::before {
    content: "";
    position: absolute;
    left: 13px;
    top: 50%;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    transform: translateY(-50%);
    background: var(--saarthi-tool-dot, #a1a1aa);
}
#saarthi-tools-box > button:not(#saarthi-tools-toggle):hover,
#saarthi-tools-box > select:hover {
    background: #fafafa !important;
    border-color: #d4d4d8 !important;
}
#history-list .saarthi-section-title {
    color: #71717a !important;
    font-size: 12px !important;
    font-weight: 600 !important;
    letter-spacing: .06em;
    text-transform: uppercase;
    margin: 14px 10px 6px !important;
}
#history-list .history-item {
    color: #3f3f46 !important;
    font-size: 14px !important;
    border-radius: 10px !important;
    padding: 9px 10px !important;
    cursor: pointer;
}
#history-list .history-item:hover {
    background: #e9e9ec !important;
}
#history-list .saarthi-menu-btn { color: #71717a !important; }
body .sidebar .saarthi-clear-history-btn {
    background: transparent !important;
    color: #71717a !important;
    border: none !important;
    font-size: 13.5px !important;
    font-weight: 500 !important;
    border-radius: 10px !important;
}
body .sidebar .saarthi-clear-history-btn:hover {
    background: #e9e9ec !important;
    color: #b91c1c !important;
}
#saarthi-profile {
    border-top: 1px solid #e4e4e7 !important;
}
#saarthi-profile-btn { color: #27272a !important; }
#saarthi-profile-btn:hover { background: #e9e9ec !important; }
.saarthi-avatar {
    background: #52525b !important;
    color: #fafafa !important;
}
.saarthi-profile-name { color: #27272a !important; font-size: 14.5px !important; }
.saarthi-profile-plan { color: #71717a !important; }
#saarthi-profile-menu {
    background: #ffffff !important;
    border: 1px solid #e4e4e7 !important;
    box-shadow: 0 12px 32px rgba(0,0,0,.12) !important;
}
#saarthi-profile-menu button { color: #27272a !important; }
#saarthi-profile-menu button:hover { background: #f4f4f5 !important; }
.saarthi-menu-head { border-bottom: 1px solid #e4e4e7 !important; }
.saarthi-chat-menu {
    background: #ffffff !important;
    border: 1px solid #e4e4e7 !important;
    box-shadow: 0 12px 32px rgba(0,0,0,.12) !important;
}
.saarthi-chat-menu button { color: #27272a !important; }
.saarthi-chat-menu button:hover { background: #f4f4f5 !important; }

/* Dark mode: soft dark grey, never saturated blue */
body.saarthi-dark .sidebar {
    background: #1c1c1f !important;
    color: #e4e4e7 !important;
    border-right: 1px solid #2e2e33 !important;
    scrollbar-color: #3f3f46 transparent;
}
body.saarthi-dark .sidebar .saarthi-new-chat-btn {
    background: #e4e4e7 !important;
    color: #18181b !important;
    border-color: #e4e4e7 !important;
}
body.saarthi-dark .sidebar .saarthi-new-chat-btn:hover {
    background: #ffffff !important;
}
body.saarthi-dark .sidebar input[type="text"],
body.saarthi-dark .sidebar input[type="search"],
body.saarthi-dark .sidebar input:not([type]) {
    background: #26262b !important;
    color: #e4e4e7 !important;
    border-color: #333338 !important;
}
body.saarthi-dark .sidebar input::placeholder { color: #71717a !important; }
body.saarthi-dark .sidebar input:focus { border-color: #52525b !important; }
body.saarthi-dark #saarthi-tools-box {
    border-top-color: #2e2e33 !important;
}
body.saarthi-dark #saarthi-tools-box > div:first-of-type {
    color: #8b8b93 !important;
}
body.saarthi-dark #saarthi-tools-toggle {
    border-color: #333338 !important;
    color: #a1a1aa !important;
}
body.saarthi-dark #saarthi-tools-box > button:not(#saarthi-tools-toggle),
body.saarthi-dark #saarthi-tools-box > select {
    background: #26262b !important;
    color: #e4e4e7 !important;
    border-color: #333338 !important;
}
body.saarthi-dark #saarthi-tools-box > button:not(#saarthi-tools-toggle):hover,
body.saarthi-dark #saarthi-tools-box > select:hover {
    background: #2e2e34 !important;
    border-color: #45454d !important;
}
body.saarthi-dark #history-list .saarthi-section-title {
    color: #8b8b93 !important;
}
body.saarthi-dark #history-list .history-item {
    color: #d4d4d8 !important;
}
body.saarthi-dark #history-list .history-item:hover {
    background: #2a2a2f !important;
}
body.saarthi-dark #history-list .saarthi-menu-btn {
    color: #a1a1aa !important;
}
body.saarthi-dark .sidebar .saarthi-clear-history-btn {
    color: #8b8b93 !important;
}
body.saarthi-dark .sidebar .saarthi-clear-history-btn:hover {
    background: #2a2a2f !important;
    color: #f87171 !important;
}
body.saarthi-dark #saarthi-profile {
    border-top-color: #2e2e33 !important;
}
body.saarthi-dark #saarthi-profile-btn { color: #e4e4e7 !important; }
body.saarthi-dark #saarthi-profile-btn:hover {
    background: #2a2a2f !important;
}
body.saarthi-dark .saarthi-avatar {
    background: #3f3f46 !important;
    color: #fafafa !important;
}
body.saarthi-dark .saarthi-profile-name { color: #e4e4e7 !important; }
body.saarthi-dark .saarthi-profile-plan { color: #8b8b93 !important; }
body.saarthi-dark #saarthi-profile-menu,
body.saarthi-dark .saarthi-chat-menu {
    background: #26262b !important;
    border-color: #333338 !important;
    box-shadow: 0 12px 32px rgba(0,0,0,.45) !important;
}
body.saarthi-dark #saarthi-profile-menu button,
body.saarthi-dark .saarthi-chat-menu button {
    color: #e4e4e7 !important;
}
body.saarthi-dark #saarthi-profile-menu button:hover,
body.saarthi-dark .saarthi-chat-menu button:hover {
    background: #333338 !important;
}
body.saarthi-dark .saarthi-menu-head {
    border-bottom-color: #333338 !important;
}
`;
    document.head.appendChild(style);

    const toolDots = {
        "Study Planner": "#8b5cf6",
        "My Notes": "#10b981",
        "Image Compressor": "#14b8a6",
        "Screen Recorder": "#ef4444"
    };

    function tagSidebarButtons() {
        const sidebar = document.querySelector(".sidebar");
        if (!sidebar) return;
        sidebar.querySelectorAll("button").forEach(function (btn) {
            const text = (btn.textContent || "").trim();
            if (/new chat/i.test(text)) {
                btn.classList.add("saarthi-new-chat-btn");
            }
            if (/clear history/i.test(text)) {
                btn.classList.add("saarthi-clear-history-btn");
            }
            if (toolDots[text]) {
                btn.style.setProperty(
                    "--saarthi-tool-dot", toolDots[text]
                );
            }
        });
    }

    tagSidebarButtons();
    setTimeout(tagSidebarButtons, 900);
    setTimeout(tagSidebarButtons, 2500);
})();

// =====================================================
// SETTINGS PANEL (Profile menu > Settings)
// =====================================================

(function () {
    // Voice on/off: wrap speech so the setting really applies.
    if (window.speechSynthesis && !window.__saarthiVoiceGate) {
        window.__saarthiVoiceGate = true;
        const speakBefore = speechSynthesis.speak.bind(speechSynthesis);
        speechSynthesis.speak = function (utterance) {
            // Pressing Play on a story video is an
            // explicit request for sound.
            if (!utterance.__saarthiStoryVoice &&
                    localStorage.getItem(
                        "saarthi_voice_enabled") === "off") {
                return;
            }
            speakBefore(utterance);
        };
    }

    const style = document.createElement("style");
    style.textContent = `
        #saarthi-settings-overlay {
            display: none; position: fixed; inset: 0; z-index: 10050;
            background: rgba(15, 23, 42, .55);
            align-items: center; justify-content: center; padding: 16px;
        }
        #saarthi-settings-overlay.open { display: flex; }
        .saarthi-settings-panel {
            width: min(440px, 94vw); max-height: 90vh; overflow: auto;
            background: #ffffff; color: #18181b; border-radius: 16px;
            padding: 20px; box-shadow: 0 24px 60px rgba(0,0,0,.35);
            font-family: Arial, sans-serif;
        }
        body.saarthi-dark .saarthi-settings-panel {
            background: #1c1c1f; color: #e4e4e7;
            border: 1px solid #333338;
        }
        .saarthi-settings-head {
            display: flex; align-items: center;
            justify-content: space-between; margin-bottom: 6px;
        }
        .saarthi-settings-head h2 { margin: 0; font-size: 20px; }
        .saarthi-settings-close {
            border: none; background: transparent; cursor: pointer;
            font-size: 20px; color: inherit; padding: 4px 8px;
        }
        .saarthi-settings-row {
            display: flex; align-items: center; gap: 12px;
            justify-content: space-between;
            padding: 14px 0; border-top: 1px solid #e4e4e7;
        }
        body.saarthi-dark .saarthi-settings-row {
            border-top-color: #333338;
        }
        .saarthi-settings-label { font-weight: 600; font-size: 15px; }
        .saarthi-settings-note {
            font-size: 12px; color: #71717a; margin-top: 2px;
        }
        .saarthi-settings-row select {
            max-width: 170px; padding: 8px 10px; border-radius: 9px;
            border: 1px solid #d4d4d8; background: inherit;
            color: inherit; cursor: pointer;
        }
        .saarthi-settings-switch {
            position: relative; width: 48px; height: 27px; flex: none;
            border: none; border-radius: 999px; cursor: pointer;
            background: #d4d4d8; transition: background .2s;
        }
        .saarthi-settings-switch::after {
            content: ""; position: absolute; top: 3px; left: 3px;
            width: 21px; height: 21px; border-radius: 50%;
            background: #ffffff; transition: left .2s;
            box-shadow: 0 1px 4px rgba(0,0,0,.3);
        }
        .saarthi-settings-switch.on { background: #2563eb; }
        .saarthi-settings-switch.on::after { left: 24px; }
        .saarthi-settings-btn {
            padding: 9px 14px; border-radius: 9px; cursor: pointer;
            border: 1px solid #d4d4d8; background: transparent;
            color: inherit; font-weight: 600;
        }
        .saarthi-settings-btn.danger {
            color: #dc2626; border-color: #fca5a5;
        }
        .saarthi-profile-box {
            display: flex; gap: 16px; align-items: center;
            padding: 16px; margin: 8px 0 4px; border-radius: 14px;
            background: #f4f4f5; border: 1px solid #e4e4e7;
        }
        body.saarthi-dark .saarthi-profile-box {
            background: #27272a; border-color: #3f3f46;
        }
        .saarthi-profile-photo {
            width: 84px; height: 84px; border-radius: 50%; flex: none;
            background: #52525b; color: #ffffff; overflow: hidden;
            display: flex; align-items: center; justify-content: center;
            font-size: 30px; font-weight: 700;
        }
        .saarthi-profile-photo img {
            width: 100%; height: 100%; object-fit: cover; display: block;
        }
        .saarthi-profile-info { min-width: 0; flex: 1; }
        .saarthi-profile-info input {
            width: 100%; box-sizing: border-box; padding: 9px 11px;
            border-radius: 9px; border: 1px solid #d4d4d8;
            background: #ffffff; color: #18181b; font-size: 16px;
            font-weight: 600; margin-bottom: 6px;
        }
        body.saarthi-dark .saarthi-profile-info input {
            background: #1c1c1f; color: #e4e4e7; border-color: #3f3f46;
        }
        .saarthi-profile-email {
            font-size: 13px; color: #71717a; word-break: break-all;
        }
        .saarthi-profile-meta {
            display: flex; gap: 8px; flex-wrap: wrap; margin-top: 8px;
        }
        .saarthi-profile-badge {
            font-size: 12px; font-weight: 700; padding: 4px 9px;
            border-radius: 999px; background: #dcfce7; color: #166534;
        }
        body.saarthi-dark .saarthi-profile-badge {
            background: #14532d; color: #bbf7d0;
        }
        .saarthi-profile-actions {
            display: flex; gap: 8px; flex-wrap: wrap; margin-top: 12px;
        }
        .saarthi-profile-actions .primary {
            background: #18181b; color: #ffffff; border-color: #18181b;
        }
        body.saarthi-dark .saarthi-profile-actions .primary {
            background: #e4e4e7; color: #18181b; border-color: #e4e4e7;
        }
        @media (max-width: 520px) {
            .saarthi-profile-box { flex-direction: column;
                text-align: center; }
            .saarthi-profile-meta, .saarthi-profile-actions {
                justify-content: center; }
        }
    `;
    document.head.appendChild(style);

    const overlay = document.createElement("div");
    overlay.id = "saarthi-settings-overlay";
    overlay.innerHTML =
        '<div class="saarthi-settings-panel" role="dialog" ' +
        'aria-label="Settings">' +
        '<div class="saarthi-settings-head"><h2>Settings</h2>' +
        '<button type="button" class="saarthi-settings-close" ' +
        'id="saarthi-settings-close" aria-label="Close">✕</button></div>' +

        '<div class="saarthi-profile-box">' +
        '<div class="saarthi-profile-photo" id="saarthi-set-photo">U</div>' +
        '<div class="saarthi-profile-info">' +
        '<input type="text" id="saarthi-set-name" ' +
        'placeholder="Your name" aria-label="Your name">' +
        '<div class="saarthi-profile-email" id="saarthi-set-email"></div>' +
        '<div class="saarthi-profile-meta">' +
        '<span class="saarthi-profile-badge">Free plan</span>' +
        '<span class="saarthi-profile-badge">Active</span></div>' +
        '<div class="saarthi-profile-actions">' +
        '<button type="button" class="saarthi-settings-btn primary" ' +
        'id="saarthi-set-photo-btn">Upload photo</button>' +
        '<button type="button" class="saarthi-settings-btn danger" ' +
        'id="saarthi-set-photo-remove">Remove photo</button>' +
        '<button type="button" class="saarthi-settings-btn" ' +
        'id="saarthi-set-name-save">Save name</button>' +
        '</div></div></div>' +
        '<input type="file" id="saarthi-set-photo-input" ' +
        'accept="image/*" style="display:none">' +

        '<div class="saarthi-settings-row"><div>' +
        '<div class="saarthi-settings-label">Dark Mode</div>' +
        '<div class="saarthi-settings-note">Dark screen for night use</div>' +
        '</div><button type="button" class="saarthi-settings-switch" ' +
        'id="saarthi-set-dark" aria-label="Dark Mode"></button></div>' +

        '<div class="saarthi-settings-row"><div>' +
        '<div class="saarthi-settings-label">Language</div>' +
        '<div class="saarthi-settings-note">Reply language</div></div>' +
        '<select id="saarthi-set-language"></select></div>' +

        '<div class="saarthi-settings-row"><div>' +
        '<div class="saarthi-settings-label">Voice</div>' +
        '<div class="saarthi-settings-note">Spoken replies on or off</div>' +
        '</div><button type="button" class="saarthi-settings-switch" ' +
        'id="saarthi-set-voice" aria-label="Voice"></button></div>' +

        '<div class="saarthi-settings-row"><div>' +
        '<div class="saarthi-settings-label">Notifications</div>' +
        '<div class="saarthi-settings-note" ' +
        'id="saarthi-set-notif-note">Reminder alerts</div></div>' +
        '<button type="button" class="saarthi-settings-btn" ' +
        'id="saarthi-set-notif">Enable</button></div>' +

        '<div class="saarthi-settings-row"><div>' +
        '<div class="saarthi-settings-label">Show Tools</div>' +
        '<div class="saarthi-settings-note">Tools section in sidebar</div>' +
        '</div><button type="button" class="saarthi-settings-switch" ' +
        'id="saarthi-set-tools" aria-label="Show Tools"></button></div>' +

        '<div class="saarthi-settings-row"><div>' +
        '<div class="saarthi-settings-label">Clear History</div>' +
        '<div class="saarthi-settings-note">Delete all saved chats</div>' +
        '</div><button type="button" ' +
        'class="saarthi-settings-btn danger" ' +
        'id="saarthi-set-clear">Clear</button></div>' +
        "</div>";
    document.body.appendChild(overlay);

    const darkSwitch = document.getElementById("saarthi-set-dark");
    const voiceSwitch = document.getElementById("saarthi-set-voice");
    const toolsSwitch = document.getElementById("saarthi-set-tools");
    const langSelect = document.getElementById("saarthi-set-language");
    const notifBtn = document.getElementById("saarthi-set-notif");
    const notifNote = document.getElementById("saarthi-set-notif-note");

    function setSwitch(el, on) {
        el.classList.toggle("on", !!on);
        el.setAttribute("aria-checked", on ? "true" : "false");
    }

    function applyDark(dark) {
        document.body.classList.toggle("saarthi-dark", dark);
        localStorage.setItem("saarthi_dark_mode", dark ? "yes" : "no");
        document.querySelectorAll("button").forEach(function (btn) {
            const text = btn.textContent || "";
            if (text.includes("Dark Mode") ||
                text.includes("Light Mode")) {
                btn.textContent = dark ?
                    "☀️ Light Mode" : "🌙 Dark Mode";
            }
        });
        setSwitch(darkSwitch, dark);
    }

    function fillLanguages() {
        const source = document.getElementById("saarthiVoiceLanguage");
        langSelect.innerHTML = "";
        if (source && source.options.length) {
            Array.from(source.options).forEach(function (option) {
                const copy = document.createElement("option");
                copy.value = option.value;
                copy.textContent = option.textContent;
                langSelect.appendChild(copy);
            });
        } else {
            [["auto", "Auto Detect"], ["hi-IN", "Hindi"],
             ["bho-IN", "Bhojpuri"], ["en-IN", "English"]]
                .forEach(function (item) {
                    const option = document.createElement("option");
                    option.value = item[0];
                    option.textContent = item[1];
                    langSelect.appendChild(option);
                });
        }
        langSelect.value =
            localStorage.getItem("saarthi_voice_language") || "auto";
        if (!langSelect.value) langSelect.value = "auto";
    }


    // ---- Profile (photo, name, email, plan) ----
    let profileMe = { name: "", email: "" };

    function profileKey(kind) {
        const id = (profileMe.email || profileMe.name || "guest")
            .toLowerCase();
        return "saarthi_profile_" + kind + "_" + id;
    }
    function profileName() {
        return localStorage.getItem(profileKey("name")) ||
            profileMe.name || "User";
    }
    function profilePhoto() {
        return localStorage.getItem(profileKey("photo")) || "";
    }
    function initials(name) {
        const parts = String(name || "User").trim().split(/\s+/);
        return ((parts[0] || "U")[0] +
            (parts[1] ? parts[1][0] : "")).toUpperCase();
    }
    function paintAvatar(el, name, photo) {
        if (!el) return;
        el.innerHTML = "";
        if (photo) {
            const img = document.createElement("img");
            img.src = photo;
            img.alt = name;
            el.appendChild(img);
        } else {
            el.textContent = initials(name);
        }
    }
    function applyProfile() {
        const name = profileName();
        const photo = profilePhoto();
        paintAvatar(document.getElementById("saarthi-avatar"), name, photo);
        paintAvatar(
            document.getElementById("saarthi-menu-avatar"), name, photo);
        paintAvatar(document.getElementById("saarthi-set-photo"), name, photo);
        ["saarthi-profile-name", "saarthi-menu-name"].forEach(function (id) {
            const el = document.getElementById(id);
            if (el) el.textContent = name;
        });
        // Keep the welcome greeting in sync with the
        // logged-in / Settings profile name.
        document.querySelectorAll(".saarthi-welcome-name")
            .forEach(function (el) {
                const first = String(name || "").trim()
                    .split(/\s+/)[0];
                el.textContent = first && first !== "User" &&
                    first !== "Guest" ? "Hello, " + first : "Hello";
            });
        const emailEl = document.getElementById("saarthi-set-email");
        if (emailEl) {
            emailEl.textContent = profileMe.email || "Guest account";
        }
        const menuEmail = document.getElementById("saarthi-menu-email");
        if (menuEmail) menuEmail.textContent = profileMe.email || "";
        const nameInput = document.getElementById("saarthi-set-name");
        if (nameInput && document.activeElement !== nameInput) {
            nameInput.value = name;
        }
        const photoBtn = document.getElementById("saarthi-set-photo-btn");
        if (photoBtn) {
            photoBtn.textContent = photo ? "Change photo" : "Upload photo";
        }
        const removeBtn =
            document.getElementById("saarthi-set-photo-remove");
        if (removeBtn) removeBtn.style.display = photo ? "" : "none";
        if (window.rememberSaarthiAccount && profileMe.email) {
            window.rememberSaarthiAccount(name, profileMe.email, photo);
        }
    }
    window.applySaarthiProfile = applyProfile;

    function loadProfileMe() {
        if (window.__saarthiMe) {
            profileMe = window.__saarthiMe;
            applyProfile();
        }
        fetch("/me")
            .then(function (res) { return res.json(); })
            .then(function (data) {
                profileMe = {
                    name: data.name || "User",
                    email: data.email || ""
                };
                window.__saarthiMe = profileMe;
                applyProfile();
            })
            .catch(function () { applyProfile(); });
    }
    loadProfileMe();

    const photoInput = document.getElementById("saarthi-set-photo-input");
    document.getElementById("saarthi-set-photo-btn")
        .addEventListener("click", function () { photoInput.click(); });
    photoInput.addEventListener("change", function () {
        const file = photoInput.files && photoInput.files[0];
        photoInput.value = "";
        if (!file) return;
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = function () {
            const size = Math.min(img.width, img.height);
            const canvas = document.createElement("canvas");
            canvas.width = 256;
            canvas.height = 256;
            canvas.getContext("2d").drawImage(
                img, (img.width - size) / 2, (img.height - size) / 2,
                size, size, 0, 0, 256, 256);
            URL.revokeObjectURL(url);
            try {
                localStorage.setItem(profileKey("photo"),
                    canvas.toDataURL("image/jpeg", 0.85));
            } catch (error) {
                alert("Photo is too large to save.");
                return;
            }
            applyProfile();
        };
        img.onerror = function () {
            URL.revokeObjectURL(url);
            alert("Please choose a valid image.");
        };
        img.src = url;
    });
    document.getElementById("saarthi-set-photo-remove")
        .addEventListener("click", function () {
            localStorage.removeItem(profileKey("photo"));
            applyProfile();
        });
    function saveProfileName() {
        const value = document.getElementById("saarthi-set-name")
            .value.trim();
        if (!value) return;
        localStorage.setItem(profileKey("name"), value);
        applyProfile();
    }
    document.getElementById("saarthi-set-name-save")
        .addEventListener("click", saveProfileName);
    document.getElementById("saarthi-set-name")
        .addEventListener("keydown", function (event) {
            if (event.key === "Enter") saveProfileName();
        });

    function refresh() {
        setSwitch(darkSwitch,
            document.body.classList.contains("saarthi-dark"));
        setSwitch(voiceSwitch,
            localStorage.getItem("saarthi_voice_enabled") !== "off");
        setSwitch(toolsSwitch,
            localStorage.getItem("saarthi_tools_hidden") !== "1");
        fillLanguages();
        if (!("Notification" in window)) {
            notifNote.textContent = "Not supported in this browser";
            notifBtn.disabled = true;
        } else if (Notification.permission === "granted") {
            notifNote.textContent = "Notifications are on";
            notifBtn.textContent = "On";
            notifBtn.disabled = true;
        } else if (Notification.permission === "denied") {
            notifNote.textContent =
                "Blocked in browser site settings";
            notifBtn.textContent = "Blocked";
            notifBtn.disabled = true;
        } else {
            notifNote.textContent = "Reminder alerts";
            notifBtn.textContent = "Enable";
            notifBtn.disabled = false;
        }
    }

    darkSwitch.addEventListener("click", function () {
        applyDark(!document.body.classList.contains("saarthi-dark"));
    });

    langSelect.addEventListener("change", function () {
        localStorage.setItem("saarthi_voice_language", langSelect.value);
        const source = document.getElementById("saarthiVoiceLanguage");
        if (source) {
            source.value = langSelect.value;
            source.dispatchEvent(new Event("change"));
        }
    });

    voiceSwitch.addEventListener("click", function () {
        const on =
            localStorage.getItem("saarthi_voice_enabled") === "off";
        localStorage.setItem("saarthi_voice_enabled", on ? "on" : "off");
        if (!on && window.speechSynthesis) speechSynthesis.cancel();
        setSwitch(voiceSwitch, on);
    });

    toolsSwitch.addEventListener("click", function () {
        const showTools =
            localStorage.getItem("saarthi_tools_hidden") === "1";
        const toggle = document.getElementById("saarthi-tools-toggle");
        if (toggle) {
            toggle.click();
        } else {
            localStorage.setItem(
                "saarthi_tools_hidden", showTools ? "0" : "1");
        }
        setSwitch(toolsSwitch, showTools);
    });

    notifBtn.addEventListener("click", function () {
        if (!("Notification" in window)) return;
        Notification.requestPermission().then(function (result) {
            localStorage.setItem(
                "saarthi_notifications",
                result === "granted" ? "on" : "off");
            refresh();
        });
    });

    document.getElementById("saarthi-set-clear")
        .addEventListener("click", function () {
            overlay.classList.remove("open");
            if (window.clearHistory) window.clearHistory();
        });

    document.getElementById("saarthi-settings-close")
        .addEventListener("click", function () {
            overlay.classList.remove("open");
        });
    overlay.addEventListener("click", function (event) {
        if (event.target === overlay) {
            overlay.classList.remove("open");
        }
    });
    document.addEventListener("keydown", function (event) {
        if (event.key === "Escape") {
            overlay.classList.remove("open");
        }
    });

    window.openSaarthiSettings = function () {
        loadProfileMe();
        refresh();
        overlay.classList.add("open");
    };
})();


// =====================================================
// ACCOUNT PAGE (Log out / Switch account) + HELP
// Log out never happens directly: it opens this page.
// =====================================================

(function () {
    const ACCOUNTS_KEY = "saarthi_saved_accounts";

    const style = document.createElement("style");
    style.textContent = `
        .saarthi-modal-overlay {
            display: none; position: fixed; inset: 0; z-index: 10060;
            background: rgba(15, 23, 42, .55);
            align-items: center; justify-content: center; padding: 16px;
        }
        .saarthi-modal-overlay.open { display: flex; }
        .saarthi-modal-panel {
            width: min(460px, 94vw); max-height: 90vh; overflow: auto;
            background: #ffffff; color: #18181b; border-radius: 16px;
            padding: 20px; box-shadow: 0 24px 60px rgba(0,0,0,.35);
            font-family: Arial, sans-serif;
        }
        body.saarthi-dark .saarthi-modal-panel {
            background: #1c1c1f; color: #e4e4e7;
            border: 1px solid #333338;
        }
        .saarthi-modal-head {
            display: flex; align-items: center;
            justify-content: space-between; margin-bottom: 10px;
        }
        .saarthi-modal-head h2 { margin: 0; font-size: 20px; }
        .saarthi-modal-close {
            border: none; background: transparent; cursor: pointer;
            font-size: 20px; color: inherit; padding: 4px 8px;
        }
        .saarthi-account-current {
            display: flex; gap: 14px; align-items: center;
            padding: 16px; border-radius: 14px;
            background: #f4f4f5; border: 1px solid #e4e4e7;
        }
        body.saarthi-dark .saarthi-account-current {
            background: #27272a; border-color: #3f3f46;
        }
        .saarthi-account-avatar {
            width: 60px; height: 60px; border-radius: 50%; flex: none;
            background: #52525b; color: #ffffff; overflow: hidden;
            display: flex; align-items: center; justify-content: center;
            font-size: 22px; font-weight: 700;
        }
        .saarthi-account-avatar.small {
            width: 42px; height: 42px; font-size: 16px;
        }
        .saarthi-account-avatar img {
            width: 100%; height: 100%; object-fit: cover; display: block;
        }
        .saarthi-account-name { font-size: 17px; font-weight: 700; }
        .saarthi-account-email {
            font-size: 13px; color: #71717a; word-break: break-all;
        }
        .saarthi-account-badge {
            display: inline-block; margin-top: 6px; font-size: 12px;
            font-weight: 700; padding: 3px 9px; border-radius: 999px;
            background: #dcfce7; color: #166534;
        }
        body.saarthi-dark .saarthi-account-badge {
            background: #14532d; color: #bbf7d0;
        }
        .saarthi-modal-section {
            margin: 18px 0 8px; font-size: 13px; font-weight: 700;
            letter-spacing: .06em; text-transform: uppercase;
            color: #71717a;
        }
        .saarthi-account-row {
            display: flex; gap: 12px; align-items: center; width: 100%;
            box-sizing: border-box; text-align: left; cursor: pointer;
            padding: 11px 12px; border-radius: 12px; margin-bottom: 8px;
            border: 1px solid #e4e4e7; background: transparent;
            color: inherit; font-family: inherit;
        }
        .saarthi-account-row:hover { background: #f4f4f5; }
        body.saarthi-dark .saarthi-account-row { border-color: #3f3f46; }
        body.saarthi-dark .saarthi-account-row:hover {
            background: #27272a;
        }
        .saarthi-account-row .grow { flex: 1; min-width: 0; }
        .saarthi-account-note {
            font-size: 12px; color: #71717a; margin: 4px 0 0;
        }
        .saarthi-modal-btn {
            display: block; width: 100%; box-sizing: border-box;
            padding: 12px; border-radius: 11px; cursor: pointer;
            border: 1px solid #d4d4d8; background: transparent;
            color: inherit; font-weight: 700; font-size: 15px;
            margin-top: 10px; font-family: inherit;
        }
        .saarthi-modal-btn.primary {
            background: #18181b; color: #ffffff; border-color: #18181b;
        }
        body.saarthi-dark .saarthi-modal-btn.primary {
            background: #e4e4e7; color: #18181b; border-color: #e4e4e7;
        }
        .saarthi-modal-btn.danger {
            color: #dc2626; border-color: #fca5a5;
        }
        .saarthi-help-block { padding: 12px 0;
            border-top: 1px solid #e4e4e7; }
        body.saarthi-dark .saarthi-help-block {
            border-top-color: #333338;
        }
        .saarthi-help-block h3 { margin: 0 0 8px; font-size: 16px; }
        .saarthi-help-block p, .saarthi-help-block li {
            font-size: 14px; line-height: 1.55; color: inherit;
        }
        .saarthi-help-block ul { margin: 0; padding-left: 18px; }
        .saarthi-help-block code {
            background: #f4f4f5; border: 1px solid #e4e4e7;
            border-radius: 6px; padding: 1px 6px; font-size: 13px;
        }
        body.saarthi-dark .saarthi-help-block code {
            background: #27272a; border-color: #3f3f46;
        }
        .saarthi-help-footer {
            position: sticky; bottom: -20px; display: flex;
            flex-wrap: wrap; gap: 8px; margin: 16px -20px -20px;
            padding: 14px 20px; background: #ffffff;
            border-top: 1px solid #e4e4e7;
        }
        body.saarthi-dark .saarthi-help-footer {
            background: #1c1c1f; border-top-color: #333338;
        }
        .saarthi-help-action {
            flex: 1 1 auto; padding: 10px 14px; cursor: pointer;
            border: 1px solid #d4d4d8; border-radius: 999px;
            background: #f4f4f5; color: inherit;
            font-size: 14px; font-weight: 700; font-family: inherit;
        }
        .saarthi-help-action:hover { background: #e4e4e7; }
        body.saarthi-dark .saarthi-help-action {
            background: #27272a; border-color: #3f3f46;
        }
        body.saarthi-dark .saarthi-help-action:hover {
            background: #3f3f46;
        }
        .saarthi-help-block li { margin-bottom: 6px; }
        .saarthi-help-version {
            text-align: center; font-size: 12px; color: #71717a;
            padding-top: 14px;
        }
        #saarthi-help-overlay .saarthi-modal-panel {
            width: min(640px, 96vw);
        }
        .saarthi-help-search {
            width: 100%; box-sizing: border-box; padding: 11px 14px;
            border: 1px solid #d4d4d8; border-radius: 12px;
            font-size: 15px; font-family: inherit; margin: 4px 0 6px;
            background: transparent; color: inherit; outline: none;
        }
        .saarthi-help-search:focus { border-color: #71717a; }
        body.saarthi-dark .saarthi-help-search {
            border-color: #3f3f46;
        }
        .saarthi-help-example {
            display: inline-block; margin: 4px 6px 2px 0;
            padding: 6px 11px; border-radius: 999px; cursor: pointer;
            border: 1px solid #d4d4d8; background: #f4f4f5;
            color: inherit; font-size: 13px; font-family: inherit;
            text-align: left;
        }
        .saarthi-help-example:hover { background: #e4e4e7; }
        body.saarthi-dark .saarthi-help-example {
            background: #27272a; border-color: #3f3f46;
        }
        body.saarthi-dark .saarthi-help-example:hover {
            background: #3f3f46;
        }
        .saarthi-help-tip {
            font-size: 13px; color: #71717a; margin: 0 0 4px;
        }
        .saarthi-help-empty {
            display: none; text-align: center; padding: 18px 0;
            font-size: 14px; color: #71717a;
        }
    `;
    document.head.appendChild(style);

    function loadAccounts() {
        try {
            const list = JSON.parse(
                localStorage.getItem(ACCOUNTS_KEY) || "[]");
            return Array.isArray(list) ? list : [];
        } catch (error) {
            return [];
        }
    }
    function saveAccounts(list) {
        try {
            localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(list));
        } catch (error) { /* photo may be large; keep going */ }
    }
    function storedProfile(email, kind) {
        return localStorage.getItem(
            "saarthi_profile_" + kind + "_" +
            String(email || "").toLowerCase()) || "";
    }

    // Remember every logged-in account for Switch account.
    window.rememberSaarthiAccount = function (name, email, photo) {
        if (!email) return;
        const list = loadAccounts().filter(function (account) {
            return account.email.toLowerCase() !==
                String(email).toLowerCase();
        });
        list.unshift({
            name: name || storedProfile(email, "name") || "User",
            email: email,
            photo: photo || storedProfile(email, "photo") || "",
            lastUsed: Date.now()
        });
        saveAccounts(list.slice(0, 8));
    };

    let currentMe = { name: "", email: "" };
    function refreshMe(done) {
        if (window.__saarthiMe) currentMe = window.__saarthiMe;
        fetch("/me")
            .then(function (res) { return res.json(); })
            .then(function (data) {
                currentMe = {
                    name: data.name || "User",
                    email: data.email || ""
                };
                window.__saarthiMe = currentMe;
                if (currentMe.email) {
                    window.rememberSaarthiAccount(
                        storedProfile(currentMe.email, "name") ||
                            currentMe.name,
                        currentMe.email,
                        storedProfile(currentMe.email, "photo"));
                }
                if (done) done();
            })
            .catch(function () { if (done) done(); });
    }
    refreshMe();

    function initials(name) {
        const parts = String(name || "User").trim().split(/\s+/);
        return ((parts[0] || "U")[0] +
            (parts[1] ? parts[1][0] : "")).toUpperCase();
    }
    function avatarHtml(name, photo, small) {
        const cls = "saarthi-account-avatar" + (small ? " small" : "");
        if (photo) {
            return '<span class="' + cls + '"><img alt=""></span>';
        }
        return '<span class="' + cls + '">' + initials(name) + "</span>";
    }
    function paintPhotos(root, accounts) {
        root.querySelectorAll("[data-photo-email]").forEach(
            function (el) {
                const account = accounts.find(function (item) {
                    return item.email === el.dataset.photoEmail;
                });
                const img = el.querySelector("img");
                if (account && account.photo && img) {
                    img.src = account.photo;
                }
            });
    }
    function escapeHtml(text) {
        const div = document.createElement("div");
        div.textContent = text || "";
        return div.innerHTML;
    }

    // ---- Account page ----
    const accountOverlay = document.createElement("div");
    accountOverlay.className = "saarthi-modal-overlay";
    accountOverlay.id = "saarthi-account-overlay";
    document.body.appendChild(accountOverlay);

    function renderAccount() {
        const name = storedProfile(currentMe.email, "name") ||
            currentMe.name || "User";
        const photo = storedProfile(currentMe.email, "photo");
        const accounts = loadAccounts();
        const others = accounts.filter(function (account) {
            return account.email.toLowerCase() !==
                String(currentMe.email || "").toLowerCase();
        });

        let switchHtml = "";
        if (others.length) {
            switchHtml = others.map(function (account) {
                return '<button type="button" ' +
                    'class="saarthi-account-row" data-switch-email="' +
                    escapeHtml(account.email) + '">' +
                    '<span data-photo-email="' +
                    escapeHtml(account.email) + '">' +
                    avatarHtml(account.name, account.photo, true) +
                    '</span><span class="grow">' +
                    '<span class="saarthi-account-name">' +
                    escapeHtml(account.name) + "</span><br>" +
                    '<span class="saarthi-account-email">' +
                    escapeHtml(account.email) + "</span></span>" +
                    "<span>›</span></button>";
            }).join("");
        } else {
            switchHtml = '<p class="saarthi-account-note">' +
                "No other saved account yet. Add another account " +
                "below and it will appear here for quick switching.</p>";
        }

        accountOverlay.innerHTML =
            '<div class="saarthi-modal-panel" role="dialog" ' +
            'aria-label="Account">' +
            '<div class="saarthi-modal-head"><h2>Account</h2>' +
            '<button type="button" class="saarthi-modal-close" ' +
            'data-close aria-label="Close">✕</button></div>' +
            '<div class="saarthi-account-current">' +
            '<span data-photo-email="' + escapeHtml(currentMe.email) +
            '">' + avatarHtml(name, photo, false) + "</span>" +
            "<div><div class=\"saarthi-account-name\">" +
            escapeHtml(name) + "</div>" +
            '<div class="saarthi-account-email">' +
            escapeHtml(currentMe.email || "Guest account") + "</div>" +
            '<span class="saarthi-account-badge">' +
            (currentMe.email ? "Signed in" : "Guest") +
            " · Free plan</span></div></div>" +

            '<div class="saarthi-modal-section">Switch account</div>' +
            switchHtml +
            '<p class="saarthi-account-note">Switching opens the ' +
            "login page with the email filled in. For safety, the " +
            "password is still needed.</p>" +
            '<button type="button" class="saarthi-modal-btn" ' +
            'id="saarthi-account-add">＋ Add another account</button>' +

            '<div class="saarthi-modal-section">Session</div>' +
            '<button type="button" class="saarthi-modal-btn danger" ' +
            'id="saarthi-account-logout">Log out</button>' +
            '<button type="button" class="saarthi-modal-btn" ' +
            'data-close>Stay signed in</button>' +
            "</div>";

        const current = [{ email: currentMe.email, photo: photo }];
        paintPhotos(accountOverlay, current.concat(accounts));

        accountOverlay.querySelectorAll("[data-close]")
            .forEach(function (btn) {
                btn.addEventListener("click", function () {
                    accountOverlay.classList.remove("open");
                });
            });
        accountOverlay.querySelectorAll("[data-switch-email]")
            .forEach(function (btn) {
                btn.addEventListener("click", function () {
                    const email = btn.dataset.switchEmail;
                    try {
                        localStorage.setItem(
                            "saarthi_login_email_prefill", email);
                    } catch (error) { /* ignore */ }
                    window.location.href = "/login?email=" +
                        encodeURIComponent(email);
                });
            });
        document.getElementById("saarthi-account-add")
            .addEventListener("click", function () {
                window.location.href = "/register";
            });
        document.getElementById("saarthi-account-logout")
            .addEventListener("click", function () {
                window.location.href = "/logout";
            });
    }

    window.openSaarthiAccount = function () {
        renderAccount();
        accountOverlay.classList.add("open");
        refreshMe(renderAccount);
    };
    accountOverlay.addEventListener("click", function (event) {
        if (event.target === accountOverlay) {
            accountOverlay.classList.remove("open");
        }
    });

    // ---- Help ----
    // English by default. The Translate button at the
    // bottom switches the whole Help to Hindi and back.
    // Listen reads the Help aloud in English or Hindi.
    // Every example chip fills the chat box when tapped;
    // the search box filters the sections.
    const HELP_SECTIONS = [
        ["Chat", "बातचीत", [
            ["Ask in any language. The reply comes in the same language as your question.",
             "किसी भी भाषा में पूछें — हिंदी, अंग्रेज़ी, भोजपुरी या हिंग्लिश। जवाब उसी भाषा में मिलेगा।",
             "Explain photosynthesis in simple words"],
            ["Ask for today's date, day and time.",
             "आज की तारीख, दिन और समय पूछें।",
             "What is today's date and day?"],
            ["Get live weather for any city, town or village.",
             "किसी भी शहर, कस्बे या गाँव का ताज़ा मौसम जानें।",
             "What is the weather in Muzaffarpur today?"],
            ["Get the latest news, results and official sample-paper links from web search.",
             "वेब खोज से ताज़ा खबरें, परिणाम और सैंपल पेपर के आधिकारिक लिंक पाएँ।",
             "Give the official CBSE class 10 maths sample paper link"],
            ["Saarthi remembers your facts, such as your favourite subject, village and name. Just say them in normal chat.",
             "सारथी आपकी बातें याद रखता है, जैसे आपका पसंदीदा विषय, गाँव और नाम। बस सामान्य बातचीत में बता दें।",
             "My favourite subject is Maths"]
        ]],
        ["Image and Video", "तस्वीर और वीडियो", [
            ["Ask for an image and it is created for you, with no name or watermark on it.",
             "तस्वीर माँगें और वह आपके लिए बन जाएगी, उस पर कोई नाम या वॉटरमार्क नहीं होगा।",
             "Create a picture for my phone"],
            ["Create an animated video, then play and download it.",
             "एनिमेटेड वीडियो बनाएँ, फिर उसे चलाकर देखें और डाउनलोड करें।",
             "Make an animated video of a snake"],
            ["Create a story video. Write a story and the characters speak it. Put a colon after each name, like Rahul: ...",
             "कहानी का वीडियो बनाएँ। कहानी लिखें और किरदार उसे बोलकर सुनाएँगे। हर नाम के बाद कोलन लगाएँ, जैसे राहुल: ...",
             "Make an animated story video: The sun rose over the village. Rahul: Priya, let us go to the field. Priya: Yes Rahul, the weather is very nice today. In the evening both returned home."]
        ]],
        ["Make Files", "फ़ाइल बनाएँ", [
            ["Ask for a PDF, PPT, Excel file or report. A file card appears; click it to open and download the file.",
             "PDF, PPT, Excel फ़ाइल या रिपोर्ट माँगें। एक फ़ाइल कार्ड आएगा; उसे खोलने और डाउनलोड करने के लिए उस पर क्लिक करें।",
             "Make a PDF on cyber security"],
            ["Every PPT comes in a fresh design.",
             "हर PPT एक नए डिज़ाइन में बनती है।",
             "Make a PPT on Smart Anaj Rakshak"],
            ["Make Excel tables, marks sheets and accounts, exactly as you ask.",
             "Excel में तालिका, अंकों की शीट और हिसाब बनाएँ, बिल्कुल जैसा आप कहें।",
             "Make an Excel sheet of student marks"],
            ["Reports and Word files can also be made.",
             "रिपोर्ट और Word फ़ाइल भी बनाई जा सकती है।",
             "Make a report on AI"]
        ]],
        ["PDF Tools", "PDF के काम", [
            ["Merge PDFs. Choose PDF files from the + button, select two or more, then write: merge these PDFs.",
             "PDF जोड़ें। + बटन से PDF फ़ाइलें चुनें, दो या अधिक चुनें, फिर लिखें: Merge these PDFs।",
             "Merge these PDFs"],
            ["Edit a line in a PDF. Select one PDF and say which line to change and what to write instead.",
             "PDF की कोई पंक्ति बदलें। एक PDF चुनें और बताएँ कि कौन-सी पंक्ति बदलनी है और उसकी जगह क्या लिखना है।",
             "In this PDF, replace Introduction to Cybersecurity with only Cybersecurity"]
        ]],
        ["Photo Tools", "फ़ोटो के काम", [
            ["Edit a photo. Select a photo from the + button, then write what to change. Click the edited photo to see it large, copy, download or crop it.",
             "फ़ोटो बदलें। + बटन से फ़ोटो चुनें, फिर लिखें कि क्या बदलना है। बदली हुई फ़ोटो पर क्लिक करके उसे बड़ा देखें, कॉपी करें, डाउनलोड करें या काटें।",
             "Make the background white"],
            ["Change the background to a place, or make the photo clearer and better.",
             "पृष्ठभूमि को किसी जगह जैसा बनाएँ, या फ़ोटो को साफ़ और बेहतर बनाएँ।",
             "Make this photo better"],
            ["Reduce a photo to a target size in KB or MB with the Image Compressor in TOOLS.",
             "TOOLS में Image Compressor से फ़ोटो का आकार KB या MB में घटाएँ।", ""]
        ]],
        ["Reminder and Voice", "रिमाइंडर और आवाज़", [
            ["Set a reminder. An alarm rings on time and Saarthi speaks the task. Allow notifications to get alerts when the page is closed.",
             "रिमाइंडर लगाएँ। समय पर अलार्म बजेगा और सारथी काम बोलकर बताएगा। पेज बंद होने पर भी सूचना पाने के लिए नोटिफिकेशन की अनुमति दें।",
             "Remind me in 2 minutes to drink water"],
            ["Set a reminder for tomorrow or any other day.",
             "कल या किसी और दिन के लिए रिमाइंडर लगाएँ।",
             "Remind me tomorrow at 7 in the morning to study maths"],
            ["Use Voice Chat to talk by speaking and hear the reply. The Listen button reads any reply aloud.",
             "Voice Chat से बोलकर बात करें और जवाब सुनें। Listen बटन किसी भी जवाब को बोलकर सुनाता है।", ""]
        ]],
        ["Study and Code", "पढ़ाई और कोड", [
            ["Make a quiz on any topic. The answers stay hidden until you check them.",
             "किसी भी विषय पर प्रश्नोत्तरी बनाएँ। उत्तर तब तक छिपे रहते हैं जब तक आप उन्हें न देखें।",
             "Make a maths quiz"],
            ["Run Python code in the chat and see the output.",
             "चैट में Python कोड चलाएँ और परिणाम देखें।",
             "Write Python code to print numbers from 1 to 10"],
            ["Plan your studies with Study Planner and save notes in My Notes. Both are in TOOLS.",
             "Study Planner से पढ़ाई की योजना बनाएँ और My Notes में नोट्स सहेजें। दोनों TOOLS में हैं।", ""]
        ]],
        ["Manage Chats", "चैट संभालें", [
            ["The sidebar has Pinned and Recents. Pin a chat to keep it at the top, and use Search chats to find old chats.",
             "साइडबार में Pinned और Recents हैं। किसी चैट को ऊपर रखने के लिए उसे पिन करें, और पुरानी चैट खोजने के लिए Search chats का उपयोग करें।", ""],
            ["Use the ⋮ menu on a message to Edit, Copy, Select or Share. Select many messages and share them together.",
             "किसी संदेश के ⋮ मेनू से Edit, Copy, Select या Share करें। कई संदेश चुनकर उन्हें एक साथ साझा करें।", ""],
            ["Record your screen with Screen Recorder in TOOLS.",
             "TOOLS में Screen Recorder से अपनी स्क्रीन रिकॉर्ड करें।", ""]
        ]],
        ["Settings and Profile", "सेटिंग और प्रोफ़ाइल", [
            ["In Settings, change your photo, name, language, voice, notifications and Dark Mode. Dark Mode is also in the + menu.",
             "Settings में अपनी फ़ोटो, नाम, भाषा, आवाज़, नोटिफिकेशन और Dark Mode बदलें। Dark Mode + मेनू में भी है।", ""],
            ["Log out opens the Account page, where you can add another account or switch accounts.",
             "Log out दबाने से Account पेज खुलता है, जहाँ आप दूसरा खाता जोड़ सकते हैं या खाता बदल सकते हैं।", ""],
            ["Forgot your password? On the login page, use Forgot password to set a new password with an email OTP, or use Login with OTP to log in without a password.",
             "पासवर्ड भूल गए? लॉगिन पेज पर Forgot password से ईमेल OTP द्वारा नया पासवर्ड बनाएँ, या Login with OTP से बिना पासवर्ड लॉगिन करें।", ""],
            ["The + button gives photo, PDF, video, web search, deep research, thinking and dark mode.",
             "+ बटन से फ़ोटो, PDF, वीडियो, वेब खोज, गहरी खोज, सोचने का मोड और डार्क मोड मिलता है।", ""]
        ]],
        ["Shortcuts", "शॉर्टकट", [
            ["Press Enter to send a message.",
             "संदेश भेजने के लिए Enter दबाएँ।", ""],
            ["If the page looks old, press Ctrl + Fn + F5 for a full refresh.",
             "यदि पेज पुराना लगे, तो पूरा रिफ़्रेश करने के लिए Ctrl + Fn + F5 दबाएँ।", ""]
        ]],
        ["Common Questions", "आम सवाल", [
            ["Does the answer look old? Press Ctrl + Fn + F5 once.",
             "क्या जवाब पुराना लग रहा है? एक बार Ctrl + Fn + F5 दबाएँ।", ""],
            ["Was the file not made? Write the topic with the format, like this example.",
             "क्या फ़ाइल नहीं बनी? विषय के साथ प्रारूप लिखें, जैसे इस उदाहरण में है।",
             "Make a PDF on AI"],
            ["Is the photo background not changing? Try again, or ask for a plain colour background.",
             "क्या फ़ोटो की पृष्ठभूमि नहीं बदल रही? फिर से कोशिश करें, या सादे रंग की पृष्ठभूमि माँगें।", ""],
            ["Want to change your name or photo? Open Settings from Profile.",
             "क्या आप अपना नाम या फ़ोटो बदलना चाहते हैं? Profile से Settings खोलें।", ""]
        ]]
    ];

    const helpOverlay = document.createElement("div");
    helpOverlay.className = "saarthi-modal-overlay";
    helpOverlay.id = "saarthi-help-overlay";
    document.body.appendChild(helpOverlay);

    let helpLanguage = "en";

    function stopHelpSpeech() {
        if (window.speechSynthesis) speechSynthesis.cancel();
    }
    function closeHelp() {
        stopHelpSpeech();
        helpOverlay.classList.remove("open");
    }

    function speakHelp(language) {
        if (!window.speechSynthesis ||
                typeof SpeechSynthesisUtterance === "undefined") {
            return;
        }
        stopHelpSpeech();
        const hindi = language === "hi";
        const lines = [hindi ? "मदद" : "Help"];
        HELP_SECTIONS.forEach(function (section) {
            lines.push(hindi ? section[1] : section[0]);
            section[2].forEach(function (item) {
                lines.push(hindi ? item[1] : item[0]);
            });
        });
        lines.forEach(function (line) {
            const utterance = new SpeechSynthesisUtterance(line);
            utterance.lang = hindi ? "hi-IN" : "en-IN";
            if (typeof pickSaarthiFemaleVoice === "function") {
                const voice = pickSaarthiFemaleVoice(utterance.lang);
                if (voice) utterance.voice = voice;
            }
            utterance.rate = 0.98;
            speechSynthesis.speak(utterance);
        });
    }

    function renderHelp() {
        const hindi = helpLanguage === "hi";
        let helpHtml =
            '<div class="saarthi-modal-panel" role="dialog" ' +
            'aria-label="Help">' +
            '<div class="saarthi-modal-head"><h2>' +
            (hindi ? "मदद" : "Help") + "</h2>" +
            '<button type="button" class="saarthi-modal-close" ' +
            'data-close aria-label="Close">✕</button></div>' +
            '<input type="search" class="saarthi-help-search" ' +
            'id="saarthi-help-search" placeholder="' +
            (hindi ? "मदद में खोजें" : "Search help") + '">' +
            '<p class="saarthi-help-tip">' +
            (hindi
                ? "किसी भी उदाहरण पर क्लिक करें, वह चैट बॉक्स में भर जाएगा।"
                : "Click any example and it will fill the chat box.") +
            "</p>";

        HELP_SECTIONS.forEach(function (section) {
            helpHtml += '<div class="saarthi-help-block" ' +
                "data-help-section><h3>" +
                escapeHtml(hindi ? section[1] : section[0]) +
                "</h3><ul>";
            section[2].forEach(function (item) {
                const searchable = (item[0] + " " + item[1] + " " +
                    (item[2] || "")).toLowerCase();
                helpHtml += '<li data-help-item data-help-search="' +
                    escapeHtml(searchable) + '">' +
                    escapeHtml(hindi ? item[1] : item[0]);
                if (item[2]) {
                    helpHtml += '<br><button type="button" ' +
                        'class="saarthi-help-example" ' +
                        'data-help-example="' +
                        escapeHtml(item[2]) + '">' +
                        escapeHtml(item[2]) + "</button>";
                }
                helpHtml += "</li>";
            });
            helpHtml += "</ul></div>";
        });

        helpHtml +=
            '<div class="saarthi-help-empty" id="saarthi-help-empty">' +
            (hindi ? "कुछ नहीं मिला" : "Nothing found") + "</div>" +
            '<div class="saarthi-help-version">Saarthi AI · ' +
            (hindi
                ? "संस्करण 2.0 · आपका समझदार साथी"
                : "Version 2.0 · Your Intelligent Guide") +
            "</div>" +
            '<div class="saarthi-help-footer">' +
            '<button type="button" class="saarthi-help-action" ' +
            'id="saarthi-help-translate">' +
            (hindi ? "Translate to English" : "Translate to Hindi") +
            "</button>" +
            '<button type="button" class="saarthi-help-action" ' +
            'id="saarthi-help-listen-en">' +
            (hindi ? "अंग्रेज़ी में सुनें" : "Listen in English") +
            "</button>" +
            '<button type="button" class="saarthi-help-action" ' +
            'id="saarthi-help-listen-hi">' +
            (hindi ? "हिंदी में सुनें" : "Listen in Hindi") +
            "</button>" +
            '<button type="button" class="saarthi-help-action" ' +
            'id="saarthi-help-stop">' +
            (hindi ? "रोकें" : "Stop") +
            "</button></div></div>";
        helpOverlay.innerHTML = helpHtml;

        helpOverlay.querySelectorAll("[data-close]")
            .forEach(function (btn) {
                btn.addEventListener("click", closeHelp);
            });

        // Tap an example: fill the chat box, close help, focus.
        helpOverlay.querySelectorAll("[data-help-example]")
            .forEach(function (chip) {
                chip.addEventListener("click", function () {
                    const input = document.getElementById("message");
                    if (input) {
                        input.value = chip.dataset.helpExample;
                        input.dispatchEvent(
                            new Event("input", { bubbles: true }));
                        input.focus();
                    }
                    closeHelp();
                });
            });

        // Search filters items and hides empty sections.
        // It matches both English and Hindi text.
        const helpSearch = helpOverlay.querySelector(
            "#saarthi-help-search");
        const helpEmpty = helpOverlay.querySelector(
            "#saarthi-help-empty");
        if (helpSearch) {
            helpSearch.addEventListener("input", function () {
                const query = helpSearch.value.trim().toLowerCase();
                let anyVisible = false;
                helpOverlay.querySelectorAll("[data-help-section]")
                    .forEach(function (section) {
                        let sectionVisible = false;
                        section.querySelectorAll("[data-help-item]")
                            .forEach(function (item) {
                                const match = !query ||
                                    (item.dataset.helpSearch || "")
                                        .indexOf(query) !== -1;
                                item.style.display =
                                    match ? "" : "none";
                                if (match) sectionVisible = true;
                            });
                        section.style.display =
                            sectionVisible ? "" : "none";
                        if (sectionVisible) anyVisible = true;
                    });
                if (helpEmpty) {
                    helpEmpty.style.display =
                        anyVisible ? "none" : "block";
                }
            });
        }

        const translateBtn = helpOverlay.querySelector(
            "#saarthi-help-translate");
        if (translateBtn) {
            translateBtn.addEventListener("click", function () {
                stopHelpSpeech();
                helpLanguage = hindi ? "en" : "hi";
                renderHelp();
                const panel = helpOverlay.querySelector(
                    ".saarthi-modal-panel");
                if (panel) panel.scrollTop = 0;
            });
        }
        const listenEn = helpOverlay.querySelector(
            "#saarthi-help-listen-en");
        if (listenEn) {
            listenEn.addEventListener("click", function () {
                speakHelp("en");
            });
        }
        const listenHi = helpOverlay.querySelector(
            "#saarthi-help-listen-hi");
        if (listenHi) {
            listenHi.addEventListener("click", function () {
                speakHelp("hi");
            });
        }
        const stopBtn = helpOverlay.querySelector(
            "#saarthi-help-stop");
        if (stopBtn) {
            stopBtn.addEventListener("click", stopHelpSpeech);
        }
    }
    renderHelp();

    helpOverlay.addEventListener("click", function (event) {
        if (event.target === helpOverlay) closeHelp();
    });

    window.openSaarthiHelp = function () {
        helpLanguage = "en";
        renderHelp();
        helpOverlay.classList.add("open");
    };

    document.addEventListener("keydown", function (event) {
        if (event.key === "Escape") {
            accountOverlay.classList.remove("open");
            closeHelp();
        }
    });
})();

// =====================================================
// BOT ACTION ROW: Copy, Listen and Download side by side
// =====================================================

(function () {
    const style = document.createElement("style");
    style.textContent =
        ".saarthi-action-row{display:flex;flex-wrap:wrap;" +
        "align-items:center;gap:8px;margin-top:10px}" +
        ".saarthi-action-row>.saarthi-copy-btn," +
        ".saarthi-action-row>.saarthi-download-btn," +
        ".saarthi-action-row>.saarthi-listen-wrap," +
        ".saarthi-action-row>.saarthi-menu-wrap{" +
        "margin:0!important;display:inline-flex!important;" +
        "align-items:center;vertical-align:middle}" +
        "@media (max-width:560px){" +
        ".saarthi-action-row{gap:6px}" +
        ".saarthi-action-row button{padding:6px 10px!important;" +
        "font-size:12px!important}}";
    document.head.appendChild(style);

    function organizeActionRows() {
        document.querySelectorAll(".message.bot").forEach(function (msg) {
            if (msg.dataset.actionRowDone) return;
            if (msg.classList.contains("typing")) return;
            if (msg.classList.contains("saarthi-welcome")) return;
            if (msg.classList.contains("saarthi-has-file-card")) {
                msg.dataset.actionRowDone = "1";
                return;
            }

            const copy = msg.querySelector(
                ":scope > .saarthi-copy-btn, " +
                ":scope > .saarthi-action-row > .saarthi-copy-btn");
            const listen = msg.querySelector(
                ":scope > .saarthi-listen-wrap, " +
                ":scope > .saarthi-action-row > .saarthi-listen-wrap");
            const download = msg.querySelector(
                ":scope > .saarthi-menu-wrap, " +
                ":scope > .saarthi-download-btn, " +
                ":scope > .saarthi-action-row > .saarthi-menu-wrap, " +
                ":scope > .saarthi-action-row > .saarthi-download-btn");
            const stamp = msg.querySelector(
                ":scope > .saarthi-msg-stamp");
            let row = msg.querySelector(":scope > .saarthi-action-row");

            if (!copy && !listen && !download && !row) return;

            if (!row) {
                row = document.createElement("div");
                row.className = "saarthi-action-row";
                const first = copy || listen || download;
                if (first) {
                    msg.insertBefore(row, first);
                } else if (stamp) {
                    msg.insertBefore(row, stamp);
                } else {
                    msg.appendChild(row);
                }
            }

            // Fixed order: Copy, Listen, Download.
            const ordered = [copy, listen, download]
                .filter(Boolean);
            const current = Array.from(row.children)
                .filter(function (item) {
                    return ordered.includes(item);
                });
            const inOrder = current.length === ordered.length &&
                current.every(function (item, index) {
                    return item === ordered[index];
                });
            if (!inOrder) {
                ordered.forEach(function (item) {
                    row.appendChild(item);
                });
            }

            // Keep the timestamp below the action row.
            if (stamp && stamp.parentElement === msg &&
                stamp !== msg.lastElementChild) {
                msg.appendChild(stamp);
            }
            if (copy && listen && download && inOrder &&
                    (!stamp ||
                     stamp === msg.lastElementChild)) {
                msg.dataset.actionRowDone = "1";
            }
        });
    }

    organizeActionRows();
    setInterval(organizeActionRows, 4000);
})();


// =====================================================
// WELCOME SCREEN: minimal greeting and suggestion pills
// Centered logo, big greeting, four small pills only.
// No Copy, Listen, Download or timestamp here.
// =====================================================

(function () {
    const style = document.createElement("style");
    style.textContent =
        ".saarthi-welcome{background:transparent!important;" +
        "border:none!important;box-shadow:none!important;" +
        "padding:8px 2px!important;max-width:820px;" +
        "margin-left:auto!important;margin-right:auto!important}" +
        ".saarthi-welcome .saarthi-copy-btn," +
        ".saarthi-welcome .saarthi-download-btn," +
        ".saarthi-welcome .saarthi-listen-wrap," +
        ".saarthi-welcome .saarthi-menu-wrap," +
        ".saarthi-welcome .saarthi-action-row," +
        ".saarthi-welcome .saarthi-msg-stamp," +
        ".saarthi-welcome .saarthi-file-fallback" +
        "{display:none!important}" +
        ".saarthi-welcome-card{text-align:center;" +
        "padding:72px 16px 40px}" +
        ".saarthi-welcome-logo{width:96px;height:96px;" +
        "border-radius:50%;margin:0 auto 26px;overflow:hidden;" +
        "display:flex;align-items:center;justify-content:center;" +
        "background:#ffffff;border:1px solid #e5e7eb;" +
        "color:#2563eb;font-size:38px;font-weight:800;" +
        "box-shadow:none;box-sizing:border-box;padding:8px}" +
        ".saarthi-welcome-logo img{width:100%;height:100%;" +
        "object-fit:contain;object-position:center;" +
        "image-rendering:auto;display:block}" +
        ".saarthi-welcome-name{font-size:38px;line-height:1.15;" +
        "font-weight:800;letter-spacing:-.02em;color:#111827;" +
        "margin:0 0 10px}" +
        ".saarthi-welcome-title{font-size:21px;line-height:1.35;" +
        "font-weight:500;color:#4b5563;margin:0 0 34px}" +
        ".saarthi-welcome-pills{display:flex;flex-wrap:wrap;" +
        "justify-content:center;gap:10px}" +
        ".saarthi-welcome-pill{background:transparent;" +
        "border:1px solid #e5e7eb;border-radius:999px;" +
        "padding:9px 18px;font-size:14px;font-weight:500;" +
        "color:#374151;cursor:pointer;font-family:inherit;" +
        "transition:border-color .15s,background .15s,color .15s}" +
        ".saarthi-welcome-pill:hover{border-color:#93c5fd;" +
        "background:#eff6ff;color:#1d4ed8}" +
        "body.saarthi-dark .saarthi-welcome-name{color:#f9fafb}" +
        "body.saarthi-dark .saarthi-welcome-title{color:#d4d4d8}" +
        "body.saarthi-dark .saarthi-welcome-pill{" +
        "border-color:#3f3f46;color:#e5e7eb}" +
        "body.saarthi-dark .saarthi-welcome-pill:hover{" +
        "border-color:#2563eb;background:#172554;color:#bfdbfe}" +
        "@media (max-width:560px){" +
        ".saarthi-welcome-card{padding:44px 8px 28px}" +
        ".saarthi-welcome-logo{width:84px;height:84px;" +
        "font-size:32px;margin-bottom:20px;padding:7px}" +
        ".saarthi-welcome-name{font-size:30px}" +
        ".saarthi-welcome-title{font-size:18px}" +
        ".saarthi-welcome-pill{padding:8px 14px;font-size:13.5px}}";
    document.head.appendChild(style);

    function escapeHtml(text) {
        return String(text || "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    function fillInput(text) {
        const input = document.getElementById("message");
        if (!input) return;
        input.value = text;
        input.focus();
        input.dispatchEvent(new Event("input", { bubbles: true }));
    }

    function sendPrompt(text) {
        fillInput(text);
        if (typeof sendMessage === "function") sendMessage();
    }

    function clickByText(words) {
        const buttons = document.querySelectorAll("button");
        for (const btn of buttons) {
            const label = (btn.innerText || "").trim();
            if (words.some(function (word) {
                    return label === word ||
                        label.startsWith(word);
                })) {
                btn.click();
                return true;
            }
        }
        return false;
    }

    function logoHtml() {
        const img = document.querySelector(
            ".header img, header img, .logo img");
        if (img && img.getAttribute("src")) {
            return '<img src="' +
                escapeHtml(img.getAttribute("src")) +
                '" alt="Saarthi AI">';
        }
        return "S";
    }

    const suggestions = [
        {
            title: "Talk to Saarthi",
            action: function () {
                if (!clickByText(["Voice Chat"])) {
                    sendPrompt("hello saarthi kaise ho");
                }
            }
        }
    ];

    function enhanceWelcome(msg, name) {
        if (!msg || msg.dataset.welcomeDone) return;
        msg.dataset.welcomeDone = "1";
        msg.dataset.stamped = "1";
        msg.dataset.streamDone = "yes";
        msg.classList.add("saarthi-welcome");

        const firstName = name
            ? String(name).trim().split(/\s+/)[0] : "";
        const greeting = firstName && firstName !== "Guest" &&
            firstName !== "User"
            ? "Hello, " + escapeHtml(firstName)
            : "Hello";

        msg.innerHTML =
            '<div class="saarthi-welcome-card">' +
            '<div class="saarthi-welcome-logo">' +
            logoHtml() + "</div>" +
            '<h1 class="saarthi-welcome-name">' +
            greeting + "</h1>" +
            '<p class="saarthi-welcome-title">' +
            "How can I help you today?</p>" +
            '<div class="saarthi-welcome-pills"></div>' +
            "</div>";

        const pills = msg.querySelector(".saarthi-welcome-pills");
        suggestions.forEach(function (item) {
            const pill = document.createElement("button");
            pill.type = "button";
            pill.className = "saarthi-welcome-pill";
            pill.textContent = item.title;
            pill.addEventListener("click", item.action);
            pills.appendChild(pill);
        });
    }

    function findWelcomeMessages() {
        return Array.from(
            document.querySelectorAll(".message.bot")
        ).filter(function (msg) {
            return !msg.dataset.welcomeDone &&
                (msg.innerText || "").includes("Welcome to Saarthi");
        });
    }

    function enhanceAll(name) {
        findWelcomeMessages().forEach(function (msg) {
            enhanceWelcome(msg, name);
        });
    }

    function currentName() {
        // Sidebar name first: it already reflects the
        // logged-in user and any Settings name change.
        const el = document.getElementById("saarthi-profile-name");
        const text = el ? el.innerText.trim() : "";
        if (text && text !== "User" && text !== "Guest") {
            return text;
        }
        if (window.__saarthiMe && window.__saarthiMe.name &&
                window.__saarthiMe.name !== "Guest" &&
                window.__saarthiMe.name !== "User") {
            return window.__saarthiMe.name;
        }
        return "";
    }

    function start() {
        const chatBox = document.getElementById("chat-box");
        if (!chatBox) return;

        // Show the welcome at once, then add the name
        // when /me answers, if it was not known yet.
        enhanceAll(currentName());
        fetch("/me")
            .then(function (res) { return res.json(); })
            .then(function (me) {
                const name = currentName() || (me && me.name);
                if (!name) return;
                document.querySelectorAll(
                    ".saarthi-welcome .saarthi-welcome-name"
                ).forEach(function (el) {
                    const first = String(name).trim()
                        .split(/\s+/)[0];
                    if (first && first !== "Guest" && first !== "User") {
                        el.textContent = "Hello, " + first;
                    }
                });
            })
            .catch(function () {});

        // New Chat inserts the welcome again; enhance it too.
        new MutationObserver(window.saarthiCoalesced(function () {
            enhanceAll(currentName());
        })).observe(chatBox, { childList: true });
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", start);
    } else {
        start();
    }
})();



// =====================================================
// BOT AVATAR HEADER: round logo + Saarthi AI name
// Every bot answer starts with a circular avatar beside
// the name, like a chat app. The welcome screen keeps
// its own big logo and gets no small header.
// =====================================================

(function () {
    if (!document.getElementById("saarthi-bot-avatar-style")) {
        const style = document.createElement("style");
        style.id = "saarthi-bot-avatar-style";
        style.textContent =
            ".saarthi-bot-head{display:flex;align-items:center;" +
            "gap:10px;margin:0 0 10px;padding:0;line-height:1.2;" +
            "font-size:15px;font-weight:700;color:#111827}" +
            ".saarthi-bot-head strong{font-size:15px;" +
            "font-weight:700}" +
            ".saarthi-bot-avatar{width:36px;height:36px;" +
            "flex:0 0 36px;border-radius:50%;overflow:hidden;" +
            "display:inline-flex;align-items:center;" +
            "justify-content:center;background:#ffffff;" +
            "border:1px solid rgba(15,23,42,.14);" +
            "box-shadow:none;box-sizing:border-box;padding:3px}" +
            ".saarthi-bot-avatar img{width:100%;height:100%;" +
            "object-fit:contain;object-position:center;" +
            "image-rendering:auto;display:block}" +
            "body.saarthi-dark .saarthi-bot-head{color:#f9fafb}" +
            "body.saarthi-dark .saarthi-bot-avatar{" +
            "background:#ffffff;" +
            "border-color:rgba(255,255,255,.22);" +
            "box-shadow:none}" +
            "body.saarthi-dark .saarthi-welcome-logo{" +
            "background:#ffffff;border-color:#3f3f46}" +
            "@media (max-width:560px){" +
            ".saarthi-bot-head{gap:8px;margin-bottom:8px;" +
            "font-size:14.5px}" +
            ".saarthi-bot-head strong{font-size:14.5px}" +
            ".saarthi-bot-avatar{width:32px;height:32px;" +
            "flex-basis:32px;padding:2px}}";
        document.head.appendChild(style);
    }

    // Used only if the header logo cannot be found.
    // An image keeps the letter out of copied text.
    const fallbackAvatar =
        "data:image/svg+xml;charset=utf-8," +
        encodeURIComponent(
            '<svg xmlns="http://www.w3.org/2000/svg" ' +
            'viewBox="0 0 64 64">' +
            '<defs><linearGradient id="g" x1="0" y1="0" ' +
            'x2="1" y2="1">' +
            '<stop offset="0" stop-color="#2563eb"/>' +
            '<stop offset="1" stop-color="#7c3aed"/>' +
            "</linearGradient></defs>" +
            '<circle cx="32" cy="32" r="32" fill="url(#g)"/>' +
            '<text x="32" y="43" font-family="Arial,sans-serif" ' +
            'font-size="30" font-weight="700" fill="#ffffff" ' +
            'text-anchor="middle">S</text></svg>'
        );

    function logoSource() {
        const img = document.querySelector(
            ".header img, header img, .logo img");
        if (img) {
            return img.getAttribute("src") || img.src || "";
        }
        return "";
    }

    function makeAvatar(source) {
        const avatar = document.createElement("span");
        avatar.className = "saarthi-bot-avatar";
        avatar.setAttribute("aria-hidden", "true");
        avatar.title = "Saarthi AI";
        const img = document.createElement("img");
        img.src = source || fallbackAvatar;
        img.alt = "";
        img.loading = "lazy";
        img.addEventListener("error", function () {
            if (img.src !== fallbackAvatar) {
                img.src = fallbackAvatar;
            }
        });
        avatar.appendChild(img);
        return avatar;
    }

    function decorateMessage(msg, source) {
        if (!msg || msg.dataset.avatarDone) return;
        if (msg.classList.contains("typing")) return;
        if (msg.classList.contains("saarthi-welcome")) return;
        if (msg.dataset.welcomeDone) return;
        if (msg.dataset.streaming) return;
        if (msg.querySelector(
                ".saarthi-welcome-card, .welcome")) return;

        let head = msg.querySelector(".bot-name");
        if (!head) {
            // Some bot messages (for example a generated
            // image) have no name line; add the full header.
            const content =
                msg.querySelector(".bot-content") || msg;
            head = document.createElement("p");
            head.className = "bot-name";
            const name = document.createElement("strong");
            name.textContent = "Saarthi AI";
            head.appendChild(name);
            content.insertBefore(head, content.firstChild);
        }

        head.classList.add("saarthi-bot-head");

        // Keep exactly one avatar, even after re-renders
        // or other decorators touch the message again.
        const avatars =
            head.querySelectorAll(".saarthi-bot-avatar");
        avatars.forEach(function (avatar, index) {
            if (index > 0) avatar.remove();
        });
        if (avatars.length) { msg.dataset.avatarDone = "1"; return; }

        if (!head.textContent.trim()) {
            const name = document.createElement("strong");
            name.textContent = "Saarthi AI";
            head.appendChild(name);
        }
        head.insertBefore(makeAvatar(source), head.firstChild);
        msg.dataset.avatarDone = "1";
    }

    let scheduled = false;

    function decorateAll(chatBox) {
        scheduled = false;
        const source = logoSource();
        chatBox.querySelectorAll(".message.bot")
            .forEach(function (msg) {
                decorateMessage(msg, source);
            });
    }

    function schedule(chatBox) {
        if (scheduled) return;
        scheduled = true;
        // Coalesce bursts of mutations from streaming
        // and the other message decorators.
        setTimeout(function () { decorateAll(chatBox); }, 300);
    }

    function start() {
        const chatBox = document.getElementById("chat-box");
        if (!chatBox) return;
        decorateAll(chatBox);
        new MutationObserver(function () {
            schedule(chatBox);
        }).observe(chatBox, { childList: true, subtree: true });
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", start);
    } else {
        start();
    }
})();
