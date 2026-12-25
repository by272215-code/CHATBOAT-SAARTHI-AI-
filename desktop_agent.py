import os
import shutil
import subprocess
import webbrowser
import re
import threading
import time
from pathlib import Path


APPS = {
    "vs code": "code",
    "vscode": "code",
    "chrome": "chrome",
    "edge": "msedge",
    "firefox": "firefox",
    "notepad": "notepad",
    "calculator": "calc",
    "paint": "mspaint",
    "camera": "microsoft.windows.camera:",
    "settings": "ms-settings:",
    "file explorer": "explorer",
    "explorer": "explorer",
    "word": "winword",
    "excel": "excel",
    "powerpoint": "powerpnt",
    "spotify": "spotify",
    "telegram": "telegram",
    "zoom": "zoom",
    "vlc": "vlc",
}

SITES = {
    "youtube": "https://www.youtube.com",
    "google": "https://www.google.com",
    "instagram": "https://www.instagram.com",
    "facebook": "https://www.facebook.com",
    "whatsapp": "https://web.whatsapp.com",
    "linkedin": "https://www.linkedin.com",
    "github": "https://github.com",
    "gmail": "https://mail.google.com",
    "mail": "https://mail.google.com",
    "email": "https://mail.google.com",
    "chatgpt": "https://chatgpt.com",
    "twitter": "https://x.com",
    "amazon": "https://www.amazon.in",
    "flipkart": "https://www.flipkart.com",
    "netflix": "https://www.netflix.com",
    "drive": "https://drive.google.com",
    "maps": "https://maps.google.com",
    "unstop": "https://unstop.com",
    "hackerrank": "https://www.hackerrank.com",
    "leetcode": "https://leetcode.com",
    "wikipedia": "https://www.wikipedia.org",
}

FOLDERS = {
    "desktop": Path.home() / "OneDrive" / "Desktop",
    "downloads": Path.home() / "Downloads",
    "documents": Path.home() / "OneDrive" / "Documents",
    "pictures": Path.home() / "OneDrive" / "Pictures",
}


def run_automation(command):
    text = command.strip().lower()
    text = text.replace(" fire ", " file ").replace("fire banao", "file banao")
    hindi_words = {
        "ओपन": "open", "खोलो": "open", "खोल": "open",
        "युटुब": "youtube", "यूट्यूब": "youtube",
        "क्रिएट": "create", "बनाओ": "banao",
        "फोल्डर": "folder", "फाइल": "file",
        "डेस्कटॉप": "desktop", "डाउनलोड": "downloads",
        "डॉक्यूमेंट": "documents", "पिक्चर": "pictures",
        "बैटरी": "battery", "स्क्रीनशॉट": "screenshot",
        "वॉल्यूम": "volume", "ब्राइटनेस": "brightness",
        "क्रोम": "chrome", "कैलकुलेटर": "calculator",
        "कैमरा": "camera", "इंस्टाग्राम": "instagram",
        "फेसबुक": "facebook", "व्हाट्सएप": "whatsapp",
        "गूगल": "google", "जीमेल": "gmail", "मेल": "mail",
        "नोटपैड": "notepad", "सेटिंग": "settings",
        "स्पॉटिफाई": "spotify", "टेलीग्राम": "telegram",
        "अमेज़न": "amazon", "फ्लिपकार्ट": "flipkart",
        "नेटफ्लिक्स": "netflix", "ड्राइव": "drive",
        "गिटहब": "github", "लिंक्डइन": "linkedin",
        "चैटजीपीटी": "chatgpt", "ट्विटर": "twitter",
        "नेम": "name", "इज": "is", "नाम": "naam", "है": "hai",
        "में": "me", "पर": "par", "ए": "a", "इन": "in", "ऑन": "on",
    }
    for hindi, english in hindi_words.items():
        text = text.replace(hindi, english)
    wants_open = "open" in text or "kholo" in text or "khol" in text

    if wants_open:
        for name, exe in APPS.items():
            if name in text:
                try:
                    subprocess.Popen([exe], shell=True)
                    return "Opened " + name.title() + "."
                except Exception:
                    return "Could not open " + name.title() + "."

        for name, url in SITES.items():
            if name in text:
                webbrowser.open(url)
                return "Opened " + name.title() + "."

    for name, folder in FOLDERS.items():
        if name in text:
            if not folder.exists():
                folder = Path.home() / name.title()
            if "show" in text or "dikhao" in text or "list" in text:
                try:
                    files = sorted(os.listdir(folder))[:20]
                    if not files:
                        return name.title() + " folder is empty."
                    return name.title() + " files:\n" + "\n".join(files)
                except Exception:
                    return "Could not read " + name.title() + " folder."
            if wants_open:
                os.startfile(folder)
                globals()["LAST_OPENED_FOLDER"] = folder
                return "Opened " + name.title() + " folder."

    if "battery" in text:
        try:
            result = subprocess.run(
                [
                    "powershell",
                    "-Command",
                    "(Get-CimInstance Win32_Battery).EstimatedChargeRemaining",
                ],
                capture_output=True,
                text=True,
                timeout=10,
            )
            level = result.stdout.strip()
            if level:
                return "Battery is at " + level + "%."
            return "Battery information is not available."
        except Exception:
            return "Could not check the battery."

    if "storage" in text or "space" in text:
        total, used, free = shutil.disk_usage("C:\\")
        return (
            "Storage: "
            + str(round(free / (1024 ** 3), 1))
            + " GB free out of "
            + str(round(total / (1024 ** 3), 1))
            + " GB."
        )

    if "screenshot" in text:
        try:
            from PIL import ImageGrab
            desktop = FOLDERS["desktop"]
            if not desktop.exists():
                desktop = Path.home() / "Desktop"
            path = desktop / "saarthi-screenshot.png"
            ImageGrab.grab().save(path)
            return "Screenshot saved on Desktop as saarthi-screenshot.png."
        except Exception:
            return "Could not take the screenshot."

    if "volume" in text or "mute" in text or "sound" in text:
        if "mute" in text or "band" in text:
            key = "[char]173"
            message = "Sound muted or unmuted."
        elif "down" in text or "kam" in text or "ghata" in text:
            key = "[char]174"
            message = "Volume decreased."
        else:
            key = "[char]175"
            message = "Volume increased."
        subprocess.run(["powershell", "-Command", "$w = New-Object -ComObject WScript.Shell; 1..5 | ForEach-Object { $w.SendKeys(" + key + ") }"], timeout=10)
        return message

    if "brightness" in text:
        level = 40 if ("down" in text or "kam" in text or "ghata" in text) else 80
        subprocess.run(["powershell", "-Command", "(Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods).WmiSetBrightness(1," + str(level) + ")"], timeout=10)
        return "Brightness set to " + str(level) + "%."

    if "remind" in text or "yaad" in text:
        match = re.search(r"(\d+)", text)
        amount = int(match.group(1)) if match else 5
        if "second" in text:
            delay, unit = amount, "seconds"
        elif "hour" in text or "ghanta" in text:
            delay, unit = amount * 3600, "hours"
        else:
            delay, unit = amount * 60, "minutes"
        def show_reminder():
            time.sleep(delay)
            subprocess.run(["powershell", "-Command", "Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show('Time is up. This is your Saarthi reminder.', 'Saarthi Reminder')"])
        threading.Thread(target=show_reminder, daemon=True).start()
        return "Reminder set for " + str(amount) + " " + unit + "."

    if ("create" in text or "banao" in text or "bana do" in text
            or "make" in text) and ("file" in text or "folder" in text):
        location = None

        drive_match = re.search(r"\b([a-z])\s+drive\b", text)
        if drive_match:
            location = Path(drive_match.group(1).upper() + ":\\")

        if location is None:
            for folder_name, folder_path in FOLDERS.items():
                if folder_name in text:
                    location = folder_path
                    if not location.exists():
                        location = Path.home() / folder_name.title()
                    sub_match = re.search(
                        folder_name + r"\s+(?:ke\s+)?(?:andar|me)\s+"
                        r"([a-z0-9 _-]+?)\s+folder\s+(?:me|ke andar)",
                        text
                    )
                    if sub_match:
                        location = location / sub_match.group(1).strip()
                    break

        if location is None:
            known = {
                "saarthi": Path.home() / "OneDrive" / "Desktop" / "Saarthi-AI",
                "home": Path.home(),
            }
            for key, path in known.items():
                if key in text:
                    location = path
                    break

        if location is None:
            location = globals().get("LAST_OPENED_FOLDER")
        if location is None:
            location = FOLDERS["desktop"]
            if not location.exists():
                location = Path.home() / "Desktop"

        name_match = re.search(
            r"(?:name is|naam hai|named)\s+([a-z0-9 _-]+)", text
        )
        if not name_match:
            name_match = re.search(
            r"([a-z0-9 _-]+?)\s+(?:naam|name)\s+(?:ki|ka|ke)?\s*(?:file|folder)",
            text
        )
        if not name_match:
            name_match = re.search(
                r"([a-z0-9 _-]+?)\s+(?:file|folder)\s+(?:banao|bana|create|make)",
                text
            )
        item_name = "new-file" if "file" in text else "new-folder"
        if name_match:
            item_name = name_match.group(1).strip()
            item_name = re.sub(
                r"\b(desktop|downloads|documents|pictures|drive|andar|me|par|create|make|banao|bana|do)\b",
                "",
                item_name
            ).strip(" -_")
            item_name = re.sub(r"^[a-z]\s+", "", item_name)
            if "folder" in item_name:
                item_name = item_name.split("folder")[-1].strip(" -_")
            if not item_name:
                item_name = "new-file" if "file" in text else "new-folder"

        try:
            location.mkdir(parents=True, exist_ok=True)
            if "folder" in text and "file" not in text:
                target = location / item_name
                target.mkdir(parents=True, exist_ok=True)
                return "Folder created: " + str(target)
            if "." not in item_name:
                item_name = item_name + ".txt"
            target = location / item_name
            target.touch(exist_ok=True)
            return "File created: " + str(target)
        except Exception:
            return "Could not create it there."

    return (
        "Automation Mode is ON. Try: open Chrome, open YouTube, "
        "open Downloads, battery, or storage."
    )
