#!/usr/bin/env python3
"""MyMind 本地轻量服务（零第三方依赖，Python 3 标准库）。

职责：
1. 托管 web/ 静态前端与本机 Computer Modern 字体
2. 原子读写 data/spaces/*.json（带包含树防环、先修 DAG 防环、ETag 冲突保护与 .bak 备份）
3. 管理多独立分区（data/spaces.json）与排版偏好（data/settings.json）
"""

from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import os
import re
import shutil
import sys
import urllib.parse
import webbrowser
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
WEB_DIR = ROOT / "web"
DATA_DIR = ROOT / "data"
SPACES_INDEX = DATA_DIR / "spaces.json"
SPACES_DIR = DATA_DIR / "spaces"
GRAPH_FILE = DATA_DIR / "graph.json"
SETTINGS_FILE = DATA_DIR / "settings.json"

SAFE_SPACE_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,47}$")
VALID_THEMES = ("stem", "humanities", "arts", "minimal")

DEFAULT_SPACES = [
    {"id": "stem", "name": "理工科", "icon": "理", "theme": "stem", "showLabel": False},
    {"id": "humanities", "name": "文科", "icon": "文", "theme": "humanities", "showLabel": False},
    {"id": "arts", "name": "艺术", "icon": "艺", "theme": "arts", "showLabel": False},
]

EMPTY_GRAPH = {
    "version": 2,
    "viewport": {"x": 0, "y": 0, "zoom": 0.72},
    "goals": [],
    "nodes": [],
    "edges": [],
    "hiddenNodeIds": [],
    "viewPresets": [],
    "activePresetId": None,
}

USER_FONTS_DIR = Path(os.environ.get("LOCALAPPDATA", "")) / "Microsoft" / "Windows" / "Fonts"
ALLOWED_LOCAL_FONTS = {
    "ResumeCMRoman-Regular.otf",
    "ResumeCMRoman-Bold.otf",
    "ResumeCMRoman-Italic.otf",
    "ResumeCMMono-Regular.otf",
}

DEFAULT_SETTINGS = {
    "layout": {
        "preset": "hierarchy-up",
        "rootArrangement": "row",
        "spacing": 1.05,
        "padding": 1.0,
        "preserveOrder": True,
        "autoLayoutOnSwitch": False,
    },
}


def read_json(path: Path, fallback: dict) -> dict:
    if not path.exists():
        return json.loads(json.dumps(fallback))
    return json.loads(path.read_text(encoding="utf-8"))


def write_json_atomic(path: Path, payload: dict, backup: Path | None = None) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if backup and path.exists():
        shutil.copy2(path, backup)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def graph_etag(graph: dict) -> str:
    raw = json.dumps(graph, ensure_ascii=False).encode("utf-8")
    return '"' + hashlib.sha256(raw).hexdigest() + '"'


class GraphConflict(ValueError):
    pass


def save_graph(path: Path, graph: dict, expected: str | None) -> None:
    validate_graph(graph)
    if expected and graph_etag(read_json(path, EMPTY_GRAPH)) != expected:
        raise GraphConflict("图谱已在别处更新，本次未保存。请先导出需要保留的修改，再刷新页面。")
    write_json_atomic(path, graph, backup=path.with_suffix(".json.bak"))


def validate_graph(graph: dict) -> None:
    if not isinstance(graph, dict):
        raise ValueError("图谱根节点必须是 JSON 对象")
    nodes = graph.get("nodes")
    edges = graph.get("edges")
    goals = graph.get("goals", [])
    if not isinstance(nodes, list) or not isinstance(edges, list) or not isinstance(goals, list):
        raise ValueError("图谱缺少 nodes、edges 或 goals 数组")

    by_id: dict[str, dict] = {}
    for node in nodes:
        if not isinstance(node, dict):
            raise ValueError("节点格式非法")
        nid = node.get("id")
        name = node.get("name")
        if not isinstance(nid, str) or not nid.strip():
            raise ValueError("节点缺少有效 id")
        if nid in by_id:
            raise ValueError(f"存在重复节点 id：{nid}")
        if not isinstance(name, str) or not name.strip():
            raise ValueError(f"节点 {nid} 名称不能为空")
        aliases = node.get("aliases", [])
        if not isinstance(aliases, list) or not all(isinstance(a, str) and a.strip() for a in aliases):
            raise ValueError(f"节点 {name} 的别名应为非空字符串列表")
        if node.get("level") not in (0, 1, 2):
            raise ValueError(f"节点 {name} 掌握度非法")
        by_id[nid] = node

    # 1. 包含树（parentId）防环与引用检查
    for nid, node in by_id.items():
        parent_id = node.get("parentId")
        if parent_id is not None and parent_id not in by_id:
            raise ValueError(f"节点 {node['name']} 引用了不存在的父节点 {parent_id}")
        seen = {nid}
        cur = parent_id
        while cur is not None:
            if cur in seen:
                raise ValueError(f"层级包含关系形成循环（涉及节点 {node['name']}）")
            seen.add(cur)
            cur = by_id[cur].get("parentId")

    # 2. 先修边（prereq）防环检查
    prereq_in: dict[str, list[str]] = {nid: [] for nid in by_id}
    for edge in edges:
        if not isinstance(edge, dict):
            raise ValueError("连线格式非法")
        src, dst, etype = edge.get("from"), edge.get("to"), edge.get("type")
        if src not in by_id or dst not in by_id:
            raise ValueError("连线引用了不存在的节点")
        if src == dst:
            raise ValueError("节点不能指向自身")
        if etype not in ("prereq", "related"):
            raise ValueError(f"不支持的连线类型：{etype}")
        if etype == "prereq":
            prereq_in[dst].append(src)

    visiting: set[str] = set()
    visited: set[str] = set()

    def dfs(nid: str) -> None:
        if nid in visiting:
            raise ValueError(f"先修关系形成循环（涉及节点 {by_id[nid]['name']}）")
        if nid in visited:
            return
        visiting.add(nid)
        for p in prereq_in[nid]:
            dfs(p)
        visiting.remove(nid)
        visited.add(nid)

    for nid in by_id:
        dfs(nid)


def space_graph_path(space_id: str) -> Path:
    if not SAFE_SPACE_RE.match(space_id):
        raise ValueError("分区 ID 格式非法")
    return SPACES_DIR / f"{space_id}.json"


def ensure_spaces_initialized() -> list[dict]:
    SPACES_DIR.mkdir(parents=True, exist_ok=True)
    if not SPACES_INDEX.exists():
        write_json_atomic(SPACES_INDEX, {"spaces": DEFAULT_SPACES})
    raw = read_json(SPACES_INDEX, {"spaces": DEFAULT_SPACES})
    spaces = raw.get("spaces") if isinstance(raw.get("spaces"), list) and raw.get("spaces") else list(DEFAULT_SPACES)

    # 无损迁移旧版单文件 data/graph.json 到 stem 分区
    stem_file = space_graph_path("stem")
    if not stem_file.exists() and GRAPH_FILE.exists():
        shutil.copy2(GRAPH_FILE, stem_file)

    for sp in spaces:
        p = space_graph_path(sp["id"])
        if not p.exists():
            write_json_atomic(p, EMPTY_GRAPH)
    return spaces


def save_spaces_index(spaces: list[dict]) -> None:
    write_json_atomic(SPACES_INDEX, {"spaces": spaces})


def make_space_id(name: str, existing: set[str]) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:24]
    if not slug or not SAFE_SPACE_RE.match(slug):
        slug = f"space-{int(datetime.datetime.now().timestamp()) % 100000}"
    base = slug
    idx = 2
    while slug in existing:
        slug = f"{base}-{idx}"
        idx += 1
    return slug


def load_settings() -> dict:
    data = read_json(SETTINGS_FILE, DEFAULT_SETTINGS)
    merged = json.loads(json.dumps(DEFAULT_SETTINGS))
    if isinstance(data.get("layout"), dict):
        merged["layout"].update(data["layout"])
    return merged


class MyMindHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(WEB_DIR), **kwargs)

    def log_message(self, fmt: str, *args) -> None:
        if args and str(args[1]).startswith(("4", "5")):
            super().log_message(fmt, *args)

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def send_json(self, status: int, payload: dict, etag: str = "") -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        if etag:
            self.send_header("ETag", etag)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def read_body_json(self) -> dict:
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length) if length > 0 else b"{}"
        return json.loads(raw.decode("utf-8"))

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        if path.startswith("/fonts/"):
            fname = path.removeprefix("/fonts/")
            if fname in ALLOWED_LOCAL_FONTS:
                fpath = USER_FONTS_DIR / fname
                if fpath.is_file():
                    raw = fpath.read_bytes()
                    self.send_response(HTTPStatus.OK)
                    self.send_header("Content-Type", "font/otf")
                    self.send_header("Content-Length", str(len(raw)))
                    self.end_headers()
                    self.wfile.write(raw)
                    return
            self.send_json(HTTPStatus.NOT_FOUND, {"error": "未找到字体"})
            return

        if path == "/api/health":
            self.send_json(HTTPStatus.OK, {"ok": True, "mode": "local", "version": 2})
            return

        if path == "/api/spaces":
            try:
                spaces = ensure_spaces_initialized()
                self.send_json(HTTPStatus.OK, {"spaces": spaces})
            except Exception as exc:
                self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": f"读取分区列表失败：{exc}"})
            return

        m_sp_graph = re.fullmatch(r"/api/spaces/([^/]+)/graph", path)
        if m_sp_graph:
            try:
                ensure_spaces_initialized()
                sid = urllib.parse.unquote(m_sp_graph.group(1))
                gpath = space_graph_path(sid)
                data = read_json(gpath, EMPTY_GRAPH)
                self.send_json(HTTPStatus.OK, data, graph_etag(data))
            except ValueError as exc:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except Exception as exc:
                self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": f"读取分区图谱失败：{exc}"})
            return

        if path == "/api/graph":
            try:
                spaces = ensure_spaces_initialized()
                gpath = space_graph_path(spaces[0]["id"])
                data = read_json(gpath, EMPTY_GRAPH)
                self.send_json(HTTPStatus.OK, data)
            except Exception as exc:
                self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": f"读取图谱失败：{exc}"})
            return

        if path == "/api/settings":
            try:
                self.send_json(HTTPStatus.OK, load_settings())
            except Exception as exc:
                self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": f"读取配置失败：{exc}"})
            return

        super().do_GET()

    def do_PUT(self) -> None:
        path = urllib.parse.urlparse(self.path).path

        m_sp_graph = re.fullmatch(r"/api/spaces/([^/]+)/graph", path)
        if m_sp_graph:
            try:
                ensure_spaces_initialized()
                sid = urllib.parse.unquote(m_sp_graph.group(1))
                gpath = space_graph_path(sid)
                graph = self.read_body_json()
                save_graph(gpath, graph, self.headers.get("If-Match"))
                now = datetime.datetime.now().strftime("%H:%M:%S")
                self.send_json(HTTPStatus.OK, {"ok": True, "savedAt": now}, graph_etag(graph))
            except GraphConflict as exc:
                self.send_json(HTTPStatus.PRECONDITION_FAILED, {"error": str(exc)})
            except ValueError as exc:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except Exception as exc:
                self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": f"保存分区图谱失败：{exc}"})
            return

        m_sp = re.fullmatch(r"/api/spaces/([^/]+)", path)
        if m_sp:
            try:
                spaces = ensure_spaces_initialized()
                sid = urllib.parse.unquote(m_sp.group(1))
                body = self.read_body_json()
                target = next((s for s in spaces if s["id"] == sid), None)
                if not target:
                    self.send_json(HTTPStatus.NOT_FOUND, {"error": "未找到该分区"})
                    return
                name = str(body.get("name", target["name"])).strip()
                if not name:
                    raise ValueError("分区名称不能为空")
                icon = str(body.get("icon", target["icon"])).strip()[:2] or name[0]
                theme = str(body.get("theme", target["theme"])).strip()
                if theme not in VALID_THEMES:
                    raise ValueError(f"不支持的主题：{theme}")
                show_label = (
                    bool(body["showLabel"])
                    if "showLabel" in body
                    else bool(target.get("showLabel", False))
                )
                target.update({"name": name, "icon": icon, "theme": theme, "showLabel": show_label})
                save_spaces_index(spaces)
                self.send_json(HTTPStatus.OK, {"ok": True, "space": target, "spaces": spaces})
            except ValueError as exc:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except Exception as exc:
                self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": f"更新分区失败：{exc}"})
            return

        if path == "/api/graph":
            try:
                spaces = ensure_spaces_initialized()
                gpath = space_graph_path(spaces[0]["id"])
                graph = self.read_body_json()
                validate_graph(graph)
                write_json_atomic(gpath, graph, backup=gpath.with_suffix(".json.bak"))
                now = datetime.datetime.now().strftime("%H:%M:%S")
                self.send_json(HTTPStatus.OK, {"ok": True, "savedAt": now})
            except ValueError as exc:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except Exception as exc:
                self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": f"保存图谱失败：{exc}"})
            return

        if path == "/api/settings":
            try:
                body = self.read_body_json()
                if not isinstance(body, dict):
                    raise ValueError("配置必须是 JSON 对象")
                merged = load_settings()
                if isinstance(body.get("layout"), dict):
                    merged["layout"].update(body["layout"])
                write_json_atomic(SETTINGS_FILE, merged)
                self.send_json(HTTPStatus.OK, {"ok": True})
            except ValueError as exc:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except Exception as exc:
                self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": f"保存配置失败：{exc}"})
            return

        self.send_json(HTTPStatus.NOT_FOUND, {"error": "未找到接口"})

    def do_POST(self) -> None:
        path = urllib.parse.urlparse(self.path).path

        if path == "/api/spaces":
            try:
                spaces = ensure_spaces_initialized()
                body = self.read_body_json()
                name = str(body.get("name", "")).strip()
                if not name:
                    raise ValueError("请输入分区名称")
                icon = str(body.get("icon", "")).strip()[:2] or name[0]
                theme = str(body.get("theme", "minimal")).strip()
                if theme not in VALID_THEMES:
                    raise ValueError(f"不支持的主题：{theme}")
                sid = make_space_id(name, {s["id"] for s in spaces})
                show_label = bool(body.get("showLabel", False))
                space = {"id": sid, "name": name, "icon": icon, "theme": theme, "showLabel": show_label}
                spaces.append(space)
                save_spaces_index(spaces)
                write_json_atomic(space_graph_path(sid), EMPTY_GRAPH)
                self.send_json(HTTPStatus.OK, {"ok": True, "space": space, "spaces": spaces})
            except ValueError as exc:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except Exception as exc:
                self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": f"创建分区失败：{exc}"})
            return

        self.send_json(HTTPStatus.NOT_FOUND, {"error": "未找到接口"})

    def do_DELETE(self) -> None:
        path = urllib.parse.urlparse(self.path).path
        m_sp = re.fullmatch(r"/api/spaces/([^/]+)", path)
        if m_sp:
            try:
                spaces = ensure_spaces_initialized()
                sid = urllib.parse.unquote(m_sp.group(1))
                if len(spaces) <= 1:
                    raise ValueError("至少需要保留一个分区")
                next_spaces = [s for s in spaces if s["id"] != sid]
                if len(next_spaces) == len(spaces):
                    self.send_json(HTTPStatus.NOT_FOUND, {"error": "未找到该分区"})
                    return
                gpath = space_graph_path(sid)
                if gpath.exists():
                    shutil.move(str(gpath), str(gpath.with_suffix(".json.bak")))
                save_spaces_index(next_spaces)
                self.send_json(HTTPStatus.OK, {"ok": True, "spaces": next_spaces})
            except ValueError as exc:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except Exception as exc:
                self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": f"删除分区失败：{exc}"})
            return
        self.send_json(HTTPStatus.NOT_FOUND, {"error": "未找到接口"})


def main() -> None:
    parser = argparse.ArgumentParser(description="MyMind 个人知识图谱本地服务")
    parser.add_argument("--host", default="127.0.0.1", help="监听地址（默认 127.0.0.1）")
    parser.add_argument("--port", type=int, default=8765, help="监听端口（默认 8765）")
    parser.add_argument("--open", action="store_true", help="启动后自动打开浏览器")
    args = parser.parse_args()

    if not WEB_DIR.is_dir():
        print(f"错误：未找到前端目录 {WEB_DIR}", file=sys.stderr)
        sys.exit(1)

    srv = ThreadingHTTPServer((args.host, args.port), MyMindHandler)
    url = f"http://{args.host}:{args.port}"
    print(f"MyMind 已启动：{url}")
    print(f"分区图谱目录：{SPACES_DIR}")
    print("按 Ctrl+C 停止服务。")

    if args.open:
        webbrowser.open(url)

    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nMyMind 服务已停止。")
    finally:
        srv.server_close()


if __name__ == "__main__":
    main()
