import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db';
import { getMoneyTracking } from '../db/repo';

/** Settings switch "تتبع المال" for the open profile (off by default). `undefined` while loading. */
export function useMoneyTracking(): boolean | undefined {
  return useLiveQuery(() => getMoneyTracking(db), []);
}
