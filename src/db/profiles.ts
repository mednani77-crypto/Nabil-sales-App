import Dexie from 'dexie';

/* Several separate accounts ("دفاتر") on one phone — e.g. the current work and an older period
 * being entered for review. Each has its own local database, its own cloud sign-in and its own
 * PIN; switching reloads the app on the chosen one. The list lives in localStorage. */

export interface Profile {
  id: string;
  name: string;
  /** Cloud account this profile synced with last (shown in the list). */
  email?: string;
  createdAt: string;
}

const LIST_KEY = 'nabil.profiles';
const ACTIVE_KEY = 'nabil.activeProfile';
export const MAIN_ID = 'main';
const MAIN: Profile = { id: MAIN_ID, name: 'الحساب الأساسي', createdAt: '' };

function store(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function read(): Profile[] {
  try {
    const raw = store()?.getItem(LIST_KEY);
    const list = raw ? (JSON.parse(raw) as Profile[]) : [];
    return Array.isArray(list) ? list.filter((p) => p && typeof p.id === 'string') : [];
  } catch {
    return [];
  }
}

function write(list: Profile[]) {
  try {
    store()?.setItem(LIST_KEY, JSON.stringify(list));
  } catch {
    /* storage unavailable: the extra profiles just won't be remembered */
  }
}

/** All profiles, the main one first. */
export function listProfiles(): Profile[] {
  const list = read();
  const main = list.find((p) => p.id === MAIN_ID);
  return [{ ...MAIN, ...main }, ...list.filter((p) => p.id !== MAIN_ID)];
}

export function activeProfile(): Profile {
  let id = MAIN_ID;
  try {
    id = store()?.getItem(ACTIVE_KEY) || MAIN_ID;
  } catch {
    /* default */
  }
  return listProfiles().find((p) => p.id === id) ?? listProfiles()[0];
}

/** The main profile keeps the original database and sign-in, so nothing changes for it. */
export const dbNameFor = (id: string) => (id === MAIN_ID ? 'nabil-sales' : `nabil-sales-${id}`);
export const authKeyFor = (id: string) => (id === MAIN_ID ? undefined : `nabil-auth-${id}`);

function save(p: Profile) {
  const list = read().filter((x) => x.id !== p.id);
  write([...list, p]);
}

export function addProfile(name: string, now: string): Profile {
  const n = name.trim();
  if (!n) throw new Error('اكتب اسم الحساب');
  if (listProfiles().some((p) => p.name === n)) throw new Error(`يوجد حساب باسم «${n}»`);
  const p: Profile = { id: Math.random().toString(36).slice(2, 10), name: n, createdAt: now };
  save(p);
  return p;
}

export function renameProfile(id: string, name: string) {
  const n = name.trim();
  if (!n) throw new Error('اكتب اسم الحساب');
  const p = listProfiles().find((x) => x.id === id);
  if (p) save({ ...p, name: n });
}

export function setProfileEmail(id: string, email: string | undefined) {
  const p = listProfiles().find((x) => x.id === id);
  if (p && p.email !== email) save({ ...p, email });
}

/** Open another profile: the app restarts on its home screen. */
export function switchProfile(id: string) {
  try {
    store()?.setItem(ACTIVE_KEY, id);
  } catch {
    return;
  }
  window.location.hash = '#/';
  window.location.reload();
}

/** Remove a profile from this phone (its local data and sign-in). Cloud data is not touched. */
export async function removeProfile(id: string) {
  if (id === MAIN_ID || id === activeProfile().id) throw new Error('لا يمكن حذف هذا الحساب من هنا');
  await Dexie.delete(dbNameFor(id));
  try {
    const k = authKeyFor(id);
    if (k) store()?.removeItem(k);
  } catch {
    /* ignore */
  }
  write(read().filter((p) => p.id !== id));
}
