# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.10.0] - 2026-12-03

- `LiveCaptionsClient`: live captions (`"mode":"captions"` on `/ws/translate`, early access: ask us to enable it for
  your account). One speaker written in up to 10 languages at once over one connection, text only. Each language's
  line grows while the speaker talks and is replaced by the whole sentence, translated again with context, at the
  pause; the client keeps the lines, so `on_caption(line)` always carries the full text to show for (`seq`,
  `language`). `start()` captures the microphone, `start(microphone=False)` lets you `send_audio()` yourself;
  `end()` finishes the sentence in progress; `captions(language)` and `transcript()` return everything so far.
  https://docs.lokutor.com/api-reference/live-translation#captions-mode

## [1.9.0] - 2026-11-30

- `Language` gains Spanish by region: `SPANISH_SPAIN` (`es-ES`), `SPANISH_MEXICO`, `SPANISH_ARGENTINA`, `SPANISH_COLOMBIA`,
  `SPANISH_CHILE`, `SPANISH_PERU`, `SPANISH_VENEZUELA`, `SPANISH_PUERTO_RICO` and `SPANISH_LATIN_AMERICA` (`es-419`). Each
  speaks with its region's accent and a voice agent is told which Spanish to speak; `SPANISH` (`es`) still works and
  speaks as Spain. Also `DUTCH`, `POLISH`, `ROMANIAN` and `RUSSIAN`, which text to speech speaks (a voice agent speaks
  them but does not yet understand callers in them). `GET /languages` lists them.

## [1.8.0] - 2026-11-04

- Bring your own LLM or agent (https://docs.lokutor.com/guides/bring-your-own-llm). `VoiceAgentClient(on_llm_request=fn)`:
  your model runs in this process (a LangGraph, a private network, a laptop); `fn(messages, tools)` returns the reply
  as a string or a generator, and is told to stop when the caller interrupts. `VoiceAgentClient(llm={...})`: point the
  session at your own public https OpenAI-compatible endpoint instead. `llm_tools="none"` sends none of the agent's
  tools. Examples: `examples/custom_llm_client.py`, `examples/custom_llm_server.py`.

## [1.7.0] - 2026-11-04

- Local audio no longer needs PyAudio. `pip install lokutor[sounddevice]` (PortAudio is bundled in its wheels,
  no compiler on Windows) and the SDK uses it automatically when PyAudio is missing or fails to load (for
  example the `PY_SSIZE_T_CLEAN` error of old PyAudio builds on Python 3.10+). `LOKUTOR_AUDIO_BACKEND=sounddevice`
  (or `pyaudio`) forces one.
- `audio_io=` on `VoiceAgentClient`, `TTSClient` and `SpeechToTextClient`: your own audio stream with no local
  device. `QueueAudioIO(on_audio=..., on_clear=...)` hands the speech to your callback and takes microphone
  PCM through `client.send_audio(pcm)` (16-bit mono, 16 kHz), e.g. to bridge a LiveKit track.

- `VoiceAgentClient(language="auto")` (or `""`) sends `{"type":"language","data":""}`: the agent follows the
  caller's language. Omitting `language` is unchanged (`Language.ENGLISH`).

## [1.6.0] - 2026-10-21

- Custom vocabulary: `keyterms` on `STTClient.transcribe()` and `SpeechToTextClient(...)`, names, brands and terms
  to write your way when what is heard is close (up to 100; send `language` too).
  https://docs.lokutor.com/guides/custom-vocabulary

## [1.5.0] - 2026-10-18

- `on_tool_call(name, args, call_id)`: the call id is passed, so `submit_tool_result(call_id, ...)` can be
  used. Two-argument handlers keep working.
- `rates` is sent once, last in the configuration. It was sent in reply to every `server_rates`, which the
  server answers with another `server_rates`, so the two answered each other for the whole session.
- Imports on Python 3.8 and 3.9 (a `str | dict` annotation raised `TypeError` at import).
- The audio device opens only when audio is played or recorded: `TTSClient`, `STTClient` and
  `VoiceAgentClient` construct without pyaudio, and `disconnect()` needs none.
- A plain string is accepted for `voice` and `language` (for example a `clone_...` voice id); `.value` was
  read unconditionally and crashed the configuration.
- Version numbers agree (setup.py said 1.2.3, the README 1.0.0).

## [1.0.0] - 2026-01-15

### Added
- **VoiceAgentClient**: Full-featured voice conversation client with:
  - Real-time voice input/output with voice activity detection
  - Multi-turn conversation support
  - Automatic message routing to LLM with text-to-speech synthesis
  - Session management with system prompts, voice styles, and language settings
  - WebSocket-based streaming for low latency
  
- **TTSClient**: Standalone text-to-speech synthesis client with:
  - Multiple voice styles (F1-F5 female, M1-M5 male voices)
  - Multi-language support (English, Spanish, French, German, Italian, Portuguese)
  - Real-time audio streaming with chunk callbacks
  - WAV file export functionality
  - Simple one-line synthesis with `simple_tts()` helper function

- **AudioRecorder**: Microphone input with:
  - Real-time voice activity detection (VAD)
  - Automatic silence suppression
  - Configurable sensitivity levels
  - PCM16 @ 16kHz audio capture

- **AudioPlayer**: Audio playback with:
  - Real-time stream playback for synthesis results
  - WAV file playback support
  - Direct PCM16 data playback
  - Proper audio buffer management

- **Configuration System**:
  - VoiceStyle enum with 10 predefined voices (F1-F5, M1-M5)
  - Language enum with 6 supported languages
  - Customizable audio parameters (sample rate, channels, buffer size)

- **Exception Hierarchy**:
  - LokurorError (base exception)
  - ConnectionError (WebSocket/network issues)
  - AuthenticationError (API key failures)
  - ServerError (remote server errors)
  - TimeoutError (operation timeouts)
  - InvalidArgumentError (bad parameters)
  - AudioError (audio processing failures)

- **Examples**:
  - `quickstart.py`: Simple voice conversation example
  - `simple_chat.py`: Basic text conversation example
  - `advanced_chat.py`: Advanced conversation with custom voices and languages

- **Documentation**:
  - Comprehensive README with quickstart and features
  - Getting started guide
  - Protocol documentation

### Changed
- Upgraded package version from 0.1.0 to 1.0.0
- Enhanced setup.py with production-grade metadata
- Improved AudioPlayer with file I/O capabilities
- Better error handling with custom exception types

### Fixed
- WebSocket connection stability
- Audio buffer management
- Voice activity detection sensitivity

## [0.1.0] - 2025-12-01

### Added
- Initial SDK release
- Basic VoiceAgentClient functionality
- AudioRecorder and AudioPlayer classes
- Voice style and language configuration
- WebSocket communication layer
