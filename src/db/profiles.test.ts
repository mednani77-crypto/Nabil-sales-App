import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppDB } from './db';
import { addCustomer, DomainError } from './repo';
import { activeProfile, authKeyFor, isViewOnly, listProfiles, MAIN_ID, removeProfile, viewerProfile } from './profiles';

/** Minimal in-memory localStorage for the profile list. */
class MemStorage {
  m = new Map<string, string>();
  getItem(k: string) {
    return this.m.has(k) ? this.m.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, String(v));
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
}

let mem: MemStorage;
beforeEach(() => {
  mem = new MemStorage();
  (globalThis as { localStorage?: unknown }).localStorage = mem;
});
afterEach(() => {
  delete (globalThis as { localStorage?: unknown }).localStorage;
});

describe('manager view profiles', () => {
  it('one view-only profile per viewed account, reused and borrowing the manager sign-in', () => {
    const a = viewerProfile('owner-1', 'نبيل', MAIN_ID, '2026-12-12T00:00:00Z');
    const again = viewerProfile('owner-1', 'نبيل', MAIN_ID, '2026-12-13T00:00:00Z');
    expect(again.id).toBe(a.id);
    expect(listProfiles().filter((p) => p.viewOf)).toHaveLength(1);
    // Same sign-in storage as the profile it was opened from (main = default key).
    expect(authKeyFor(a.id)).toBeUndefined();
    const b = viewerProfile('owner-2', 'نبيل 2', 'abc', '2026-12-12T00:00:00Z');
    expect(authKeyFor(b.id)).toBe('nabil-auth-abc');
  });

  it('the open view-only profile blocks every write', async () => {
    const p = viewerProfile('owner-1', 'نبيل', MAIN_ID, '2026-12-12T00:00:00Z');
    expect(isViewOnly()).toBe(false);
    mem.setItem('nabil.activeProfile', p.id);
    expect(activeProfile().id).toBe(p.id);
    expect(isViewOnly()).toBe(true);
    const db = new AppDB('profiles-view-1');
    await expect(addCustomer(db, { name: 'عميل' })).rejects.toBeInstanceOf(DomainError);
    expect(await db.customers.count()).toBe(0);
  });

  it('removing a view-only profile keeps the manager signed in', async () => {
    mem.setItem('nabil-auth-abc', 'session');
    const p = viewerProfile('owner-1', 'نبيل', 'abc', '2026-12-12T00:00:00Z');
    await removeProfile(p.id);
    expect(listProfiles().some((x) => x.id === p.id)).toBe(false);
    expect(mem.getItem('nabil-auth-abc')).toBe('session');
  });
});
