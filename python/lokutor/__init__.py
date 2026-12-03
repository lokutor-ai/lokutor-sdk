"""
Lokutor Python SDK - Official client for Lokutor real-time voice and TTS
"""

from .client import (
    VoiceAgentClient,
    TTSClient,
    STTClient,
    SpeechToTextClient,
    QueueAudioIO,
    simple_conversation,
    simple_tts,
    simple_transcribe,
)
from .live_captions import LiveCaptionsClient, LiveCaptionsError, CaptionLine, CaptionTranscript
from .config import VoiceStyle, Language, Viseme
from .audio_utils import (
    pcm16_to_float32,
    float32_to_pcm16,
    resample,
    resample_with_anti_aliasing,
    calculate_rms,
    normalize_audio,
    StreamResampler,
    pcm16_to_bytes,
    bytes_to_pcm16,
)

__all__ = [
    "VoiceAgentClient",
    "TTSClient",
    "STTClient",
    "SpeechToTextClient",
    "QueueAudioIO",
    "simple_conversation",
    "simple_tts",
    "simple_transcribe",
    "LiveCaptionsClient",
    "LiveCaptionsError",
    "CaptionLine",
    "CaptionTranscript",
    "VoiceStyle",
    "Language",
    "Viseme",
    "pcm16_to_float32",
    "float32_to_pcm16",
    "resample",
    "resample_with_anti_aliasing",
    "calculate_rms",
    "normalize_audio",
    "StreamResampler",
    "pcm16_to_bytes",
    "bytes_to_pcm16",
]
