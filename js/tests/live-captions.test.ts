import { describe, it, expect, vi, beforeEach } from 'vitest';
import { LiveCaptionsClient, CaptionLine, CaptionTranscript, CaptionLatency } from '../src/live-captions';
import { Language, LokutorError } from '../src/types';

// The frames below are the shape /ws/translate sends in "mode":"captions" (lokutor_tts pkg/api/translate_captions.go).

class FakeWS {
  static OPEN = 1;
  static last: FakeWS;
  url: string;
  sent: any[] = [];
  readyState = 1;
  binaryType = '';
  onopen: any = null; onmessage: any = null; onerror: any = null; onclose: any = null;
  constructor(url: string) { this.url = url; FakeWS.last = this; }
  send(d: any) { this.sent.push(d); }
  close() { this.readyState = 3; this.onclose?.(); }
  recv(m: object) { return this.onmessage?.({ data: JSON.stringify(m) }); }
}
// @ts-ignore
global.WebSocket = FakeWS;

const READY = { type: 'ready', session_id: 's', mode: 'captions', input_rate: 16000, incremental: true, source_language: 'es', target_languages: ['en', 'fr'] };

async function open(client: LiveCaptionsClient) {
  const p = client.connect(false);
  await new Promise(r => setTimeout(r, 0));
  FakeWS.last.onopen();
  await FakeWS.last.recv(READY);
  return p;
}

describe('LiveCaptionsClient', () => {
  let lines: CaptionLine[], transcripts: CaptionTranscript[], latencies: CaptionLatency[], errors: LokutorError[];
  let client: LiveCaptionsClient;
  beforeEach(() => {
    lines = []; transcripts = []; latencies = []; errors = [];
    client = new LiveCaptionsClient({
      apiKey: 'k', sourceLanguage: Language.SPANISH, targetLanguages: [Language.ENGLISH, 'fr', 'fr'.toString()],
      onCaption: l => lines.push(l), onTranscript: t => transcripts.push(t),
      onLatency: l => latencies.push(l), onError: e => errors.push(e),
    });
  });

  it('opens with a captions config and resolves on ready', async () => {
    const ready = await open(client);
    expect(ready.target_languages).toEqual(['en', 'fr']);
    expect(FakeWS.last.url).toBe('wss://api.lokutor.com/ws/translate?api_key=k');
    const cfg = JSON.parse(FakeWS.last.sent[0]);
    expect(cfg).toEqual({ type: 'config', mode: 'captions', source_language: 'es', target_languages: ['en', 'fr', 'fr'], input_rate: 16000 });
    expect(cfg.voice).toBeUndefined();
    expect(cfg.output_rate).toBeUndefined();
  });

  it('detects the source language when none is given, and passes incremental and tone', () => {
    const c = new LiveCaptionsClient({ apiKey: 'k', targetLanguages: ['en'], incremental: false, tone: 'formal' });
    expect(c.configMessage()).toMatchObject({ source_language: '', incremental: false, tone: 'formal' });
    expect(new LiveCaptionsClient({ apiKey: 'k', targetLanguages: ['en'], sourceLanguage: 'auto' }).configMessage().source_language).toBe('');
  });

  it('refuses no target languages', () => {
    expect(() => new LiveCaptionsClient({ apiKey: 'k', targetLanguages: [] })).toThrow(LokutorError);
  });

  it('grows each language\'s line from its pieces, then replaces it with the whole sentence', async () => {
    await open(client);
    const ws = FakeWS.last;
    await ws.recv({ type: 'transcript', seq: 1, text: 'Empezamos el proyecto', language: 'es', final: false });
    await ws.recv({ type: 'translation', seq: 1, text: 'We started', language: 'en', final: false });
    await ws.recv({ type: 'translation', seq: 1, text: 'Nous avons', language: 'fr', final: false });
    await ws.recv({ type: 'translation', seq: 1, text: ' the project', language: 'en', final: false });
    await ws.recv({ type: 'transcript', seq: 1, text: 'ayer', language: 'es', final: false });
    expect(client.captions('en')).toEqual([{ seq: 1, language: 'en', text: 'We started the project', final: false, refined: false }]);
    expect(client.transcript()[0].text).toBe('Empezamos el proyecto ayer');

    await ws.recv({ type: 'transcript', seq: 1, text: 'Empezamos el proyecto ayer.', language: 'es', final: true });
    await ws.recv({ type: 'translation', seq: 1, text: 'We started the project yesterday.', language: 'en', final: true, refined: true });
    await ws.recv({ type: 'latency', seq: 1, source_language: 'es', target_language: 'en', partials: 3, clauses: 2, stt_ms: 120, first_text_from_start_ms: 900, final_ms: 450, failed: false });
    await ws.recv({ type: 'translation', seq: 1, text: 'Nous avons commencé le projet hier.', language: 'fr', final: true, refined: true });

    expect(client.captions('en')).toEqual([{ seq: 1, language: 'en', text: 'We started the project yesterday.', final: true, refined: true }]);
    expect(client.captions('fr')[0].text).toBe('Nous avons commencé le projet hier.');
    expect(client.transcript()[0]).toMatchObject({ text: 'Empezamos el proyecto ayer.', final: true });
    expect(latencies[0]).toMatchObject({ target_language: 'en', final_ms: 450 });
    expect(lines.map(l => l.text)).toContain('We started');
  });

  it('streams a short sentence once and keeps sentences in order per language', async () => {
    await open(client);
    const ws = FakeWS.last;
    await ws.recv({ type: 'translation', seq: 2, text: 'Thanks', language: 'en', final: false });
    await ws.recv({ type: 'translation', seq: 2, text: '.', language: 'en', final: false });
    await ws.recv({ type: 'translation', seq: 2, text: 'Thanks.', language: 'en', final: true, refined: false });
    await ws.recv({ type: 'translation', seq: 1, text: 'Hello.', language: 'en', final: true, refined: false });
    expect(client.captions('en').map(l => l.text)).toEqual(['Hello.', 'Thanks.']);
    // a stray piece after the final line does not reopen it
    await ws.recv({ type: 'translation', seq: 2, text: ' again', language: 'en', final: false });
    expect(client.captions('en')[1].text).toBe('Thanks.');
  });

  it('reports a per-sentence error without ending the session', async () => {
    await open(client);
    await FakeWS.last.recv({ type: 'error', data: { code: 'agent.provider_error', message: 'Translation failed for one sentence.', detail: 'language fr', retryable: false } });
    expect(errors[0].code).toBe('agent.provider_error');
    expect(errors[0].detail).toBe('language fr');
    expect(FakeWS.last.readyState).toBe(1);
  });

  it('rejects connect when the server refuses the config', async () => {
    const p = client.connect(false);
    await new Promise(r => setTimeout(r, 0));
    FakeWS.last.onopen();
    await FakeWS.last.recv({ type: 'error', data: { code: 'validation.invalid_request_format', message: 'Live captions ("mode":"captions") are not available for this account yet.' } });
    await expect(p).rejects.toMatchObject({ code: 'validation.invalid_request_format' });
  });

  it('sends audio as binary and end() resolves on the server\'s end', async () => {
    await open(client);
    const ws = FakeWS.last;
    const pcm = new Uint8Array(640);
    client.sendAudio(pcm);
    expect(ws.sent[1]).toBe(pcm);
    const done = client.end();
    expect(JSON.parse(ws.sent[2])).toEqual({ type: 'end' });
    await ws.recv({ type: 'end' });
    await done;
    expect(ws.readyState).toBe(3);
  });

  it('captures the microphone once the session is ready', async () => {
    let onPcm: ((d: Uint8Array) => void) | null = null;
    const audio = { init: vi.fn(async () => {}), startMicrophone: vi.fn(async (cb: any) => { onPcm = cb; }), stopMicrophone: vi.fn(), cleanup: vi.fn() };
    const p = client.connect(audio as any);
    await new Promise(r => setTimeout(r, 0));
    FakeWS.last.onopen();
    expect(audio.startMicrophone).not.toHaveBeenCalled();
    await FakeWS.last.recv(READY);
    await p;
    onPcm!(new Uint8Array(320));
    expect(FakeWS.last.sent[1]).toBeInstanceOf(Uint8Array);
    client.disconnect();
    expect(audio.stopMicrophone).toHaveBeenCalled();
  });
});
