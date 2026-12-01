import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime, timedelta, timezone
from functools import partial
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import json
import html
import os
from pathlib import Path
import re
import secrets
import sqlite3
import time
import threading
from urllib.parse import unquote, urlsplit
from PIL import Image, ImageOps
import model
from pairing import DeviceRegistry, PairingError


WEB = Path(__file__).resolve().parent / "web"
# === smart-classroom integration (begin) ===
# 智慧课堂三维演示：本地静态目录与受限 MIME 表
CLASSROOM = WEB / "classroom"
CLASSROOM_MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".txt": "text/plain; charset=utf-8",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
}
# 需要由 Classroom 静态路由提供的文件后缀（其余一律 404）
CLASSROOM_ALLOWED = set(CLASSROOM_MIME)
# === smart-classroom integration (end) ===
ROLES = ("desktop", "mobile", "board")
FILES = {
    "/classroom-workspace.js": ("classroom-workspace.js", "text/javascript; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
    "/idle.webm": ("idle.webm", "video/webm"),
    "/workspace.css": ("workspace.css", "text/css; charset=utf-8"),
    "/ui-kit.js": ("ui-kit.js", "text/javascript; charset=utf-8"),
    "/workspace.js": ("workspace.js", "text/javascript; charset=utf-8"),
    "/mobile.js": ("mobile.js", "text/javascript; charset=utf-8"),
}
REGISTRY_LOCK = threading.Lock()
POOL = ThreadPoolExecutor(max_workers=1)
CHINA = timezone(timedelta(hours=8))
LIMIT = max(0, int(os.getenv("PAPER_MAX_CALLS_PER_DAY", "20")))
SESSION_LEASE = 15
IMAGE_PATH = re.compile(r"/api/image/(source|answer|photo-[0-9a-f]{16})")


def today():
    return datetime.now(CHINA).date().isoformat()


def clean_image(data, size):
    try:
        with Image.open(BytesIO(data)) as raw:
            if raw.format not in ("JPEG", "PNG") or raw.width * raw.height > 24_000_000:
                raise ValueError
            image = ImageOps.exif_transpose(raw).convert("RGB")
            image.thumbnail((size, size))
            output = BytesIO()
            image.save(output, "JPEG", quality=91)
            return output.getvalue()
    except (OSError, ValueError, Image.DecompressionBombError):
        raise RequestError(415, "照片无法读取，请选择 JPG 或 PNG。") from None


def reserve(db, operation, count):
    if not model.KEY:
        raise RequestError(503, "模型待配置，请在笔记本工作台输入 API Key")
    day = today()
    used = db.execute("SELECT COUNT(*) FROM calls WHERE day=?", (day,)).fetchone()[0]
    if used + count > LIMIT:
        raise RequestError(429, "今日模型调用已达试用限额")
    if operation == "observe":
        last = db.execute("SELECT MAX(at) FROM calls WHERE operation='observe'").fetchone()[0]
        if last and time.time() - last < 55:
            raise RequestError(429, "观察间隔过短")
    return [db.execute("INSERT INTO calls(day,at,operation) VALUES (?,?,?)",
                       (day, time.time(), operation)).lastrowid for _ in range(count)]


def query(database, call_id, *args):
    credential = model.KEY
    try:
        result, meta = model.query(*args)
    except model.ModelError as error:
        if model.KEY == credential:
            model.STATUS.update(verified=False, checked_at=time.time(), error=str(error))
        with closing(sqlite3.connect(database)) as db, db:
            db.execute("UPDATE calls SET status='error' WHERE id=?", (call_id,))
        raise
    with closing(sqlite3.connect(database)) as db, db:
        db.execute("UPDATE calls SET status='done', meta=? WHERE id=?", (json.dumps(meta), call_id))
    return result, meta


def learning_summary(db):
    now = time.time()
    midnight = datetime.now(CHINA).replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
    seconds = {"normal": 0, "posture": 0}
    active = False
    for mode, started, heartbeat, ended in db.execute(
            "SELECT mode,started,heartbeat,ended FROM learning_sessions WHERE started<? AND (ended IS NULL OR ended>?)",
            (midnight + 86400, midnight)):
        end = min(now, heartbeat + SESSION_LEASE, ended if ended is not None else now)
        seconds[mode] += max(0, end - max(started, midnight))
        active = active or (ended is None and heartbeat + SESSION_LEASE > now)
    rows = [json.loads(row[0]) for row in db.execute("SELECT data FROM observations WHERE day=?", (today(),))]
    counts = {key: sum(row.get("posture") == key for row in rows) for key in ("ok", "adjust", "unclear")}
    return dict(seconds=sum(seconds.values()), normal_seconds=seconds["normal"],
                posture_seconds=seconds["posture"], active=active, samples=len(rows), counts=counts)


def process_job(database, current, operation, images, calls):
    patch = {"ai_status": "完成", "ai_error": ""}
    results = current["photo_results"].copy()
    added_text = False
    conflict = False
    try:
        if operation == "ocr":
            for (image_id, mime, image), call_id in zip(images, calls):
                value, meta = query(database, call_id, model.TRANSCRIBE,
                                    "本次练习方向：" + current["direction"],
                                    (mime, image))
                fields = ("source", "answer")
                if any(not isinstance(value.get(key), str) or len(value[key]) > 4000 for key in fields):
                    raise model.ModelError("转录格式不完整或过长，请重拍或重试。")
                result = {key: value[key].strip() for key in fields}
                result["note"] = str(value.get("note") or "")[:120]
                results[image_id] = result
                for key in fields:
                    existing = patch.get(key, current[key])
                    if result[key] and not existing:
                        patch[key] = result[key]
                        added_text = True
                    elif result[key] and result[key] != existing:
                        conflict = True
        else:
            material = {key: current[key] for key in ("source", "answer", "reference", "direction")}
            value, meta = query(database, calls[0], model.REVIEW, json.dumps(material, ensure_ascii=False))
            if not isinstance(value.get("items"), list) or not isinstance(value.get("summary"), str):
                raise model.ModelError("批改结果格式不完整，请手动重试。")
            checked = []
            for item in value["items"][:30]:
                fields = ("original", "student", "issue", "explain", "suggested")
                if not isinstance(item, dict) or not all(isinstance(item.get(k), str) for k in fields):
                    raise model.ModelError("批改建议字段不完整，请手动重试。")
                entry = {key: item[key][:600] for key in fields}
                entry["uncertain"] = (item.get("uncertain") is not False or not entry["original"]
                                      or entry["original"] not in material["source"] or not entry["student"]
                                      or entry["student"] not in material["answer"])
                checked.append(entry)
            patch.update(review_items=checked, review_summary=value["summary"][:180], stage="待订正")
        patch["ai_meta"] = meta
    except Exception as error:
        message = str(error) if isinstance(error, model.ModelError) else "模型任务失败，请手动重试。"
        patch.update(ai_status="失败", ai_error=message)
    if operation == "ocr":
        identified = any(results.get(image_id, {}).get(key)
                         for image_id, _, _ in images for key in ("source", "answer"))
        note = ("已有文字已保留，请在对应照片下核对新识别的文字。" if conflict else
                "请在电脑核对识别结果。" if identified else
                "未能辨认题面或译文，请重拍或在电脑手动输入。" if not patch["ai_error"] else "")
        patch.update(photo_results=results, stage="待校对", confirmed=False, ocr_note=note)
        if added_text:
            patch.update(review_items=[], review_summary="", revision="")
    with closing(sqlite3.connect(database)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        state = json.loads(db.execute("SELECT data FROM task").fetchone()[0])
        if state.get("job") == current["job"]:
            state.update(patch)
            state["version"] += 1
            db.execute("UPDATE task SET data=?", (json.dumps(state),))


class RequestError(Exception):
    def __init__(self, status, message):
        self.status = status
        self.message = message


class Handler(BaseHTTPRequestHandler):
    def __init__(self, *args, database, tokens, registry=None, mobile_only=False, **kwargs):
        self.database = database
        self.tokens = tokens
        self.registry_override = registry
        self.mobile_only = mobile_only
        self.device_id = None
        super().__init__(*args, **kwargs)

    @property
    def registry(self):
        if self.registry_override is not None:
            return self.registry_override
        with REGISTRY_LOCK:
            if not hasattr(self.server, 'device_registry'):
                self.server.device_registry = DeviceRegistry()
        return self.server.device_registry

    def require_local_desktop(self, role):
        expected = 'http://127.0.0.1:{}'.format(self.server.server_port)
        if (self.mobile_only or role != 'desktop' or self.client_address[0] != '127.0.0.1'
                or self.headers.get('Origin') != expected):
            raise RequestError(403, '请在电脑本机工作台操作')

    def send_data(self, data, content_type, status=200, workspace_frame=False):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Content-Security-Policy",
                         "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob:; frame-ancestors "
                         + ("'self'" if workspace_frame else "'none'"))
        self.end_headers()
        self.wfile.write(data)

    def send_json(self, data, status=200):
        self.send_data(json.dumps(data, ensure_ascii=False).encode(), "application/json", status)

    def log_message(self, format, *args):
        pass

    def role(self):
        auth = self.headers.get("Authorization", "")
        if not self.mobile_only:
            for role, token in self.tokens.items():
                if secrets.compare_digest(auth.encode(), ("Bearer " + token).encode()):
                    return role
        if auth.startswith('Bearer '):
            self.device_id = self.registry.authenticate(auth[7:])
            if self.device_id:
                return 'mobile'
        raise RequestError(401, "请使用配对链接打开此页面")

    def read_body(self, maximum):
        try:
            size = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            size = 0
        if not 0 < size <= maximum:
            raise RequestError(413, "内容为空或超出大小限制")
        self.connection.settimeout(15)
        data = self.rfile.read(size)
        if len(data) != size:
            raise RequestError(400, "上传不完整")
        return data

    def snapshot(self, db):
        task = initial_state()
        task.update(json.loads(db.execute("SELECT data FROM task").fetchone()[0]))
        task.pop("started", None)
        task.pop("seconds", None)
        task["images"] = [row[0] for row in db.execute("SELECT kind FROM images ORDER BY rowid")]
        task["now"] = time.time()
        task["ai_enabled"] = bool(model.KEY)
        task["model_status"] = dict(model.STATUS)
        task["learning"] = learning_summary(db)
        task["call_usage"] = {"used": db.execute("SELECT COUNT(*) FROM calls WHERE day=?", (today(),)).fetchone()[0],
                              "limit": LIMIT}
        task["observations"] = [json.loads(row[0]) for row in db.execute(
            "SELECT data FROM observations WHERE day=? ORDER BY id DESC LIMIT 30", (today(),))]
        return task

    def do_GET(self):
        self.dispatch("GET")

    def do_POST(self):
        self.dispatch("POST")

    def dispatch(self, method):
        path = urlsplit(self.path).path
        try:
            if self.mobile_only:
                origin = self.headers.get('Origin')
                if origin and origin != 'http://' + self.headers.get('Host', '') and origin != 'https://' + self.headers.get('Host', ''):
                    raise RequestError(403, '不允许跨站请求')
                if path in ('/', '/desktop', '/board'):
                    path = '/mobile' if path == '/' else path
                if path in ('/desktop', '/board', '/api/links', '/api/model-config', '/api/model-key', '/api/model-check', '/api/pairing'):
                    raise RequestError(403, '该操作仅在电脑本机工作台可用')
            if method == 'GET' and path == '/api/health':
                self.send_json({'ok': True, 'mobile': self.mobile_only, 'version':'three-client-ui-2026-11-08'})
                return
            if method == 'POST' and path in ('/api/pair/request', '/api/pair/poll'):
                try:
                    data = json.loads(self.read_body(2048))
                    if not isinstance(data, dict):
                        raise ValueError
                except (ValueError, TypeError):
                    raise RequestError(400, '配对请求格式有误')
                result = (self.registry.request(data.get('code'), data.get('name'), self.client_address[0])
                          if path.endswith('request') else self.registry.poll(data.get('id'), data.get('secret')))
                self.send_json(result)
                return
            if method == "GET" and path in ("/", "/desktop", "/mobile", "/board"):
                page = (WEB / ("mobile.html" if path == '/mobile' else "index.html")).read_text(encoding="utf-8")
                if (not self.mobile_only and path in ("/", "/desktop") and self.server.server_address[0] == "127.0.0.1"
                        and self.client_address[0] == "127.0.0.1"
                        and self.headers.get("Host") == "127.0.0.1:{}".format(self.server.server_port)):
                    session = html.escape(self.tokens["desktop"], quote=True)
                    page = page.replace("</head>", '<meta name="paper-desktop-session" content="{}">\n</head>'.format(session), 1)
                self.send_data(page.encode(), "text/html; charset=utf-8")
                return
            if method == "GET" and path in FILES:
                name, mime = FILES[path]
                self.send_data((WEB / name).read_bytes(), mime)
                return
            # === smart-classroom integration (begin) ===
            if method == "GET" and path == "/classroom":
                self.send_response(302)
                self.send_header("Location", "/classroom/")
                self.end_headers()
                return
            if method == "GET" and path == "/classroom/":
                page_path = CLASSROOM / "index.html"
                if not page_path.is_file():
                    raise RequestError(404, "智慧课堂尚未安装")
                self.send_data(page_path.read_bytes(), "text/html; charset=utf-8", workspace_frame=True)
                return
            if method == "GET" and path.startswith("/classroom/"):
                relative = unquote(path[len("/classroom/"):])
                root = CLASSROOM.resolve()
                candidate = (root / relative).resolve()
                if (root not in candidate.parents or not candidate.is_file()
                        or candidate.suffix.lower() not in CLASSROOM_ALLOWED):
                    raise RequestError(404, "内容不存在")
                mime = CLASSROOM_MIME.get(candidate.suffix.lower(), "application/octet-stream")
                self.send_data(candidate.read_bytes(), mime)
                return
            # === smart-classroom integration (end) ===
            if not path.startswith("/api/"):
                raise RequestError(404, "页面不存在")
            role = self.role()
            with closing(sqlite3.connect(self.database)) as db:
                if method == "GET":
                    self.read_api(db, role, path)
                else:
                    self.write_api(db, role, path)
        except RequestError as exc:
            self.send_json({"error": exc.message}, exc.status)
        except PairingError as exc:
            self.send_json({'error': exc.message}, exc.status)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def read_api(self, db, role, path):
        if path == '/api/pairing' and role == 'desktop':
            self.send_json(self.registry.status())
            return
        if path == "/api/state":
            with db:
                db.execute("BEGIN")
                state = self.snapshot(db)
            self.send_json(state)
            return
        if path == "/api/links" and role == "desktop":
            self.send_json({name: "/" + name + "#" + token for name, token in self.tokens.items()})
            return
        if path == "/api/model-config" and role == "desktop":
            self.send_json({"base_url": model.BASE_URL, "vision_model": model.VISION,
                            "text_model": model.TEXT})
            return
        image_path = IMAGE_PATH.fullmatch(path)
        if image_path:
            row = db.execute("SELECT mime, data FROM images WHERE kind = ?", (image_path[1],)).fetchone()
            if row:
                self.send_data(row[1], row[0])
                return
        raise RequestError(404, "内容不存在")

    def write_api(self, db, role, path):
        if path == '/api/pairing':
            self.require_local_desktop(role)
            try:
                data = json.loads(self.read_body(2048))
                action = data['action']
                if action == 'issue':
                    self.registry.issue()
                elif action in ('approve', 'reject'):
                    self.registry.decide(data.get('id'), action == 'approve')
                elif action == 'revoke':
                    self.registry.revoke(data.get('id'))
                else:
                    raise ValueError
            except (ValueError, TypeError, KeyError):
                raise RequestError(400, '配对操作格式有误')
            self.send_json(self.registry.status())
            return
        if path == '/api/disconnect' and role == 'mobile':
            self.read_body(1024)
            if self.device_id:
                self.registry.revoke(self.device_id)
            self.send_json({'ok': True})
            return
        if path == "/api/model-key":
            expected = "http://127.0.0.1:{}".format(self.server.server_port)
            if role != "desktop" or self.headers.get("Origin") != expected:
                raise RequestError(403, "请在笔记本本机配置模型")
            try:
                key = json.loads(self.read_body(1024))["key"]
                if not isinstance(key, str) or not 0 < len(key) <= 256 or any(
                        not 33 <= ord(char) <= 126 for char in key):
                    raise ValueError
            except (KeyError, TypeError, ValueError):
                raise RequestError(400, "API Key 格式无效") from None
            model.KEY = key
            model.STATUS.update(verified=False, checked_at=None, error="")
            self.send_json(self.snapshot(db))
            return
        if path == "/api/model-check":
            if role != "desktop" or self.headers.get("Origin") != "http://127.0.0.1:{}".format(self.server.server_port):
                raise RequestError(403, "请在笔记本本机测试模型")
            self.read_body(1024)
            with db:
                db.execute("BEGIN IMMEDIATE")
                call_id = reserve(db, "connect", 1)[0]
            try:
                query(self.database, call_id, model.CHECK, "请测试连接。")
            except model.ModelError as error:
                raise RequestError(502, str(error)) from None
            self.send_json(self.snapshot(db))
            return
        if path == "/api/learning-session":
            if role != "board":
                raise RequestError(403, "请在板卡开启学习观察")
            self.learning_session(db)
            return
        if path in ("/api/observe", "/api/observation"):
            if role != "board":
                raise RequestError(403, "请在板卡开启学习观察")
            self.observe(db, path)
            return
        job_args = None
        if path in ("/api/image", "/api/image/source", "/api/image/answer"):
            data = clean_image(self.read_body(8 * 1024 * 1024), 2400)
            mime = "image/jpeg"
            try:
                version = int(self.headers.get("X-Task-Version", ""))
            except ValueError:
                raise RequestError(400, "缺少作答版本")
        elif path in ("/api/task", "/api/ocr", "/api/review"):
            try:
                data = json.loads(self.read_body(64000))
                version = data["version"]
            except (ValueError, KeyError, TypeError):
                raise RequestError(400, "请求内容有误")
        else:
            raise RequestError(404, "操作不存在")

        with db:
            db.execute("BEGIN IMMEDIATE")
            state = self.snapshot(db)
            if type(version) is not int or version != state["version"]:
                raise RequestError(409, "任务已在另一端更新，请刷新状态后重试")
            if path in ("/api/ocr", "/api/review"):
                if role not in ("desktop", "mobile") or not state["id"]:
                    raise RequestError(403, "请在电脑打开翻译任务")
                if state["ai_status"] == "处理中":
                    raise RequestError(409, "已有模型任务正在处理")
                operation = path.rsplit("/", 1)[1]
                images = [row for row in db.execute("SELECT kind,mime,data FROM images ORDER BY rowid")
                          if row[0] not in state["photo_results"]] if operation == "ocr" else []
                if operation == "ocr" and not images:
                    raise RequestError(409, "没有待识别的照片")
                if operation == "review" and not state["confirmed"]:
                    raise RequestError(409, "请先核对并保存原文与译文")
                calls = reserve(db, operation, len(images) or 1)
                state.update(job=secrets.token_hex(12), ai_status="处理中", ai_error="")
                job_args = (self.database, state.copy(), operation, images, calls)
            elif path == "/api/task":
                if role != "desktop" and not (role == 'mobile' and data.get('action') == 'save'):
                    raise RequestError(403, "请在电脑工作台编辑")
                self.update_task(db, state, data)
            else:
                if not state["title"]:
                    raise RequestError(409, "请先在电脑创建翻译任务")
                if state["ai_status"] == "处理中":
                    raise RequestError(409, "正在处理上一张照片或批改，请稍后再上传")
                image_id = "photo-" + secrets.token_hex(8) if path == "/api/image" else path.rsplit("/", 1)[1]
                db.execute("INSERT OR REPLACE INTO images VALUES (?, ?, ?)", (image_id, mime, data))
                state["photo_results"].pop(image_id, None)
                self.reset_review(state)
                state["stage"] = "待校对"
                state["last_device"] = {"desktop": "电脑端", "mobile": "手机端", "board": "板卡端"}[role]
                try:
                    calls = reserve(db, "ocr", 1)
                except RequestError as error:
                    state["ocr_note"] = "照片已保存。" + error.message
                else:
                    state.update(job=secrets.token_hex(12), ai_status="处理中", stage="正在识别照片")
                    job_args = (self.database, state.copy(), "ocr", [(image_id, mime, data)], calls)
            state["version"] += 1
            state.pop("images")
            state.pop("now")
            state.pop("ai_enabled")
            state.pop("observations")
            for key in ("model_status", "learning", "call_usage"):
                state.pop(key)
            db.execute("UPDATE task SET data = ?", (json.dumps(state),))
            updated = self.snapshot(db)
        if job_args:
            POOL.submit(process_job, *job_args)
        self.send_json(updated)

    @staticmethod
    def active_session(db, identity, mode):
        row = db.execute("SELECT mode,heartbeat,ended FROM learning_sessions WHERE id=?", (identity,)).fetchone()
        if not row or row[0] != mode or row[2] is not None or time.time() - row[1] >= SESSION_LEASE:
            raise RequestError(409, "观察会话已结束，请重新开启摄像头")

    def learning_session(self, db):
        try:
            data = json.loads(self.read_body(1024))
            identity, mode, action = data["id"], data["mode"], data["action"]
            if not isinstance(identity, str) or not re.fullmatch(r"[0-9a-f]{32}", identity) or mode not in ("normal", "posture"):
                raise ValueError
        except (ValueError, KeyError, TypeError):
            raise RequestError(400, "观察会话格式有误") from None
        now = time.time()
        with db:
            db.execute("BEGIN IMMEDIATE")
            if action == "start":
                if db.execute("SELECT 1 FROM learning_sessions WHERE id=?", (identity,)).fetchone():
                    self.active_session(db, identity, mode)
                else:
                    db.execute("UPDATE learning_sessions SET ended=MIN(?,heartbeat+?) WHERE ended IS NULL", (now, SESSION_LEASE))
                    db.execute("INSERT INTO learning_sessions VALUES (?,?,?,?,NULL)", (identity, mode, now, now))
            elif action == "heartbeat":
                self.active_session(db, identity, mode)
            elif action == "stop":
                # A tombstone also prevents a delayed start from reviving a closed camera.
                db.execute("INSERT OR IGNORE INTO learning_sessions VALUES (?,?,?,?,?)", (identity, mode, now, now, now))
                db.execute("UPDATE learning_sessions SET ended=MIN(?,heartbeat+?) WHERE id=? AND ended IS NULL",
                           (now, SESSION_LEASE, identity))
                db.execute("DELETE FROM pending_observations WHERE session=?", (identity,))
            else:
                raise RequestError(400, "观察会话操作无效")
            if action != "stop":
                db.execute("UPDATE learning_sessions SET heartbeat=? WHERE id=?", (now, identity))
        self.send_json({"ok": True})

    def observe(self, db, path):
        if path == "/api/observe":
            mode = self.headers.get("X-Sample-Mode")
            if mode not in ("normal", "posture"):
                raise RequestError(400, "无效观察模式")
            image = clean_image(self.read_body(512000), 512)
            identity = self.headers.get("X-Observation-Session", "")
            with db:
                db.execute("BEGIN IMMEDIATE")
                self.active_session(db, identity, mode)
                call_id = reserve(db, "observe", 1)[0]
            try:
                result, _ = query(self.database, call_id, model.OBSERVE,
                                  "坐姿纠正模式" if mode == "posture" else "正常模式", ("image/jpeg", image))
            except model.ModelError as error:
                raise RequestError(502, str(error)) from None
            posture = result.get("posture")
            notes = {"ok": "这一帧姿态未见明显偏移。", "adjust": "这一帧可见姿态偏移。",
                     "unclear": "画面不足，暂无法判断。"}
            if not isinstance(posture, str) or posture not in notes:
                posture = "unclear"
            note = notes[posture]
            cue = result.get("cue")
            if posture != "unclear" and cue in ("head_on_desk", "hands_cover_eyes"):
                note += "画面中可见头枕桌面。" if cue == "head_on_desk" else "画面中可见手遮眼部。"
                note += "可按自己的感受决定是否休息。"
            activity = result.get("activity")
            if activity not in ("reading", "writing", "away", "other", "unclear"):
                activity = "unclear"
            summary = {"mode": mode, "posture": posture, "activity": activity, "note": note, "at": time.time()}
            pending_id = secrets.token_urlsafe(16)
            with db:
                self.active_session(db, identity, mode)
                db.execute("DELETE FROM pending_observations WHERE at < ?", (time.time() - 60,))
                db.execute("INSERT INTO pending_observations(id,started,at,data,session) VALUES (?,NULL,?,?,?)",
                           (pending_id, time.time(), json.dumps(summary), identity))
            self.send_json(dict(summary, id=pending_id))
        else:
            try:
                data = json.loads(self.read_body(1024))
                identity = data["id"]
                if not isinstance(identity, str):
                    raise ValueError
            except (ValueError, KeyError, TypeError):
                raise RequestError(400, "观察请求格式有误") from None
            with db:
                db.execute("BEGIN IMMEDIATE")
                pending = db.execute("SELECT session,data FROM pending_observations WHERE id=? AND at>=?",
                                     (identity, time.time() - 60)).fetchone()
                if not pending or pending[0] != data.get("session"):
                    raise RequestError(409, "观察已失效")
                self.active_session(db, pending[0], json.loads(pending[1])["mode"])
                db.execute("DELETE FROM pending_observations WHERE id=?", (identity,))
                db.execute("INSERT INTO observations(day,data) VALUES (?,?)", (today(), pending[1]))
            self.send_json({"ok": True})

    @staticmethod
    def reset_review(state):
        state.update(confirmed=False, review_items=[], review_summary="", job="", ai_status="",
                     ai_error="", ai_meta=None, ocr_note="")

    def update_task(self, db, state, data):
        action = data.get("action")
        if action == "create":
            title = data.get("title")
            direction = data.get("direction")
            if not isinstance(title, str) or not title.strip() or len(title) > 120 or direction not in ("英译汉", "汉译英"):
                raise RequestError(400, "请填写有效的任务名称和翻译方向")
            if state["title"]:
                raise RequestError(409, "已有任务，请先删除后再创建")
            state.update(id=secrets.token_hex(4), title=title.strip(), direction=direction, stage="待采集")
        elif action == "save":
            fields = ("source", "answer", "reference", "revision")
            if not state["title"] or any(not isinstance(data.get(key), str) or len(data[key]) > 4000 for key in fields):
                raise RequestError(400, "请填写有效文本，每栏最多 4000 字")
            if any(state[key] != data[key].strip() for key in ("source", "answer", "reference")):
                self.reset_review(state)
            state.update({key: data[key].strip() for key in fields})
            state["confirmed"] = bool(state["source"] and state["answer"] and "⟦?⟧" not in state["source"] + state["answer"])
            if state["source"] and state["answer"]:
                state["stage"] = ("已订正" if state["revision"] and state["confirmed"] else
                                  "待订正" if state["review_summary"] else
                                  "已校对" if state["confirmed"] else "待校对")
            else:
                state["stage"] = "待校对" if state["images"] else "待采集"
        elif action == "delete":
            db.execute("DELETE FROM images")
            state.update(initial_state())
            state["version"] = data["version"]
        else:
            raise RequestError(400, "操作不存在")


def initial_state():
    return dict(version=0, id="", title="", direction="", stage="等待创建任务",
                source="", answer="", reference="", revision="", last_device="",
                confirmed=False, review_items=[], review_summary="", ai_status="", ai_error="", ai_meta=None,
                job="", ocr_note="", photo_results={})


def initialize_database(database):
    with closing(sqlite3.connect(database)) as db, db:
        db.execute("CREATE TABLE IF NOT EXISTS task (data TEXT NOT NULL)")
        db.execute("CREATE TABLE IF NOT EXISTS images (kind TEXT PRIMARY KEY, mime TEXT NOT NULL, data BLOB NOT NULL)")
        db.execute("CREATE TABLE IF NOT EXISTS calls (id INTEGER PRIMARY KEY, day TEXT, at REAL, operation TEXT, status TEXT, meta TEXT)")
        db.execute("CREATE TABLE IF NOT EXISTS observations (id INTEGER PRIMARY KEY, day TEXT, data TEXT)")
        db.execute("CREATE TABLE IF NOT EXISTS pending_observations (id TEXT PRIMARY KEY, started REAL, at REAL, data TEXT)")
        if "session" not in [row[1] for row in db.execute("PRAGMA table_info(pending_observations)")]:
            db.execute("ALTER TABLE pending_observations ADD COLUMN session TEXT")
        db.execute("CREATE TABLE IF NOT EXISTS learning_sessions (id TEXT PRIMARY KEY, mode TEXT NOT NULL, started REAL NOT NULL, heartbeat REAL NOT NULL, ended REAL)")
        db.execute("UPDATE learning_sessions SET ended=MIN(?,heartbeat+?) WHERE ended IS NULL", (time.time(), SESSION_LEASE))
        db.execute("DELETE FROM pending_observations")
        if not db.execute("SELECT 1 FROM task").fetchone():
            db.execute("INSERT INTO task VALUES (?)", (json.dumps(initial_state()),))
        else:
            state = json.loads(db.execute("SELECT data FROM task").fetchone()[0])
            if state.get("ai_status") == "处理中":
                state.update(ai_status="失败", ai_error="服务已重启。请核对用量后手动重试。", job="")
                if state.get("stage") == "正在识别照片":
                    state["stage"] = "待校对"
                state["version"] += 1
                db.execute("UPDATE task SET data=?", (json.dumps(state),))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--bind", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8770)
    parser.add_argument('--mobile-bind', help='显式启用独立手机入口，例如 0.0.0.0')
    parser.add_argument('--mobile-port', type=int, default=8771)
    parser.add_argument('--mobile-cert', type=Path, help='可选 HTTPS 证书 PEM')
    parser.add_argument('--mobile-key', type=Path, help='HTTPS 私钥 PEM')
    parser.add_argument("--url", help="供其他设备访问的服务地址，例如 http://192.168.1.10:8766")
    parser.add_argument("--db", type=Path, default=Path(__file__).with_name("companion.sqlite3"))
    args = parser.parse_args()
    tokens = {role: secrets.token_urlsafe(24) for role in ROLES}
    for role in tokens:
        tokens[role] = os.getenv("PAPER_{}_TOKEN".format(role.upper()), tokens[role])
    initialize_database(args.db)
    registry = DeviceRegistry()
    server = ThreadingHTTPServer((args.bind, args.port), partial(Handler, database=args.db, tokens=tokens, registry=registry))
    mobile = None
    if bool(args.mobile_cert) != bool(args.mobile_key):
        parser.error('--mobile-cert 与 --mobile-key 必须同时提供')
    if args.mobile_bind:
        mobile = ThreadingHTTPServer((args.mobile_bind, args.mobile_port), partial(Handler, database=args.db,
            tokens=tokens, registry=registry, mobile_only=True))
        if args.mobile_cert:
            import ssl
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            context.load_cert_chain(str(args.mobile_cert), str(args.mobile_key))
            mobile.socket = context.wrap_socket(mobile.socket, server_side=True)
        threading.Thread(target=mobile.serve_forever, daemon=True).start()
        print('Mobile: {}://<电脑地址>:{}/mobile'.format('https' if args.mobile_cert else 'http',args.mobile_port), flush=True)
    base = (args.url or "http://127.0.0.1:" + str(server.server_port)).rstrip("/")
    print("Web: " + base, flush=True)
    if not os.getenv("PAPER_DESKTOP_TOKEN"):
        print("配对入口: {}/desktop#{}".format(base, tokens["desktop"]), flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        if mobile:
            mobile.shutdown()
            mobile.server_close()


if __name__ == "__main__":
    main()
