"""在本机检索 ChatGPT 导出包、常用项目和当前分区已绑定的会话。"""

import datetime
import json
import os
import re
import threading
import zipfile
from functools import lru_cache
from pathlib import Path

PART = re.compile(r"conversations(?:[-_]\d+)?\.json$", re.I)
PROJECT_LINK = re.compile(r"/g/(g-p-[a-z0-9]+)", re.I)
CONVERSATION_LINK = re.compile(r"/c/([\w-]+)")
PAGE_SIZE = 40
_index_lock = threading.Lock()


def project_key(url):
    match = PROJECT_LINK.search(url)
    return match[1] if match else ""


def read_files(paths):
    """按分片加载，只取对话与项目 JSON，不解压附件。"""
    for path, *_ in paths:
        if path.suffix.lower() == ".zip":
            with zipfile.ZipFile(path) as archive:
                for name in archive.namelist():
                    base = Path(name).name
                    if PART.fullmatch(base) or base == "projects.json":
                        with archive.open(name) as stream:
                            yield base, json.load(stream)
        else:
            with path.open(encoding="utf-8-sig") as stream:
                yield path.name, json.load(stream)


def messages(conv):
    # 沿当前分支回溯，排除重新生成前的答案、工具输出及隐藏消息。
    mapping = conv.get("mapping") or {}
    key = conv.get("current_node")
    chain, seen = [], set()
    while key and key in mapping and key not in seen:
        seen.add(key)
        item = mapping[key]
        chain.append(item.get("message"))
        key = item.get("parent")
    result = []
    for msg in reversed(chain):
        if not msg or (msg.get("metadata") or {}).get("is_visually_hidden_from_conversation"):
            continue
        role = (msg.get("author") or {}).get("role")
        if role not in ("user", "assistant"):
            continue
        parts = (msg.get("content") or {}).get("parts") or []
        text = "\n".join(p for p in parts if isinstance(p, str)).strip()
        if text:
            result.append({"role": role, "text": text, "time": ""})
    return result


def conversation(conv):
    cid = str(conv.get("conversation_id") or conv.get("id") or "")
    if not cid:
        return None
    project = conv.get("project") or {}
    if isinstance(project, str):
        project = {"name": project}
    pid = conv.get("project_id") or conv.get("projectId") or project.get("id")
    gizmo = conv.get("gizmo_id") or ""
    if not pid and isinstance(gizmo, str) and gizmo.startswith("g-p-"):
        pid = gizmo
    name = conv.get("project_name") or conv.get("projectName") or project.get("name") or ""
    ts = conv.get("update_time") or conv.get("create_time")
    try:
        date = datetime.datetime.fromtimestamp(float(ts)).strftime("%Y-%m-%d %H:%M") if ts else ""
    except (ValueError, TypeError, OverflowError, OSError):
        date = ""
    return dict(id=cid, title=str(conv.get("title") or "未命名对话"), modified=date,
                projectId=str(pid or ""), projectName=name, url=f"https://chatgpt.com/c/{cid}")


@lru_cache(maxsize=1)
def build_index(paths):
    projects, rows, previews = [], {}, {}
    for filename, payload in read_files(paths):
        if isinstance(payload, dict):
            projects.extend(payload.get("projects") or [])
            payload = payload.get("conversations", [])
        if not isinstance(payload, list):
            raise ValueError("需要对话数组")
        if filename == "projects.json":
            projects.extend(payload)
            continue
        for conv in payload:
            if not isinstance(conv, dict):
                continue
            row = conversation(conv)
            if not row:
                continue
            cid = row["id"]
            if cid in rows and rows[cid]["modified"] >= row["modified"]:
                continue
            rows[cid] = row
            previews[cid] = messages(conv)
    if not rows and not projects:
        raise ValueError("未找到对话，请检查导出文件或目录")
    return projects, rows, previews


def load_export(settings):
    raw = (settings["chatgpt"].get("exportJsonPath") or "").strip().strip('"')
    if not raw:
        return [], {}, {}
    path = Path(os.path.expandvars(raw)).expanduser()
    if not path.exists():
        raise ValueError("找不到导出文件，请检查本地 AI 设置中的路径")
    files = [path]
    if path.is_dir():
        files = sorted(p for p in path.iterdir() if PART.fullmatch(p.name) or p.name == "projects.json")
    signature = tuple((f, f.stat().st_mtime_ns, f.stat().st_size) for f in files)
    with _index_lock:
        return build_index(signature)


def list_sessions(settings, query="", project_id="", offset=0, bound=()):
    warning = ""
    try:
        exported, rows, previews = load_export(settings)
    except (OSError, ValueError, TypeError, AttributeError, zipfile.BadZipFile, RuntimeError) as exc:
        exported, rows, previews = [], {}, {}
        warning = f"导出包读取失败：{exc}"

    projects = {}

    def register(pid="", name="", url=""):
        pid = str(pid or project_key(url) or "")
        name = str(name or "")
        if not pid and name:
            pid = next((k for k, p in projects.items() if p["name"] == name), "name:" + name)
        if not pid:
            return ""
        if not url and pid.startswith("g-p-"):
            url = f"https://chatgpt.com/g/{pid}/project"
        p = projects.setdefault(pid, dict(id=pid, name=name or pid, url=url, count=0))
        if name and p["name"] == pid:
            p["name"] = name
        if url and not p["url"]:
            p["url"] = url
        return pid

    for project in [*settings["chatgpt"].get("projects", []), *exported]:
        if isinstance(project, dict):
            register(project.get("id") or project.get("project_id"), project.get("name") or project.get("title") or "", project.get("url") or "")

    # 每次查询只复制元数据，避免把分区中的本地标注写回导出索引。
    sessions = {cid: row.copy() for cid, row in rows.items()}
    for saved in bound:
        url = saved.get("url") or ""
        match = CONVERSATION_LINK.search(url)
        cid = saved.get("sessionId") or (match[1] if match else "")
        linked = saved.get("projectUrl") or (url if not cid else "")
        pid = register(saved.get("projectId") or project_key(url), saved.get("projectName"), linked)
        if cid:
            row = sessions.setdefault(cid, dict(id=cid, title=saved.get("title") or cid, modified=saved.get("updatedAt") or "",
                                                 url=url or f"https://chatgpt.com/c/{cid}"))
            row["local"] = " ".join((saved.get("title") or "", saved.get("summary") or ""))
            if not row.get("projectId"):
                row["projectId"] = pid

    results = []
    term = query.strip().casefold()
    for row in sessions.values():
        pid = register(row.get("projectId"), row.get("projectName"))
        if pid:
            projects[pid]["count"] += 1
        if project_id and project_id != (pid or "-"):
            continue
        row.update(projectId=pid, projectName=projects[pid]["name"] if pid else "")
        local = row.pop("local", "")
        if term and term not in local.casefold() and not any(term in row[k].casefold() for k in ("title", "id", "projectName", "projectId")):
            for msg in previews.get(row["id"], []):
                pos = msg["text"].casefold().find(term)
                if pos >= 0:
                    row["snippet"] = msg["text"][max(0, pos - 22):pos + len(term) + 40]
                    break
            else:
                continue
        results.append(row)
    results.sort(key=lambda row: row["modified"], reverse=True)
    return dict(projects=list(projects.values()), sessions=results[offset:offset + PAGE_SIZE],
                total=len(results), hasExport=bool(rows), exportWarning=warning)


def preview(settings, session_id):
    _, _, previews = load_export(settings)
    return {"sessionId": session_id, "found": session_id in previews, "messages": previews.get(session_id, [])}
