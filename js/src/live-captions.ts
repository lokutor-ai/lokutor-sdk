import { Language, LanguageOption, languageToWire, AUDIO_CONFIG, LokutorError, ErrorCode } from './types';
import type { AudioManager } from './client';
import { BrowserAudioManager } from './browser-audio';

/** Live captions socket (`"mode":"captions"` on /ws/translate). */
export const LIVE_CAPTIONS_URL = 'wss://api.lokutor.com/ws/translate';

/** One sentence of captions in one language, as it should be shown right now. */
export interface CaptionLine {
  /** Sentence number, from 1. The same `seq` across languages is the same sentence. */
  seq: number;
  /** Language of `text`. */
  language: string;
  /** The whole line so far: the pieces received while the speaker talks, or the final sentence. Replace what you show for (`seq`, `language`) with it. */
  text: string;
  /** `true` once the sentence is finished in this language: `text` will not change again. */
  final: boolean;
  /** On a final line: `true` when it replaced pieces already shown (the sentence translated again whole, with context). */
  refined: boolean;
}

/** The speaker's own words in the source language. */
export interface CaptionTranscript {
  seq: number;
  /** Language recognised (the source language, or the one detected). */
  language: string;
  /** Non-final: a committed piece of the sentence (append). Final: the whole sentence (replace). */
  text: string;
  final: boolean;
}

/** One language's timings for a finished sentence. Fields are `null` when not measured. */
export interface CaptionLatency {
  seq: number;
  source_language: string;
  target_language: string;
  partials: number;
  clauses: number;
  stt_ms: number | null;
  first_text_from_start_ms: number | null;
  final_ms: number | null;
  failed: boolean;
}

export interface LiveCaptionsReady {
  session_id: string;
  source_language: string;
  target_languages: string[];
  input_rate: number;
  incremental: boolean;
}

export interface LiveCaptionsOptions {
  apiKey: string;
  /** Languages to write the speaker's words in, 1 to 10 (`GET /languages`). */
  targetLanguages: (Language | string)[];
  /** Language spoken. Omit, `''` or `'auto'` to detect it and follow the speaker. */
  sourceLanguage?: LanguageOption | string;
  /** Default `true`: write each sentence while it is spoken, then rewrite it whole at the pause. `false`: once, after the pause. */
  incremental?: boolean;
  /** Free-text hint about how the speaker talks, at most 300 characters. */
  tone?: string;
  /** Sample rate of the PCM16 you send. Default 16000 (what the microphone helpers deliver). */
  inputRate?: number;
  serverUrl?: string;
  onReady?: (ready: LiveCaptionsReady) => void;
  /** A caption line changed: show `line.text` for (`line.seq`, `line.language`). */
  onCaption?: (line: CaptionLine) => void;
  onTranscript?: (transcript: CaptionTranscript) => void;
  onLatency?: (latency: CaptionLatency) => void;
  /** Errors from the server. Per-sentence errors (`agent.provider_error`) do not end the session. */
  onError?: (error: LokutorError) => void;
  onStatusChange?: (status: 'connecting' | 'connected' | 'disconnected') => void;
}

/**
 * Live captions: one speaker, written in several languages at once over one connection, text only.
 * While the speaker talks each language's line grows piece by piece; at the pause the sentence is
 * translated again whole and the line is replaced. This client keeps each line for you, so `onCaption`
 * always carries the full text to show.
 *
 * Early access: captions must be enabled for your account. https://docs.lokutor.com/api-reference/live-translation#captions-mode
 */
export class LiveCaptionsClient {
  private opts: LiveCaptionsOptions;
  private ws: WebSocket | null = null;
  private audioManager: AudioManager | null = null;
  private isOpen = false;
  private lines = new Map<string, CaptionLine>();
  private transcripts = new Map<number, CaptionTranscript>();
  private endWaiters: (() => void)[] = [];
  private ended = false;

  constructor(options: LiveCaptionsOptions) {
    if (!options.targetLanguages?.length) {
      throw new LokutorError('validation.invalid_language' as ErrorCode, 'targetLanguages needs at least one language');
    }
    this.opts = options;
  }

  /** The config message this client sends first. */
  public configMessage(): Record<string, unknown> {
    const o = this.opts;
    const src = o.sourceLanguage === undefined ? '' : languageToWire(o.sourceLanguage as LanguageOption);
    return {
      type: 'config',
      mode: 'captions',
      source_language: src,
      target_languages: o.targetLanguages.map(String),
      input_rate: o.inputRate ?? AUDIO_CONFIG.SAMPLE_RATE,
      ...(o.incremental === undefined ? {} : { incremental: o.incremental }),
      ...(o.tone ? { tone: o.tone } : {}),
    };
  }

  /**
   * Open the session. Resolves once the server accepted the config.
   * @param audio An AudioManager to capture the microphone with (default in a browser: BrowserAudioManager),
   *   or `false` to send audio yourself with {@link sendAudio} (files, Node, your own capture).
   */
  public async connect(audio?: AudioManager | false): Promise<LiveCaptionsReady> {
    if (audio !== false) {
      this.audioManager = audio || (typeof window !== 'undefined' ? new BrowserAudioManager() : null);
      if (!this.audioManager) {
        throw new LokutorError('internal.error', 'No audio manager available: pass one (e.g. NodeAudioManager), or false and call sendAudio().');
      }
      await this.audioManager.init();
    }
    this.opts.onStatusChange?.('connecting');
    this.lines.clear();
    this.transcripts.clear();
    this.ended = false;

    return new Promise((resolve, reject) => {
      let settled = false;
      const settle = (fn: () => void) => { if (!settled) { settled = true; fn(); } };
      let url = this.opts.serverUrl || LIVE_CAPTIONS_URL;
      url += `${url.includes('?') ? '&' : '?'}api_key=${encodeURIComponent(this.opts.apiKey)}`;
      const ws = new WebSocket(url);
      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      ws.onopen = () => {
        this.isOpen = true;
        this.opts.onStatusChange?.('connected');
        ws.send(JSON.stringify(this.configMessage()));
      };

      ws.onmessage = async (event: MessageEvent) => {
        if (typeof event.data !== 'string') return; // captions send no audio
        let msg: any;
        try { msg = JSON.parse(event.data); } catch { return; }
        switch (msg.type) {
          case 'ready': {
            const ready = msg as LiveCaptionsReady;
            if (this.audioManager) {
              try {
                await this.audioManager.startMicrophone((pcm) => this.sendAudio(pcm));
              } catch (err) {
                const error = err instanceof LokutorError ? err
                  : new LokutorError('audio.microphone_unavailable' as ErrorCode, 'Could not start the microphone', { original: err });
                this.opts.onError?.(error);
                this.disconnect();
                settle(() => reject(error));
                return;
              }
            }
            this.opts.onReady?.(ready);
            settle(() => resolve(ready));
            break;
          }
          case 'transcript':
            this.onTranscriptMsg(msg);
            break;
          case 'translation':
            this.onTranslationMsg(msg);
            break;
          case 'latency':
            this.opts.onLatency?.(msg as CaptionLatency);
            break;
          case 'error': {
            const d = typeof msg.data === 'object' && msg.data ? msg.data : { message: String(msg.data) };
            const error = new LokutorError((d.code ?? 'internal.error') as ErrorCode, d.message ?? 'Live captions error', {
              detail: d.detail, retryable: d.retryable ?? false,
            });
            this.opts.onError?.(error);
            settle(() => reject(error)); // an error before ready is a refused config
            break;
          }
          case 'end':
            this.finishEnd();
            break;
        }
      };

      ws.onerror = (err) => {
        const error = new LokutorError('internal.error', 'WebSocket error', { original: err });
        this.opts.onError?.(error);
        settle(() => reject(error));
      };

      ws.onclose = () => {
        this.isOpen = false;
        this.audioManager?.stopMicrophone();
        this.finishEnd();
        this.opts.onStatusChange?.('disconnected');
        settle(() => reject(new LokutorError('internal.error', 'The connection closed before the session started')));
      };
    });
  }

  /** Send PCM16 little-endian mono audio at `inputRate`, as you capture it (20-100 ms frames). */
  public sendAudio(pcm: Uint8Array | ArrayBuffer): void {
    if (this.isOpen && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(pcm);
    }
  }

  /** The current line of every sentence in `language`, in order. */
  public captions(language: string): CaptionLine[] {
    return [...this.lines.values()].filter(l => l.language === language).sort((a, b) => a.seq - b.seq);
  }

  /** The speaker's own words so far, one entry per sentence, in order. */
  public transcript(): CaptionTranscript[] {
    return [...this.transcripts.values()].sort((a, b) => a.seq - b.seq);
  }

  /**
   * Finish the session: stop the microphone, let the sentence in progress be finished in every language,
   * and resolve when the server says it has ended (then the socket closes).
   */
  public end(): Promise<void> {
    this.audioManager?.stopMicrophone();
    if (this.ended || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.resolve();
    }
    const done = new Promise<void>(r => this.endWaiters.push(r));
    this.ws.send(JSON.stringify({ type: 'end' }));
    return done;
  }

  /** Close at once, dropping anything in progress. */
  public disconnect(): void {
    this.isOpen = false;
    this.audioManager?.stopMicrophone();
    this.audioManager?.cleanup();
    this.ws?.close();
    this.ws = null;
  }

  private finishEnd() {
    if (this.ended) return;
    this.ended = true;
    const waiters = this.endWaiters.splice(0);
    waiters.forEach(w => w());
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.close();
  }

  private onTranscriptMsg(msg: any) {
    const seq = Number(msg.seq);
    const prev = this.transcripts.get(seq);
    const text = String(msg.text ?? '');
    const t: CaptionTranscript = {
      seq,
      language: String(msg.language ?? ''),
      final: Boolean(msg.final),
      text: msg.final || !prev ? text : joinPiece(prev.text, text),
    };
    this.transcripts.set(seq, t);
    this.opts.onTranscript?.(t);
  }

  private onTranslationMsg(msg: any) {
    const seq = Number(msg.seq);
    const language = String(msg.language ?? '');
    const key = `${language}\u0000${seq}`;
    const prev = this.lines.get(key);
    if (prev?.final) return;
    const piece = String(msg.text ?? '');
    const line: CaptionLine = msg.final
      ? { seq, language, text: piece, final: true, refined: Boolean(msg.refined) }
      : { seq, language, text: prev ? prev.text + piece : piece.trimStart(), final: false, refined: false };
    this.lines.set(key, line);
    this.opts.onCaption?.(line);
  }
}

/** Transcript pieces arrive without their separating space. */
function joinPiece(a: string, b: string): string {
  if (!a) return b;
  if (!b) return a;
  return /\s$/.test(a) || /^\s/.test(b) ? a + b : `${a} ${b}`;
}
