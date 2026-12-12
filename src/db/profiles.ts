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
  /** Manager view: this profile shows another account's data, read-only. */
  viewOf?: { ownerId: string; label: string };
  /** Uses the sign-in of this other profile (the manager's) instead of its own. */
  authFrom?: string;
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
const ownAuthKey = (id: string) => (id === MAIN_ID ? undefined : `nabil-auth-${id}`);
/** A view-only profile shares the sign-in of the profile it was opened from. */
export const authKeyFor = (id: string) => {
  const from = listProfiles().find((p) => p.id === id)?.authFrom;
  return ownAuthKey(from ?? id);
};

/** True when the open profile only shows someone else's data (manager view). */
export const isViewOnly = () => Boolean(activeProfile().viewOf);

/** The view-only profile for this owner opened from this sign-in, made once and then reused. */
export function viewerProfile(ownerId: string, label: string, authFrom: string, now: string): Profile {
  const found = listProfiles().find((p) => p.viewOf?.ownerId === ownerId && p.authFrom === authFrom);
  if (found) {
    if (found.viewOf!.label !== label) save({ ...found, viewOf: { ownerId, label } });
    return found;
  }
  const p: Profile = { id: 'v' + Math.random().toString(36).slice(2, 9), name: `عرض: ${label}`, createdAt: now, viewOf: { ownerId, label }, authFrom };
  save(p);
  return p;
}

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
  const p = listProfiles().find((x) => x.id === id);
  await Dexie.delete(dbNameFor(id));
  try {
    // A view-only profile borrows another profile's sign-in: leave that one alone.
    const k = p?.authFrom ? undefined : ownAuthKey(id);
    if (k) store()?.removeItem(k);
  } catch {
    /* ignore */
  }
  write(read().filter((p) => p.id !== id));
}
