import json
import tempfile
import unittest
import zipfile
from pathlib import Path

import chatgpt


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
