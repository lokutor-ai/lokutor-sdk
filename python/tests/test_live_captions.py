"""LiveCaptionsClient against the frames /ws/translate sends in "mode":"captions"
(lokutor_tts pkg/api/translate_captions.go), with the socket faked."""
import json
import threading
import unittest
from unittest.mock import patch

from lokutor import LiveCaptionsClient, LiveCaptionsError, Language

READY = {"type": "ready", "session_id": "s", "mode": "captions", "input_rate": 16000, "incremental": True,
         "source_language": "es", "target_languages": ["en", "fr"]}


class FakeSock:
    connected = True


class FakeApp:
    last = None

    def __init__(self, url, header=None, on_open=None, on_message=None, on_error=None, on_close=None):
        self.url, self.header, self.on_open, self.on_message, self.on_close = url, header, on_open, on_message, on_close
        self.sent, self.sock, self.reply = [], FakeSock(), [READY]
        self.closed = threading.Event()
        FakeApp.last = self

    def run_forever(self):
        self.on_open(self)
        for m in FakeApp.script:
            self.on_message(self, json.dumps(m))

    def send(self, data, opcode=None):
        self.sent.append(data)
        if isinstance(data, str) and json.loads(data).get("type") == "end":
            self.on_message(self, json.dumps({"type": "end"}))

    def close(self):
        self.sock.connected = False
        self.closed.set()


def client(**kw):
    kw.setdefault("on_caption", None)
    return LiveCaptionsClient("k", target_languages=[Language.ENGLISH, "fr"], source_language=Language.SPANISH, **kw)


@patch("lokutor.live_captions.websocket.WebSocketApp", FakeApp)
class TestLiveCaptions(unittest.TestCase):
    def setUp(self):
        FakeApp.script = [READY]

    def test_config_and_ready(self):
        c = client()
        ready = c.start(microphone=False, timeout=2)
        self.assertEqual(ready["target_languages"], ["en", "fr"])
        self.assertEqual(FakeApp.last.url, "wss://api.lokutor.com/ws/translate")
        self.assertEqual(FakeApp.last.header, ["X-API-Key: k"])
        self.assertEqual(json.loads(FakeApp.last.sent[0]),
                         {"type": "config", "mode": "captions", "source_language": "es",
                          "target_languages": ["en", "fr"], "input_rate": 16000})

    def test_detect_incremental_tone(self):
        c = LiveCaptionsClient("k", target_languages=["en"], source_language="auto", incremental=False, tone="formal")
        self.assertEqual(c.config_message()["source_language"], "")
        self.assertEqual(c.config_message()["incremental"], False)
        self.assertEqual(c.config_message()["tone"], "formal")
        with self.assertRaises(ValueError):
            LiveCaptionsClient("k", target_languages=[])

    def test_lines_grow_then_are_replaced(self):
        seen = []
        # ready last: every frame is handled before start() returns (the fake socket runs on its own thread)
        FakeApp.script = [
            {"type": "transcript", "seq": 1, "text": "Empezamos el proyecto", "language": "es", "final": False},
            {"type": "translation", "seq": 1, "text": "We started", "language": "en", "final": False},
            {"type": "translation", "seq": 1, "text": "Nous avons", "language": "fr", "final": False},
            {"type": "translation", "seq": 1, "text": " the project", "language": "en", "final": False},
            {"type": "transcript", "seq": 1, "text": "ayer", "language": "es", "final": False}, READY]
        c = client(on_caption=seen.append)
        c.start(microphone=False, timeout=2)
        self.assertEqual(c.captions("en")[0].text, "We started the project")
        self.assertFalse(c.captions("en")[0].final)
        self.assertEqual(c.transcript()[0].text, "Empezamos el proyecto ayer")
        lat = []
        c.on_latency = lat.append
        for m in [{"type": "transcript", "seq": 1, "text": "Empezamos el proyecto ayer.", "language": "es", "final": True},
                  {"type": "translation", "seq": 1, "text": "We started the project yesterday.", "language": "en", "final": True, "refined": True},
                  {"type": "latency", "seq": 1, "source_language": "es", "target_language": "en", "partials": 3, "clauses": 2,
                   "stt_ms": 120, "first_text_from_start_ms": 900, "final_ms": 450, "failed": False},
                  {"type": "translation", "seq": 1, "text": "x", "language": "en", "final": False}]:
            c._handle(json.dumps(m))
        line = c.captions("en")[0]
        self.assertEqual((line.text, line.final, line.refined), ("We started the project yesterday.", True, True))
        self.assertEqual(c.captions("fr")[0].text, "Nous avons")
        self.assertTrue(c.transcript()[0].final)
        self.assertEqual(lat[0]["final_ms"], 450)
        self.assertEqual(seen[0].text, "We started")

    def test_order_per_language(self):
        c = client()
        c.start(microphone=False, timeout=2)
        c._handle(json.dumps({"type": "translation", "seq": 2, "text": "Thanks.", "language": "en", "final": True, "refined": False}))
        c._handle(json.dumps({"type": "translation", "seq": 1, "text": "Hello.", "language": "en", "final": True, "refined": False}))
        self.assertEqual([l.text for l in c.captions("en")], ["Hello.", "Thanks."])

    def test_refused_config_raises(self):
        FakeApp.script = [{"type": "error", "data": {"code": "validation.invalid_request_format",
                           "message": "Live captions (\"mode\":\"captions\") are not available for this account yet."}}]
        with self.assertRaises(LiveCaptionsError) as cm:
            client().start(microphone=False, timeout=2)
        self.assertEqual(cm.exception.code, "validation.invalid_request_format")

    def test_sentence_error_does_not_end(self):
        errs = []
        c = client(on_error=errs.append)
        c.start(microphone=False, timeout=2)
        c._handle(json.dumps({"type": "error", "data": {"code": "agent.provider_error", "message": "Translation failed for one sentence.", "detail": "language fr"}}))
        self.assertEqual(errs[0].code, "agent.provider_error")
        self.assertEqual(errs[0].detail, "language fr")
        self.assertFalse(c._ended.is_set())

    def test_audio_and_end(self):
        c = client()
        c.start(microphone=False, timeout=2)
        c.send_audio(b"\x00" * 640)
        self.assertEqual(FakeApp.last.sent[1], b"\x00" * 640)
        self.assertTrue(c.end(timeout=2))
        self.assertEqual(json.loads(FakeApp.last.sent[2]), {"type": "end"})
        self.assertTrue(FakeApp.last.closed.is_set())


if __name__ == "__main__":
    unittest.main()
