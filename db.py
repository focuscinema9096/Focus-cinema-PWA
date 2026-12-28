import hashlib
import hmac
import os
import secrets
import sqlite3
from datetime import datetime, timezone

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(BASE_DIR, "data")
UPLOAD_DIR = os.path.join(DATA_DIR, "vault")
DB_PATH = os.path.join(DATA_DIR, "focus_cinema.db")


def utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def hash_passcode(passcode: str, salt: str = None) -> str:
    if salt is None:
        salt = secrets.token_hex(8)
    digest = hashlib.pbkdf2_hmac(
        "sha256", passcode.encode("utf-8"), salt.encode("utf-8"), 100_000
    ).hex()
    return f"{salt}${digest}"


def verify_passcode(passcode: str, stored: str) -> bool:
    try:
        salt, digest = stored.split("$", 1)
    except ValueError:
        return False
    candidate = hashlib.pbkdf2_hmac(
        "sha256", passcode.encode("utf-8"), salt.encode("utf-8"), 100_000
    ).hex()
    return hmac.compare_digest(candidate, digest)


def get_conn() -> sqlite3.Connection:
    os.makedirs(DATA_DIR, exist_ok=True)
    os.makedirs(UPLOAD_DIR, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    return conn


def init_db() -> None:
    conn = get_conn()
    cur = conn.cursor()

    cur.executescript(
        """
        CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            role TEXT NOT NULL CHECK(role IN ('main_admin', 'admin_manager', 'editor')),
            specialty TEXT DEFAULT '',
            passcode_hash TEXT NOT NULL,
            display_passcode TEXT DEFAULT '',
            active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS sessions (
            token TEXT PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS tasks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            editor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            client_name TEXT DEFAULT '',
            work_title TEXT NOT NULL,
            work_date TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'Assigned' CHECK(status IN ('Assigned', 'Editing Now', 'In Review', 'Completed', 'Delivered')),
            notes TEXT DEFAULT '',
            assigned_by TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS alerts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            type TEXT NOT NULL,
            message TEXT NOT NULL,
            editor_id TEXT DEFAULT '',
            editor_name TEXT DEFAULT '',
            task_id INTEGER DEFAULT NULL,
            is_read INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS salaries (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            editor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            month_num INTEGER NOT NULL,
            year_num INTEGER NOT NULL,
            monthly_salary INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'Pending' CHECK(status IN ('Received', 'Pending')),
            received_date TEXT DEFAULT '',
            updated_at TEXT NOT NULL,
            UNIQUE(editor_id, month_num, year_num)
        );

        CREATE TABLE IF NOT EXISTS clients (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            shoot_month INTEGER NOT NULL,
            shoot_year INTEGER NOT NULL,
            client_name TEXT NOT NULL,
            project_shoot TEXT DEFAULT '',
            shoot_date TEXT DEFAULT '',
            booking_date TEXT DEFAULT '',
            location TEXT DEFAULT '',
            deliverables TEXT DEFAULT '',
            fee INTEGER NOT NULL DEFAULT 0,
            advance INTEGER NOT NULL DEFAULT 0,
            payment_status TEXT NOT NULL DEFAULT 'Pending' CHECK(payment_status IN ('Paid', 'Advance', 'Pending')),
            shoot_status TEXT NOT NULL DEFAULT 'Scheduled' CHECK(shoot_status IN ('Scheduled', 'Shot Done', 'In Edit', 'Delivered')),
            bill_pdf_name TEXT DEFAULT '',
            bill_pdf_stored TEXT DEFAULT '',
            notes TEXT DEFAULT '',
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS pdf_vault (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            category TEXT NOT NULL DEFAULT 'Monthly Package',
            filename TEXT NOT NULL,
            stored_name TEXT NOT NULL,
            size_bytes INTEGER NOT NULL DEFAULT 0,
            uploaded_by TEXT NOT NULL,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS leads (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            firm_name TEXT NOT NULL,
            contact_person TEXT DEFAULT '',
            area TEXT DEFAULT '',
            whatsapp TEXT DEFAULT '',
            instagram TEXT DEFAULT '',
            website_details TEXT DEFAULT '',
            status TEXT NOT NULL DEFAULT 'New Lead' CHECK(status IN ('New Lead', 'Contacted', 'Interested', 'Follow Up', 'Converted')),
            notes TEXT DEFAULT '',
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS app_settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS client_folders (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            subtitle TEXT DEFAULT '',
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS folder_works (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            folder_id INTEGER NOT NULL REFERENCES client_folders(id) ON DELETE CASCADE,
            work_date TEXT NOT NULL,
            work_month INTEGER NOT NULL,
            work_year INTEGER NOT NULL,
            title TEXT NOT NULL,
            deliverable TEXT DEFAULT '',
            sample_url TEXT DEFAULT '',
            status TEXT NOT NULL DEFAULT 'In Progress' CHECK(status IN ('Pending', 'In Progress', 'Completed', 'Delivered')),
            notes TEXT DEFAULT '',
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS security_vault (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            category TEXT NOT NULL DEFAULT 'Website',
            email_username TEXT DEFAULT '',
            secret_password TEXT DEFAULT '',
            phone_number TEXT DEFAULT '',
            domain_tool TEXT DEFAULT '',
            notes TEXT DEFAULT '',
            updated_at TEXT NOT NULL
        );
        """
    )

    # Safe migration for existing DBs
    cols = [r[1] for r in cur.execute("PRAGMA table_info(users)").fetchall()]
    if "display_passcode" not in cols:
        cur.execute("ALTER TABLE users ADD COLUMN display_passcode TEXT DEFAULT ''")
        for uid, pwd in [("ADM-001", "admin2026"), ("jishan.focuscinema", "jishan2008"), ("Amaan.fc", "amaan123"), ("Jishan.fc", "jishan123")]:
            cur.execute("UPDATE users SET display_passcode = ? WHERE id = ? AND (display_passcode IS NULL OR display_passcode = '')", (pwd, uid))

    existing = cur.execute("SELECT COUNT(*) FROM users").fetchone()[0]
    if existing == 0:
        now = utc_now()
        seed_users = [
            ("ADM-001", "Faezan Khan (Super Admin Access)", "main_admin", "Studio Owner", "admin2026"),
            ("jishan.focuscinema", "Jishan Khan", "admin_manager", "Admin Manager", "jishan2008"),
            ("Amaan.fc", "Amaan Shaikh", "editor", "Video Editor", "amaan123"),
            ("Jishan.fc", "Jishan Khan", "editor", "Video Editor", "jishan123"),
        ]
        for uid, name, role, spec, pwd in seed_users:
            cur.execute(
                "INSERT INTO users (id, name, role, specialty, passcode_hash, display_passcode, active, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)",
                (uid, name, role, spec, hash_passcode(pwd), pwd, now),
            )

        seed_tasks = [
            ("Amaan.fc", "Skylark", "CP video", "2026-12-27", "Assigned", "Do it", "jishan.focuscinema", now, now),
            ("Amaan.fc", "Suryoday", "Suroyday (Mahesh Kevat)", "2026-12-27", "Completed", "Video Competed", "jishan.focuscinema", now, now),
            ("Jishan.fc", "Skylark", "CP video", "2026-12-27", "Assigned", "Do it", "jishan.focuscinema", now, now),
        ]
        for t in seed_tasks:
            cur.execute(
                """INSERT INTO tasks (editor_id, client_name, work_title, work_date, status, notes, assigned_by, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                t,
            )

        seed_alerts = [
            ("completed", "Amaan Shaikh marked 'CP video' (Skylark) as Completed", "Amaan.fc", "Amaan Shaikh", 1, 1, now),
            ("completed", "Amaan Shaikh marked 'Suroyday (Mahesh Kevat)' (Suryoday) as Completed", "Amaan.fc", "Amaan Shaikh", 2, 1, now),
        ]
        for a in seed_alerts:
            cur.execute(
                "INSERT INTO alerts (type, message, editor_id, editor_name, task_id, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                a,
            )

        seed_salaries = []
        for s in seed_salaries:
            cur.execute(
                """INSERT INTO salaries (editor_id, month_num, year_num, monthly_salary, status, received_date, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?)""",
                s,
            )

        seed_clients = [
            (1, 2027, "Tushar Bhai (Vasai)", "Wedding Reel", "2027-01-30", "2026-12-27", "Mumbai", "5-6 Reels", 8000, 2000, "Advance", "Scheduled", "", "", "Booked", now),
            (1, 2027, "Genzii Photography", "Drone Shoot", "2027-01-03", "2026-12-27", "Jogeshwari Hkb Lawn", "Raw Data", 5000, 2000, "Advance", "Scheduled", "", "", "Booked", now),
            (1, 2027, "Genzii Photography", "Drone Shoot", "2027-01-01", "2026-12-27", "Powai", "Raw Data", 5000, 2000, "Advance", "Scheduled", "", "", "Booked", now),
            (11, 2026, "Growmore", "Video Production", "2026-11-01", "2026-11-01", "Mumbai", "20+ Videos", 15400, 0, "Paid", "Scheduled", "", "", "Done", now),
            (11, 2026, "Investor Choice", "Video Production", "2026-11-01", "2026-11-01", "Mira Road", "5 Videos + PM", 12000, 6000, "Advance", "Scheduled", "investor-choice-bill.pdf", "investor-choice-bill.pdf", "Working", now),
            (12, 2026, "Suryoday Heights", "Offline Software", "2026-12-01", "2026-12-01", "Vasai West", "Software Building", 20000, 0, "Pending", "Scheduled", "", "", "Working", now),
            (12, 2026, "Suryoday Heights", "Website", "2026-12-01", "2026-12-01", "Vasai West", "Website Build", 20000, 0, "Pending", "Scheduled", "", "", "Working", now),
            (12, 2026, "Homestone", "Website", "2026-12-01", "2026-12-01", "Vasai West", "Website Build", 15000, 0, "Pending", "Scheduled", "", "", "Working", now),
            (11, 2026, "Suryoday Heights", "Video Production", "2026-12-01", "2026-11-01", "Vasai West", "5 Videos", 5000, 5000, "Paid", "Delivered", "", "", "Done", now),
            (11, 2026, "Skylark SH", "Video Production", "2026-12-01", "2026-11-01", "Vasai West", "5 Videos", 5000, 5000, "Paid", "Delivered", "", "", "Done", now),
            (11, 2026, "Homestone", "Video Production", "2026-12-01", "2026-11-01", "Vasai West", "8-10 Videos", 15000, 15000, "Paid", "Delivered", "", "", "Done", now),
            (12, 2026, "Viral (Venu Realty)", "Video Shoot", "2026-12-01", "2026-12-01", "Vasai West", "5 Flat Videos", 5000, 0, "Pending", "Scheduled", "", "", "Work Starting Soon", now),
            (12, 2026, "Viral (Bless)", "AV Video", "2026-12-26", "2026-12-01", "Vasai West", "Drone + Walkthrough", 25000, 0, "Pending", "Delivered", "", "", "Final Touch", now),
            (12, 2026, "Suryoday Heights", "Real Estate Drone & Walkthrough", "2026-12-01", "2026-12-01", "Vasai West, Suncity", "Drone + Walkthrough + Stills", 25000, 0, "Pending", "Shot Done", "", "", "Color grading in progress", now),
        ]
        for c in seed_clients:
            cur.execute(
                """INSERT INTO clients (shoot_month, shoot_year, client_name, project_shoot, shoot_date, booking_date, location, deliverables, fee, advance, payment_status, shoot_status, bill_pdf_name, bill_pdf_stored, notes, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                c,
            )

    # Seed 14 Real Estate Agency leads if leads table is empty
    if cur.execute("SELECT COUNT(*) FROM leads").fetchone()[0] == 0:
        now = utc_now()
        seed_leads = [
            ("Vastu Enterprise", "", "Vasai East", "+91 99752 54894", "", "vastuenterprise.com", "New Lead", ""),
            ("Dattani Estate Developers", "", "Vasai West", "+91 99200 94763", "", "+91 84259 49996", "New Lead", ""),
            ("Krishna Enterprises", "K.D. Upadhyay", "Vasai East", "+91 93211 14198", "", "krishnarealestateagency.in", "New Lead", ""),
            ("Shree Krishna Enterprises", "Krishna", "Vasai East / West", "+91 99751 65819", "", "", "New Lead", ""),
            ("Sheetal Properties", "Kiran B.", "Vasai East / West", "+91 91683 10999", "", "", "New Lead", ""),
            ("Revant Enterprises", "Manoj Parmar", "Vasai East / West", "+91 77700 08881", "", "", "New Lead", ""),
            ("Swastik Property Consultant", "Pradeep", "Vasai East / West", "+91 99759 39300", "", "+91 81693 83103", "New Lead", ""),
            ("Khushi Estate Agency", "Narsingh Joshi", "Vasai East / West", "+91 93200 45566", "", "", "New Lead", ""),
            ("Jai Mata Ji Properties", "Vijay S. Giri", "Vasai East / West", "+91 99677 59745", "", "", "New Lead", ""),
            ("Tathastu Group Property Consultant", "Lalit Sakpal", "Vasai East / West", "+91 90960 01818", "", "", "New Lead", ""),
            ("Welcome Enterprises", "Yakub", "Vasai West", "+91 70585 51432", "", "", "New Lead", ""),
            ("Shree Mahakali Real Estate", "Vilas Tawade", "Vasai East / West", "+91 93225 76402", "", "", "New Lead", ""),
            ("Bhagyalaxmi Real Estate", "Rahul Jain", "Vasai East / West", "+91 78758 08080", "", "", "New Lead", ""),
            ("Jai Sai Enterprises", "Shahzada Khan", "Vasai West", "+91 97656 60665", "", "", "New Lead", ""),
        ]
        for l in seed_leads:
            cur.execute(
                """INSERT INTO leads (firm_name, contact_person, area, whatsapp, instagram, website_details, status, notes, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (*l, now),
            )
    if cur.execute("SELECT COUNT(*) FROM app_settings WHERE key = 'lead_template'").fetchone()[0] == 0:
        cur.execute(
            "INSERT INTO app_settings (key, value) VALUES ('lead_template', ?)",
            ("Hi {name}, Focus Cinema here! We help real estate brands in {area} with cinematic drone walkthroughs & high-converting property reels. Would love to share our portfolio & monthly packages!",),
        )

    if cur.execute("SELECT COUNT(*) FROM client_folders").fetchone()[0] == 0:
        now = utc_now()
        seed_folders = [
            ("Homestone Properties", "Monthly Video & Digital Retainer"),
            ("Growmore India Housing Pvt. Ltd.", "Video Production & Reels"),
            ("Retainer & Regular Works", "Standard Monthly Edits & Shoots"),
            ("Aerial & Drone Shoots", "Drone Walkthroughs & Raw Data"),
            ("Web & Software Projects", "Websites & Custom Studio Software"),
        ]
        for fname, sub in seed_folders:
            cur.execute("INSERT INTO client_folders (name, subtitle, created_at) VALUES (?, ?, ?)", (fname, sub, now))
        # Seed sample entries so folders look ready immediately
        cur.execute(
            "INSERT INTO folder_works (folder_id, work_date, work_month, work_year, title, deliverable, sample_url, status, notes, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (1, "2026-12-01", 12, 2026, "Homestone — 8-10 Property Reels", "8-10 Vertical Reels", "", "Delivered", "December batch completed", now),
        )
        cur.execute(
            "INSERT INTO folder_works (folder_id, work_date, work_month, work_year, title, deliverable, sample_url, status, notes, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (2, "2026-11-01", 11, 2026, "Growmore — 20+ Videos Pack", "20+ Property Videos", "", "Delivered", "November deliverables sent", now),
        )

    conn.commit()
    conn.close()


if __name__ == "__main__":
    init_db()
    print("Database initialized at", DB_PATH)
