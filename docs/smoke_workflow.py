# -*- coding: utf-8 -*-
"""代表性冒烟示例：对着已启动的本地服务走一遍真实接口链路。

覆盖：健康检查 → 读状态 → 创建任务 → 上传纸面照片 → 请求识别 → 保存原文/译文 → 请求批改。
每一步都打印真实 HTTP 状态与响应片段，不伪造模型结果。
"""
import json
import sys
import urllib.error
import urllib.request
from pathlib import Path

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8799"
TOKEN = sys.argv[2] if len(sys.argv) > 2 else "smoke-desktop-token"
PHOTO = Path(sys.argv[3]) if len(sys.argv) > 3 else Path(__file__).resolve().parents[1] / "素材" / "原始截图" / "paper-sample.jpg"


def call(method, path, body=None, raw=None, headers=None):
    hdr = {"Authorization": "Bearer " + TOKEN}
    if headers:
        hdr.update(headers)
    data = None
    if raw is not None:
        data = raw
    elif body is not None:
        data = json.dumps(body).encode()
        hdr["Content-Type"] = "application/json"
    req = urllib.request.Request(BASE + path, data=data, headers=hdr, method=method)
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read()


def show(label, status, payload):
    try:
        obj = json.loads(payload)
    except ValueError:
        obj = {"raw_len": len(payload)}
    keep = ("version", "title", "direction", "stage", "confirmed", "error", "ai_status",
            "call_usage", "model_status", "ok", "id", "photo_results", "source", "answer")
    slim = {k: obj[k] for k in keep if k in obj}
    print(f"[{label}] HTTP {status}  {json.dumps(slim, ensure_ascii=False)}")
    return obj


steps = []
status, payload = call("GET", "/api/health")
show("health", status, payload)
steps.append(("健康检查", status, payload))

status, payload = call("GET", "/api/state")
state = show("state", status, payload)
steps.append(("读状态", status, payload))

version = state["version"]
status, payload = call("POST", "/api/task", {"version": version, "action": "create",
                                            "title": "Unit 3 课文翻译", "direction": "英译汉"})
created = show("create", status, payload)
steps.append(("创建任务", status, payload))

version = created["version"]
status, payload = call("POST", "/api/image", raw=PHOTO.read_bytes(),
                       headers={"X-Task-Version": str(version)})
uploaded = show("upload", status, payload)
steps.append(("上传纸面照片", status, payload))

version = uploaded.get("version", version)
status, payload = call("POST", "/api/ocr", {"version": version})
ocr = show("ocr", status, payload)
steps.append(("请求识别", status, payload))

version = ocr.get("version", version)
status, payload = call("POST", "/api/task", {"version": version, "action": "save",
                                            "source": "The little boat was still floating on the lake.",
                                            "answer": "那只小船仍然漂在湖面上。",
                                            "reference": "", "revision": ""})
saved = show("save", status, payload)
steps.append(("保存人工核对文本", status, payload))

version = saved.get("version", version)
status, payload = call("POST", "/api/review", {"version": version})
review = show("review", status, payload)
steps.append(("请求批改", status, payload))

print("\n两处模型请求的状态：ocr=%s review=%s" % (steps[4][1], steps[6][1]))
Path(Path(__file__).with_name("smoke-result.json")).write_text(
    json.dumps([{"step": s, "http": c, "body": json.loads(b)} for s, c, b in steps],
               ensure_ascii=False, indent=2), encoding="utf-8")
