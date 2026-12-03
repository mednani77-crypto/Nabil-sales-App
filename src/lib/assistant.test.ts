import { describe, expect, it } from 'vitest';
import { stockByItem } from '../domain/balances';
import { buildOpening, buildReceive, buildSale } from '../domain/operations';
import type { Customer, Item, Operation } from '../domain/types';
import { answerQuestion, birrToSantim, buildRequest, draftSaved, getDraft, markDraftSaved, planFrom, putDraft, type AssistantPlan, type PlanContext } from './assistant';

const b = (birr: number) => birr * 100;
const T = '2026-12-01T00:00:00Z';
const rice: Item = { id: 'rice', name: 'رز', units: [{ name: 'كنتال', factor: 1, lastPrice: b(1800) }], minStock: 0, createdAt: T, updatedAt: T };
const oil: Item = { id: 'oil', name: 'زيت', units: [{ name: 'كرتون', factor: 12, lastPrice: b(1200) }, { name: 'حبة', factor: 1, lastPrice: b(110) }], minStock: 0, createdAt: T, updatedAt: T };
const gone: Item = { ...rice, id: 'gone', name: 'قديم', deleted: true };
const ahmed: Customer = { id: 'c1', name: 'أحمد', createdAt: T, updatedAt: T };
const ali: Customer = { id: 'c2', name: 'علي', createdAt: T, updatedAt: T };
const items = new Map([rice, oil, gone].map((i) => [i.id, i]));
const customers = new Map([ahmed, ali].map((c) => [c.id, c]));
const TODAY = '2026-12-04';

let n = 0;
const ctxOp = (date: string) => ({ id: `o${++n}`, date, createdAt: `${date}T08:${String(n).padStart(2, '0')}:00Z`, deviceId: 'd' });
function ok<V>(r: { ok: true; value: V } | { ok: false; errors: string[] }): V {
  if (!r.ok) throw new Error(r.errors.join());
  return r.value;
}
function world(): Operation[] {
  const ops: Operation[] = [ok(buildOpening({ company: 0, customers: [{ customerId: 'c2', balance: b(500) }], wallets: { cash: 0, cbe: 0, ebirr: 0 }, stock: [] }, ctxOp('2026-12-01')))];
  ops.push(ok(buildReceive([{ itemId: 'rice', unitName: 'كنتال', qty: 10, unitPrice: b(1700) }, { itemId: 'oil', unitName: 'كرتون', qty: 2, unitPrice: b(1150) }], items, { ...ctxOp('2026-12-01'), docNo: 'G1' })));
  // Ahmed was charged 1,750 for rice last time.
  const sale = buildSale({ customerId: 'c1', lines: [{ itemId: 'rice', unitName: 'كنتال', qty: 2, unitPrice: b(1750) }], payMode: 'credit', paid: 0, destination: null }, items, stockByItem(ops), { ...ctxOp(TODAY), docNo: 'S1', makeTempCustomer: () => { throw new Error('no temp'); } });
  ops.push(ok(sale).op);
  return ops;
}
const ctx = (): PlanContext => ({ items, customers, ops: world(), today: TODAY });

describe('voice assistant: checking what Claude understood', () => {
  it('a sale to a known customer uses his last price and is on credit unless he said otherwise', () => {
    const p = planFrom({ kind: 'sale', customerId: 'c1', lines: [{ itemId: 'rice', unitName: 'كنتال', qty: 3 }], summary: 'بيع لأحمد' }, ctx());
    expect(p).toMatchObject({ kind: 'sale', customerId: 'c1', payMode: 'credit', paid: 0, date: TODAY, warnings: [] });
    if (p.kind !== 'sale') throw new Error();
    expect(p.lines).toEqual([{ itemId: 'rice', unitName: 'كنتال', qty: 3, unitPrice: b(1750), priceSaid: false }]);
  });

  it('a price he said wins, and a partial payment is read in birr', () => {
    const p = planFrom({ kind: 'sale', customerId: 'c1', lines: [{ itemId: 'rice', unitName: 'كنتال', qty: 2, unitPrice: 1800.5 }], payMode: 'partial', paid: 1000, summary: '' }, ctx());
    if (p.kind !== 'sale') throw new Error();
    expect(p.lines[0]).toMatchObject({ unitPrice: 180050, priceSaid: true });
    expect(p.paid).toBe(b(1000));
  });

  it('never trusts ids it does not have: unknown or deleted items and customers are dropped with a warning', () => {
    const p = planFrom({ kind: 'sale', customerId: 'nobody', customerName: 'سالم', lines: [{ itemId: 'gone', unitName: 'كنتال', qty: 1 }, { itemId: 'xyz', unitName: 'كنتال', qty: 1 }, { itemId: 'rice', unitName: 'كنتال', qty: 1 }], unknownItems: ['فول'], summary: '' }, ctx());
    if (p.kind !== 'sale') throw new Error();
    expect(p.customerId).toBeNull();
    expect(p.customerName).toBe('سالم');
    expect(p.payMode).toBe('credit'); // a named (new) customer still means credit
    expect(p.lines.map((l) => l.itemId)).toEqual(['rice']);
    expect(p.lines[0].unitPrice).toBe(b(1800)); // no customer known: the usual price
    expect(p.warnings.join(' ')).toContain('«فول»');
    expect(p.warnings.join(' ')).toContain('«سالم» ليس في قائمة العملاء');
  });

  it('half a carton becomes whole pieces; a unit the item lacks falls back to its main unit', () => {
    const p = planFrom({ kind: 'sale', lines: [{ itemId: 'oil', unitName: 'كرتون', qty: 0.5, unitPrice: 1200 }, { itemId: 'rice', unitName: 'جونية', qty: 2 }], summary: '' }, ctx());
    if (p.kind !== 'sale') throw new Error();
    expect(p.lines[0]).toMatchObject({ unitName: 'حبة', qty: 6, unitPrice: b(100) });
    expect(p.lines[1]).toMatchObject({ unitName: 'كنتال', qty: 2 });
    expect(p.payMode).toBe('cash'); // no customer at all
    // Half a quintal cannot be recorded (no smaller unit): left for the form.
    const q = planFrom({ kind: 'receive', lines: [{ itemId: 'rice', unitName: 'كنتال', qty: 0.5 }], summary: '' }, ctx());
    if (q.kind !== 'receive') throw new Error();
    expect(q.lines).toEqual([]);
    expect(q.warnings.length).toBeGreaterThan(0);
  });

  it('a collection in birr or as worth of goods at the price charged to that customer', () => {
    const money = planFrom({ kind: 'collection', customerId: 'c2', amount: 5000.5, method: 'ebirr', summary: '' }, ctx());
    expect(money).toMatchObject({ kind: 'collection', customerId: 'c2', amount: 500050, method: 'ebirr' });
    const goods = planFrom({ kind: 'collection', customerId: 'c1', goods: { itemId: 'rice', unitName: 'كنتال', qty: 2 }, amount: 1, summary: '' }, ctx());
    expect(goods).toMatchObject({ kind: 'collection', amount: b(3500), goods: { itemId: 'rice', unitName: 'كنتال', qty: 2, unitPrice: b(1750) } });
    const bad = planFrom({ kind: 'collection', method: 'bitcoin', summary: '' }, ctx());
    if (bad.kind !== 'collection') throw new Error();
    expect(bad.method).toBeUndefined();
    expect(bad.amount).toBe(0);
    expect(bad.warnings.length).toBe(2);
  });

  it('dates: yesterday is kept, a future day is not', () => {
    expect(planFrom({ kind: 'receive', lines: [], date: '2026-12-03', summary: '' }, ctx())).toMatchObject({ date: '2026-12-03' });
    const f = planFrom({ kind: 'receive', lines: [], date: '2026-12-09', summary: '' }, ctx());
    expect(f).toMatchObject({ date: TODAY });
    expect(f.warnings.join(' ')).toContain('المستقبل');
  });

  it('anything else is "unclear", including a question it cannot answer', () => {
    expect(planFrom({ kind: 'delete everything', summary: 'x' }, ctx()).kind).toBe('unclear');
    expect(planFrom({ kind: 'question', question: { topic: 'weather' }, summary: '' }, ctx()).kind).toBe('unclear');
    expect(planFrom({}, ctx())).toMatchObject({ kind: 'unclear', summary: 'لم أفهم ما تريد تسجيله' });
  });

  it('answers questions from the app figures', () => {
    const c = ctx();
    const ask = (q: Record<string, unknown>) => {
      const p = planFrom({ kind: 'question', question: q, summary: '' }, c) as Extract<AssistantPlan, { kind: 'question' }>;
      return answerQuestion(p, c);
    };
    expect(ask({ topic: 'customer_balance', customerId: 'c1' })).toBe('على أحمد 3,500 بر');
    expect(ask({ topic: 'customer_balance', customerId: 'zz' })).toContain('لم أعرف');
    expect(ask({ topic: 'company_balance' })).toBe('الباقي عليك لشركة SYSCO: 19,300 بر');
    expect(ask({ topic: 'item_stock', itemId: 'rice' })).toBe('باقي في الشاحنة من رز: 8 كنتال');
    expect(ask({ topic: 'sales_today' })).toBe('مبيعات اليوم 3,500 بر في 1 فاتورة — نقدًا 0 وآجل 3,500');
  });

  it('request and hand-off helpers', () => {
    const r = buildRequest('  بعت لأحمد  ', TODAY, [rice, gone], [ahmed, { ...ali, deleted: true }]);
    expect(r.text).toBe('بعت لأحمد');
    expect(r.items.map((i) => i.id)).toEqual(['rice']);
    expect(r.items[0].units).toEqual([{ name: 'كنتال', price: 1800 }]);
    expect(r.customers).toEqual([{ id: 'c1', name: 'أحمد' }]);
    expect(birrToSantim('1,000')).toBeNull();
    expect(birrToSantim(-5)).toBeNull();
    expect(birrToSantim(12.345)).toBe(1235);
    const id = putDraft({ kind: 'receive', lines: [], date: TODAY, summary: '', warnings: [] });
    expect(getDraft(id, 'receive')).toBeDefined();
    expect(getDraft(id, 'sale')).toBeUndefined();
    expect(getDraft(null, 'receive')).toBeUndefined();
    // Once saved, going back to the form does not offer the same draft again.
    markDraftSaved(id);
    expect(draftSaved(id)).toBe(true);
    expect(getDraft(id, 'receive')).toBeUndefined();
  });
});
