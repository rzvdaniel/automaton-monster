import io
import json
import unittest
from unittest.mock import patch

import main


class FakeResponse:
    def __init__(self, payload):
        self.payload = json.dumps(payload).encode("utf-8")

    def __enter__(self):
        return self

    def __exit__(self, *args):
        pass

    def read(self, limit=-1):
        return self.payload[:limit] if limit >= 0 else self.payload


class HomeCardActionTests(unittest.TestCase):
    def test_fetch_card_reads_home_card_endpoint(self):
        seen = []

        def opener(req, timeout=15):
            seen.append(req.full_url)
            return FakeResponse({"status": "24 server · 52 CLI this week", "tone": "ok", "blocks": []})

        card = main.fetch_card("http://10.0.0.5:8080/", opener=opener)
        self.assertEqual(seen, ["http://10.0.0.5:8080/api/home-card"])
        self.assertEqual(card["status"], "24 server · 52 CLI this week")

    def test_rejects_bad_url_and_missing_env(self):
        with self.assertRaises(ValueError):
            main.fetch_card("ftp://bad")
        with patch.dict("os.environ", {}, clear=True), patch("sys.stderr", new=io.StringIO()):
            self.assertEqual(main.main(), 1)


if __name__ == "__main__":
    unittest.main()
