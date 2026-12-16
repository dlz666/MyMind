#!/usr/bin/env python3
"""MyMind 本地轻量服务（零第三方依赖，Python 3 标准库）。

职责：
1. 托管 web/ 静态前端
2. 原子读写 data/graph.json（带包含树防环、先修 DAG 防环与 .bak 备份）
3. 读写 data/ai-settings.json
4. 直连本机 Antigravity（会话列表、项目配置、本地 transcript 讲解速览、唤起续聊）
   与 ChatGPT Desktop（项目/链接、桌面端唤起、可选导出包 conversations.json 检索与速览）
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import re
import shutil
import subprocess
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
GRAPH_BAK = DATA_DIR / "graph.json.bak"
SETTINGS_FILE = DATA_DIR / "ai-settings.json"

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
}

SAFE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{4,128}$")
USER_REQ_RE = re.compile(r"<USER_REQUEST>\s*(.*?)\s*</USER_REQUEST>", re.DOTALL)
AGY_ROW_RE = re.compile(
    r"^(?P<id>[0-9a-fA-F-]{8,64})\s+"
    r"(?P<size>\d+(?:\.\d+)?\s*[KMGTP]?B)\s+"
    r"(?P<modified>\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})\s+"
    r"(?P<status>\S+)\s+"
    r"(?P<title>.+?)\s*$"
)

USER_FONTS_DIR = Path(os.environ.get("LOCALAPPDATA", "")) / "Microsoft" / "Windows" / "Fonts"
ALLOWED_LOCAL_FONTS = {
    "ResumeCMRoman-Regular.otf",
    "ResumeCMRoman-Bold.otf",
    "ResumeCMRoman-Italic.otf",
    "ResumeCMMono-Regular.otf",
}

DEFAULT_SETTINGS = {
    "antigravity": {
        "cliPath": "agy",
        "dataDir": "~/.gemini/antigravity",
        "defaultProject": "MyMind",
        "openMode": "desktop",
    },
    "chatgpt": {
        "desktopApp": "auto",
        "exportJsonPath": "",
        "projects": [
            {"name": "CS & AI Study", "url": "https://chatgpt.com/"}
        ],
    },
}


def expand_path(raw: str) -> Path:
    return Path(os.path.expandvars(os.path.expanduser(raw))).resolve()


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
    for k in ("antigravity", "chatgpt"):
        if isinstance(data.get(k), dict):
            merged[k].update(data[k])
    return merged


def extract_user_text(raw: str) -> str:
    m = USER_REQ_RE.search(raw)
    text = m.group(1) if m else raw
    return text.strip()


def transcript_has_readable_messages(transcript_path: Path) -> bool:
    try:
        with transcript_path.open("r", encoding="utf-8", errors="replace") as fh:
            for i, line in enumerate(fh):
                if i > 40:
                    break
                try:
                    entry = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if entry.get("type") in ("USER_INPUT", "PLANNER_RESPONSE"):
                    content = entry.get("content")
                    if isinstance(content, str) and content.strip():
                        return True
    except OSError:
        pass
    return False


def first_prompt_from_transcript(transcript_path: Path) -> str:
    try:
        with transcript_path.open("r", encoding="utf-8", errors="replace") as fh:
            for i, line in enumerate(fh):
                if i > 20:
                    break
                try:
                    entry = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if entry.get("type") == "USER_INPUT" and isinstance(entry.get("content"), str):
                    text = extract_user_text(entry["content"])
                    if text:
                        first_line = text.splitlines()[0].strip()
                        return first_line[:60] + ("…" if len(first_line) > 60 else "")
    except OSError:
        pass
    return "(未命名会话)"


def list_antigravity_sessions(settings: dict) -> dict:
    ag_cfg = settings["antigravity"]
    cli = ag_cfg.get("cliPath") or "agy"
    data_dir = expand_path(ag_cfg.get("dataDir") or "~/.gemini/antigravity")
    brain_dir = data_dir / "brain"

    sessions: dict[str, dict] = {}
    cli_error = None

    # 1. 官方 agy CLI 列表
    try:
        proc = subprocess.run(
            [cli, "conversations", "list", "--sort", "age", "--limit", "0"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=8,
        )
        if proc.returncode == 0:
            for line in proc.stdout.splitlines():
                m = AGY_ROW_RE.match(line.strip())
                if not m:
                    continue
                cid = m.group("id")
                sessions[cid] = {
                    "id": cid,
                    "title": m.group("title").strip(),
                    "modified": m.group("modified").strip(),
                    "size": m.group("size").strip(),
                    "status": m.group("status").strip(),
                    "source": "cli",
                    "hasTranscript": False,
                }
        else:
            cli_error = (proc.stderr or proc.stdout).strip() or f"agy 退出码 {proc.returncode}"
    except FileNotFoundError:
        cli_error = f"未找到 {cli} 命令"
    except Exception as exc:
        cli_error = str(exc)

    # 2. 合并本地 brain/<uuid>/transcript.jsonl（覆盖桌面端与最新会话）
    if brain_dir.is_dir():
        for entry in brain_dir.iterdir():
            if not entry.is_dir() or not SAFE_ID_RE.match(entry.name):
                continue
            transcript = entry / ".system_generated" / "logs" / "transcript.jsonl"
            if not transcript.is_file():
                continue
            cid = entry.name
            mtime = datetime.datetime.fromtimestamp(transcript.stat().st_mtime)
            mtime_str = mtime.strftime("%Y-%m-%d %H:%M")
            size_kb = max(1, round(transcript.stat().st_size / 1024))
            has_readable = transcript_has_readable_messages(transcript)
            if cid in sessions:
                sessions[cid]["hasTranscript"] = has_readable
                if sessions[cid]["title"] in ("", "(untitled)") and has_readable:
                    sessions[cid]["title"] = first_prompt_from_transcript(transcript)
                if mtime_str > sessions[cid]["modified"]:
                    sessions[cid]["modified"] = mtime_str
            elif has_readable:
                sessions[cid] = {
                    "id": cid,
                    "title": first_prompt_from_transcript(transcript),
                    "modified": mtime_str,
                    "size": f"{size_kb} KB",
                    "status": "local",
                    "source": "brain",
                    "hasTranscript": True,
                }

    items = sorted(sessions.values(), key=lambda x: x["modified"], reverse=True)

    # 读取本地可用项目提示
    projects: list[str] = []
    default_proj = (ag_cfg.get("defaultProject") or "").strip()
    if default_proj:
        projects.append(default_proj)
    if ROOT.name not in projects:
        projects.append(ROOT.name)
    cli_settings_path = Path.home() / ".gemini" / "antigravity-cli" / "settings.json"
    if cli_settings_path.is_file():
        try:
            cli_cfg = json.loads(cli_settings_path.read_text(encoding="utf-8"))
            for key in ("defaultProject", "project"):
                val = cli_cfg.get(key)
                if isinstance(val, str) and val.strip() and val.strip() not in projects:
                    projects.append(val.strip())
        except Exception:
            pass

    return {
        "sessions": items,
        "projects": projects,
        "defaultProject": default_proj or ROOT.name,
        "openMode": ag_cfg.get("openMode", "desktop"),
        "cliWarning": cli_error,
    }


def preview_antigravity_session(settings: dict, session_id: str) -> dict:
    if not SAFE_ID_RE.match(session_id):
        raise ValueError("会话 ID 格式非法")
    data_dir = expand_path(settings["antigravity"].get("dataDir") or "~/.gemini/antigravity")
    conv_dir = data_dir / "brain" / session_id
    transcript = conv_dir / ".system_generated" / "logs" / "transcript.jsonl"
    if not transcript.is_file():
        full_transcript = conv_dir / ".system_generated" / "logs" / "transcript_full.jsonl"
        transcript = full_transcript if full_transcript.is_file() else transcript

    messages: list[dict] = []
    artifacts: list[dict] = []

    if conv_dir.is_dir():
        for md in sorted(conv_dir.glob("*.md")):
            artifacts.append({"name": md.name, "size": md.stat().st_size})

    if transcript.is_file():
        with transcript.open("r", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                try:
                    entry = json.loads(line)
                except json.JSONDecodeError:
                    continue
                etype = entry.get("type")
                content = entry.get("content")
                if not isinstance(content, str) or not content.strip():
                    continue
                created = entry.get("created_at", "")
                if etype == "USER_INPUT":
                    text = extract_user_text(content)
                    if text:
                        messages.append({"role": "user", "text": text, "time": created})
                elif etype == "PLANNER_RESPONSE":
                    messages.append({"role": "assistant", "text": content.strip(), "time": created})

    return {
        "sessionId": session_id,
        "found": transcript.is_file(),
        "messages": messages,
        "artifacts": artifacts,
    }


def detect_windows_app_id(keyword: str) -> str | None:
    if os.name != "nt":
        return None
    try:
        proc = subprocess.run(
            [
                "powershell",
                "-NoProfile",
                "-Command",
                f"Get-StartApps | Where-Object {{ $_.Name -like '*{keyword}*' }} | Select-Object -First 1 -ExpandProperty AppID",
            ],
            capture_output=True,
            text=True,
            timeout=5,
        )
        app_id = proc.stdout.strip()
        return app_id or None
    except Exception:
        return None


def launch_windows_uwp_or_app(app_ref: str) -> None:
    if os.name != "nt":
        raise RuntimeError("当前仅实现 Windows 桌面应用唤起")
    if Path(app_ref).exists():
        subprocess.Popen([app_ref], close_fds=True)
    else:
        subprocess.Popen(["explorer.exe", f"shell:AppsFolder\\{app_ref}"], close_fds=True)


def open_antigravity_session(settings: dict, body: dict) -> dict:
    session_id = (body.get("sessionId") or "").strip()
    project = (body.get("project") or settings["antigravity"].get("defaultProject") or "").strip()
    mode = (body.get("mode") or settings["antigravity"].get("openMode") or "desktop").strip()

    if session_id and not SAFE_ID_RE.match(session_id):
        raise ValueError("Antigravity 会话 ID 格式非法")

    if mode == "terminal":
        cli = settings["antigravity"].get("cliPath") or "agy"
        cmd_parts = [cli]
        if session_id:
            cmd_parts += ["--resume", session_id]
        if project:
            cmd_parts += ["--project", project]
        if os.name == "nt":
            ps_cmd = " ".join(f'"{p}"' if " " in p else p for p in cmd_parts)
            subprocess.Popen(
                ["powershell", "-NoProfile", "-Command", f"Start-Process powershell -ArgumentList '-NoExit','-Command','{ps_cmd}'"],
                close_fds=True,
            )
        else:
            subprocess.Popen(cmd_parts, close_fds=True)
        return {"ok": True, "mode": "terminal", "message": "已在新终端拉起 Antigravity 会话"}

    # 桌面端 App 唤起
    app_id = detect_windows_app_id("Antigravity") or "electron.app.Antigravity"
    launch_windows_uwp_or_app(app_id)
    return {
        "ok": True,
        "mode": "desktop",
        "message": "已唤起 Antigravity 桌面端（已复制会话 ID，可在侧栏或 @ 引用中快速定位）",
    }


def load_chatgpt_export(settings: dict) -> list[dict]:
    raw_path = (settings["chatgpt"].get("exportJsonPath") or "").strip()
    if not raw_path:
        return []
    path = expand_path(raw_path)
    if not path.is_file():
        return []
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, list):
        return []
    return data


def list_chatgpt_sessions(settings: dict) -> dict:
    projects = settings["chatgpt"].get("projects") or []
    export_path = (settings["chatgpt"].get("exportJsonPath") or "").strip()
    items: list[dict] = []
    export_warning = None

    if export_path:
        try:
            raw_list = load_chatgpt_export(settings)
            for conv in raw_list:
                if not isinstance(conv, dict):
                    continue
                cid = conv.get("id") or conv.get("conversation_id")
                if not cid:
                    continue
                ts = conv.get("update_time") or conv.get("create_time") or 0
                dt = datetime.datetime.fromtimestamp(ts).strftime("%Y-%m-%d %H:%M") if ts else ""
                items.append({
                    "id": str(cid),
                    "title": str(conv.get("title") or "(未命名 ChatGPT 会话)"),
                    "modified": dt,
                    "url": f"https://chatgpt.com/c/{cid}",
                })
            items.sort(key=lambda x: x["modified"], reverse=True)
        except Exception as exc:
            export_warning = f"读取 ChatGPT 导出包失败：{exc}"

    return {
        "projects": projects,
        "sessions": items[:300],
        "hasExport": bool(export_path and not export_warning and items),
        "exportWarning": export_warning,
    }


def preview_chatgpt_session(settings: dict, session_id: str) -> dict:
    messages: list[dict] = []
    found = False
    try:
        for conv in load_chatgpt_export(settings):
            cid = str(conv.get("id") or conv.get("conversation_id") or "")
            if cid != session_id:
                continue
            found = True
            mapping = conv.get("mapping") or {}
            node_id = conv.get("current_node")
            chain = []
            visited = set()
            while node_id and node_id in mapping and node_id not in visited:
                visited.add(node_id)
                node = mapping[node_id]
                chain.append(node)
                node_id = node.get("parent")
            chain.reverse()
            for node in chain:
                msg = node.get("message")
                if not isinstance(msg, dict):
                    continue
                role = (msg.get("author") or {}).get("role")
                if role not in ("user", "assistant"):
                    continue
                parts = (msg.get("content") or {}).get("parts") or []
                text = "\n".join(str(p) for p in parts if isinstance(p, str)).strip()
                if text:
                    messages.append({"role": role, "text": text, "time": ""})
            break
    except Exception:
        pass
    return {"sessionId": session_id, "found": found, "messages": messages}


def open_chatgpt_session(settings: dict, body: dict) -> dict:
    url = (body.get("url") or "").strip()
    open_desktop = bool(body.get("openDesktop"))

    if open_desktop:
        cfg_app = (settings["chatgpt"].get("desktopApp") or "auto").strip()
        app_ref = detect_windows_app_id("ChatGPT") if cfg_app == "auto" else cfg_app
        if not app_ref:
            raise RuntimeError("未检测到本机 ChatGPT Desktop，请在设置中指定路径或改用网页链接打开")
        launch_windows_uwp_or_app(app_ref)
        return {"ok": True, "message": "已唤起本机 ChatGPT Desktop"}

    if url:
        parsed = urllib.parse.urlparse(url)
        if parsed.scheme not in ("http", "https"):
            raise ValueError("仅支持打开 http/https 会话链接")
        webbrowser.open(url)
        return {"ok": True, "message": "已在浏览器打开 ChatGPT 会话"}

    raise ValueError("未提供可打开的链接或桌面端目标")


class MyMindHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(WEB_DIR), **kwargs)

    def log_message(self, fmt: str, *args) -> None:
        # 仅记录接口错误或简短日志，避免刷屏
        if args and str(args[1]).startswith(("4", "5")):
            super().log_message(fmt, *args)

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def send_json(self, status: int, payload: dict) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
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
                self.send_json(HTTPStatus.OK, data)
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

        if path == "/api/ai/antigravity/sessions":
            try:
                self.send_json(HTTPStatus.OK, list_antigravity_sessions(load_settings()))
            except Exception as exc:
                self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})
            return

        m_ag = re.fullmatch(r"/api/ai/antigravity/sessions/([^/]+)/preview", path)
        if m_ag:
            try:
                sid = urllib.parse.unquote(m_ag.group(1))
                self.send_json(HTTPStatus.OK, preview_antigravity_session(load_settings(), sid))
            except ValueError as exc:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except Exception as exc:
                self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})
            return

        if path == "/api/ai/chatgpt/sessions":
            try:
                self.send_json(HTTPStatus.OK, list_chatgpt_sessions(load_settings()))
            except Exception as exc:
                self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})
            return

        m_gpt = re.fullmatch(r"/api/ai/chatgpt/sessions/([^/]+)/preview", path)
        if m_gpt:
            try:
                sid = urllib.parse.unquote(m_gpt.group(1))
                self.send_json(HTTPStatus.OK, preview_chatgpt_session(load_settings(), sid))
            except Exception as exc:
                self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})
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
                validate_graph(graph)
                write_json_atomic(gpath, graph, backup=gpath.with_suffix(".json.bak"))
                now = datetime.datetime.now().strftime("%H:%M:%S")
                self.send_json(HTTPStatus.OK, {"ok": True, "savedAt": now})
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
                write_json_atomic(SETTINGS_FILE, body)
                self.send_json(HTTPStatus.OK, {"ok": True})
            except ValueError as exc:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except Exception as exc:
                self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": f"保存配置失败：{exc}"})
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

        if path == "/api/ai/antigravity/open":
            try:
                res = open_antigravity_session(load_settings(), self.read_body_json())
                self.send_json(HTTPStatus.OK, res)
            except ValueError as exc:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except Exception as exc:
                self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})
            return

        if path == "/api/ai/chatgpt/open":
            try:
                res = open_chatgpt_session(load_settings(), self.read_body_json())
                self.send_json(HTTPStatus.OK, res)
            except ValueError as exc:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except Exception as exc:
                self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})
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

    server = ThreadingHTTPServer((args.host, args.port), MyMindHandler)
    url = f"http://{args.host}:{args.port}"
    print(f"MyMind 已启动：{url}")
    print(f"图谱数据文件：{GRAPH_FILE}")
    print("按 Ctrl+C 停止服务。")

    if args.open:
        webbrowser.open(url)

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nMyMind 服务已停止。")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
