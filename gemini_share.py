"""按需渲染 Gemini 公开分享页。绑定及读取已有缓存不需要 Playwright。"""

import json
import re
from pathlib import Path

CACHE = Path(__file__).parent / "data" / "gemini-shares"
PUBLIC_URL = re.compile(
    r"https://(?:share\.gemini\.google/|g\.co/gemini/share/|gemini\.google\.com/share/)"
    r"([a-zA-Z0-9_-]{1,128})/?(?:[?#].*)?"
)


def cache_path(sid):
    if not re.fullmatch(r"gemini:share:[a-zA-Z0-9_-]{1,128}", sid):
        raise ValueError("Gemini 分享 ID 无效")
    return CACHE / (sid.split(":")[-1] + ".json")


def cached(sid):
    try:
        return json.loads(cache_path(sid).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def read_page(url):
    try:
        from playwright.sync_api import sync_playwright, Error
    except ImportError:
        raise ValueError("缓存 Gemini 公开问答需要安装 Playwright，仍可直接绑定链接。") from None

    with sync_playwright() as pw:
        try:
            browser = pw.chromium.launch()
        except Error:
            raise ValueError("没有可用的 Chromium。请按 README 安装浏览器，或直接绑定链接。") from None
        try:
            page = browser.new_page()
            page.set_default_timeout(15000)
            page.goto(url, wait_until="domcontentloaded")
            viewer = page.locator("share-viewer")
            viewer.locator("message-content").first.wait_for(state="visible")
            if not page.url.startswith("https://gemini.google.com/share/"):
                raise ValueError("未打开公开分享页")
            match = PUBLIC_URL.fullmatch(page.url)
            if not match:
                raise ValueError("无法识别 Gemini 分享地址")
            # 只从分享区域按出现顺序读取可见问答，不保存页面脚本、登录状态或图片。
            title = viewer.locator("h1").all_inner_texts()
            entries = viewer.locator("user-query .query-text, message-content").evaluate_all("""
                els => els.filter(el => el.getClientRects().length).map(el => ({
                  role: el.matches('message-content') ? 'assistant' : 'user',
                  text: el.innerText.trim()
                })).filter(m => m.text)
            """)
            if not any(m["role"] == "assistant" for m in entries):
                raise ValueError("分享页没有可读取的回答")
            return {"sessionId": "gemini:share:" + match[1],
                    "title": title[0].strip() if title else "", "messages": entries}
        except Error:
            raise ValueError("未能读取公开问答，请检查链接、访问权限或网络。仍可直接绑定。") from None
        finally:
            browser.close()


def fetch(url):
    if not isinstance(url, str) or not PUBLIC_URL.fullmatch(url):
        raise ValueError("请使用 Gemini 公开分享链接")
    data = read_page(url)
    path = cache_path(data["sessionId"])
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    return {"sessionId": data["sessionId"], "title": data["title"], "count": len(data["messages"])}


def search(graph, query):
    term = query.strip().casefold()
    results = {}
    for node in graph["nodes"]:
        for session in node.get("sessions", []):
            if session.get("provider") != "gemini":
                continue
            sid = session.get("sessionId", "")
            if not sid or sid in results:
                continue
            fields = ("title", "summary", "url", "sessionId")
            if term and not any(term in session.get(k, "").casefold() for k in fields):
                if not any(term in m["text"].casefold() for m in cached(sid).get("messages", [])):
                    continue
            results[sid] = {**session, "node": node["name"]}
    return list(results.values())
