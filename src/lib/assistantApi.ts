import { FunctionsHttpError } from '@supabase/supabase-js';
import { supabase } from '../sync/supabase';
import type { AssistantRequest, RawInterpretation } from './assistant';

/* Calls the `assistant` edge function (which holds the Claude key) as the signed-in user. */

export type AskError = 'offline' | 'signin' | 'no_key' | 'bad_key' | 'no_credit' | 'busy' | 'timeout' | 'daily_limit' | 'too_long' | 'failed';

export const ASK_ERROR_TEXT: Record<AskError, string> = {
  offline: 'المساعد يحتاج إنترنت. يمكنك التسجيل يدويًا الآن.',
  signin: 'المساعد يعمل بعد تسجيل الدخول للمزامنة (من الإعدادات).',
  no_key: 'لم يُضبط مفتاح Claude في الخادم بعد. أخبر محمد.',
  bad_key: 'مفتاح Claude في الخادم غير صالح. أخبر محمد.',
  no_credit: 'رصيد Claude انتهى. أخبر محمد.',
  busy: 'الخدمة مشغولة الآن. حاول بعد دقيقة.',
  timeout: 'تأخر الرد كثيرًا. تحقق من الإنترنت وحاول مرة أخرى.',
  daily_limit: 'وصلت للحد اليومي للمساعد. يعود غدًا.',
  too_long: 'الكلام طويل جدًا. قل عملية واحدة في كل مرة.',
  failed: 'تعذّر فهم الطلب الآن. حاول مرة أخرى.',
};

export async function askAssistant(req: AssistantRequest): Promise<{ ok: true; raw: RawInterpretation } | { ok: false; error: AskError }> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return { ok: false, error: 'offline' };
  const sb = supabase();
  if (!sb) return { ok: false, error: 'signin' };
  const { data: s } = await sb.auth.getSession();
  if (!s.session) return { ok: false, error: 'signin' };
  try {
    // Never leave Nabil waiting forever.
    const { data, error } = await sb.functions.invoke('assistant', { body: req, timeout: 45_000 });
    if (error) {
      if (error instanceof FunctionsHttpError) {
        const status = (error.context as Response).status;
        const body = (await (error.context as Response).json().catch(() => ({}))) as { error?: string };
        const code = body.error as AskError | undefined;
        if (code && code in ASK_ERROR_TEXT) return { ok: false, error: code };
        if (status === 401) return { ok: false, error: 'signin' };
        return { ok: false, error: 'failed' };
      }
      if (navigator.onLine === false) return { ok: false, error: 'offline' };
      return { ok: false, error: /abort|timeout/i.test(`${error.name} ${error.message}`) ? 'timeout' : 'failed' };
    }
    const raw = (data as { result?: RawInterpretation } | null)?.result;
    return raw && typeof raw === 'object' ? { ok: true, raw } : { ok: false, error: 'failed' };
  } catch (e) {
    return { ok: false, error: /abort|timeout/i.test(String((e as Error)?.name) + String((e as Error)?.message)) ? 'timeout' : 'failed' };
  }
}
