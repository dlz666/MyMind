"""读取用户指定的 ChatGPT 分享页，只缓存可见的问答文字。"""

import html
import json
import re
import urllib.request
from html.parser import HTMLParser
from pathlib import Path

CACHE = Path(__file__).parent / "data" / "chatgpt-shares"
LINK = re.compile(r"https://(?:chatgpt\.com|chat\.openai\.com)/share/(e/)?([a-z0-9_-]{1,128})/?(?:[?#].*)?", re.I)


def share_id(url):
    match = LINK.fullmatch(url.strip())
    if not match:
        return ""
    return ("share:e:" if match[1] else "share:") + match[2]


def cache_path(sid):
    if not re.fullmatch(r"share:(?:e:)?[a-zA-Z0-9_-]{1,128}", sid):
        raise ValueError("分享 ID 无效")
    return CACHE / (sid.replace(":", ".") + ".json")


def cached(sid):
    path = cache_path(sid)
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.title = ""
        self.role = ""
        self.depth = 0
        self.lines = []
        self.messages = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "meta" and attrs.get("property") == "og:title":
            self.title = attrs.get("content") or ""
        role = attrs.get("data-message-author-role")
        if role in ("user", "assistant"):
            self.role, self.depth, self.lines = role, 0, []
        if self.role:
            if tag in ("br", "p", "li", "pre"):
                self.lines.append("\n")
            if tag not in ("br", "img", "hr", "input", "source", "wbr"):
                self.depth += 1

    def handle_data(self, text):
        if self.role:
            self.lines.append(text)

    def handle_endtag(self, tag):
        if not self.role or tag in ("br", "img", "hr", "input", "source", "wbr"):
            return
        self.depth -= 1
        if not self.depth:
            text = "".join(self.lines).strip()
            if text:
                self.messages.append({"role": self.role, "text": text})
            self.role = ""


def streamed_conversation(table):
    """分享页的流式数据把字段和值存成索引。只展开对话字段。"""
    seen = {}

    def resolve(i):
        if type(i) is not int or not 0 <= i < len(table):
            return None
        if i in seen:
            return seen[i]
        value = table[i]
        if isinstance(value, dict):
            seen[i] = result = {}
            for key, ref in value.items():
                field = resolve(int(key[1:])) if key.startswith("_") and key[1:].isdigit() else key
                if isinstance(field, str):
                    result[field] = resolve(ref)
        elif isinstance(value, list):
            seen[i] = result = []
            result.extend(resolve(ref) for ref in value)
        else:
            seen[i] = value
        return seen[i]

    keys = {"_" + str(i) for i, v in enumerate(table) if v in ("linear_conversation", "mapping")}
    for i, item in enumerate(table):
        if isinstance(item, dict) and keys.intersection(item):
            return resolve(i)


def conversation_data(source):
    decoder = json.JSONDecoder()
    for m in re.finditer(r'streamController\.enqueue\(\s*', source):
        try:
            chunk, _ = decoder.raw_decode(source[m.end():])
            table, _ = decoder.raw_decode(chunk.strip())
            if isinstance(table, list):
                conv = streamed_conversation(table)
                if conv:
                    return conv
        except (ValueError, AttributeError, RecursionError):
            continue
    legacy = re.search(r'<script[^>]*id="__NEXT_DATA__"[^>]*>(.*?)</script>', source, re.S)
    if legacy:
        props = json.loads(legacy[1]).get("props", {}).get("pageProps", {})
        response = props.get("serverResponse", props)
        return response.get("data", response)
    return {}


def parse(source):
    page = Page()
    page.feed(source)
    conv = conversation_data(source)
    title = conv.get("title") or page.title
    if not title:
        match = re.search(r"<title[^>]*>(.*?)</title>", source, re.S | re.I)
        title = html.unescape(match[1]) if match else ""
    title = re.sub(r"^ChatGPT\s*[-–—]\s*", "", title).strip()
    if title.lower() in ("chatgpt", "check out this chat", "just a moment...", "shared chat"):
        title = ""

    return {"title": title, "messages": messages(conv) or page.messages}


def messages(conv):
    """导出包和分享页共用同一条可见问答分支。"""
    chain = conv.get("linear_conversation") or []
    if not chain:
        nodes = conv.get("mapping") or {}
        key, seen = conv.get("current_node"), set()
        while key in nodes and key not in seen:
            seen.add(key)
            chain.append(nodes[key])
            key = nodes[key].get("parent")
        chain.reverse()

    messages = []
    for entry in chain:
        if not isinstance(entry, dict):
            continue
        msg = entry.get("message") or {}
        role = (msg.get("author") or {}).get("role")
        if role not in ("user", "assistant") or msg.get("channel") not in (None, "final"):
            continue
        if (msg.get("metadata") or {}).get("is_visually_hidden_from_conversation"):
            continue
        content = msg.get("content") or {}
        if content.get("content_type") not in (None, "text", "multimodal_text"):
            continue
        parts = content.get("parts") or []
        text = "\n".join(p for p in parts if isinstance(p, str)).strip()
        if text:
            messages.append({"role": role, "text": text})
    return messages


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def fetch(url):
    sid = share_id(url)
    if not sid:
        raise ValueError("请粘贴 https://chatgpt.com/share/… 形式的分享链接")
    canonical = "https://chatgpt.com/share/" + sid[6:].replace(":", "/")
    # 只访问固定来源，不携带浏览器 Cookie，不跟随登录跳转。
    client = urllib.request.build_opener(NoRedirect())
    request = urllib.request.Request(canonical, headers={"Accept": "text/html", "User-Agent": "MyMind/1.0"})
    with client.open(request, timeout=10) as response:
        source = response.read(8 * 1024 * 1024).decode("utf-8", errors="replace")
    data = parse(source)
    if data["messages"]:
        path = cache_path(sid)
        path.parent.mkdir(exist_ok=True)
        path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    return {"title": data["title"], "count": len(data["messages"])}
