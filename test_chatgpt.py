import json
import tempfile
import unittest
import zipfile
from pathlib import Path

from unittest.mock import patch

import chatgpt
import chatgpt_share as share


class ChatGptSearchTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.addCleanup(chatgpt.build_index.cache_clear)
        self.folder = Path(temp.name)
        self.project = {"name": "模型推理", "url": "https://chatgpt.com/g/g-p-abc-inference/project"}
        self.settings = {"chatgpt": {"exportJsonPath": str(self.folder), "projects": [self.project]}}

    def test_project_filter_and_search_beyond_first_page(self):
        archive = self.folder / "export.zip"
        recent = [{"id": str(i), "title": "笔记", "update_time": 1000 + i} for i in range(350)]
        old = {"id": "old", "title": "缓存", "gizmo_id": "g-p-abc"}
        with zipfile.ZipFile(archive, "w") as out:
            out.writestr("data/conversations-000.json", json.dumps(recent))
            out.writestr("data/conversations-001.json", json.dumps([old]))
        self.settings["chatgpt"]["exportJsonPath"] = str(archive)
        first = chatgpt.list_sessions(self.settings)
        self.assertEqual(first["total"], 351)
        self.assertEqual(len(first["sessions"]), chatgpt.PAGE_SIZE)
        self.assertEqual(chatgpt.list_sessions(self.settings, offset=350)["sessions"][0]["id"], "old")
        match = chatgpt.list_sessions(self.settings, "缓存", project_id="g-p-abc")
        self.assertEqual(match["sessions"][0]["projectName"], "模型推理")
        self.assertEqual(chatgpt.list_sessions(self.settings, project_id="-")["total"], 350)

    def test_search_and_preview_follow_current_branch(self):
        def answer(text):
            return {"message": {"author": {"role": "assistant"}, "content": {"parts": [text]}}}
        path = self.folder / "conversations.json"
        row = {"conversation_id": "one", "current_node": "b", "gizmo_id": "g-custom",
               "mapping": {"a": answer("旧版本"), "b": answer("解释 KV Cache")}}
        path.write_text(json.dumps([row]), encoding="utf8")
        self.assertEqual(chatgpt.list_sessions(self.settings, "旧版本")["total"], 0)
        match = chatgpt.list_sessions(self.settings, "kv cache")["sessions"][0]
        self.assertEqual(match["projectId"], "")
        self.assertIn("解释", match["snippet"])
        self.assertEqual(chatgpt.preview(self.settings, "one")["messages"][0]["text"], "解释 KV Cache")
        path.write_text("[]", encoding="utf8")
        self.assertFalse(chatgpt.list_sessions(self.settings)["hasExport"])

    def test_bad_export_keeps_configured_and_bound_records(self):
        path = self.folder / "corrupt.json"
        path.write_text("{", encoding="utf8")
        self.settings["chatgpt"]["exportJsonPath"] = str(path)
        item = {"url": "https://chatgpt.com/c/session", "title": "注意力", "projectName": "模型推理"}
        result = chatgpt.list_sessions(self.settings, bound=[item, item])
        self.assertTrue(result["exportWarning"])
        self.assertEqual(result["total"], 1)
        self.assertEqual(result["projects"][0]["count"], 1)
        self.assertEqual(result["sessions"][0]["id"], "session")
        self.assertEqual(chatgpt.list_sessions(self.settings)["total"], 0)


class SharedChatTests(unittest.TestCase):
    def test_canonical_share_and_private_chat_are_distinct(self):
        for link in ('https://chat.openai.com/share/abc?ref=1', 'https://chatgpt.com/share/abc/#part'):
            self.assertEqual(share.share_id(link), 'share:abc')
        for link in ('https://chatgpt.com/c/abc', 'https://example.com/share/abc',
                     'https://chatgpt.com/share/../../a', 'https://chatgpt.com/share/'):
            self.assertEqual(share.share_id(link), '')
            with self.assertRaises(ValueError):
                share.fetch(link)

    def test_read_share_and_search_without_export(self):
        url = 'https://chat.openai.com/share/abc/?ref=1'
        source = ('<meta property="og:title" content="ChatGPT - 注意力">'
                  '<div data-message-author-role="user">为什么？</div>'
                  '<div data-message-author-role="assistant"><p>缩放因子</p></div>')
        with tempfile.TemporaryDirectory() as tmp, patch.object(share, 'CACHE', Path(tmp)), \
                patch('urllib.request.build_opener') as mock:
            response = mock.return_value.open.return_value.__enter__.return_value
            response.read.return_value = source.encode()
            self.assertEqual(share.fetch(url), dict(title='注意力', count=2))
            self.assertEqual(mock.return_value.open.call_args.args[0].full_url, 'https://chatgpt.com/share/abc')
            response.read.return_value = b'<title>Check out this chat</title>'
            self.assertEqual(share.fetch(url), dict(title='', count=0))
            bound = [dict(url=url, title='A'), dict(url='https://chatgpt.com/share/abc', title='B'),
                     dict(url='https://chatgpt.com/c/abc', title='C')]
            settings = dict(chatgpt={})
            self.assertEqual(chatgpt.list_sessions(settings, bound=bound)['total'], 2)
            row = chatgpt.list_sessions(settings, '缩放因子', bound=bound)['sessions'][0]
            self.assertEqual(row['id'], 'share:abc')
            self.assertEqual(chatgpt.preview(settings, row['id'])['messages'][0]['text'], '为什么？')
            self.assertFalse(chatgpt.preview(settings, 'abc')['found'])

    def test_streamed_page_includes_visible_messages_only(self):
        table = [{'_1': 2, '_3': 4}, 'title', 'Demo', 'linear_conversation', [5, 14],
                 {'_6': 7}, 'message', {'_8': 9, '_12': 13}, 'author',
                 {'_10': 11}, 'role', 'assistant', 'content', {'_15': 16},
                 {'_6': 18}, 'parts', [17], 'visible', {'_8': 9, '_12': 13, '_19': 20},
                 'channel', 'analysis']
        chunk = json.dumps(json.dumps(table) + '\n')
        result = share.parse('<script>streamController.enqueue(' + chunk + ')</script>')
        self.assertEqual(result['title'], 'Demo')
        self.assertEqual(result['messages'], [{'role': 'assistant', 'text': 'visible'}])
