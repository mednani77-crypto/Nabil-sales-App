import { useMemo, useState } from 'react';
import { liveOps } from '../domain/balances';
import type { Operation } from '../domain/types';
import { todayISO } from './dates';

/* A new operation (sale, receipt, collection, transfer, payment, return, count) starts on the date of the last one added, so entering a past
 * month's work (e.g. all of November) does not need the date changed every time. The carry-over
 * lasts while that work goes on — the last one was added today, less than CARRY_HOURS ago — so
 * the next working day starts on today again and is not recorded in the old month by mistake. */

export const CARRY_HOURS = 12;
const DATED: ReadonlySet<Operation['type']> = new Set(['sale', 'receive', 'collection', 'transfer', 'companyPayment', 'customerReturn', 'companyReturn', 'stockCount']);

export function carriedDate(ops: Operation[], today: string, nowMs: number): string {
  let last: Operation | undefined;
  for (const o of liveOps(ops)) if (DATED.has(o.type) && (!last || o.createdAt > last.createdAt)) last = o;
  if (!last) return today;
  const added = Date.parse(last.createdAt);
  if (!Number.isFinite(added) || nowMs - added > CARRY_HOURS * 3_600_000 || todayISO(new Date(added)) !== today) return today;
  return last.date > today ? today : last.date;
}

/** The date of a new operation's form: carried over until Nabil picks one (or an edit/draft sets it).
 *  `carried` is true while it shows a carried-over date other than today. */
export function useStartDate(ops: Operation[], initial?: string) {
  const [chosen, setChosen] = useState<string | null>(initial ?? null);
  const today = todayISO();
  const suggested = useMemo(() => carriedDate(ops, today, Date.now()), [ops, today]);
  const date = chosen ?? suggested;
  return { date, setDate: setChosen as (d: string) => void, carried: chosen === null && suggested !== today };
}
