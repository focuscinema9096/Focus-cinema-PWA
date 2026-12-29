import base64
import json
import mimetypes
import os
import queue
import re
import secrets
import threading
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from db import UPLOAD_DIR, get_conn, hash_passcode, init_db, utc_now, verify_passcode

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
PUBLIC_DIR = os.path.join(BASE_DIR, "public")
PORT = int(os.environ.get("PORT", "8765"))
FIREBASE_DB_URL = os.environ.get("FIREBASE_DB_URL", "").strip().rstrip("/")
MAX_PDF_BYTES = 15 * 1024 * 1024


def export_snapshot(conn) -> dict:
    return {
        "exported_at": utc_now(),
        "users": [dict(r) for r in conn.execute("SELECT * FROM users").fetchall()],
        "tasks": [dict(r) for r in conn.execute("SELECT * FROM tasks").fetchall()],
        "alerts": [dict(r) for r in conn.execute("SELECT * FROM alerts").fetchall()],
        "salaries": [dict(r) for r in conn.execute("SELECT * FROM salaries").fetchall()],
        "clients": [dict(r) for r in conn.execute("SELECT * FROM clients").fetchall()],
        "pdf_vault": [dict(r) for r in conn.execute("SELECT * FROM pdf_vault").fetchall()],
        "leads": [dict(r) for r in conn.execute("SELECT * FROM leads").fetchall()],
        "app_settings": [dict(r) for r in conn.execute("SELECT * FROM app_settings").fetchall()],
        "client_folders": [dict(r) for r in conn.execute("SELECT * FROM client_folders").fetchall()],
        "folder_works": [dict(r) for r in conn.execute("SELECT * FROM folder_works").fetchall()],
        "security_vault": [dict(r) for r in conn.execute("SELECT * FROM security_vault").fetchall()],
    }


def import_snapshot(conn, data: dict) -> None:
    conn.execute("PRAGMA foreign_keys=OFF;")
    conn.execute("DELETE FROM tasks")
    conn.execute("DELETE FROM alerts")
    conn.execute("DELETE FROM salaries")
    conn.execute("DELETE FROM clients")
    for u in data.get("users", []):
        if u.get("id") != "ADM-001" and u.get("passcode_hash"):
            conn.execute(
                """INSERT OR REPLACE INTO users (id, name, role, specialty, passcode_hash, display_passcode, active, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                (u["id"], u["name"], u["role"], u.get("specialty", ""), u["passcode_hash"], u.get("display_passcode", ""), u.get("active", 1), u.get("created_at", utc_now())),
            )
    for t in data.get("tasks", []):
        conn.execute(
            """INSERT INTO tasks (id, editor_id, client_name, work_title, work_date, status, notes, assigned_by, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (t["id"], t["editor_id"], t["client_name"], t["work_title"], t["work_date"], t["status"], t["notes"], t["assigned_by"], t["created_at"], t["updated_at"]),
        )
    for s in data.get("salaries", []):
        conn.execute(
            """INSERT INTO salaries (id, editor_id, month_num, year_num, monthly_salary, status, received_date, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (s["id"], s["editor_id"], s["month_num"], s["year_num"], s["monthly_salary"], s["status"], s["received_date"], s["updated_at"]),
        )
    for c in data.get("clients", []):
        conn.execute(
            """INSERT INTO clients (id, shoot_month, shoot_year, client_name, project_shoot, shoot_date, booking_date, location, deliverables, fee, advance, payment_status, shoot_status, bill_pdf_name, bill_pdf_stored, notes, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (c["id"], c["shoot_month"], c["shoot_year"], c["client_name"], c["project_shoot"], c["shoot_date"], c["booking_date"], c["location"], c["deliverables"], c["fee"], c["advance"], c["payment_status"], c["shoot_status"], c.get("bill_pdf_name", ""), c.get("bill_pdf_stored", ""), c["notes"], c["updated_at"]),
        )
    if "leads" in data:
        conn.execute("DELETE FROM leads")
        for l in data.get("leads", []):
            conn.execute(
                """INSERT INTO leads (id, firm_name, contact_person, area, whatsapp, instagram, website_details, status, notes, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (l["id"], l["firm_name"], l.get("contact_person", ""), l.get("area", ""), l.get("whatsapp", ""), l.get("instagram", ""), l.get("website_details", ""), l.get("status", "New Lead"), l.get("notes", ""), l.get("updated_at", utc_now())),
            )
    if "app_settings" in data:
        for st_row in data.get("app_settings", []):
            conn.execute("INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)", (st_row["key"], st_row["value"]))
    if "client_folders" in data:
        conn.execute("DELETE FROM folder_works")
        conn.execute("DELETE FROM client_folders")
        for f in data.get("client_folders", []):
            conn.execute("INSERT INTO client_folders (id, name, subtitle, created_at) VALUES (?, ?, ?, ?)", (f["id"], f["name"], f.get("subtitle", ""), f.get("created_at", utc_now())))
        for w in data.get("folder_works", []):
            conn.execute(
                """INSERT INTO folder_works (id, folder_id, work_date, work_month, work_year, title, deliverable, sample_url, status, notes, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (w["id"], w["folder_id"], w["work_date"], w["work_month"], w["work_year"], w["title"], w.get("deliverable", ""), w.get("sample_url", ""), w.get("status", "In Progress"), w.get("notes", ""), w.get("updated_at", utc_now())),
            )
    if "security_vault" in data:
        conn.execute("DELETE FROM security_vault")
        for sv in data.get("security_vault", []):
            conn.execute(
                """INSERT INTO security_vault (id, title, category, email_username, secret_password, phone_number, domain_tool, notes, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (sv["id"], sv["title"], sv.get("category", "Website"), sv.get("email_username", ""), sv.get("secret_password", ""), sv.get("phone_number", ""), sv.get("domain_tool", ""), sv.get("notes", ""), sv.get("updated_at", utc_now())),
            )
    conn.commit()
    conn.execute("PRAGMA foreign_keys=ON;")


def sync_to_cloud() -> None:
    if not FIREBASE_DB_URL:
        return
    def _push():
        conn = get_conn()
        try:
            snap = export_snapshot(conn)
            req = urllib.request.Request(
                f"{FIREBASE_DB_URL}/studio_backup.json",
                data=json.dumps(snap).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="PUT",
            )
            urllib.request.urlopen(req, timeout=8).read()
        except Exception as exc:
            print(f"[{utc_now()}] Cloud sync error: {exc}")
        finally:
            conn.close()
    threading.Thread(target=_push, daemon=True).start()


def restore_from_cloud() -> None:
    if not FIREBASE_DB_URL:
        return
    try:
        raw = urllib.request.urlopen(f"{FIREBASE_DB_URL}/studio_backup.json", timeout=10).read().decode("utf-8")
        data = json.loads(raw)
        if isinstance(data, dict) and "clients" in data and "tasks" in data:
            conn = get_conn()
            try:
                import_snapshot(conn, data)
                print(f"[{utc_now()}] Restored studio snapshot from FIREBASE_DB_URL")
            finally:
                conn.close()
    except Exception as exc:
        print(f"[{utc_now()}] Cloud restore skipped: {exc}")


class EventBroker:
    """Thread-safe Server-Sent Events pub/sub broker with role-scoped delivery."""

    def __init__(self):
        self._lock = threading.Lock()
        self._subscribers = []

    def subscribe(self, user_id: str, role: str) -> queue.Queue:
        q = queue.Queue(maxsize=100)
        with self._lock:
            self._subscribers.append({"queue": q, "user_id": user_id, "role": role})
        return q

    def unsubscribe(self, q: queue.Queue) -> None:
        with self._lock:
            self._subscribers = [s for s in self._subscribers if s["queue"] is not q]

    def publish(self, event_type: str, payload: dict, target_roles=None, target_user_id=None) -> None:
        message = json.dumps({"type": event_type, "payload": payload, "ts": utc_now()})
        with self._lock:
            subs = list(self._subscribers)
        for sub in subs:
            role_ok = target_roles is None or sub["role"] in target_roles
            user_ok = (
                target_user_id is None
                or sub["role"] in ("main_admin", "admin_manager")
                or sub["user_id"] == target_user_id
            )
            if role_ok and user_ok:
                try:
                    sub["queue"].put_nowait((event_type, message))
                except queue.Full:
                    pass
        sync_to_cloud()


BROKER = EventBroker()


def row_to_dict(row):
    return dict(row) if row is not None else None


def rows_to_list(rows):
    return [dict(r) for r in rows]


def sanitize_user(row, include_passcode: bool = False) -> dict:
    d = dict(row)
    d.pop("passcode_hash", None)
    if not include_passcode:
        d.pop("display_passcode", None)
    return d


def next_id(conn, prefix: str, role: str) -> str:
    rows = conn.execute("SELECT id FROM users WHERE role = ?", (role,)).fetchall()
    max_num = 100 if role == "editor" else 0
    for r in rows:
        m = re.search(r"(\d+)$", r["id"])
        if m:
            max_num = max(max_num, int(m.group(1)))
    return f"{prefix}-{max_num + 1:03d}"


class FocusCinemaHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format, *args):
        print(f"[{utc_now()}] {self.address_string()} - {format % args}")

    def _send_json(self, status: int, data: dict) -> None:
        body = json.dumps(data).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self) -> dict:
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > 25 * 1024 * 1024:
            return {}
        raw = self.rfile.read(length)
        try:
            return json.loads(raw.decode("utf-8"))
        except Exception:
            return {}

    def _get_auth_user(self):
        auth = self.headers.get("Authorization", "")
        token = ""
        if auth.startswith("Bearer "):
            token = auth[7:].strip()
        if not token:
            parsed = urlparse(self.path)
            qs = parse_qs(parsed.query)
            token = (qs.get("token") or [""])[0]
        if not token:
            return None, None
        conn = get_conn()
        try:
            row = conn.execute(
                """SELECT u.* FROM sessions s
                   JOIN users u ON u.id = s.user_id
                   WHERE s.token = ? AND u.active = 1""",
                (token,),
            ).fetchone()
            return (sanitize_user(row) if row else None), token
        finally:
            conn.close()

    def _require_role(self, allowed_roles):
        user, token = self._get_auth_user()
        if not user:
            self._send_json(401, {"error": "Authentication required"})
            return None, None
        if user["role"] not in allowed_roles:
            self._send_json(403, {"error": "Forbidden: insufficient role permissions"})
            return None, None
        return user, token

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/api/health":
            self._send_json(200, {"status": "ok", "time": utc_now(), "cloud_db": bool(FIREBASE_DB_URL)})
            return

        if path == "/api/events":
            self._handle_sse()
            return

        if path == "/api/bootstrap":
            user, _ = self._require_role(["main_admin", "admin_manager", "editor"])
            if user:
                self._handle_bootstrap(user)
            return

        if path == "/api/clients":
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            conn = get_conn()
            try:
                rows = conn.execute("SELECT * FROM clients ORDER BY shoot_year DESC, shoot_month DESC, id DESC").fetchall()
                self._send_json(200, {"clients": rows_to_list(rows)})
            finally:
                conn.close()
            return

        if path.startswith("/api/clients/") and path.endswith("/bill"):
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            parts = path.strip("/").split("/")
            if len(parts) != 4 or not parts[2].isdigit():
                self._send_json(400, {"error": "Invalid client id"})
                return
            cid = int(parts[2])
            conn = get_conn()
            try:
                row = conn.execute("SELECT bill_pdf_name, bill_pdf_stored FROM clients WHERE id = ?", (cid,)).fetchone()
            finally:
                conn.close()
            if not row or not row["bill_pdf_stored"]:
                self._send_json(404, {"error": "No Bill PDF attached"})
                return
            fpath = os.path.join(UPLOAD_DIR, row["bill_pdf_stored"])
            if not os.path.isfile(fpath):
                self._send_json(404, {"error": "Bill PDF missing"})
                return
            with open(fpath, "rb") as f:
                data = f.read()
            safe_fn = re.sub(r'["\r\n]', "_", row["bill_pdf_name"] or "bill.pdf")
            self.send_response(200)
            self.send_header("Content-Type", "application/pdf")
            self.send_header("Content-Disposition", f'inline; filename="{safe_fn}"')
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        if path == "/api/vault":
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            conn = get_conn()
            try:
                rows = conn.execute("SELECT * FROM pdf_vault ORDER BY id DESC").fetchall()
                self._send_json(200, {"vault": rows_to_list(rows)})
            finally:
                conn.close()
            return

        if path.startswith("/api/vault/") and path.endswith("/download"):
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            parts = path.strip("/").split("/")
            if len(parts) != 4 or not parts[2].isdigit():
                self._send_json(400, {"error": "Invalid file id"})
                return
            fid = int(parts[2])
            conn = get_conn()
            try:
                row = conn.execute("SELECT * FROM pdf_vault WHERE id = ?", (fid,)).fetchone()
            finally:
                conn.close()
            if not row:
                self._send_json(404, {"error": "PDF not found"})
                return
            fpath = os.path.join(UPLOAD_DIR, row["stored_name"])
            if not os.path.isfile(fpath):
                self._send_json(404, {"error": "File missing"})
                return
            with open(fpath, "rb") as f:
                data = f.read()
            safe_fn = re.sub(r'["\r\n]', "_", row["filename"] or "package.pdf")
            self.send_response(200)
            self.send_header("Content-Type", "application/pdf")
            self.send_header("Content-Disposition", f'inline; filename="{safe_fn}"')
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        if path == "/api/credentials":
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            conn = get_conn()
            try:
                rows = conn.execute("SELECT * FROM users ORDER BY role, id").fetchall()
                self._send_json(200, {"users": [sanitize_user(r, include_passcode=True) for r in rows]})
            finally:
                conn.close()
            return

        if path == "/api/editors":
            user, _ = self._require_role(["main_admin", "admin_manager"])
            if not user:
                return
            conn = get_conn()
            try:
                rows = conn.execute("SELECT * FROM users WHERE role = 'editor' ORDER BY id").fetchall()
                self._send_json(200, {"editors": [sanitize_user(r) for r in rows]})
            finally:
                conn.close()
            return

        if path == "/api/tasks":
            user, _ = self._require_role(["main_admin", "admin_manager", "editor"])
            if not user:
                return
            conn = get_conn()
            try:
                if user["role"] == "editor":
                    rows = conn.execute("SELECT * FROM tasks WHERE editor_id = ? ORDER BY id DESC", (user["id"],)).fetchall()
                else:
                    rows = conn.execute("SELECT * FROM tasks ORDER BY id DESC").fetchall()
                self._send_json(200, {"tasks": rows_to_list(rows)})
            finally:
                conn.close()
            return

        if path == "/api/alerts":
            user, _ = self._require_role(["main_admin", "admin_manager"])
            if not user:
                return
            conn = get_conn()
            try:
                rows = conn.execute("SELECT * FROM alerts ORDER BY id DESC LIMIT 60").fetchall()
                self._send_json(200, {"alerts": rows_to_list(rows)})
            finally:
                conn.close()
            return

        if path == "/api/salaries":
            user, _ = self._require_role(["main_admin", "admin_manager", "editor"])
            if not user:
                return
            conn = get_conn()
            try:
                if user["role"] == "editor":
                    rows = conn.execute(
                        "SELECT * FROM salaries WHERE editor_id = ? ORDER BY year_num DESC, month_num DESC",
                        (user["id"],),
                    ).fetchall()
                else:
                    rows = conn.execute(
                        "SELECT * FROM salaries ORDER BY year_num DESC, month_num DESC, editor_id"
                    ).fetchall()
                self._send_json(200, {"salaries": rows_to_list(rows)})
            finally:
                conn.close()
            return

        if path == "/api/security":
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            conn = get_conn()
            try:
                rows = conn.execute("SELECT * FROM security_vault ORDER BY id DESC").fetchall()
                self._send_json(200, {"security_vault": rows_to_list(rows)})
            finally:
                conn.close()
            return

        if path == "/api/folders":
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            conn = get_conn()
            try:
                folders = rows_to_list(conn.execute("SELECT * FROM client_folders ORDER BY id ASC").fetchall())
                works = rows_to_list(conn.execute("SELECT * FROM folder_works ORDER BY work_date DESC, id DESC").fetchall())
                self._send_json(200, {"folders": folders, "folder_works": works})
            finally:
                conn.close()
            return

        if path == "/api/leads":
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            conn = get_conn()
            try:
                rows = conn.execute("SELECT * FROM leads ORDER BY id ASC").fetchall()
                tpl_row = conn.execute("SELECT value FROM app_settings WHERE key = 'lead_template'").fetchone()
                self._send_json(200, {"leads": rows_to_list(rows), "lead_template": tpl_row["value"] if tpl_row else ""})
            finally:
                conn.close()
            return

        if path == "/api/backup":
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            conn = get_conn()
            try:
                snapshot = export_snapshot(conn)
            finally:
                conn.close()
            self._send_json(200, snapshot)
            return

        self._serve_static(path)

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/api/login":
            self._handle_login()
            return

        if path == "/api/logout":
            _, token = self._get_auth_user()
            if token:
                conn = get_conn()
                try:
                    conn.execute("DELETE FROM sessions WHERE token = ?", (token,))
                    conn.commit()
                finally:
                    conn.close()
            self._send_json(200, {"ok": True})
            return

        if path == "/api/clients":
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            data = self._read_json()
            name = (data.get("client_name") or "").strip()
            if not name:
                self._send_json(400, {"error": "client_name is required"})
                return
            now = utc_now()
            conn = get_conn()
            try:
                cur = conn.execute(
                    """INSERT INTO clients (shoot_month, shoot_year, client_name, project_shoot, shoot_date, booking_date, location, deliverables, fee, advance, payment_status, shoot_status, bill_pdf_name, bill_pdf_stored, notes, updated_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, ?)""",
                    (
                        int(data.get("shoot_month") or 12),
                        int(data.get("shoot_year") or 2026),
                        name,
                        data.get("project_shoot") or "",
                        data.get("shoot_date") or "",
                        data.get("booking_date") or now[:10],
                        data.get("location") or "",
                        data.get("deliverables") or "",
                        int(data.get("fee") or 0),
                        int(data.get("advance") or 0),
                        data.get("payment_status") or "Pending",
                        data.get("shoot_status") or "Scheduled",
                        data.get("notes") or "",
                        now,
                    ),
                )
                conn.commit()
                row = row_to_dict(conn.execute("SELECT * FROM clients WHERE id = ?", (cur.lastrowid,)).fetchone())
            finally:
                conn.close()
            BROKER.publish("client_updated", {"action": "create", "client": row}, target_roles={"main_admin"})
            self._send_json(201, {"client": row})
            return

        if path.startswith("/api/clients/") and path.endswith("/copy-next"):
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            parts = path.strip("/").split("/")
            if len(parts) != 4 or not parts[2].isdigit():
                self._send_json(400, {"error": "Invalid client id"})
                return
            cid = int(parts[2])
            conn = get_conn()
            try:
                src = conn.execute("SELECT * FROM clients WHERE id = ?", (cid,)).fetchone()
                if not src:
                    self._send_json(404, {"error": "Client not found"})
                    return
                data = self._read_json()
                nm = int(data.get("shoot_month") or (src["shoot_month"] + 1))
                ny = int(data.get("shoot_year") or src["shoot_year"])
                if nm > 12:
                    nm = 1
                    ny += 1
                now = utc_now()
                cur = conn.execute(
                    """INSERT INTO clients (shoot_month, shoot_year, client_name, project_shoot, shoot_date, booking_date, location, deliverables, fee, advance, payment_status, shoot_status, bill_pdf_name, bill_pdf_stored, notes, updated_at)
                       VALUES (?, ?, ?, ?, '', ?, ?, ?, ?, 0, 'Pending', 'Scheduled', '', '', ?, ?)""",
                    (
                        nm,
                        ny,
                        src["client_name"],
                        src["project_shoot"],
                        now[:10],
                        src["location"],
                        src["deliverables"],
                        src["fee"],
                        src["notes"],
                        now,
                    ),
                )
                conn.commit()
                row = row_to_dict(conn.execute("SELECT * FROM clients WHERE id = ?", (cur.lastrowid,)).fetchone())
            finally:
                conn.close()
            BROKER.publish("client_updated", {"action": "create", "client": row}, target_roles={"main_admin"})
            self._send_json(201, {"client": row})
            return

        if path.startswith("/api/clients/") and path.endswith("/bill"):
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            parts = path.strip("/").split("/")
            if len(parts) != 4 or not parts[2].isdigit():
                self._send_json(400, {"error": "Invalid client id"})
                return
            cid = int(parts[2])
            data = self._read_json()
            filename = os.path.basename((data.get("filename") or "client-bill.pdf").strip())
            b64 = data.get("content_base64") or ""
            if "," in b64:
                b64 = b64.split(",", 1)[1]
            try:
                raw = base64.b64decode(b64)
            except Exception:
                self._send_json(400, {"error": "Invalid PDF encoding"})
                return
            if len(raw) > MAX_PDF_BYTES or not raw.startswith(b"%PDF"):
                self._send_json(400, {"error": "Valid PDF under 15 MB required"})
                return
            stored_name = f"bill_{secrets.token_hex(10)}.pdf"
            with open(os.path.join(UPLOAD_DIR, stored_name), "wb") as f:
                f.write(raw)
            conn = get_conn()
            try:
                conn.execute(
                    "UPDATE clients SET bill_pdf_name = ?, bill_pdf_stored = ?, updated_at = ? WHERE id = ?",
                    (filename, stored_name, utc_now(), cid),
                )
                conn.commit()
                row = row_to_dict(conn.execute("SELECT * FROM clients WHERE id = ?", (cid,)).fetchone())
            finally:
                conn.close()
            BROKER.publish("client_updated", {"action": "update", "client": row}, target_roles={"main_admin"})
            self._send_json(200, {"client": row})
            return

        if path == "/api/vault":
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            data = self._read_json()
            title = (data.get("title") or "").strip()
            filename = os.path.basename((data.get("filename") or "package.pdf").strip())
            category = (data.get("category") or "Monthly Package").strip()
            b64 = data.get("content_base64") or ""
            if "," in b64:
                b64 = b64.split(",", 1)[1]
            if not title or not b64:
                self._send_json(400, {"error": "title and content_base64 are required"})
                return
            try:
                raw = base64.b64decode(b64)
            except Exception:
                self._send_json(400, {"error": "Invalid base64 payload"})
                return
            if len(raw) > MAX_PDF_BYTES or not raw.startswith(b"%PDF"):
                self._send_json(400, {"error": "Valid PDF under 15 MB required"})
                return
            stored_name = f"{secrets.token_hex(12)}.pdf"
            with open(os.path.join(UPLOAD_DIR, stored_name), "wb") as f:
                f.write(raw)
            now = utc_now()
            conn = get_conn()
            try:
                cur = conn.execute(
                    """INSERT INTO pdf_vault (title, category, filename, stored_name, size_bytes, uploaded_by, created_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?)""",
                    (title, category, filename, stored_name, len(raw), user["id"], now),
                )
                conn.commit()
                row = row_to_dict(conn.execute("SELECT * FROM pdf_vault WHERE id = ?", (cur.lastrowid,)).fetchone())
            finally:
                conn.close()
            BROKER.publish("vault_updated", {"action": "create", "item": row}, target_roles={"main_admin"})
            self._send_json(201, {"item": row})
            return

        if path == "/api/credentials":
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            data = self._read_json()
            name = (data.get("name") or "").strip()
            role = (data.get("role") or "editor").strip()
            passcode = (data.get("passcode") or "").strip() or f"fc{secrets.randbelow(9000)+1000}"
            if role not in ("admin_manager", "editor"):
                self._send_json(400, {"error": "role must be admin_manager or editor"})
                return
            if not name:
                self._send_json(400, {"error": "name is required"})
                return
            conn = get_conn()
            try:
                prefix = "MGR" if role == "admin_manager" else "EDT"
                uid = (data.get("id") or "").strip().upper() or next_id(conn, prefix, role)
                if conn.execute("SELECT 1 FROM users WHERE id = ?", (uid,)).fetchone():
                    self._send_json(409, {"error": f"ID {uid} already exists"})
                    return
                now = utc_now()
                conn.execute(
                    "INSERT INTO users (id, name, role, specialty, passcode_hash, display_passcode, active, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)",
                    (uid, name, role, (data.get("specialty") or "").strip(), hash_passcode(passcode), passcode, now),
                )
                conn.commit()
                created = sanitize_user(conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone(), include_passcode=True)
            finally:
                conn.close()
            BROKER.publish("credentials_updated", {"action": "create", "user": created}, target_roles={"main_admin"})
            if role == "editor":
                ed_pub = dict(created)
                ed_pub.pop("display_passcode", None)
                BROKER.publish("editor_updated", {"action": "create", "editor": ed_pub}, target_roles={"main_admin", "admin_manager"})
            self._send_json(201, {"user": created, "issued_passcode": passcode})
            return

        if path == "/api/editors":
            user, _ = self._require_role(["main_admin", "admin_manager"])
            if not user:
                return
            data = self._read_json()
            name = (data.get("name") or "").strip()
            passcode = (data.get("passcode") or "").strip() or f"fc{secrets.randbelow(9000)+1000}"
            if not name:
                self._send_json(400, {"error": "Editor name is required"})
                return
            conn = get_conn()
            try:
                uid = (data.get("id") or "").strip().upper() or next_id(conn, "EDT", "editor")
                if conn.execute("SELECT 1 FROM users WHERE id = ?", (uid,)).fetchone():
                    self._send_json(409, {"error": f"Editor ID {uid} already exists"})
                    return
                now = utc_now()
                conn.execute(
                    "INSERT INTO users (id, name, role, specialty, passcode_hash, display_passcode, active, created_at) VALUES (?, ?, 'editor', ?, ?, ?, 1, ?)",
                    (uid, name, (data.get("specialty") or "Video Editor").strip(), hash_passcode(passcode), passcode, now),
                )
                conn.commit()
                editor = sanitize_user(conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone())
            finally:
                conn.close()
            BROKER.publish("editor_updated", {"action": "create", "editor": editor}, target_roles={"main_admin", "admin_manager"})
            self._send_json(201, {"editor": editor, "issued_passcode": passcode})
            return

        if path == "/api/tasks":
            user, _ = self._require_role(["main_admin", "admin_manager"])
            if not user:
                return
            data = self._read_json()
            work_title = (data.get("work_title") or "").strip()
            editor_id = (data.get("editor_id") or "").strip()
            if not work_title or not editor_id:
                self._send_json(400, {"error": "work_title and editor_id are required"})
                return
            now = utc_now()
            work_date = (data.get("work_date") or now[:10]).strip()
            conn = get_conn()
            try:
                ed = conn.execute("SELECT id FROM users WHERE id = ? AND role = 'editor'", (editor_id,)).fetchone()
                if not ed:
                    self._send_json(404, {"error": "Assigned editor not found"})
                    return
                cur = conn.execute(
                    """INSERT INTO tasks (editor_id, client_name, work_title, work_date, status, notes, assigned_by, created_at, updated_at)
                       VALUES (?, ?, ?, ?, 'Assigned', ?, ?, ?, ?)""",
                    (
                        editor_id,
                        (data.get("client_name") or "").strip(),
                        work_title,
                        work_date,
                        (data.get("notes") or "").strip(),
                        user["id"],
                        now,
                        now,
                    ),
                )
                conn.commit()
                task = row_to_dict(conn.execute("SELECT * FROM tasks WHERE id = ?", (cur.lastrowid,)).fetchone())
            finally:
                conn.close()
            BROKER.publish("task_created", {"task": task}, target_user_id=editor_id)
            self._send_json(201, {"task": task})
            return

        if path == "/api/alerts/read":
            user, _ = self._require_role(["main_admin", "admin_manager"])
            if not user:
                return
            conn = get_conn()
            try:
                conn.execute("UPDATE alerts SET is_read = 1")
                conn.commit()
            finally:
                conn.close()
            BROKER.publish("alerts_read", {"by": user["id"]}, target_roles={"main_admin", "admin_manager"})
            self._send_json(200, {"ok": True})
            return

        if path == "/api/salaries":
            user, _ = self._require_role(["main_admin", "admin_manager"])
            if not user:
                return
            data = self._read_json()
            editor_id = (data.get("editor_id") or "").strip()
            month_num = int(data.get("month_num") or 12)
            year_num = int(data.get("year_num") or 2026)
            if not editor_id:
                self._send_json(400, {"error": "editor_id is required"})
                return
            now = utc_now()
            conn = get_conn()
            try:
                conn.execute(
                    """INSERT INTO salaries (editor_id, month_num, year_num, monthly_salary, status, received_date, updated_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?)
                       ON CONFLICT(editor_id, month_num, year_num) DO UPDATE SET
                         monthly_salary = excluded.monthly_salary,
                         status = excluded.status,
                         received_date = excluded.received_date,
                         updated_at = excluded.updated_at""",
                    (
                        editor_id,
                        month_num,
                        year_num,
                        int(data.get("monthly_salary") or 0),
                        data.get("status") or "Pending",
                        data.get("received_date") or "",
                        now,
                    ),
                )
                conn.commit()
                sal = row_to_dict(
                    conn.execute(
                        "SELECT * FROM salaries WHERE editor_id = ? AND month_num = ? AND year_num = ?",
                        (editor_id, month_num, year_num),
                    ).fetchone()
                )
            finally:
                conn.close()
            BROKER.publish("salary_updated", {"salary": sal}, target_user_id=editor_id)
            self._send_json(200, {"salary": sal})
            return

        if path == "/api/security":
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            data = self._read_json()
            title = (data.get("title") or "").strip()
            if not title:
                self._send_json(400, {"error": "Title is required"})
                return
            conn = get_conn()
            try:
                cur = conn.execute(
                    """INSERT INTO security_vault (title, category, email_username, secret_password, phone_number, domain_tool, notes, updated_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        title,
                        data.get("category") or "Website",
                        data.get("email_username") or "",
                        data.get("secret_password") or "",
                        data.get("phone_number") or "",
                        data.get("domain_tool") or "",
                        data.get("notes") or "",
                        utc_now(),
                    ),
                )
                conn.commit()
                row = row_to_dict(conn.execute("SELECT * FROM security_vault WHERE id = ?", (cur.lastrowid,)).fetchone())
            finally:
                conn.close()
            BROKER.publish("security_updated", {"action": "create", "item": row}, target_roles={"main_admin"})
            self._send_json(201, {"item": row})
            return

        if path == "/api/folders":
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            data = self._read_json()
            name = (data.get("name") or "").strip()
            if not name:
                self._send_json(400, {"error": "Folder name is required"})
                return
            conn = get_conn()
            try:
                cur = conn.execute(
                    "INSERT INTO client_folders (name, subtitle, created_at) VALUES (?, ?, ?)",
                    (name, (data.get("subtitle") or "").strip(), utc_now()),
                )
                conn.commit()
                row = row_to_dict(conn.execute("SELECT * FROM client_folders WHERE id = ?", (cur.lastrowid,)).fetchone())
            finally:
                conn.close()
            BROKER.publish("folder_updated", {"action": "create", "folder": row}, target_roles={"main_admin"})
            self._send_json(201, {"folder": row})
            return

        if path.startswith("/api/folders/") and path.endswith("/works"):
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            parts = path.strip("/").split("/")
            if len(parts) != 4 or not parts[2].isdigit():
                self._send_json(400, {"error": "Invalid folder id"})
                return
            fid = int(parts[2])
            data = self._read_json()
            title = (data.get("title") or "").strip()
            if not title:
                self._send_json(400, {"error": "Work title is required"})
                return
            now = utc_now()
            wdate = (data.get("work_date") or now[:10]).strip()
            wm = int(wdate[5:7]) if len(wdate) >= 7 and wdate[5:7].isdigit() else 12
            wy = int(wdate[:4]) if len(wdate) >= 4 and wdate[:4].isdigit() else 2026
            conn = get_conn()
            try:
                cur = conn.execute(
                    """INSERT INTO folder_works (folder_id, work_date, work_month, work_year, title, deliverable, sample_url, status, notes, updated_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        fid,
                        wdate,
                        wm,
                        wy,
                        title,
                        (data.get("deliverable") or "").strip(),
                        (data.get("sample_url") or "").strip(),
                        data.get("status") or "In Progress",
                        (data.get("notes") or "").strip(),
                        now,
                    ),
                )
                conn.commit()
                row = row_to_dict(conn.execute("SELECT * FROM folder_works WHERE id = ?", (cur.lastrowid,)).fetchone())
            finally:
                conn.close()
            BROKER.publish("folder_work_updated", {"action": "create", "work": row}, target_roles={"main_admin"})
            self._send_json(201, {"work": row})
            return

        if path == "/api/leads":
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            data = self._read_json()
            firm = (data.get("firm_name") or "").strip()
            if not firm:
                self._send_json(400, {"error": "firm_name is required"})
                return
            now = utc_now()
            conn = get_conn()
            try:
                cur = conn.execute(
                    """INSERT INTO leads (firm_name, contact_person, area, whatsapp, instagram, website_details, status, notes, updated_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        firm,
                        data.get("contact_person") or "",
                        data.get("area") or "",
                        data.get("whatsapp") or "",
                        data.get("instagram") or "",
                        data.get("website_details") or "",
                        data.get("status") or "New Lead",
                        data.get("notes") or "",
                        now,
                    ),
                )
                conn.commit()
                row = row_to_dict(conn.execute("SELECT * FROM leads WHERE id = ?", (cur.lastrowid,)).fetchone())
            finally:
                conn.close()
            BROKER.publish("lead_updated", {"action": "create", "lead": row}, target_roles={"main_admin"})
            self._send_json(201, {"lead": row})
            return

        if path == "/api/leads/template":
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            data = self._read_json()
            tpl = data.get("template") or ""
            conn = get_conn()
            try:
                conn.execute(
                    "INSERT INTO app_settings (key, value) VALUES ('lead_template', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    (tpl,),
                )
                conn.commit()
            finally:
                conn.close()
            BROKER.publish("lead_template_updated", {"template": tpl}, target_roles={"main_admin"})
            self._send_json(200, {"lead_template": tpl})
            return

        if path == "/api/restore":
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            data = self._read_json()
            if "tasks" not in data or "clients" not in data:
                self._send_json(400, {"error": "Invalid backup JSON"})
                return
            conn = get_conn()
            try:
                import_snapshot(conn, data)
            except Exception as exc:
                conn.rollback()
                self._send_json(400, {"error": f"Restore failed: {exc}"})
                return
            finally:
                conn.execute("PRAGMA foreign_keys=ON;")
                conn.close()
            sync_to_cloud()
            self._send_json(200, {"ok": True})
            return

        self._send_json(404, {"error": "Endpoint not found"})

    def do_PATCH(self):
        parsed = urlparse(self.path)
        parts = parsed.path.strip("/").split("/")

        # PATCH /api/tasks/<id>/status
        if len(parts) == 4 and parts[0] == "api" and parts[1] == "tasks" and parts[3] == "status" and parts[2].isdigit():
            user, _ = self._require_role(["main_admin", "admin_manager", "editor"])
            if not user:
                return
            tid = int(parts[2])
            data = self._read_json()
            new_status = data.get("status")
            if new_status not in ("Assigned", "Editing Now", "In Review", "Completed", "Delivered"):
                self._send_json(400, {"error": "Invalid edit status"})
                return
            now = utc_now()
            conn = get_conn()
            alert_row = None
            try:
                task = conn.execute("SELECT * FROM tasks WHERE id = ?", (tid,)).fetchone()
                if not task:
                    self._send_json(404, {"error": "Task not found"})
                    return
                if user["role"] == "editor" and task["editor_id"] != user["id"]:
                    self._send_json(403, {"error": "Forbidden: not your assigned edit"})
                    return
                notes = data.get("notes", task["notes"])
                conn.execute(
                    "UPDATE tasks SET status = ?, notes = ?, updated_at = ? WHERE id = ?",
                    (new_status, notes, now, tid),
                )
                if new_status in ("Completed", "Delivered") and task["status"] != new_status:
                    ed_row = conn.execute("SELECT name FROM users WHERE id = ?", (task["editor_id"],)).fetchone()
                    ed_name = ed_row["name"] if ed_row else task["editor_id"]
                    msg = f"{ed_name} marked '{task['work_title']}' as {new_status}"
                    cur = conn.execute(
                        "INSERT INTO alerts (type, message, editor_id, editor_name, task_id, is_read, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)",
                        (new_status.lower(), msg, task["editor_id"], ed_name, tid, now),
                    )
                    alert_row = row_to_dict(conn.execute("SELECT * FROM alerts WHERE id = ?", (cur.lastrowid,)).fetchone())
                conn.commit()
                updated = row_to_dict(conn.execute("SELECT * FROM tasks WHERE id = ?", (tid,)).fetchone())
            finally:
                conn.close()
            BROKER.publish("task_updated", {"task": updated}, target_user_id=updated["editor_id"])
            if alert_row:
                BROKER.publish("alert_created", {"alert": alert_row}, target_roles={"main_admin", "admin_manager"})
            self._send_json(200, {"task": updated, "alert": alert_row})
            return

        # PATCH /api/tasks/<id>
        if len(parts) == 3 and parts[0] == "api" and parts[1] == "tasks" and parts[2].isdigit():
            user, _ = self._require_role(["main_admin", "admin_manager"])
            if not user:
                return
            tid = int(parts[2])
            data = self._read_json()
            conn = get_conn()
            try:
                task = conn.execute("SELECT * FROM tasks WHERE id = ?", (tid,)).fetchone()
                if not task:
                    self._send_json(404, {"error": "Task not found"})
                    return
                conn.execute(
                    """UPDATE tasks SET editor_id = ?, client_name = ?, work_title = ?, work_date = ?, status = ?, notes = ?, updated_at = ? WHERE id = ?""",
                    (
                        data.get("editor_id", task["editor_id"]),
                        data.get("client_name", task["client_name"]),
                        data.get("work_title", task["work_title"]),
                        data.get("work_date", task["work_date"]),
                        data.get("status", task["status"]),
                        data.get("notes", task["notes"]),
                        utc_now(),
                        tid,
                    ),
                )
                conn.commit()
                updated = row_to_dict(conn.execute("SELECT * FROM tasks WHERE id = ?", (tid,)).fetchone())
            finally:
                conn.close()
            BROKER.publish("task_updated", {"task": updated}, target_user_id=updated["editor_id"])
            self._send_json(200, {"task": updated})
            return

        # PATCH /api/salaries/<id>
        if len(parts) == 3 and parts[0] == "api" and parts[1] == "salaries" and parts[2].isdigit():
            user, _ = self._require_role(["main_admin", "admin_manager"])
            if not user:
                return
            sid = int(parts[2])
            data = self._read_json()
            conn = get_conn()
            try:
                row = conn.execute("SELECT * FROM salaries WHERE id = ?", (sid,)).fetchone()
                if not row:
                    self._send_json(404, {"error": "Salary entry not found"})
                    return
                conn.execute(
                    """UPDATE salaries SET month_num = ?, year_num = ?, monthly_salary = ?, status = ?, received_date = ?, updated_at = ? WHERE id = ?""",
                    (
                        int(data.get("month_num", row["month_num"])),
                        int(data.get("year_num", row["year_num"])),
                        int(data.get("monthly_salary", row["monthly_salary"])),
                        data.get("status", row["status"]),
                        data.get("received_date", row["received_date"]),
                        utc_now(),
                        sid,
                    ),
                )
                conn.commit()
                updated = row_to_dict(conn.execute("SELECT * FROM salaries WHERE id = ?", (sid,)).fetchone())
            finally:
                conn.close()
            BROKER.publish("salary_updated", {"salary": updated}, target_user_id=updated["editor_id"])
            self._send_json(200, {"salary": updated})
            return

        # PATCH /api/editors/<id>
        if len(parts) == 3 and parts[0] == "api" and parts[1] == "editors":
            user, _ = self._require_role(["main_admin", "admin_manager"])
            if not user:
                return
            eid = parts[2]
            data = self._read_json()
            conn = get_conn()
            try:
                ed = conn.execute("SELECT * FROM users WHERE id = ? AND role = 'editor'", (eid,)).fetchone()
                if not ed:
                    self._send_json(404, {"error": "Editor not found"})
                    return
                np = (data.get("passcode") or "").strip()
                ph = hash_passcode(np) if np else ed["passcode_hash"]
                dp = np if np else ed["display_passcode"]
                conn.execute(
                    "UPDATE users SET name = ?, specialty = ?, active = ?, passcode_hash = ?, display_passcode = ? WHERE id = ?",
                    (data.get("name", ed["name"]), data.get("specialty", ed["specialty"]), int(data.get("active", ed["active"])), ph, dp, eid),
                )
                conn.commit()
                updated = sanitize_user(conn.execute("SELECT * FROM users WHERE id = ?", (eid,)).fetchone())
            finally:
                conn.close()
            BROKER.publish("editor_updated", {"action": "update", "editor": updated}, target_roles={"main_admin", "admin_manager"})
            self._send_json(200, {"editor": updated})
            return

        # PATCH /api/credentials/<id> (Main Admin only)
        if len(parts) == 3 and parts[0] == "api" and parts[1] == "credentials":
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            uid = parts[2]
            data = self._read_json()
            conn = get_conn()
            try:
                target = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
                if not target:
                    self._send_json(404, {"error": "User not found"})
                    return
                np = (data.get("passcode") or "").strip()
                ph = hash_passcode(np) if np else target["passcode_hash"]
                dp = np if np else target["display_passcode"]
                conn.execute(
                    "UPDATE users SET name = ?, specialty = ?, active = ?, passcode_hash = ?, display_passcode = ? WHERE id = ?",
                    (data.get("name", target["name"]), data.get("specialty", target["specialty"]), int(data.get("active", target["active"])), ph, dp, uid),
                )
                conn.commit()
                updated = sanitize_user(conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone(), include_passcode=True)
            finally:
                conn.close()
            BROKER.publish("credentials_updated", {"action": "update", "user": updated}, target_roles={"main_admin"})
            if updated["role"] == "editor":
                ed_pub = dict(updated)
                ed_pub.pop("display_passcode", None)
                BROKER.publish("editor_updated", {"action": "update", "editor": ed_pub}, target_roles={"main_admin", "admin_manager"})
            self._send_json(200, {"user": updated})
            return

        # PATCH /api/clients/<id> (Main Admin only)
        if len(parts) == 3 and parts[0] == "api" and parts[1] == "security" and parts[2].isdigit():
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            sid = int(parts[2])
            conn = get_conn()
            try:
                conn.execute("DELETE FROM security_vault WHERE id = ?", (sid,))
                conn.commit()
            finally:
                conn.close()
            BROKER.publish("security_updated", {"action": "delete", "id": sid}, target_roles={"main_admin"})
            self._send_json(200, {"ok": True})
            return

        if len(parts) == 3 and parts[0] == "api" and parts[1] == "folders" and parts[2].isdigit():
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            fid = int(parts[2])
            conn = get_conn()
            try:
                conn.execute("DELETE FROM client_folders WHERE id = ?", (fid,))
                conn.commit()
            finally:
                conn.close()
            BROKER.publish("folder_updated", {"action": "delete", "id": fid}, target_roles={"main_admin"})
            self._send_json(200, {"ok": True})
            return

        if len(parts) == 3 and parts[0] == "api" and parts[1] == "security" and parts[2].isdigit():
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            sid = int(parts[2])
            data = self._read_json()
            conn = get_conn()
            try:
                row = conn.execute("SELECT * FROM security_vault WHERE id = ?", (sid,)).fetchone()
                if not row:
                    self._send_json(404, {"error": "Security item not found"})
                    return
                conn.execute(
                    """UPDATE security_vault SET title = ?, category = ?, email_username = ?, secret_password = ?, phone_number = ?, domain_tool = ?, notes = ?, updated_at = ? WHERE id = ?""",
                    (
                        data.get("title", row["title"]),
                        data.get("category", row["category"]),
                        data.get("email_username", row["email_username"]),
                        data.get("secret_password", row["secret_password"]),
                        data.get("phone_number", row["phone_number"]),
                        data.get("domain_tool", row["domain_tool"]),
                        data.get("notes", row["notes"]),
                        utc_now(),
                        sid,
                    ),
                )
                conn.commit()
                updated = row_to_dict(conn.execute("SELECT * FROM security_vault WHERE id = ?", (sid,)).fetchone())
            finally:
                conn.close()
            BROKER.publish("security_updated", {"action": "update", "item": updated}, target_roles={"main_admin"})
            self._send_json(200, {"item": updated})
            return

        if len(parts) == 3 and parts[0] == "api" and parts[1] == "folder-works" and parts[2].isdigit():
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            wid = int(parts[2])
            conn = get_conn()
            try:
                conn.execute("DELETE FROM folder_works WHERE id = ?", (wid,))
                conn.commit()
            finally:
                conn.close()
            BROKER.publish("folder_work_updated", {"action": "delete", "id": wid}, target_roles={"main_admin"})
            self._send_json(200, {"ok": True})
            return

        if len(parts) == 3 and parts[0] == "api" and parts[1] == "leads" and parts[2].isdigit():
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            lid = int(parts[2])
            conn = get_conn()
            try:
                conn.execute("DELETE FROM leads WHERE id = ?", (lid,))
                conn.commit()
            finally:
                conn.close()
            BROKER.publish("lead_updated", {"action": "delete", "id": lid}, target_roles={"main_admin"})
            self._send_json(200, {"ok": True})
            return

        if len(parts) == 3 and parts[0] == "api" and parts[1] == "clients" and parts[2].isdigit():
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            cid = int(parts[2])
            data = self._read_json()
            conn = get_conn()
            try:
                row = conn.execute("SELECT * FROM clients WHERE id = ?", (cid,)).fetchone()
                if not row:
                    self._send_json(404, {"error": "Client not found"})
                    return
                conn.execute(
                    """UPDATE clients SET shoot_month = ?, shoot_year = ?, client_name = ?, project_shoot = ?, shoot_date = ?, booking_date = ?,
                       location = ?, deliverables = ?, fee = ?, advance = ?, payment_status = ?, shoot_status = ?, notes = ?, updated_at = ? WHERE id = ?""",
                    (
                        int(data.get("shoot_month", row["shoot_month"])),
                        int(data.get("shoot_year", row["shoot_year"])),
                        data.get("client_name", row["client_name"]),
                        data.get("project_shoot", row["project_shoot"]),
                        data.get("shoot_date", row["shoot_date"]),
                        data.get("booking_date", row["booking_date"]),
                        data.get("location", row["location"]),
                        data.get("deliverables", row["deliverables"]),
                        int(data.get("fee", row["fee"])),
                        int(data.get("advance", row["advance"])),
                        data.get("payment_status", row["payment_status"]),
                        data.get("shoot_status", row["shoot_status"]),
                        data.get("notes", row["notes"]),
                        utc_now(),
                        cid,
                    ),
                )
                conn.commit()
                updated = row_to_dict(conn.execute("SELECT * FROM clients WHERE id = ?", (cid,)).fetchone())
            finally:
                conn.close()
            BROKER.publish("client_updated", {"action": "update", "client": updated}, target_roles={"main_admin"})
            self._send_json(200, {"client": updated})
            return

        if len(parts) == 3 and parts[0] == "api" and parts[1] == "security" and parts[2].isdigit():
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            sid = int(parts[2])
            data = self._read_json()
            conn = get_conn()
            try:
                row = conn.execute("SELECT * FROM security_vault WHERE id = ?", (sid,)).fetchone()
                if not row:
                    self._send_json(404, {"error": "Security item not found"})
                    return
                conn.execute(
                    """UPDATE security_vault SET title = ?, category = ?, email_username = ?, secret_password = ?, phone_number = ?, domain_tool = ?, notes = ?, updated_at = ? WHERE id = ?""",
                    (
                        data.get("title", row["title"]),
                        data.get("category", row["category"]),
                        data.get("email_username", row["email_username"]),
                        data.get("secret_password", row["secret_password"]),
                        data.get("phone_number", row["phone_number"]),
                        data.get("domain_tool", row["domain_tool"]),
                        data.get("notes", row["notes"]),
                        utc_now(),
                        sid,
                    ),
                )
                conn.commit()
                updated = row_to_dict(conn.execute("SELECT * FROM security_vault WHERE id = ?", (sid,)).fetchone())
            finally:
                conn.close()
            BROKER.publish("security_updated", {"action": "update", "item": updated}, target_roles={"main_admin"})
            self._send_json(200, {"item": updated})
            return

        if len(parts) == 3 and parts[0] == "api" and parts[1] == "folder-works" and parts[2].isdigit():
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            wid = int(parts[2])
            data = self._read_json()
            conn = get_conn()
            try:
                row = conn.execute("SELECT * FROM folder_works WHERE id = ?", (wid,)).fetchone()
                if not row:
                    self._send_json(404, {"error": "Work item not found"})
                    return
                wdate = data.get("work_date", row["work_date"])
                wm = int(wdate[5:7]) if len(wdate) >= 7 and wdate[5:7].isdigit() else row["work_month"]
                wy = int(wdate[:4]) if len(wdate) >= 4 and wdate[:4].isdigit() else row["work_year"]
                conn.execute(
                    """UPDATE folder_works SET work_date = ?, work_month = ?, work_year = ?, title = ?, deliverable = ?, sample_url = ?, status = ?, notes = ?, updated_at = ? WHERE id = ?""",
                    (
                        wdate,
                        wm,
                        wy,
                        data.get("title", row["title"]),
                        data.get("deliverable", row["deliverable"]),
                        data.get("sample_url", row["sample_url"]),
                        data.get("status", row["status"]),
                        data.get("notes", row["notes"]),
                        utc_now(),
                        wid,
                    ),
                )
                conn.commit()
                updated = row_to_dict(conn.execute("SELECT * FROM folder_works WHERE id = ?", (wid,)).fetchone())
            finally:
                conn.close()
            BROKER.publish("folder_work_updated", {"action": "update", "work": updated}, target_roles={"main_admin"})
            self._send_json(200, {"work": updated})
            return

        if len(parts) == 3 and parts[0] == "api" and parts[1] == "leads" and parts[2].isdigit():
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            lid = int(parts[2])
            data = self._read_json()
            conn = get_conn()
            try:
                row = conn.execute("SELECT * FROM leads WHERE id = ?", (lid,)).fetchone()
                if not row:
                    self._send_json(404, {"error": "Lead not found"})
                    return
                conn.execute(
                    """UPDATE leads SET firm_name = ?, contact_person = ?, area = ?, whatsapp = ?, instagram = ?, website_details = ?, status = ?, notes = ?, updated_at = ? WHERE id = ?""",
                    (
                        data.get("firm_name", row["firm_name"]),
                        data.get("contact_person", row["contact_person"]),
                        data.get("area", row["area"]),
                        data.get("whatsapp", row["whatsapp"]),
                        data.get("instagram", row["instagram"]),
                        data.get("website_details", row["website_details"]),
                        data.get("status", row["status"]),
                        data.get("notes", row["notes"]),
                        utc_now(),
                        lid,
                    ),
                )
                conn.commit()
                updated = row_to_dict(conn.execute("SELECT * FROM leads WHERE id = ?", (lid,)).fetchone())
            finally:
                conn.close()
            BROKER.publish("lead_updated", {"action": "update", "lead": updated}, target_roles={"main_admin"})
            self._send_json(200, {"lead": updated})
            return

        self._send_json(404, {"error": "Endpoint not found"})

    def do_DELETE(self):
        parsed = urlparse(self.path)
        parts = parsed.path.strip("/").split("/")

        if len(parts) == 3 and parts[0] == "api" and parts[1] == "security" and parts[2].isdigit():
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            sid = int(parts[2])
            conn = get_conn()
            try:
                conn.execute("DELETE FROM security_vault WHERE id = ?", (sid,))
                conn.commit()
            finally:
                conn.close()
            BROKER.publish("security_updated", {"action": "delete", "id": sid}, target_roles={"main_admin"})
            self._send_json(200, {"ok": True})
            return

        if len(parts) == 3 and parts[0] == "api" and parts[1] == "folders" and parts[2].isdigit():
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            fid = int(parts[2])
            conn = get_conn()
            try:
                conn.execute("DELETE FROM client_folders WHERE id = ?", (fid,))
                conn.commit()
            finally:
                conn.close()
            BROKER.publish("folder_updated", {"action": "delete", "id": fid}, target_roles={"main_admin"})
            self._send_json(200, {"ok": True})
            return

        if len(parts) == 3 and parts[0] == "api" and parts[1] == "security" and parts[2].isdigit():
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            sid = int(parts[2])
            data = self._read_json()
            conn = get_conn()
            try:
                row = conn.execute("SELECT * FROM security_vault WHERE id = ?", (sid,)).fetchone()
                if not row:
                    self._send_json(404, {"error": "Security item not found"})
                    return
                conn.execute(
                    """UPDATE security_vault SET title = ?, category = ?, email_username = ?, secret_password = ?, phone_number = ?, domain_tool = ?, notes = ?, updated_at = ? WHERE id = ?""",
                    (
                        data.get("title", row["title"]),
                        data.get("category", row["category"]),
                        data.get("email_username", row["email_username"]),
                        data.get("secret_password", row["secret_password"]),
                        data.get("phone_number", row["phone_number"]),
                        data.get("domain_tool", row["domain_tool"]),
                        data.get("notes", row["notes"]),
                        utc_now(),
                        sid,
                    ),
                )
                conn.commit()
                updated = row_to_dict(conn.execute("SELECT * FROM security_vault WHERE id = ?", (sid,)).fetchone())
            finally:
                conn.close()
            BROKER.publish("security_updated", {"action": "update", "item": updated}, target_roles={"main_admin"})
            self._send_json(200, {"item": updated})
            return

        if len(parts) == 3 and parts[0] == "api" and parts[1] == "folder-works" and parts[2].isdigit():
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            wid = int(parts[2])
            conn = get_conn()
            try:
                conn.execute("DELETE FROM folder_works WHERE id = ?", (wid,))
                conn.commit()
            finally:
                conn.close()
            BROKER.publish("folder_work_updated", {"action": "delete", "id": wid}, target_roles={"main_admin"})
            self._send_json(200, {"ok": True})
            return

        if len(parts) == 3 and parts[0] == "api" and parts[1] == "leads" and parts[2].isdigit():
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            lid = int(parts[2])
            conn = get_conn()
            try:
                conn.execute("DELETE FROM leads WHERE id = ?", (lid,))
                conn.commit()
            finally:
                conn.close()
            BROKER.publish("lead_updated", {"action": "delete", "id": lid}, target_roles={"main_admin"})
            self._send_json(200, {"ok": True})
            return

        if len(parts) == 3 and parts[0] == "api" and parts[1] == "clients" and parts[2].isdigit():
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            cid = int(parts[2])
            conn = get_conn()
            try:
                conn.execute("DELETE FROM clients WHERE id = ?", (cid,))
                conn.commit()
            finally:
                conn.close()
            BROKER.publish("client_updated", {"action": "delete", "id": cid}, target_roles={"main_admin"})
            self._send_json(200, {"ok": True})
            return

        if len(parts) == 3 and parts[0] == "api" and parts[1] == "vault" and parts[2].isdigit():
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            fid = int(parts[2])
            conn = get_conn()
            try:
                row = conn.execute("SELECT stored_name FROM pdf_vault WHERE id = ?", (fid,)).fetchone()
                if row:
                    fpath = os.path.join(UPLOAD_DIR, row["stored_name"])
                    if os.path.isfile(fpath):
                        os.remove(fpath)
                    conn.execute("DELETE FROM pdf_vault WHERE id = ?", (fid,))
                    conn.commit()
            finally:
                conn.close()
            BROKER.publish("vault_updated", {"action": "delete", "id": fid}, target_roles={"main_admin"})
            self._send_json(200, {"ok": True})
            return

        if len(parts) == 3 and parts[0] == "api" and parts[1] == "tasks" and parts[2].isdigit():
            user, _ = self._require_role(["main_admin", "admin_manager"])
            if not user:
                return
            tid = int(parts[2])
            conn = get_conn()
            try:
                row = conn.execute("SELECT editor_id FROM tasks WHERE id = ?", (tid,)).fetchone()
                conn.execute("DELETE FROM tasks WHERE id = ?", (tid,))
                conn.commit()
            finally:
                conn.close()
            if row:
                BROKER.publish("task_deleted", {"id": tid}, target_user_id=row["editor_id"])
            self._send_json(200, {"ok": True})
            return

        if len(parts) == 3 and parts[0] == "api" and parts[1] == "salaries" and parts[2].isdigit():
            user, _ = self._require_role(["main_admin", "admin_manager"])
            if not user:
                return
            sid = int(parts[2])
            conn = get_conn()
            try:
                row = conn.execute("SELECT editor_id FROM salaries WHERE id = ?", (sid,)).fetchone()
                conn.execute("DELETE FROM salaries WHERE id = ?", (sid,))
                conn.commit()
            finally:
                conn.close()
            if row:
                BROKER.publish("salary_deleted", {"id": sid}, target_user_id=row["editor_id"])
            self._send_json(200, {"ok": True})
            return

        if len(parts) == 3 and parts[0] == "api" and parts[1] == "credentials":
            user, _ = self._require_role(["main_admin"])
            if not user:
                return
            uid = parts[2]
            if uid == user["id"]:
                self._send_json(400, {"error": "Cannot delete your own Super Admin account"})
                return
            conn = get_conn()
            try:
                conn.execute("DELETE FROM users WHERE id = ?", (uid,))
                conn.commit()
            finally:
                conn.close()
            BROKER.publish("credentials_updated", {"action": "delete", "id": uid}, target_roles={"main_admin"})
            self._send_json(200, {"ok": True})
            return

        self._send_json(404, {"error": "Endpoint not found"})

    def _handle_login(self):
        data = self._read_json()
        uid = (data.get("id") or "").strip().upper()
        passcode = (data.get("passcode") or "").strip()
        login_tab = (data.get("login_tab") or "").strip()  # 'editor', 'admin_manager', 'main_admin'
        if not uid or not passcode:
            self._send_json(400, {"error": "ID and passcode are required"})
            return
        conn = get_conn()
        try:
            row = conn.execute("SELECT * FROM users WHERE UPPER(id) = ?", (uid,)).fetchone()
            if not row or not verify_passcode(passcode, row["passcode_hash"]):
                self._send_json(401, {"error": "Invalid ID or password"})
                return
            if not row["active"]:
                self._send_json(403, {"error": "Account is suspended. Contact Super Admin."})
                return
            # Enforce three-tier login tab separation
            if login_tab and row["role"] != login_tab:
                if login_tab == "admin_manager":
                    self._send_json(403, {"error": "Access denied: Only Super Admin-issued Manager credentials can use Manager Login."})
                    return
                if login_tab == "main_admin":
                    self._send_json(403, {"error": "Access denied: Only Super Admin credentials are allowed here."})
                    return
                if login_tab == "editor":
                    self._send_json(403, {"error": "Please sign in via Manager Login or Super Admin tab."})
                    return
            token = secrets.token_urlsafe(32)
            conn.execute("INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)", (token, row["id"], utc_now()))
            conn.commit()
            user = sanitize_user(row)
        finally:
            conn.close()
        self._send_json(200, {"token": token, "user": user})

    def _handle_bootstrap(self, user: dict):
        conn = get_conn()
        try:
            role = user["role"]
            payload = {"user": user}
            if role == "main_admin":
                payload["clients"] = rows_to_list(conn.execute("SELECT * FROM clients ORDER BY shoot_year DESC, shoot_month DESC, id DESC").fetchall())
                payload["vault"] = rows_to_list(conn.execute("SELECT * FROM pdf_vault ORDER BY id DESC").fetchall())
                payload["users"] = [sanitize_user(r, include_passcode=True) for r in conn.execute("SELECT * FROM users ORDER BY role, id").fetchall()]
                payload["editors"] = [u for u in payload["users"] if u["role"] == "editor"]
                payload["tasks"] = rows_to_list(conn.execute("SELECT * FROM tasks ORDER BY id DESC").fetchall())
                payload["alerts"] = rows_to_list(conn.execute("SELECT * FROM alerts ORDER BY id DESC LIMIT 60").fetchall())
                payload["salaries"] = rows_to_list(conn.execute("SELECT * FROM salaries ORDER BY year_num DESC, month_num DESC, editor_id").fetchall())
                payload["leads"] = rows_to_list(conn.execute("SELECT * FROM leads ORDER BY id ASC").fetchall())
                tpl_row = conn.execute("SELECT value FROM app_settings WHERE key = 'lead_template'").fetchone()
                payload["lead_template"] = tpl_row["value"] if tpl_row else ""
                payload["folders"] = rows_to_list(conn.execute("SELECT * FROM client_folders ORDER BY id ASC").fetchall())
                payload["folder_works"] = rows_to_list(conn.execute("SELECT * FROM folder_works ORDER BY work_date DESC, id DESC").fetchall())
                payload["security_vault"] = rows_to_list(conn.execute("SELECT * FROM security_vault ORDER BY id DESC").fetchall())
            elif role == "admin_manager":
                payload["editors"] = [sanitize_user(r) for r in conn.execute("SELECT * FROM users WHERE role = 'editor' ORDER BY id").fetchall()]
                payload["tasks"] = rows_to_list(conn.execute("SELECT * FROM tasks ORDER BY id DESC").fetchall())
                payload["alerts"] = rows_to_list(conn.execute("SELECT * FROM alerts ORDER BY id DESC LIMIT 60").fetchall())
                payload["salaries"] = rows_to_list(conn.execute("SELECT * FROM salaries ORDER BY year_num DESC, month_num DESC, editor_id").fetchall())
                payload["leads"] = rows_to_list(conn.execute("SELECT * FROM leads ORDER BY id ASC").fetchall())
                tpl_row = conn.execute("SELECT value FROM app_settings WHERE key = 'lead_template'").fetchone()
                payload["lead_template"] = tpl_row["value"] if tpl_row else ""
                payload["folders"] = rows_to_list(conn.execute("SELECT * FROM client_folders ORDER BY id ASC").fetchall())
                payload["folder_works"] = rows_to_list(conn.execute("SELECT * FROM folder_works ORDER BY work_date DESC, id DESC").fetchall())
                payload["security_vault"] = rows_to_list(conn.execute("SELECT * FROM security_vault ORDER BY id DESC").fetchall())
            else:
                payload["tasks"] = rows_to_list(conn.execute("SELECT * FROM tasks WHERE editor_id = ? ORDER BY id DESC", (user["id"],)).fetchall())
                payload["salaries"] = rows_to_list(conn.execute("SELECT * FROM salaries WHERE editor_id = ? ORDER BY year_num DESC, month_num DESC", (user["id"],)).fetchall())
            self._send_json(200, payload)
        finally:
            conn.close()

    def _handle_sse(self):
        user, _ = self._get_auth_user()
        if not user:
            self._send_json(401, {"error": "Authentication required for SSE"})
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "keep-alive")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()

        q = BROKER.subscribe(user["id"], user["role"])
        try:
            self.wfile.write(f"event: connected\ndata: {json.dumps({'user_id': user['id'], 'role': user['role']})}\n\n".encode("utf-8"))
            self.wfile.flush()
            while True:
                try:
                    event_type, msg = q.get(timeout=20)
                    chunk = f"event: {event_type}\ndata: {msg}\n\n".encode("utf-8")
                    self.wfile.write(chunk)
                    self.wfile.flush()
                except queue.Empty:
                    self.wfile.write(b": keepalive\n\n")
                    self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            BROKER.unsubscribe(q)

    def _serve_static(self, path: str):
        rel = "index.html" if path in ("/", "") else path.lstrip("/")
        safe_path = os.path.normpath(os.path.join(PUBLIC_DIR, rel))
        if not safe_path.startswith(PUBLIC_DIR) or not os.path.isfile(safe_path):
            safe_path = os.path.join(PUBLIC_DIR, "index.html")
        ctype, _ = mimetypes.guess_type(safe_path)
        if safe_path.endswith(".webmanifest"):
            ctype = "application/manifest+json"
        if not ctype:
            ctype = "application/octet-stream"
        with open(safe_path, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        if safe_path.endswith("sw.js"):
            self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)


def main():
    init_db()
    restore_from_cloud()
    server = ThreadingHTTPServer(("0.0.0.0", PORT), FocusCinemaHandler)
    print(f"Focus Cinema PWA running on http://localhost:{PORT}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down Focus Cinema server.")
        server.server_close()


if __name__ == "__main__":
    main()
