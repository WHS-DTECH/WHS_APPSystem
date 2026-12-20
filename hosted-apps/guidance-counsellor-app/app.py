import os
import time
import hashlib
import hmac
import datetime
import re
import secrets
import stat
import tempfile
from flask import Flask, abort, g, has_request_context, request, redirect, session, url_for, render_template_string, jsonify
from werkzeug.local import LocalProxy

from database import StudentBackend, ADMIN_USERNAME
from dashboard import DASHBOARD_WEB_TEMPLATE, build_dashboard_context
from login import render_login_page, render_register_page
from search import filter_students, render_search_page
from editor import (
    build_empty_student,
    normalize_student_payload,
    render_editor_page,
    render_profile_page,
    render_sessions_page,
)
from google_auth import build_google_auth_url, exchange_code_for_token, fetch_google_user_info
from navbar import build_global_navbar
from footer import build_global_footer
from spreadsheet_sync import sync_spreadsheet_folder


app = Flask(__name__)
app.secret_key = os.getenv("SECRET_KEY", "dev-secret-key")
app.config["PREFERRED_URL_SCHEME"] = "https"

live_backend = StudentBackend()


def request_backend():
    if not has_request_context() or not getattr(g, "whs_test_id", ""):
        return live_backend
    if not hasattr(g, "guidance_test_backend"):
        directory = os.path.join(tempfile.gettempdir(), "whs-guidance-test")
        os.makedirs(directory, mode=0o700, exist_ok=True)
        directory_stat = os.lstat(directory)
        if (not stat.S_ISDIR(directory_stat.st_mode)
                or (os.name != "nt" and (directory_stat.st_mode & 0o077 or directory_stat.st_uid != os.getuid()))):
            raise RuntimeError("Guidance test directory is not private.")
        filename = os.path.join(directory, g.whs_test_id + ".sqlite")
        try:
            descriptor = os.open(filename, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            os.close(descriptor)
        except FileExistsError:
            file_stat = os.lstat(filename)
            if (not stat.S_ISREG(file_stat.st_mode)
                    or (os.name != "nt" and (file_stat.st_mode & 0o077 or file_stat.st_uid != os.getuid()))):
                raise RuntimeError("Guidance test database is not private.")
        g.guidance_test_backend = StudentBackend(test_db_path=filename)
    return g.guidance_test_backend


backend = LocalProxy(request_backend)
GOOGLE_CLIENT_ID = os.getenv("GOOGLE_CLIENT_ID", "")
GOOGLE_CLIENT_SECRET = os.getenv("GOOGLE_CLIENT_SECRET", "")
GOOGLE_REDIRECT_URI = os.getenv(
    "GOOGLE_REDIRECT_URI",
    "https://guidancecounsellorapp.onrender.com/auth/google/callback",
)


def current_user():
    return session.get("user")


def current_role():
    if app.config.get("WHS_HOSTED"):
        role = getattr(g, "whs_role", None)
        if role not in {"ADMIN", "Counsellor", "AppBuilder"}:
            abort(403, description="A valid app role must be assigned through Global Control.")
        return role
    user = current_user()
    if not user:
        return None
    role = backend.get_user_role(user)
    session["role"] = role
    if role not in {"ADMIN", "Counsellor", "AppBuilder"}:
        return "Counsellor"
    return role


def login_required():
    return current_user() is not None


def current_global_navbar():
    if app.config.get("WHS_HOSTED"):
        return ""
    role = current_role()
    return build_global_navbar(role, app.config.get("WHS_ROLE_MANAGEMENT_URL"))


@app.before_request
def enforce_hosted_role_control():
    if not app.config.get("WHS_HOSTED"):
        return None
    current_role()
    test_id = getattr(g, "whs_test_id", "")
    write_paths = {"/students/edit", "/students/delete", "/students/sessions/type", "/students/sessions/details"}
    if request.method == "POST" and request.path in write_paths:
        if request.form.get("_whs_test_view", "") != test_id:
            abort(409, description="The Guidance view changed. Reload the page before saving.")
    if test_id:
        if request.path in {"/students/sync-spreadsheets", "/admin/sync-spreadsheets"}:
            abort(403, description="Spreadsheet access is unavailable in the test view.")
        if request.method not in {"GET", "HEAD", "OPTIONS"} and request.path not in write_paths:
            abort(403, description="This action is unavailable in the test view.")
    elif os.getenv("GUIDANCE_COUNSELLOR_RECOVERY_ENABLED") == "true":
        state = live_backend.get_recovery_state()
        g.guidance_generation = state["generation"]
        if request.method not in {"GET", "HEAD", "OPTIONS"}:
            if state["paused"]:
                abort(503, description="Guidance changes are paused for recovery.")
            if request.form.get("_guidance_generation", "") != state["generation"]:
                abort(409, description="The Guidance view has changed. Reload the page before saving.")
    if request.path in {"/user-roles", "/account/restore-admin"}:
        return redirect(app.config["WHS_ROLE_MANAGEMENT_URL"], code=303)
    if request.path in {"/login", "/register", "/auth/google/login", "/auth/google/callback"}:
        abort(403, description="Use the school Google sign-in, not the legacy login.")
    return None


def current_global_footer():
    return build_global_footer()


@app.context_processor
def inject_global_layout_bits():
    return {"global_footer": current_global_footer()}


@app.after_request
def hosted_screen_layout(response):
    if app.config.get("WHS_HOSTED") and response.mimetype == "text/html" and not response.direct_passthrough:
        html = response.get_data(as_text=True)
        prefix = request.script_root or os.getenv("SCRIPT_NAME", "")
        stylesheet = f'{prefix.rstrip("/")}/static/hosted-layout.css'
        html = html.replace("</head>", f'<link rel="stylesheet" href="{stylesheet}"></head>')
        if hasattr(g, "guidance_generation"):
            marker = f'<input type="hidden" name="_guidance_generation" value="{g.guidance_generation}">'
            html = re.sub(r'(<form\b[^>]*\bmethod\s*=\s*["\']?post["\']?[^>]*>)',
                          lambda match: match.group(1) + marker, html, flags=re.IGNORECASE)
        if getattr(g, "whs_test_id", ""):
            banner = ('<div role="status" style="background:#fff3cd;color:#432;'
                      'padding:12px;text-align:center;font-weight:bold">'
                      'Counsellor TEST view — temporary dummy data only; never enter real student information. '
                      'Your account remains ADMIN. '
                      '<a href="/student-apps/guidance-counsellor-app/test-view?mode=admin">Return to ADMIN view</a></div>')
            html = re.sub(r"(<body\b[^>]*>)", lambda match: match.group(1) + banner, html, count=1, flags=re.IGNORECASE)
            marker = f'<input type="hidden" name="_whs_test_view" value="{g.whs_test_id}">'
            html = re.sub(r'(<form\b[^>]*\bmethod\s*=\s*["\']?post["\']?[^>]*>)',
                          lambda match: match.group(1) + marker, html, flags=re.IGNORECASE)
            response.headers["Cache-Control"] = "private, no-store"
        response.set_data(html)
    return response


def students_for_role(role):
    def mask_value(value):
        text = str(value or "").strip()
        if not text:
            return ""
        digest = hashlib.sha256(text.encode("utf-8")).hexdigest()[:10].upper()
        return f"ENC-{digest}"

    def mask_student(student):
        masked = dict(student)
        for key in [
            "full_name",
            "preferred_name",
            "dob",
            "gender",
            "ethnicity",
            "address",
            "phone",
            "referral_type",
            "whanau",
            "care_giver",
            "notes",
            "classification",
            "current_year_level",
            "year_level",
            "preferred_pronoun",
            "session_type",
        ]:
            masked[key] = mask_value(masked.get(key, ""))
        if isinstance(masked.get("sessions"), list):
            masked["sessions"] = [mask_value(v) for v in masked.get("sessions", [])]
        masked.pop("session_details", None)
        return masked

    if role == "AppBuilder":
        return backend.get_dummy_students(), "dummy dataset", False

    students = backend.get_all_students_list()
    if role == "ADMIN":
        return [mask_student(s) for s in students], "live dataset (masked)", False

    return students, "test dataset" if getattr(g, "whs_test_id", "") else "live dataset", True


def find_student_by_id(student_id):
    return backend.get_student(student_id)


def spreadsheet_upload_root():
    configured = (os.getenv("SPREADSHEET_UPLOAD_DIR") or "").strip()
    if configured:
        os.makedirs(configured, exist_ok=True)
        return configured

    persistent_dir = "/var/data/spreadsheet_uploads"
    if os.path.isdir("/var/data"):
        os.makedirs(persistent_dir, exist_ok=True)
        return persistent_dir

    local_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "ClientSSUploads")
    os.makedirs(local_dir, exist_ok=True)
    return local_dir


@app.route("/")
def index():
    if current_user():
        if current_role() == "Counsellor":
            return redirect(url_for("dashboard"))
        return render_login_page(
            user=current_user(),
            role=current_role(),
            google_enabled=bool(GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET),
            global_navbar=current_global_navbar(),
        )
    return render_login_page(google_enabled=bool(GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET))


@app.route("/login", methods=["POST"])
def login():
    username = (request.form.get("username") or "").strip()
    password = (request.form.get("password") or "").strip()
    if backend.verify_user_login(username, password):
        session["user"] = username
        session["role"] = backend.get_user_role(username)
        return redirect(url_for("dashboard"))
    return render_login_page(
        message="Invalid username or password",
        google_enabled=bool(GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET),
    )


@app.route("/register", methods=["GET", "POST"])
def register():
    if request.method == "POST":
        username = (request.form.get("username") or "").strip()
        password = (request.form.get("password") or "").strip()
        if not username or not password:
            return render_register_page(message="Username and password are required")
        backend.register_user(username, password)
        if backend.get_user_role(username) not in {"ADMIN", "Counsellor", "AppBuilder"}:
            backend.set_user_role(username, "Counsellor")
        session["user"] = username
        session["role"] = backend.get_user_role(username)
        return redirect(url_for("dashboard"))
    return render_register_page()


@app.route("/auth/google/login")
def google_login():
    if not GOOGLE_CLIENT_ID or not GOOGLE_CLIENT_SECRET:
        return redirect(url_for("index"))
    return redirect(build_google_auth_url(GOOGLE_CLIENT_ID, GOOGLE_REDIRECT_URI))


@app.route("/auth/google/callback")
def google_callback():
    code = (request.args.get("code") or "").strip()
    if not code:
        return render_login_page(
            message="Google login was cancelled.",
            google_enabled=bool(GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET),
        )

    access_token = exchange_code_for_token(
        code,
        GOOGLE_CLIENT_ID,
        GOOGLE_CLIENT_SECRET,
        GOOGLE_REDIRECT_URI,
    )
    if not access_token:
        return render_login_page(
            message="Google login failed.",
            google_enabled=bool(GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET),
        )

    user_info = fetch_google_user_info(access_token)
    email = (user_info.get("email") or "").strip()
    if not email:
        return render_login_page(
            message="Google login did not return an email address.",
            google_enabled=bool(GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET),
        )

    backend.set_google_login(email, user_info.get("name") or email)
    if backend.get_user_role(email) not in {"ADMIN", "Counsellor", "AppBuilder"}:
        backend.set_user_role(email, "Counsellor")

    session["user"] = email
    session["role"] = backend.get_user_role(email)
    return redirect(url_for("dashboard"))


@app.route("/dashboard")
def dashboard():
    if not login_required():
        return redirect(url_for("index"))

    role = current_role()
    user_email = (current_user() or "").strip().lower()
    recovery_email = (ADMIN_USERNAME or "").strip().lower()
    students, data_label, _ = students_for_role(role)
    context = build_dashboard_context(
        user=current_user(),
        role=role,
        data_label=data_label,
        students=students,
        can_restore_admin=(not app.config.get("WHS_HOSTED") and role != "ADMIN" and user_email == recovery_email),
    )
    context["global_navbar"] = current_global_navbar()
    return render_template_string(DASHBOARD_WEB_TEMPLATE, **context)


@app.route("/account/restore-admin", methods=["POST"])
def account_restore_admin():
    if not login_required():
        return redirect(url_for("index"))

    user_email = (current_user() or "").strip()
    if user_email.lower() != (ADMIN_USERNAME or "").strip().lower():
        return redirect(url_for("dashboard"))

    backend.set_user_role(user_email, "ADMIN")
    session["role"] = backend.get_user_role(user_email)
    return redirect(url_for("dashboard"))


@app.get("/api/school-search")
def school_search():
    if not login_required():
        return jsonify(error="Sign in through the school system to search."), 401
    query = (request.args.get("q") or "").strip()
    if not 2 <= len(query) <= 100:
        return jsonify(error="Enter between 2 and 100 characters to search this module."), 400
    role = current_role()
    permitted, _, _ = students_for_role(role)
    matches = filter_students(permitted, query)
    results = []
    for title, endpoint in [("Dashboard", "dashboard"), ("Students", "students"), ("Dataset Manager", "infrastructure")]:
        if query.lower() in title.lower():
            results.append({"title": title, "kind": "Page", "description": "", "url": url_for(endpoint)})
    for student in matches[:51]:
        student_id = str(student.get("student_id", ""))
        url = url_for("student_profile", student_id=student_id) if role == "Counsellor" else url_for("students", q=student_id)
        results.append({"title": str(student.get("full_name") or student_id),
                        "description": student_id, "kind": "Student", "url": url})
    results.sort(key=lambda record: record["title"].lower())
    response = jsonify(module="Guidance Counsellor App", results=results[:50], truncated=len(results) > 50)
    response.headers["Cache-Control"] = "private, no-store"
    return response


@app.route("/students")
def students():
    if not login_required():
        return redirect(url_for("index"))

    role = current_role()
    all_students, data_label, can_edit = students_for_role(role)
    query = (request.args.get("q") or "").strip()
    filtered = filter_students(all_students, query)
    base_message = None if can_edit else "AppBuilder can view students using dummy data only."
    sync_message = (request.args.get("sync_result") or "").strip()
    if sync_message:
        message = sync_message
    else:
        message = base_message

    db_path = ""
    db_storage_label = ""
    if role == "ADMIN":
        db_path = backend.db_name
        if getattr(backend, "storage_kind", "sqlite") == "postgresql":
            db_storage_label = "Managed PostgreSQL"
        else:
            env_override = bool((os.getenv("STUDENT_DB_PATH") or os.getenv("DATABASE_PATH") or "").strip())
            normalized_path = str(db_path).replace("\\", "/")
            is_persistent = env_override or normalized_path.startswith("/var/data/")
            db_storage_label = "Persistent disk" if is_persistent else "Container/local disk"

    return render_search_page(
        students=filtered,
        query=query,
        role=role,
        data_label=data_label,
        is_admin=(role == "ADMIN"),
        can_edit=can_edit,
        show_sidebar_add_button=(role in {"ADMIN", "Counsellor"}),
        message=message,
        global_navbar=current_global_navbar(),
        db_path=db_path,
        db_storage_label=db_storage_label,
    )


@app.route("/admin/sync-spreadsheets", methods=["POST"])
def admin_sync_spreadsheets():
    if not login_required():
        return redirect(url_for("index"))

    role = current_role()
    if role != "ADMIN":
        return redirect(url_for("students", sync_result="Access denied: ADMIN only."))

    sync_folder = os.path.join(os.path.dirname(os.path.abspath(__file__)), "ClientSS")
    result = sync_spreadsheet_folder(sync_folder, backend)

    summary = f"Sync complete: {result['imported']} imported, {result['skipped']} skipped."
    if result.get("files"):
        summary = summary + " " + " | ".join(result["files"][:2])
    return redirect(url_for("students", sync_result=summary))


@app.route("/students/edit", methods=["GET", "POST"])
def students_edit():
    if not login_required():
        return redirect(url_for("index"))

    role = current_role()
    if role == "AppBuilder":
        abort(403, description="Builders use dummy data and cannot write student records.")
    if role != "Counsellor":
        # Non-counsellor users may open blank forms and save new test records,
        # but they cannot open or overwrite existing live records.
        if request.method == "POST":
            requested_id = (request.form.get("student_id") or "").strip()
            if requested_id and find_student_by_id(requested_id):
                return redirect(url_for("students", sync_result="Only Counsellor role can edit existing student records."))

            student_id = requested_id or f"ST-{int(time.time())}"
            payload = normalize_student_payload(request.form, existing_student_id=student_id)
            payload["student_id"] = student_id
            backend.upsert_student(student_id, payload)
            return redirect(url_for("students", sync_result="Saved new test student record."))

        requested_id = (request.args.get("student_id") or "").strip()
        if requested_id:
            return redirect(url_for("students", sync_result="Only Counsellor role can open existing student records."))

        return render_editor_page(
            build_empty_student(""),
            message="Blank form view. You can save new test records, but existing records are locked.",
            global_navbar=current_global_navbar(),
        )

    if request.method == "POST":
        requested_id = (request.form.get("student_id") or "").strip()
        existing = find_student_by_id(requested_id) if requested_id else None
        student_id = requested_id or f"ST-{int(time.time())}"
        payload = normalize_student_payload(request.form, existing_student_id=student_id)
        if existing:
            payload = {**existing, **payload}
        payload["student_id"] = student_id
        backend.upsert_student(student_id, payload)
        return redirect(url_for("students"))

    requested_id = (request.args.get("student_id") or "").strip()
    if requested_id:
        student = find_student_by_id(requested_id)
        if not student:
            return render_editor_page(
                build_empty_student(requested_id),
                message="Student not found. You can save to create a new record.",
                global_navbar=current_global_navbar(),
            )
        return render_editor_page(student, global_navbar=current_global_navbar())

    return render_editor_page(
        build_empty_student(""),
        global_navbar=current_global_navbar(),
    )


@app.route("/students/profile")
def student_profile():
    if not login_required():
        return redirect(url_for("index"))

    role = current_role()
    if role != "Counsellor":
        return redirect(url_for("students", sync_result="Only Counsellor role can open plaintext student profiles."))

    requested_id = (request.args.get("student_id") or "").strip()
    if not requested_id:
        return redirect(url_for("students"))

    student = find_student_by_id(requested_id)
    if not student:
        return redirect(url_for("students", sync_result="Student not found."))

    return render_profile_page(student, can_edit=True, global_navbar=current_global_navbar())


@app.route("/students/sessions")
def student_sessions():
    if not login_required():
        return redirect(url_for("index"))

    role = current_role()
    if role != "Counsellor":
        return redirect(url_for("students", sync_result="Only Counsellor role can open plaintext session details."))

    requested_id = (request.args.get("student_id") or "").strip()
    if not requested_id:
        return redirect(url_for("students"))

    student = find_student_by_id(requested_id)
    if not student:
        return redirect(url_for("students", sync_result="Student not found."))

    query = (request.args.get("q") or "").strip()
    mode = (request.args.get("mode") or "date").strip().lower()
    if mode not in {"date", "referral"}:
        mode = "date"
    csrf_token = session.setdefault("guidance_session_type_csrf", secrets.token_urlsafe(32))
    return render_sessions_page(
        student,
        can_edit=True,
        query=query,
        mode=mode,
        global_navbar=current_global_navbar(),
        csrf_token=csrf_token,
    )


@app.post("/students/sessions/type")
@app.post("/students/sessions/details")
def update_session_details():
    if not login_required():
        return redirect(url_for("index"))
    if current_role() != "Counsellor":
        abort(403, description="Only Counsellors can edit session details.")
    token = request.form.get("csrf", "")
    expected = session.get("guidance_session_type_csrf", "")
    if not expected or not hmac.compare_digest(token.encode("utf-8"), expected.encode("utf-8")):
        abort(403, description="Invalid session form. Reload the page and try again.")

    student_id = (request.form.get("student_id") or "").strip()
    session_time = (request.form.get("session_time") or "").strip()
    if request.path.endswith("/type"):
        field = "session_type"
        value = (request.form.get("session_type") or "").strip()
    else:
        field = request.form.get("field", "")
        value = (request.form.get("value") or "").strip()
    if not student_id or not session_time or field not in {"session_type", "classification", "referral_type"} or len(value) > 100:
        abort(400, description="A session and a valid detail of up to 100 characters are required.")
    student = find_student_by_id(student_id)
    if not student:
        abort(404, description="Student not found.")
    if student.get("sessions", []).count(session_time) != 1:
        abort(409, description="Session time is missing or not unique. Review the student's session times.")
    details = student.get("session_details", {})
    if not isinstance(details, dict) or not isinstance(details.get(session_time, {}), dict):
        abort(409, description="Session details are invalid and could not be updated.")
    details[session_time] = {**details.get(session_time, {}), field: value}
    student["session_details"] = details
    backend.upsert_student(student_id, student)
    return redirect(url_for("student_sessions", student_id=student_id))


@app.route("/students/sessions/new")
def student_sessions_new():
    if not login_required():
        return redirect(url_for("index"))

    role = current_role()
    message = (
        "Select a student, then choose Add Session on their profile."
        if role == "Counsellor"
        else "Only Counsellors can add sessions."
    )
    return redirect(url_for("students", sync_result=message))


@app.route("/students/sync-spreadsheets", methods=["GET", "POST"])
def students_sync_spreadsheets_page():
        if not login_required():
                return redirect(url_for("index"))

        role = current_role()
        if role == "AppBuilder":
                abort(403, description="Builders cannot access live spreadsheet uploads or synchronisation.")
        if role not in {"ADMIN", "Counsellor", "AppBuilder"}:
                return redirect(url_for("dashboard"))

        message = ""
        now_text = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")

        if request.method == "POST":
                action = (request.form.get("action") or "").strip()

                if action == "upload_folder":
                        folder_alias = (request.form.get("folder_alias") or "").strip() or "Uploaded Folder"
                        upload_files = request.files.getlist("spreadsheet_files")
                        xlsx_files = []
                        for file_obj in upload_files:
                                file_name = (file_obj.filename or "").strip()
                                if not file_name:
                                        continue
                                if file_name.lower().endswith(".xlsx"):
                                        xlsx_files.append(file_obj)

                        if not xlsx_files:
                                message = "No .xlsx files selected."
                        else:
                                upload_root = spreadsheet_upload_root()
                                folder_key = f"folder-{int(time.time())}"
                                target_dir = os.path.join(upload_root, folder_key)
                                os.makedirs(target_dir, exist_ok=True)

                                first_name = (xlsx_files[0].filename or "")
                                if "/" in first_name:
                                        candidate = first_name.split("/")[0].strip()
                                        if candidate:
                                                folder_alias = candidate
                                elif "\\" in first_name:
                                        candidate = first_name.split("\\")[0].strip()
                                        if candidate:
                                                folder_alias = candidate

                                saved_count = 0
                                for file_obj in xlsx_files:
                                        incoming_name = (file_obj.filename or "").replace("\\", "/")
                                        clean_name = os.path.basename(incoming_name)
                                        stored_name = f"{int(time.time()*1000)}-{clean_name}"
                                        file_path = os.path.join(target_dir, stored_name)
                                        file_obj.save(file_path)
                                        backend.record_spreadsheet_upload(clean_name, stored_name, folder_alias, now_text)
                                        saved_count += 1

                                backend.set_sync_config("spreadsheet_folder_label", folder_alias, now_text)
                                backend.set_sync_config("spreadsheet_folder_path", target_dir, now_text)
                                message = f"Uploaded {saved_count} spreadsheet file(s). Stored folder link updated."

                elif action == "run_sync":
                        folder_path = backend.get_sync_config("spreadsheet_folder_path").get("value", "")
                        if not folder_path:
                                message = "No stored folder link found. Upload spreadsheets first."
                        else:
                                result = sync_spreadsheet_folder(folder_path, backend)
                                message = f"Sync complete: {result['imported']} imported, {result['skipped']} skipped."
                                if result.get("files"):
                                        message += " " + " | ".join(result["files"][:3])

        folder_label_info = backend.get_sync_config("spreadsheet_folder_label")
        folder_path_info = backend.get_sync_config("spreadsheet_folder_path")
        uploads = backend.list_spreadsheet_uploads(200)

        return render_template_string(
                """
                <!doctype html>
                <html>
                    <head>
                        <meta charset="utf-8">
                        <meta name="viewport" content="width=device-width, initial-scale=1">
                        <title>Sync Spreadsheets</title>
                        <style>
                            body { font-family: Arial, sans-serif; margin: 0; background: #eef1f7; color: #1a243b; }
                            .page { max-width: 1100px; margin: 20px auto; padding: 0 14px 20px; }
                            .card { background:#fff; border-radius:14px; padding:18px; box-shadow: 0 8px 20px rgba(0,0,0,0.06); }
                            .toolbar a { margin-right: 8px; color: #3b5d8b; }
                            .row { margin-top: 14px; }
                            label { display:block; margin-bottom:6px; color:#5b677e; }
                            input[type='text'], input[type='file'] { width: 100%; padding: 10px; border:1px solid #d8e1ef; border-radius:8px; }
                            button { margin-top: 10px; padding: 10px 14px; border:0; border-radius: 8px; background:#1f2937; color:white; cursor:pointer; }
                            .sync-btn { background:#0f766e; }
                            .msg { margin-top: 10px; color: #b91c1c; }
                            .ok { margin-top: 10px; color: #065f46; }
                            table { width:100%; border-collapse: collapse; margin-top: 12px; }
                            th, td { border-bottom: 1px solid #e5e7eb; text-align:left; padding: 9px; font-size: 14px; }
                            .muted { color:#6b7280; font-size: 14px; }
                        </style>
                    </head>
                    <body>
                        {{ global_navbar|safe }}
                        <div class="page">
                            <div class="card">
                                <h1>Sync Spreadsheets</h1>
                                <div class="toolbar"><a href="/students/edit">Back to Add Student</a> | <a href="/students">Students</a> | <a href="/dashboard">Dashboard</a></div>

                                <p class="muted">Role: {{ role }}</p>
                                {% if message %}<p class="ok">{{ message }}</p>{% endif %}

                                <div class="row">
                                    <h3>1. Upload Folder Files</h3>
                                    <form method="post" enctype="multipart/form-data">
                                        <input type="hidden" name="action" value="upload_folder">
                                        <label>Folder Label (optional)</label>
                                        <input type="text" name="folder_alias" placeholder="e.g. Term 3 Referrals">
                                        <label style="margin-top:10px;">Browse Folder (.xlsx files)</label>
                                        <input type="file" name="spreadsheet_files" multiple webkitdirectory directory accept=".xlsx">
                                        <button type="submit">Store Folder Link</button>
                                    </form>
                                </div>

                                <div class="row">
                                    <h3>2. Stored Folder Link</h3>
                                    <p class="muted">Label: {{ folder_label }}</p>
                                    <p class="muted">Path: {{ folder_path }}</p>
                                    <p class="muted">Updated: {{ folder_updated_at }}</p>
                                    <form method="post">
                                        <input type="hidden" name="action" value="run_sync">
                                        <button class="sync-btn" type="submit">Run Sync Spreadsheets</button>
                                    </form>
                                </div>

                                <div class="row">
                                    <h3>Uploaded Spreadsheet Files</h3>
                                    <table>
                                        <thead>
                                            <tr>
                                                <th>File Name</th>
                                                <th>Folder Label</th>
                                                <th>Upload Date/Time</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {% for item in uploads %}
                                            <tr>
                                                <td>{{ item.file_name }}</td>
                                                <td>{{ item.folder_label }}</td>
                                                <td>{{ item.uploaded_at }}</td>
                                            </tr>
                                            {% endfor %}
                                            {% if not uploads %}
                                            <tr><td colspan="3">No uploads recorded yet.</td></tr>
                                            {% endif %}
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                        </div>
                        {{ global_footer|safe }}
                    </body>
                </html>
                """,
                role=role,
                message=message,
                folder_label=folder_label_info.get("value", ""),
                folder_path=folder_path_info.get("value", ""),
                folder_updated_at=folder_path_info.get("updated_at", ""),
                uploads=uploads,
                global_navbar=current_global_navbar(),
        )


@app.route("/students/delete", methods=["POST"])
def students_delete():
    if not login_required():
        return redirect(url_for("index"))

    role = current_role()
    if role != "Counsellor":
        abort(403, description="Only a Counsellor can delete student records.")

    student_id = (request.form.get("student_id") or "").strip()
    if student_id:
        backend.delete_student(student_id)
    return redirect(url_for("students"))


@app.route("/infrastructure")
def infrastructure():
    if not login_required():
        return redirect(url_for("index"))

    role = current_role()
    if role not in {"ADMIN", "Counsellor", "AppBuilder"}:
        return redirect(url_for("dashboard"))

    students, data_label, _ = students_for_role(role)
    return render_template_string(
        """
        <!doctype html>
        <html>
          <head><meta charset="utf-8"><title>Dataset Manager</title></head>
          <body style="font-family: Arial, sans-serif; margin: 24px;">
                        {{ global_navbar|safe }}
            <h1>Dataset Manager</h1>
            {% if role == "ADMIN" %}
              <form method="post" action="/admin/sync-spreadsheets">
                <button type="submit" style="padding:8px 12px; border-radius:8px; background:#0f766e; color:white; border:0; cursor:pointer;">Sync Spreadsheets</button>
              </form>
            {% endif %}
            <p>Role: {{ role }}</p>
            <p>This view is restricted to {{ data_label }} for AppBuilder users.</p>
            <p><a href="/dashboard">Dashboard</a> | <a href="/students">Students</a> | <a href="/logout">Logout</a></p>
            <h2>Sample dataset records</h2>
            <ul>
              {% for student in students %}
                <li>{{ student.get('student_id') }} - {{ student.get('full_name') }}</li>
              {% endfor %}
            </ul>
                        {{ global_footer|safe }}
          </body>
        </html>
        """,
        role=role,
        data_label=data_label,
        students=students,
        global_navbar=current_global_navbar(),
                global_footer=current_global_footer(),
    )


@app.route("/user-roles", methods=["GET", "POST"])
def user_roles():
    if not login_required():
        return redirect(url_for("index"))

    role = current_role()
    user_email = (current_user() or "").strip().lower()
    recovery_email = (ADMIN_USERNAME or "").strip().lower()
    is_recovery_manager = bool(user_email and user_email == recovery_email)
    can_manage_roles = role == "ADMIN" or is_recovery_manager

    if not can_manage_roles:
        return render_template_string(
            """
            <!doctype html>
            <html>
              <body>
                                {{ global_navbar|safe }}
                <h1>Access denied</h1>
                <p>This page is restricted to administrators.</p>
                <p><a href="/dashboard">Back to dashboard</a></p>
                                {{ global_footer|safe }}
              </body>
            </html>
                        """,
                        global_navbar=current_global_navbar(),
                        global_footer=current_global_footer(),
        )

    message = None
    if is_recovery_manager and role != "ADMIN":
        message = "Recovery access enabled for designated account. You can restore your ADMIN role below."
    if request.method == "POST":
        username = (request.form.get("username") or "").strip()
        selected_role = (request.form.get("role") or "Counsellor").strip()
        if username:
            backend.set_user_role(username, selected_role)
            session["role"] = backend.get_user_role(current_user())
            message = f"Updated role for {username}."

    users = backend.list_user_roles()
    return render_template_string(
        """
        <!doctype html>
        <html>
          <head><meta charset="utf-8"><title>User Roles</title></head>
          <body style="font-family: Arial, sans-serif; margin: 24px;">
                        {{ global_navbar|safe }}
            <h1>User Role Management</h1>
            <p><a href="/dashboard">Dashboard</a> | <a href="/students">Students</a> | <a href="/logout">Logout</a></p>
            {% if message %}<p><strong>{{ message }}</strong></p>{% endif %}
            <form method="post" style="display:flex; flex-direction:column; gap:10px; max-width:360px;">
              <label>Username</label>
              <select name="username">
                {% for user in users %}
                  <option value="{{ user.username }}">{{ user.username }}</option>
                {% endfor %}
              </select>
              <label>Role</label>
              <select name="role">
                <option value="ADMIN">ADMIN</option>
                <option value="Counsellor">Counsellor</option>
                <option value="AppBuilder">AppBuilder</option>
              </select>
              <button type="submit">Save role</button>
            </form>
            <h2>Current assignments</h2>
            <ul>
              {% for user in users %}
                <li>{{ user.username }} - {{ user.role }}</li>
              {% endfor %}
            </ul>
                        {{ global_footer|safe }}
          </body>
        </html>
        """,
        message=message,
        users=users,
        global_navbar=current_global_navbar(),
                global_footer=current_global_footer(),
    )


@app.route("/logout")
def logout():
    session.pop("user", None)
    session.pop("role", None)
    return redirect(url_for("index"))


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.getenv("PORT", 5000)))
