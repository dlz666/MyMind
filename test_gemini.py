import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import gemini_share as gemini


class GeminiShareTests(unittest.TestCase):
    def test_private_or_unrelated_links_never_start_browser(self):
        with patch.object(gemini, "read_page") as read:
            for url in ("https://gemini.google.com/app/abc", "https://example.com/share/abc",
                        "https://share.gemini.google/", "https://share.gemini.google.example.com/abc"):
                with self.assertRaises(ValueError):
                    gemini.fetch(url)
            read.assert_not_called()

    def test_short_links_use_the_resolved_share_id_for_offline_search(self):
        sid = "gemini:share:abc123"
        sample = {"sessionId": sid, "title": "示例", "messages": [
            {"role": "user", "text": "问题"}, {"role": "assistant", "text": "Attention 示例"}]}
        with tempfile.TemporaryDirectory() as tmp, patch.object(gemini, "CACHE", Path(tmp)):
            with patch.object(gemini, "read_page", return_value=sample):
                for url in ("https://share.gemini.google/short", "https://g.co/gemini/share/short",
                            "https://gemini.google.com/share/abc123?test=1"):
                    self.assertEqual(gemini.fetch(url)["count"], 2)
            self.assertEqual(len(list(Path(tmp).glob("*.json"))), 1)
            self.assertEqual(gemini.cached(sid), sample)
            graph = {"nodes": [{"name": "测试", "sessions": [
                {"provider": "gemini", "sessionId": sid},
                {"provider": "chatgpt", "sessionId": "other", "title": "Attention"},
            ]}]}
            self.assertEqual(gemini.search(graph, "attention")[0]["node"], "测试")
            self.assertEqual(gemini.search(graph, "missing"), [])
            self.assertEqual(gemini.search({"nodes": []}, "attention"), [])
            with patch.object(gemini, "read_page", side_effect=ValueError):
                with self.assertRaises(ValueError):
                    gemini.fetch("https://share.gemini.google/short")
            self.assertEqual(gemini.cached(sid), sample)
