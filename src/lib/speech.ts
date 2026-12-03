import { Capacitor } from '@capacitor/core';
import { SpeechRecognition } from '@capacitor-community/speech-recognition';

/* Speech to text: the phone's own recogniser (Google) inside the app, or the browser's
 * Web Speech API on the web. Text only — the audio never leaves the phone through this app. */

export const SPEECH_LANGS = [
  { code: 'ar-SA', label: 'العربية' },
  { code: 'am-ET', label: 'አማርኛ' },
  { code: 'so-SO', label: 'Soomaali' },
  { code: 'en-US', label: 'English' },
] as const;
const LANG_KEY = 'nabil.speechLang';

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
  constructor(public readonly reason: 'permission' | 'unavailable' | 'failed') {
    super(reason);
  }
}

export const SPEECH_ERROR_TEXT: Record<SpeechError['reason'], string> = {
  permission: 'اسمح للتطبيق باستخدام الميكروفون من إعدادات الهاتف، أو اكتب بدل الكلام.',
  unavailable: 'التعرّف على الكلام غير متاح على هذا الجهاز. اكتب ما تريد في الخانة.',
  failed: 'لم ألتقط كلامًا واضحًا. حاول مرة أخرى.',
};

type WebRec = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
};
function webRecClass(): (new () => WebRec) | null {
  const w = window as unknown as { SpeechRecognition?: new () => WebRec; webkitSpeechRecognition?: new () => WebRec };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function speechSupported(): boolean {
  return Capacitor.isNativePlatform() || webRecClass() !== null;
}

let webActive: WebRec | null = null;

/** Listen once until Nabil stops talking; resolves the best transcript ('' if nothing heard).
 *  `onInterim` gets live text where the platform provides it. */
export async function recognize(lang: string, onInterim: (t: string) => void): Promise<string> {
  if (Capacitor.isNativePlatform()) {
    const { available } = await SpeechRecognition.available().catch(() => ({ available: false }));
    if (!available) throw new SpeechError('unavailable');
    let perm = await SpeechRecognition.checkPermissions();
    if (perm.speechRecognition !== 'granted') perm = await SpeechRecognition.requestPermissions();
    if (perm.speechRecognition !== 'granted') throw new SpeechError('permission');
    try {
      const r = await SpeechRecognition.start({ language: lang, maxResults: 1, partialResults: false, popup: false });
      return r.matches?.[0]?.trim() ?? '';
    } catch (e) {
      // "No match" / "No speech input" / timeouts: nothing was heard.
      const msg = String((e as Error)?.message ?? e);
      if (/permission/i.test(msg)) throw new SpeechError('permission');
      return '';
    }
  }

  const Rec = webRecClass();
  if (!Rec) throw new SpeechError('unavailable');
  return new Promise<string>((resolve, reject) => {
    const rec = new Rec();
    webActive = rec;
    rec.lang = lang;
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    let finalText = '';
    // Some browsers never end on their own when they hear nothing.
    const timer = window.setTimeout(() => rec.stop(), 15000);
    rec.onresult = (e) => {
      let interim = '';
      finalText = '';
      for (let i = 0; i < e.results.length; i++) {
        const t = e.results[i][0]?.transcript ?? '';
        if (e.results[i].isFinal) finalText += t;
        else interim += t;
      }
      onInterim((finalText + ' ' + interim).trim());
    };
    rec.onerror = (e) => {
      window.clearTimeout(timer);
      webActive = null;
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') reject(new SpeechError('permission'));
      else if (e.error === 'no-speech' || e.error === 'aborted') resolve('');
      else reject(new SpeechError('failed'));
    };
    rec.onend = () => {
      window.clearTimeout(timer);
      webActive = null;
      resolve(finalText.trim());
    };
    try {
      rec.start();
    } catch {
      reject(new SpeechError('failed'));
    }
  });
}

/** Stop listening now; what was heard so far is still returned by `recognize`. */
export async function stopRecognizing() {
  if (Capacitor.isNativePlatform()) await SpeechRecognition.stop().catch(() => undefined);
  else webActive?.stop();
}
