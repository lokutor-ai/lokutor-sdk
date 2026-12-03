"""
Live captions (``"mode":"captions"`` on /ws/translate): one speaker, written in several
languages at once over one connection, text only.

While the speaker talks each language's line grows piece by piece; at the pause the
sentence is translated again whole, with context, and the line is replaced. This client
keeps each line for you, so ``on_caption`` always carries the full text to show.

Early access: captions must be enabled for your account.
https://docs.lokutor.com/api-reference/live-translation#captions-mode
"""
from __future__ import annotations

import json
import logging
import re
import threading
from dataclasses import dataclass
from threading import Event, Thread
from typing import Callable, Dict, List, Optional, Sequence, Tuple, Union

import websocket

from .config import Language, SAMPLE_RATE

logger = logging.getLogger(__name__)

LIVE_CAPTIONS_URL = "wss://api.lokutor.com/ws/translate"


@dataclass
class CaptionLine:
    """One sentence of captions in one language, as it should be shown right now."""
    seq: int
    language: str
    text: str
    final: bool = False
    refined: bool = False


@dataclass
class CaptionTranscript:
    """The speaker's own words in the source language (the whole sentence so far)."""
    seq: int
    language: str
    text: str
    final: bool = False


class LiveCaptionsError(RuntimeError):
    def __init__(self, code: str, message: str, detail: str = "", retryable: bool = False):
        super().__init__(f"{code}: {message}")
        self.code, self.message, self.detail, self.retryable = code, message, detail, retryable


def _lang(x) -> str:
    v = getattr(x, "value", x)
    v = "" if v is None else str(v)
    return "" if v == "auto" else v


def _join(a: str, b: str) -> str:
    if not a:
        return b
    if not b:
        return a
    return a + b if re.search(r"\s$", a) or re.match(r"\s", b) else f"{a} {b}"


class LiveCaptionsClient:
    """
    Example::

        client = LiveCaptionsClient(api_key, target_languages=["en", "fr", "de"], source_language="es",
                                    on_caption=lambda line: print(line.language, line.text))
        client.start()            # microphone; or start(microphone=False) and client.send_audio(pcm)
        ...
        client.end()              # finishes the sentence in progress in every language
    """

    def __init__(
        self,
        api_key: str,
        target_languages: Sequence[Union[Language, str]],
        source_language: Union[Language, str, None] = None,
        incremental: Optional[bool] = None,
        tone: Optional[str] = None,
        input_rate: int = SAMPLE_RATE,
        server_url: str = LIVE_CAPTIONS_URL,
        on_ready: Optional[Callable[[dict], None]] = None,
        on_caption: Optional[Callable[[CaptionLine], None]] = None,
        on_transcript: Optional[Callable[[CaptionTranscript], None]] = None,
        on_latency: Optional[Callable[[dict], None]] = None,
        on_error: Optional[Callable[[LiveCaptionsError], None]] = None,
        audio_io=None,
    ):
        if not target_languages:
            raise ValueError("target_languages needs at least one language")
        self.api_key = api_key
        self.target_languages = [_lang(l) for l in target_languages]
        self.source_language = _lang(source_language)
        self.incremental = incremental
        self.tone = tone
        self.input_rate = input_rate
        self.server_url = server_url
        self.on_ready = on_ready
        self.on_caption = on_caption
        self.on_transcript = on_transcript
        self.on_latency = on_latency
        self.on_error = on_error
        self._audio_io = audio_io
        self.audio = None

        self.ws: Optional[websocket.WebSocketApp] = None
        self.ready: Optional[dict] = None
        self._lock = threading.Lock()
        self._lines: Dict[Tuple[str, int], CaptionLine] = {}
        self._transcripts: Dict[int, CaptionTranscript] = {}
        self._ready_evt = Event()
        self._ended = Event()
        self._refused: Optional[LiveCaptionsError] = None
        self._running = False
        self._microphone = False

    def config_message(self) -> dict:
        """The config message this client sends first."""
        m = {
            "type": "config",
            "mode": "captions",
            "source_language": self.source_language,
            "target_languages": list(self.target_languages),
            "input_rate": self.input_rate,
        }
        if self.incremental is not None:
            m["incremental"] = self.incremental
        if self.tone:
            m["tone"] = self.tone
        return m

    # -- session ----------------------------------------------------------------------------

    def start(self, microphone: bool = True, timeout: float = 15.0) -> dict:
        """Open the session and wait until the server accepted the config; returns its ready message.

        microphone=True captures the local microphone (``pip install lokutor[sounddevice]``, or pass
        ``audio_io``); microphone=False: send PCM16 mono at ``input_rate`` yourself with ``send_audio``.
        Raises LiveCaptionsError if the server refuses the config.
        """
        self._microphone = microphone
        if microphone:
            from .client import _LazyAudioIO
            self.audio = _LazyAudioIO(self._audio_io)
        self._running = True
        self._ready_evt.clear()
        self._ended.clear()
        self._refused = None
        with self._lock:
            self._lines.clear()
            self._transcripts.clear()

        self.ws = websocket.WebSocketApp(
            self.server_url,
            header=[f"X-API-Key: {self.api_key}"] if self.api_key else None,
            on_open=lambda ws: ws.send(json.dumps(self.config_message())),
            on_message=lambda ws, msg: self._handle(msg),
            on_error=self._on_ws_error,
            on_close=self._on_ws_close,
        )
        Thread(target=self.ws.run_forever, daemon=True).start()
        if not self._ready_evt.wait(timeout):
            self.stop()
            raise LiveCaptionsError("internal.timeout", "the server did not accept the session in time")
        if self._refused:
            raise self._refused
        return self.ready or {}

    def send_audio(self, pcm: bytes):
        """Send 16-bit little-endian mono PCM at ``input_rate`` (20-100 ms frames, as you capture it)."""
        ws = self.ws
        if ws and ws.sock and ws.sock.connected and not self._ended.is_set():
            ws.send(pcm, opcode=websocket.ABNF.OPCODE_BINARY)

    def end(self, timeout: float = 30.0) -> bool:
        """Finish: the sentence in progress is finished in every language; returns once the server ended it."""
        self._running = False
        if self.audio is not None:
            self.audio.stop()
        ws = self.ws
        if ws and ws.sock and ws.sock.connected and not self._ended.is_set():
            ws.send(json.dumps({"type": "end"}))
        ok = self._ended.wait(timeout)
        if ws:
            ws.close()
        return ok

    def stop(self):
        """Close at once, dropping anything in progress."""
        self._running = False
        if self.audio is not None:
            self.audio.stop()
        if self.ws:
            self.ws.close()

    # -- state ------------------------------------------------------------------------------

    def captions(self, language: str) -> List[CaptionLine]:
        """The current line of every sentence in ``language``, in order."""
        with self._lock:
            return sorted((l for (lang, _), l in self._lines.items() if lang == language), key=lambda l: l.seq)

    def transcript(self) -> List[CaptionTranscript]:
        """The speaker's own words so far, one entry per sentence, in order."""
        with self._lock:
            return [self._transcripts[k] for k in sorted(self._transcripts)]

    # -- protocol ---------------------------------------------------------------------------

    def _handle(self, message):
        if not isinstance(message, str):
            return  # captions send no audio
        try:
            msg = json.loads(message)
        except json.JSONDecodeError:
            return
        t = msg.get("type")
        if t == "ready":
            self.ready = msg
            if self._microphone:
                try:
                    self.audio.start_input()
                    Thread(target=self._mic_loop, daemon=True).start()
                except Exception as e:  # no device
                    self._refused = LiveCaptionsError("audio.microphone_unavailable", str(e))
                    self._ready_evt.set()
                    self.stop()
                    return
            if self.on_ready:
                self.on_ready(msg)
            self._ready_evt.set()
        elif t == "transcript":
            self._on_transcript(msg)
        elif t == "translation":
            self._on_translation(msg)
        elif t == "latency":
            if self.on_latency:
                self.on_latency(msg)
        elif t == "error":
            d = msg.get("data") if isinstance(msg.get("data"), dict) else {"message": str(msg.get("data"))}
            err = LiveCaptionsError(d.get("code", "internal.error"), d.get("message", "Live captions error"),
                                    d.get("detail", ""), bool(d.get("retryable", False)))
            if not self._ready_evt.is_set():
                self._refused = err
                self._ready_evt.set()
            if self.on_error:
                self.on_error(err)
        elif t == "end":
            self._ended.set()

    def _on_transcript(self, msg):
        seq, text, final = int(msg.get("seq", 0)), str(msg.get("text", "")), bool(msg.get("final"))
        with self._lock:
            prev = self._transcripts.get(seq)
            tr = CaptionTranscript(seq, str(msg.get("language", "")),
                                   text if final or prev is None else _join(prev.text, text), final)
            self._transcripts[seq] = tr
        if self.on_transcript:
            self.on_transcript(tr)

    def _on_translation(self, msg):
        seq, lang, piece = int(msg.get("seq", 0)), str(msg.get("language", "")), str(msg.get("text", ""))
        with self._lock:
            prev = self._lines.get((lang, seq))
            if prev is not None and prev.final:
                return
            if msg.get("final"):
                line = CaptionLine(seq, lang, piece, True, bool(msg.get("refined")))
            else:
                line = CaptionLine(seq, lang, prev.text + piece if prev else piece.lstrip())
            self._lines[(lang, seq)] = line
        if self.on_caption:
            self.on_caption(line)

    def _mic_loop(self):
        while self._running and not self._ended.is_set():
            chunk = self.audio.read()
            if chunk:
                try:
                    self.send_audio(chunk)
                except Exception as e:
                    logger.error(f"Error sending audio: {e}")

    def _on_ws_error(self, ws, error):
        logger.error(f"Live captions WebSocket error: {error}")
        if not self._ready_evt.is_set():
            self._refused = LiveCaptionsError("internal.error", str(error))
            self._ready_evt.set()
        if self.on_error:
            self.on_error(LiveCaptionsError("internal.error", str(error)))

    def _on_ws_close(self, ws, *args):
        self._running = False
        if not self._ready_evt.is_set():
            self._refused = self._refused or LiveCaptionsError("internal.error", "the connection closed before the session started")
            self._ready_evt.set()
        self._ended.set()
