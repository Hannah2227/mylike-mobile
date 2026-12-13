"""MyLike 局域网清单服务（参考实现）

手机端通过 /discover 发现服务，用 /manifest.json 判断清单有没有变，
变了就用 /export?source=likes|favorites 下载清单，再 POST /collect 请求电脑重新采集。

这份实现只做「把清单文件按协议发出去」：它读取 exports 目录里的
likes.json / favorites.json（由桌面版导出产生），不驱动桌面程序，也不访问抖音。
需要自动采集的话，把「采集命令」配成一个自己写的脚本即可，服务只负责调用它。

用法：
    python manifest_service.py            # 首次运行会生成 config.json
    python manifest_service.py --port 8765
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import secrets
import subprocess
import sys
import threading
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

BASE = Path(__file__).resolve().parent
CONFIG = BASE / "config.json"
STATE = BASE / "collect-state.json"
EXPORTS = BASE / "exports"

SOURCES = {"likes": "likes.json", "favorites": "favorites.json"}


def default_config() -> dict:
    return {
        "端口": 8765,
        "清单目录": str(EXPORTS),
        "采集命令": "",
        "允许手机触发采集": False,
        "采集冷却分钟": 10,
        "每日采集上限": 100,
        "访问口令": "",
        "管理口令": secrets.token_hex(8),
    }


def load_config() -> dict:
    data = default_config()
    if CONFIG.exists():
        try:
            data.update(json.loads(CONFIG.read_text("utf-8")))
        except (OSError, ValueError):
            pass
    if not CONFIG.exists():
        CONFIG.write_text(json.dumps(data, ensure_ascii=False, indent=2), "utf-8")
    return data


CONFIG_DATA = load_config()
PORT = int(CONFIG_DATA["端口"])
MANIFEST_DIR = Path(CONFIG_DATA["清单目录"])


def load_state() -> dict:
    try:
        return json.loads(STATE.read_text("utf-8"))
    except (OSError, ValueError):
        return {"lastRunAt": None, "lastSuccessAt": None, "today": "", "count": 0}


def save_state(state: dict) -> None:
    STATE.write_text(json.dumps(state, ensure_ascii=False, indent=2), "utf-8")


def read_export(source: str) -> bytes | None:
    path = MANIFEST_DIR / SOURCES[source]
    try:
        return path.read_bytes()
    except OSError:
        return None


def summarize(source: str) -> dict:
    raw = read_export(source)
    if raw is None:
        return {"count": 0, "sha256": None}
    try:
        payload = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        return {"count": 0, "sha256": None}
    works = payload.get("works") if isinstance(payload, dict) else None
    return {"count": len(works) if isinstance(works, list) else 0, "sha256": hashlib.sha256(raw).hexdigest()}


def manifest() -> dict:
    likes, favorites = summarize("likes"), summarize("favorites")
    state = load_state()
    return {
        "format": "mylike.manifest",
        "dataVersion": f"{likes['sha256'] or '-'}:{favorites['sha256'] or '-'}",
        "account": {"id": "local", "name": os.environ.get("COMPUTERNAME", "MyLike")},
        "likes": likes,
        "favorites": favorites,
        "collect": {"lastRunAt": state.get("lastRunAt"), "lastSuccessAt": state.get("lastSuccessAt")},
    }


def collect_allowed() -> tuple[bool, str]:
    if not CONFIG_DATA.get("采集命令"):
        return False, "未配置采集命令"
    if not CONFIG_DATA.get("允许手机触发采集"):
        return False, "手机触发采集没有开启"
    state = load_state()
    now = time.time()
    cooldown = max(60, int(CONFIG_DATA["采集冷却分钟"]) * 60)
    last = state.get("lastRunAt")
    if last and now - last < cooldown:
        return False, "冷却中"
    today = time.strftime("%Y-%m-%d")
    if state.get("today") != today:
        state["today"], state["count"] = today, 0
    if state["count"] >= int(CONFIG_DATA["每日采集上限"]):
        return False, "今日采集次数已用完"
    return True, "ok"


def run_collect() -> None:
    state = load_state()
    state["lastRunAt"] = time.time()
    state["today"] = time.strftime("%Y-%m-%d")
    state["count"] = int(state.get("count", 0)) + 1 if state.get("today") == time.strftime("%Y-%m-%d") else 1
    save_state(state)
    command = CONFIG_DATA.get("采集命令") or ""
    subprocess.Popen(command, shell=True, cwd=str(BASE))  # 采集脚本自己决定怎么导出
    state = load_state()
    state["lastSuccessAt"] = time.time()
    save_state(state)


class Handler(BaseHTTPRequestHandler):
    server_version = "MyLikeManifest/1.0"

    def log_message(self, fmt: str, *args) -> None:  # 静默，避免刷屏
        return

    def send_json(self, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        path = urlparse(self.path).path
        if path == "/discover":
            self.send_json({"format": "mylike.discover", "host": os.environ.get("COMPUTERNAME", "MyLike"), "ip": self.server.server_address[0], "port": PORT, "account": {"id": "local", "name": os.environ.get("COMPUTERNAME", "MyLike")}})
            return
        if path == "/manifest.json":
            self.send_json(manifest())
            return
        if path == "/export":
            source = (parse_qs(urlparse(self.path).query).get("source") or ["likes"])[0]
            if source not in SOURCES:
                self.send_error(HTTPStatus.BAD_REQUEST, "unknown source")
                return
            raw = read_export(source)
            if raw is None:
                self.send_error(HTTPStatus.NOT_FOUND, "export missing")
                return
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
            return
        self.send_json({"format": "mylike.discover", "host": os.environ.get("COMPUTERNAME", "MyLike"), "ip": self.server.server_address[0], "port": PORT, "account": {"id": "local", "name": os.environ.get("COMPUTERNAME", "MyLike")}})

    def do_POST(self) -> None:
        if urlparse(self.path).path != "/collect":
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        allowed, reason = collect_allowed()
        if not allowed:
            self.send_json({"ok": False, "reason": reason})
            return
        threading.Thread(target=run_collect, daemon=True).start()
        self.send_json({"ok": True})


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=PORT)
    args = parser.parse_args()
    MANIFEST_DIR.mkdir(parents=True, exist_ok=True)
    server = ThreadingHTTPServer(("0.0.0.0", args.port), Handler)
    print(f"MyLike 清单服务已启动：http://{server.server_address[0]}:{args.port}")
    print(f"清单目录：{MANIFEST_DIR}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())