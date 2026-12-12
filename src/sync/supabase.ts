import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Operation } from '../domain/types';
import { activeProfile, authKeyFor } from '../db/profiles';
import type { MasterRow, MasterTable, RemoteAttachment, RemoteMaster, RemoteOp, Transport } from './engine';

/**
 * Public project settings. The URL and the publishable (anon) key are safe to ship in the app:
 * every table is protected by row-level security tied to the signed-in user.
 * Set them at build time (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY) or fill them here.
 */
export const SUPABASE_URL: string = import.meta.env.VITE_SUPABASE_URL ?? '';
export const SUPABASE_ANON_KEY: string = import.meta.env.VITE_SUPABASE_ANON_KEY ?? '';

export const syncConfigured = () => Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

let client: SupabaseClient | null = null;
export function supabase(): SupabaseClient | null {
  if (!syncConfigured()) return null;
  // Each profile on the phone keeps its own sign-in.
  const storageKey = authKeyFor(activeProfile().id);
  if (!client) client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true, ...(storageKey ? { storageKey } : {}) } });
  return client;
}

function check<T>(r: { data: T | null; error: { message: string } | null }): T {
  if (r.error) throw new Error(r.error.message);
  return (r.data ?? ([] as unknown)) as T;
}

/**
 * Rows are keyed by (owner, id): the same id may exist in two accounts (e.g. data copied from one
 * profile to another on the phone), and each account keeps its own row (migration 0005).
 *
 * userId: the signed-in account. ownerId: whose data is downloaded — the same account normally,
 * another one in manager view. Every read is filtered by owner, so the rows a manager may also see
 * never leak into his own account's database (and are never pushed back as his).
 */
export function supabaseTransport(sb: SupabaseClient, userId: string, ownerId: string = userId): Transport {
  return {
    async registerDevice(id, preferredCode, label) {
      const existing = check(await sb.from('devices').select('id, code').eq('owner', userId));
      const mine = existing.find((d) => d.id === id);
      if (mine) return mine.code as string;
      const used = new Set(existing.map((d) => d.code as string));
      const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
      const code = !used.has(preferredCode) ? preferredCode : [...letters].find((l) => !used.has(l)) ?? preferredCode + existing.length;
      check(await sb.from('devices').insert({ id, code, label }));
      return code;
    },

    async pushOps(ops: Operation[]) {
      const rows = ops.map((o) => ({ owner: userId, id: o.id, device_id: o.deviceId, type: o.type, op_date: o.date, created_at: o.createdAt, payload: o }));
      check(await sb.from('operations').upsert(rows, { onConflict: 'owner,id', ignoreDuplicates: true }));
    },

    async pullOps(afterSeq, limit): Promise<RemoteOp[]> {
      const data = check(await sb.from('operations').select('server_seq, payload').eq('owner', ownerId).gt('server_seq', afterSeq).order('server_seq').limit(limit));
      return data.map((r) => ({ seq: r.server_seq as number, payload: r.payload as Operation }));
    },

    async pushMaster<T>(table: MasterTable, rows: MasterRow<T>[]) {
      check(await sb.from(table).upsert(rows.map((r) => ({ owner: userId, id: r.id, payload: r.payload, updated_at: r.updatedAt })), { onConflict: 'owner,id' }));
    },

    async pullMaster<T>(table: MasterTable, afterSeq: number, limit: number): Promise<RemoteMaster<T>[]> {
      const data = check(await sb.from(table).select('id, payload, updated_at, server_seq').eq('owner', ownerId).gt('server_seq', afterSeq).order('server_seq').limit(limit));
      return data.map((r) => ({ id: r.id as string, payload: r.payload as T, updatedAt: new Date(r.updated_at as string).toISOString(), seq: r.server_seq as number }));
    },

    async pushAttachment(a) {
      const path = `${userId}/${a.opId}/${a.id}.jpg`;
      const up = await sb.storage.from('attachments').upload(path, a.blob, { contentType: a.mime, upsert: false });
      if (up.error && !/exists|duplicate/i.test(up.error.message)) throw new Error(up.error.message);
      check(await sb.from('attachments').upsert({ owner: userId, id: a.id, op_id: a.opId, path, mime: a.mime, created_at: a.createdAt }, { onConflict: 'owner,id', ignoreDuplicates: true }));
    },

    async pullAttachments(afterSeq, limit): Promise<RemoteAttachment[]> {
      const data = check(await sb.from('attachments').select('id, op_id, path, mime, created_at, server_seq').eq('owner', ownerId).gt('server_seq', afterSeq).order('server_seq').limit(limit));
      return data.map((r) => ({ seq: r.server_seq as number, id: r.id as string, opId: r.op_id as string, path: r.path as string, mime: r.mime as string, createdAt: r.created_at as string }));
    },

    async getEpoch() {
      const r = await sb.from('account_state').select('epoch').eq('owner', ownerId).maybeSingle();
      if (r.error) throw new Error(r.error.message);
      return (r.data?.epoch as number | undefined) ?? 0;
    },
    async resetAccount() {
      const r = await sb.rpc('reset_my_data');
      if (r.error) throw new Error(r.error.message);
      const out = r.data as { epoch: number; paths: string[] };
      // Photos: best effort — a leftover file is harmless (nothing points to it any more).
      for (let i = 0; i < out.paths.length; i += 100) await sb.storage.from('attachments').remove(out.paths.slice(i, i + 100));
      return out.epoch;
    },
    async downloadAttachment(path) {
      const r = await sb.storage.from('attachments').download(path);
      if (r.error || !r.data) throw new Error(r.error?.message ?? 'download failed');
      return r.data;
    },
  };
}

/** Accounts this signed-in user may view (manager view). Empty if none, or if the server
 *  doesn't have the manager-view table yet. */
export async function viewableAccounts(sb: SupabaseClient, userId: string): Promise<{ ownerId: string; label: string }[]> {
  const r = await sb.from('account_viewers').select('owner, label').eq('viewer', userId).order('label');
  if (r.error) return [];
  return (r.data ?? []).map((x) => ({ ownerId: x.owner as string, label: x.label as string }));
}
