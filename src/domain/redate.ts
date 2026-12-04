import { uniqueOps, voidedIds } from './balances';
import type { OpContext, Result } from './operations';
import { buildVoid, dependentsOf } from './stockOps';
import type { ISODate, Operation } from './types';

/* Change the date of a saved operation, the append-only way (rule 1): the operation is voided and
 * an identical copy with the new date is added (same number, lines, amounts and tracking flag).
 * What hangs on it moves with it: a company return's decision, and a bank notice's sent/confirmed
 * status. Works for every kind Nabil enters. */

export const REDATABLE: ReadonlySet<Operation['type']> = new Set([
  'sale',
  'receive',
  'collection',
  'transfer',
  'companyPayment',
  'customerReturn',
  'companyReturn',
  'stockCount',
  'opening',
]);

export function buildRedate(targetId: string, date: ISODate, today: ISODate, ops: Operation[], ctx: () => OpContext): Result<Operation[]> {
  const all = uniqueOps(ops);
  const target = all.find((o) => o.id === targetId);
  if (!target || voidedIds(all).has(targetId)) return { ok: false, errors: ['العملية غير موجودة أو محذوفة'] };
  if (!REDATABLE.has(target.type)) return { ok: false, errors: ['لا يمكن تغيير تاريخ هذه العملية'] };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) return { ok: false, errors: ['تاريخ غير صحيح'] };
  if (date > today) return { ok: false, errors: ['لا يمكن اختيار تاريخ بعد اليوم'] };
  if (date === target.date) return { ok: false, errors: ['هذا هو تاريخها الحالي'] };

  const out: Operation[] = [];
  const add = (o: Operation) => {
    out.push(o);
    all.push(o);
  };
  const reason = 'تغيير التاريخ';
  const deps = dependentsOf(target, all);
  for (const d of deps) {
    const v = buildVoid(d.id, reason, all, ctx());
    if (!v.ok) return v;
    add(v.value);
  }
  const c = ctx();
  const v = buildVoid(target.id, reason, all, ctx(), c.id);
  if (!v.ok) return v;
  add(v.value);
  const copy = { ...target, id: c.id, date, createdAt: c.createdAt, deviceId: c.deviceId, syncState: 'local' } as Operation;
  add(copy);
  // A company return's decision follows it (same decision, same lines).
  for (const d of deps) {
    const n = ctx();
    add({ ...d, id: n.id, createdAt: n.createdAt, deviceId: n.deviceId, syncState: 'local', targetOpId: copy.id } as Operation);
  }
  // A bank notice keeps its sent / confirmed steps, in the same order.
  const steps = uniqueOps(ops)
    .filter((o): o is Extract<Operation, { type: 'noticeStatus' }> => o.type === 'noticeStatus' && o.targetOpId === target.id)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const s of steps) {
    const n = ctx();
    add({ ...s, id: n.id, createdAt: n.createdAt, deviceId: n.deviceId, syncState: 'local', targetOpId: copy.id });
  }
  return { ok: true, value: out };
}
