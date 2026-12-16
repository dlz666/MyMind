"""MyMind 的本地图谱和静态页面，仅依赖 Python 标准库。"""

import argparse
import hashlib
import json
import shutil
import threading
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
GRAPH = ROOT / "data" / "graph.json"
LOCK = threading.Lock()


def read_graph():
    raw = GRAPH.read_bytes() if GRAPH.exists() else b"null"
    return json.loads(raw), hashlib.sha256(raw).hexdigest()


def save_graph(graph):
    GRAPH.parent.mkdir(exist_ok=True)
    raw = (json.dumps(graph, ensure_ascii=False, indent=2) + "\n").encode()
    tmp = GRAPH.with_suffix(".json.tmp")
    tmp.write_bytes(raw)
    if GRAPH.exists():
        shutil.copyfile(GRAPH, GRAPH.with_suffix(".json.bak"))
    tmp.replace(GRAPH)
    return hashlib.sha256(raw).hexdigest()


def local_sessions():
    """只在用户打开选择器时，按首条问题列出本机可读的 Antigravity 记录。"""
    base = Path.home() / ".gemini" / "antigravity" / "brain"
    paths = base.glob("*/.system_generated/logs/transcript.jsonl")
    items = []
    for path in paths:
        try:
            with path.open(encoding="utf-8", errors="replace") as f:
                for _ in range(30):
                    line = f.readline()
                    if not line:
                        break
                    row = json.loads(line)
                    if row.get("type") == "USER_INPUT":
                        text = str(row.get("content", "")).split("<USER_REQUEST>")[-1]
                        title = text.split("</USER_REQUEST>")[0].strip()[:90]
                        items.append(dict(sessionId=path.parents[2].name, title=title, time=path.stat().st_mtime))
                        break
        except (OSError, ValueError, AttributeError):
            continue
    return sorted(items, key=lambda item: -item["time"])


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT / "web"), **kwargs)

    def reply(self, data, status=200):
        body = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        try:
            self.end_headers()
            self.wfile.write(body)
        except ConnectionError:
            # 快速关页或刷新时，浏览器可能已断开。
            return

    def do_GET(self):
        if self.path == "/api/sessions":
            return self.reply(local_sessions())
        if self.path != "/api/graph":
            return super().do_GET()
        try:
            graph, revision = read_graph()
            self.reply(dict(graph=graph, revision=revision))
        except (OSError, ValueError):
            self.reply(dict(error="图谱读取失败，请检查 data/graph.json 和备份。"), 500)

    def do_PUT(self):
        if self.path != "/api/graph":
            return self.send_error(404)
        try:
            graph = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            if graph["version"] != 3 or not isinstance(graph["nodes"], list):
                raise ValueError()
            with LOCK:
                _, revision = read_graph()
                if self.headers.get("If-Match") != revision:
                    return self.reply(dict(error="其他页面已更新图谱。请先导出本页草稿，再刷新。"), 409)
                revision = save_graph(graph)
            self.reply(dict(revision=revision))
        except (TypeError, KeyError, ValueError, OSError):
            self.reply(dict(error="写入失败，请检查图谱和目录权限。"), 500)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8766)
    parser.add_argument("--open", action="store_true")
    args = parser.parse_args()
    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        url = f"http://127.0.0.1:{server.server_port}"
        print(f"MyMind  {url}")
        if args.open:
            webbrowser.open(url)
        server.serve_forever()
