import { describe, it, expect, beforeEach } from 'vitest';
import { VoiceStyle, Language, AUDIO_CONFIG } from '../src/types';

describe('SDK Types and Enums', () => {
  describe('VoiceStyle enum', () => {
    it('should have female voices', () => {
      expect(VoiceStyle.F1).toBe('F1');
      expect(VoiceStyle.F2).toBe('F2');
      expect(VoiceStyle.F3).toBe('F3');
      expect(VoiceStyle.F4).toBe('F4');
      expect(VoiceStyle.F5).toBe('F5');
    });

    it('should have male voices', () => {
      expect(VoiceStyle.M1).toBe('M1');
      expect(VoiceStyle.M2).toBe('M2');
      expect(VoiceStyle.M3).toBe('M3');
      expect(VoiceStyle.M4).toBe('M4');
      expect(VoiceStyle.M5).toBe('M5');
    });

    it('should have 30 voice ids: 10 English, 10 Spanish/Catalan, 10 deprecated Versa 1.x names', () => {
      const voices = Object.values(VoiceStyle);
      expect(voices).toHaveLength(30);
    });
  });

  describe('Language enum', () => {
    it('should support English', () => {
      expect(Language.ENGLISH).toBe('en');
    });

    it('should support Spanish', () => {
      expect(Language.SPANISH).toBe('es');
    });

    it('should support French', () => {
      expect(Language.FRENCH).toBe('fr');
    });

    it('should support Portuguese', () => {
      expect(Language.PORTUGUESE).toBe('pt');
    });

    it('should support the Spanish regional languages', () => {
      expect(Language.CATALAN).toBe('ca');
      expect(Language.GALICIAN).toBe('gl');
      expect(Language.BASQUE).toBe('eu');
    });

    it('should have all supported languages', () => {
      // Update this count when Language gains/loses a member, alongside the
      // backend's own language list (GET /languages, lokutor_tts pkg/api/languages.go). Nine since the
      // Versa 2.0 release; 22 since 2026-11-30: Spanish by region (es-ES ... es-419) and the four text to
      // speech speaks only (nl, pl, ro, ru), plain "es" kept.
      const languages = Object.values(Language);
      expect(languages).toHaveLength(22);
      expect(languages).toEqual(expect.arrayContaining(['es', 'es-ES', 'es-MX', 'es-AR', 'es-CO', 'es-CL', 'es-PE',
        'es-VE', 'es-PR', 'es-419', 'nl', 'pl', 'ro', 'ru']));
    });
  });

  describe('AUDIO_CONFIG', () => {
    it('should have valid sample rates', () => {
      expect(AUDIO_CONFIG.SAMPLE_RATE).toBe(16000);
      expect(AUDIO_CONFIG.SAMPLE_RATE_INPUT).toBe(16000);
      expect(AUDIO_CONFIG.SPEAKER_SAMPLE_RATE).toBe(44100);
      expect(AUDIO_CONFIG.SAMPLE_RATE_OUTPUT).toBe(44100);
    });

    it('should have mono audio', () => {
      expect(AUDIO_CONFIG.CHANNELS).toBe(1);
    });

    it('should calculate chunk size correctly', () => {
      const expectedSize = Math.floor((16000 * 20) / 1000);
      expect(AUDIO_CONFIG.CHUNK_SIZE).toBe(expectedSize);
    });

    it('should have chunk duration', () => {
      expect(AUDIO_CONFIG.CHUNK_DURATION_MS).toBe(20);
    });
  });
});
