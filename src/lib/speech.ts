import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

/* Speech to text that keeps listening until Nabil taps stop (pauses do not cut him off).
 * On the phone: the app's own plugin around Android's recogniser (SpeechPlugin.java), restarted
 * after each pause. In a browser: the Web Speech API, restarted the same way. Text only. */

export const SPEECH_LANGS = [
  { code: 'ar-SA', label: 'العربية' },
  { code: 'am-ET', label: 'አማርኛ' },
  { code: 'so-SO', label: 'Soomaali' },
  { code: 'en-US', label: 'English' },
] as const;
const LANG_KEY = 'nabil.speechLang';
/** Safety net if he forgets to tap stop. */
const MAX_LISTEN_MS = 3 * 60 * 1000;

export function savedSpeechLang(): string {
  try {
    const v = localStorage.getItem(LANG_KEY);
    return SPEECH_LANGS.some((l) => l.code === v) ? (v as string) : 'ar-SA';
  } catch {
    return 'ar-SA';
  }
}
export function saveSpeechLang(code: string) {
  try {
    localStorage.setItem(LANG_KEY, code);
  } catch {
    /* not remembered */
  }
}

export class SpeechError extends Error {
  constructor(public readonly reason: 'permission' | 'unavailable' | 'network' | 'failed') {
    super(reason);
  }
}

export const SPEECH_ERROR_TEXT: Record<SpeechError['reason'], string> = {
  permission: 'اسمح للتطبيق باستخدام الميكروفون من إعدادات الهاتف، أو اكتب بدل الكلام.',
  unavailable: 'التعرّف على الكلام غير متاح على هذا الجهاز. اكتب ما تريد في الخانة.',
  network: 'التعرّف على الكلام يحتاج إنترنت. تحقق من الاتصال أو اكتب ما تريد.',
  failed: 'لم ألتقط كلامًا واضحًا. حاول مرة أخرى.',
};

interface SpeechPlugin {
  available(): Promise<{ available: boolean }>;
  start(o: { language: string }): Promise<void>;
  stop(): Promise<void>;
  addListener(e: 'partial', cb: (d: { text: string }) => void): Promise<PluginListenerHandle>;
  addListener(e: 'end', cb: (d: { text: string; error?: string }) => void): Promise<PluginListenerHandle>;
}
const Native = registerPlugin<SpeechPlugin>('Speech');

type WebRec = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
};
function webRecClass(): (new () => WebRec) | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { SpeechRecognition?: new () => WebRec; webkitSpeechRecognition?: new () => WebRec };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function speechSupported(): boolean {
  return Capacitor.isNativePlatform() || webRecClass() !== null;
}

let stopCurrent: (() => void) | null = null;

/** Listens until `stopRecognizing()` is called; resolves the whole text ('' if nothing heard).
 *  `onText` gets the text so far while he speaks. */
export async function recognize(lang: string, onText: (t: string) => void): Promise<string> {
  if (Capacitor.isNativePlatform()) {
    const { available } = await Native.available().catch(() => ({ available: false }));
    if (!available) throw new SpeechError('unavailable');
    const handles: PluginListenerHandle[] = [];
    let timer = 0;
    const cleanup = () => {
      window.clearTimeout(timer);
      stopCurrent = null;
      handles.forEach((h) => void h.remove());
    };
    return new Promise<string>((resolve, reject) => {
      void (async () => {
        handles.push(await Native.addListener('partial', (d) => onText(d.text ?? '')));
        handles.push(
          await Native.addListener('end', (d) => {
            cleanup();
            const text = (d.text ?? '').trim();
            if (d.error === 'permission') reject(new SpeechError('permission'));
            else if (d.error && !text) reject(new SpeechError(d.error === 'network' ? 'network' : 'failed'));
            else resolve(text);
          }),
        );
        stopCurrent = () => void Native.stop();
        timer = window.setTimeout(() => void Native.stop(), MAX_LISTEN_MS);
        try {
          await Native.start({ language: lang });
        } catch (e) {
          cleanup();
          const m = String((e as Error)?.message ?? e);
          reject(new SpeechError(/permission/i.test(m) ? 'permission' : /unavailable/i.test(m) ? 'unavailable' : 'failed'));
        }
      })();
    });
  }

  const Rec = webRecClass();
  if (!Rec) throw new SpeechError('unavailable');
  return new Promise<string>((resolve, reject) => {
    let wanted = true;
    let done = ''; // text from earlier rounds (each pause ends a round)
    let round = '';
    let rec: WebRec;
    const timer = window.setTimeout(() => stopCurrent?.(), MAX_LISTEN_MS);
    const finish = () => {
      window.clearTimeout(timer);
      stopCurrent = null;
      resolve(`${done} ${round}`.trim());
    };
    const startRound = () => {
      rec = new Rec();
      rec.lang = lang;
      rec.interimResults = true;
      rec.continuous = true;
      rec.maxAlternatives = 1;
      rec.onresult = (e) => {
        let t = '';
        for (let i = 0; i < e.results.length; i++) t += e.results[i][0]?.transcript ?? '';
        round = t.trim();
        onText(`${done} ${round}`.trim());
      };
      rec.onerror = (e) => {
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
          wanted = false;
          window.clearTimeout(timer);
          stopCurrent = null;
          reject(new SpeechError('permission'));
        }
        // other errors (no-speech, network blips) end the round; onend decides what next
      };
      rec.onend = () => {
        done = `${done} ${round}`.trim();
        round = '';
        if (wanted) {
          try {
            startRound();
            return;
          } catch {
            /* fall through */
          }
        }
        finish();
      };
      rec.start();
    };
    stopCurrent = () => {
      wanted = false;
      try {
        rec.stop();
      } catch {
        finish();
      }
    };
    try {
      startRound();
    } catch {
      window.clearTimeout(timer);
      stopCurrent = null;
      reject(new SpeechError('failed'));
    }
  });
}

/** Stop listening; `recognize` then resolves with everything heard. */
export async function stopRecognizing() {
  stopCurrent?.();
}
