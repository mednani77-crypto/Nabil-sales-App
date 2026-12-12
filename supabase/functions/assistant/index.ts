// Voice assistant: turns what Nabil says (Arabic, often dialect) into ONE draft operation or a
// question, by asking Claude for JSON in a fixed shape (see prompt.ts).
//
// Safety model: this function only interprets. It never writes to the database. The app checks
// every id and number it returns and opens the normal form for Nabil to review before anything
// is saved. The Claude key lives only in this function's secrets (ANTHROPIC_API_KEY).
//
// Deploy with verify_jwt on: only signed-in users of the app can call it. A per-user daily cap
// (public.assistant_bump, migration 0003) limits what one account can spend.

import { createClient } from 'npm:@supabase/supabase-js@2';
import { buildRequest, parseAnswer, readCatalog } from './prompt.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const MAX_BODY = 300_000;

function reply(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
}

/** Project keys: the legacy env names, or the newer JSON maps of named keys. */
function projectKey(kind: 'secret' | 'publishable'): string {
  const legacy = Deno.env.get(kind === 'secret' ? 'SUPABASE_SERVICE_ROLE_KEY' : 'SUPABASE_ANON_KEY');
  if (legacy) return legacy;
  try {
    const map = JSON.parse(Deno.env.get(kind === 'secret' ? 'SUPABASE_SECRET_KEYS' : 'SUPABASE_PUBLISHABLE_KEYS') ?? '{}') as Record<string, string>;
    return map.default ?? Object.values(map)[0] ?? '';
  } catch {
    return '';
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return reply(405, { error: 'method' });

  const url = Deno.env.get('SUPABASE_URL') ?? '';
  const admin = createClient(url, projectKey('secret'), { auth: { persistSession: false } });
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  const { data: who, error: authErr } = await admin.auth.getUser(token);
  if (authErr || !who?.user) return reply(401, { error: 'signin' });

  const apiKey = Deno.env.get('ANTHROPIC_API_KEY');
  if (!apiKey) return reply(503, { error: 'no_key' });

  const rawText = await req.text();
  if (rawText.length > MAX_BODY) return reply(413, { error: 'too_long' });
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return reply(400, { error: 'bad_request' });
  }
  const cat = readCatalog(parsed);
  if (typeof cat === 'string') return reply(400, { error: cat });

  // Daily cap per account (cost guard). If the counter itself fails, let the request through.
  const limit = Number(Deno.env.get('ASSISTANT_DAILY_LIMIT') ?? '200');
  const bump = await admin.rpc('assistant_bump', { p_user: who.user.id, p_day: cat.today, p_limit: limit });
  if (bump.error) console.error('assistant_bump', bump.error.message);
  else if (bump.data === false) return reply(429, { error: 'daily_limit' });

  let res: Response;
  try {
    res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': apiKey, 'anthropic-version': '2026-10-21', 'content-type': 'application/json' },
      body: JSON.stringify(buildRequest(cat, Deno.env.get('ASSISTANT_MODEL') ?? 'claude-sonnet-5-5')),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (e) {
    console.error('anthropic unreachable', String(e));
    return reply(504, { error: 'timeout' });
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    console.error('anthropic', res.status, detail.slice(0, 400));
    const error = res.status === 401 || res.status === 403 ? 'bad_key' : res.status === 429 || res.status === 529 ? 'busy' : res.status === 400 && /credit|billing/i.test(detail) ? 'no_credit' : 'failed';
    return reply(502, { error });
  }
  const out = (await res.json()) as { stop_reason?: string; content?: { type: string; text?: string }[] };
  const text = out.content?.find((b) => b.type === 'text')?.text;
  const result = parseAnswer(text);
  if (!result) {
    console.error('no answer', out.stop_reason, (text ?? '').slice(0, 200));
    return reply(502, { error: 'failed' });
  }
  return reply(200, { result });
});
