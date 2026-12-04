import { describe, expect, it } from 'vitest';
import { stockByItem } from '../domain/balances';
import { buildOpening, buildReceive, buildSale } from '../domain/operations';
import { buildCollection, buildTransfer } from '../domain/moneyOps';
import { balances } from '../domain/balances';
import { buildNoticeStatus } from '../domain/notices';
import type { Customer, Item, Operation } from '../domain/types';
import { answerQuestion, birrToSantim, buildRequest, draftSaved, FORM_PATH, getDraft, markDraftSaved, planFrom, putDraft, type AssistantPlan, type PlanContext } from './assistant';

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

  it('no date said: the carried-over date of the last operation added, if any', () => {
    expect(planFrom({ kind: 'receive', lines: [], summary: '' }, { ...ctx(), defaultDate: '2026-11-20' })).toMatchObject({ date: '2026-11-20' });
    expect(planFrom({ kind: 'collection', customerId: 'c1', amount: 5, date: '', summary: '' }, { ...ctx(), defaultDate: '2026-11-20' })).toMatchObject({ date: '2026-11-20' });
    expect(planFrom({ kind: 'receive', lines: [], date: '2026-11-02', summary: '' }, { ...ctx(), defaultDate: '2026-11-20' })).toMatchObject({ date: '2026-11-02' });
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

describe('voice assistant: every operation of the app', () => {
  // A world with money tracking on: a customer paid straight into the company CBE account (a notice),
  // and 1,000 sits in the cash wallet.
  function tracked(): PlanContext {
    const ops = world();
    ops.push(ok(buildCollection({ customerId: 'c2', amount: b(300), destination: { kind: 'company', bank: 'cbe' }, ref: 'FT1', track: true }, ctxOp(TODAY))));
    ops.push(ok(buildCollection({ customerId: 'c1', amount: b(1000), destination: { kind: 'wallet', wallet: 'cash' }, track: true }, ctxOp(TODAY))));
    return { items, customers, ops, today: TODAY, tracking: true };
  }
  const noticeId = (c: PlanContext) => c.ops.find((o) => o.type === 'collection' && o.ref === 'FT1')!.id;

  it('a customer paying into a personal wallet or the company account, with bank and reference', () => {
    const p = planFrom({ kind: 'collection', customerId: 'c1', amount: 2000, method: 'company', bank: 'awash', ref: 'FT9', summary: '' }, tracked());
    expect(p).toMatchObject({ kind: 'collection', method: 'company', bank: 'awash', ref: 'FT9', amount: b(2000), warnings: [] });
    // Tracking off: where the money went does not matter, and he is told so.
    const off = planFrom({ kind: 'collection', customerId: 'c1', amount: 2000, method: 'cbe', summary: '' }, ctx());
    expect(off.warnings.join(' ')).toContain('تتبع المال غير مفعّل');
  });

  it('transfers and payments to the company need money tracking; their forms get the details', () => {
    const t = planFrom({ kind: 'transfer', from: 'cash', to: 'ebirr', amount: 500, summary: '' }, tracked());
    expect(t).toMatchObject({ kind: 'transfer', from: 'cash', to: 'ebirr', amount: b(500), needsTracking: false });
    const pay = planFrom({ kind: 'companyPayment', from: 'cbe', bank: 'abyssinia', amount: 40000, ref: 'FT7', summary: '' }, tracked());
    expect(pay).toMatchObject({ kind: 'companyPayment', source: 'cbe', bank: 'abyssinia', amount: b(40000), ref: 'FT7' });
    const goods = planFrom({ kind: 'companyPayment', goods: { itemId: 'rice', unitName: 'كنتال', qty: 2 }, summary: '' }, tracked());
    expect(goods).toMatchObject({ amount: b(3400), source: 'cash', bank: 'cbe' }); // company price of rice: 1,700
    const off = planFrom({ kind: 'transfer', from: 'cash', to: 'cbe', amount: 5, summary: '' }, ctx());
    expect(off.needsTracking).toBe(true);
    expect(FORM_PATH.transfer).toBe('/transfer');
  });

  it('returns from a customer and to the company', () => {
    const r = planFrom({ kind: 'customerReturn', customerId: 'c1', lines: [{ itemId: 'rice', unitName: 'كنتال', qty: 1, unitPrice: 0 }], condition: 'damaged', summary: '' }, ctx());
    expect(r).toMatchObject({ kind: 'customerReturn', customerId: 'c1', condition: 'damaged', settle: 'balance' });
    if (r.kind !== 'customerReturn') throw new Error();
    expect(r.lines[0].unitPrice).toBe(b(1750)); // what he charged Ahmed
    const noCustomer = planFrom({ kind: 'customerReturn', lines: [{ itemId: 'rice', unitName: 'كنتال', qty: 1 }], settle: 'balance', summary: '' }, ctx());
    expect(noCustomer).toMatchObject({ settle: 'cash' }); // nobody to credit: money back
    const co = planFrom({ kind: 'companyReturn', lines: [{ itemId: 'oil', unitName: 'كرتون', qty: 1 }], reason: 'منتهي الصلاحية', summary: '' }, ctx());
    expect(co).toMatchObject({ kind: 'companyReturn', reason: 'منتهي الصلاحية' });
    expect(FORM_PATH.companyReturn).toBe('/returns?tab=co');
  });

  it('a stock count adds full units and loose pieces of the same item', () => {
    const p = planFrom({ kind: 'stockCount', counts: [{ itemId: 'oil', unitName: 'كرتون', qty: 1 }, { itemId: 'oil', unitName: 'حبة', qty: 3 }, { itemId: 'rice', unitName: 'كنتال', qty: 7 }, { itemId: 'zz', unitName: 'x', qty: 1 }], summary: '' }, ctx());
    expect(p).toMatchObject({ kind: 'stockCount', counts: [{ itemId: 'oil', actual: 15 }, { itemId: 'rice', actual: 7 }] });
    expect(p.warnings.length).toBe(1);
  });

  it('bank notices: only open ones, only a forward step (recorded → sent → confirmed)', () => {
    const c = tracked();
    const id = noticeId(c);
    expect(planFrom({ kind: 'noticeStatus', noticeIds: [id, 'nope', id], noticeStatus: 'sent', summary: '' }, c)).toMatchObject({ noticeIds: [id], status: 'sent' });
    c.ops.push(ok(buildNoticeStatus(id, 'sent', c.ops, ctxOp(TODAY))));
    const again = planFrom({ kind: 'noticeStatus', noticeIds: [id], noticeStatus: 'sent', summary: '' }, c);
    expect(again).toMatchObject({ noticeIds: [] });
    expect(again.warnings.join(' ')).toContain('مسبقًا');
    expect(planFrom({ kind: 'noticeStatus', noticeIds: [id], noticeStatus: 'confirmed', summary: '' }, c)).toMatchObject({ noticeIds: [id], status: 'confirmed' });
  });

  it('a new customer, and a name that already exists', () => {
    expect(planFrom({ kind: 'newCustomer', customerName: 'دكان سالم', phone: '0911', area: 'كزيرا', summary: '' }, ctx())).toMatchObject({ kind: 'newCustomer', name: 'دكان سالم', phone: '0911', area: 'كزيرا', warnings: [] });
    expect(planFrom({ kind: 'newCustomer', customerName: 'أحمد', summary: '' }, ctx()).warnings.join(' ')).toContain('مسبقًا');
    expect(planFrom({ kind: 'newCustomer', customerName: '', summary: '' }, ctx()).kind).toBe('unclear');
  });

  it('open, edit or delete: goes to the screens that already do it, for live operations only', () => {
    const c = ctx();
    const sale = c.ops.find((o) => o.type === 'sale')!;
    expect(planFrom({ kind: 'open', target: 'operation', opId: sale.id, action: 'edit', summary: '' }, c)).toMatchObject({ kind: 'open', path: `/sale?edit=${sale.id}` });
    expect(planFrom({ kind: 'open', target: 'operation', opId: sale.id, action: 'delete', summary: '' }, c)).toMatchObject({ path: `/invoices/${sale.id}` });
    expect(planFrom({ kind: 'open', target: 'statement', customerId: 'c1', summary: '' }, c)).toMatchObject({ path: '/reports?acct=c1', label: 'كشف حساب أحمد' });
    expect(planFrom({ kind: 'open', target: 'statement', summary: '' }, c)).toMatchObject({ path: '/reports?acct=company' });
    expect(planFrom({ kind: 'open', target: 'item', itemId: 'oil', summary: '' }, c)).toMatchObject({ path: '/truck/oil' });
    expect(planFrom({ kind: 'open', target: 'operation', opId: 'gone', summary: '' }, c).kind).toBe('unclear');
    expect(planFrom({ kind: 'open', target: 'nowhere', summary: '' }, c).kind).toBe('unclear');
  });

  it('more questions, answered from the app figures (flat topic too)', () => {
    const c = tracked();
    const ask = (raw: Record<string, unknown>) => answerQuestion(planFrom({ kind: 'question', summary: '', ...raw }, c) as Extract<AssistantPlan, { kind: 'question' }>, c);
    expect(ask({ topic: 'received_today' })).toBe('استلمت اليوم من العملاء 1,300 بر');
    expect(ask({ topic: 'wallets' })).toBe('معك 1,000 بر — النقد في اليد 1,000، CBE الشخصي 0، Ebirr الشخصي 0');
    expect(ask({ topic: 'notices_pending' })).toBe('إشعارات لم تُرسل: 1 · بانتظار تأكيد الشركة: 0');
    expect(ask({ topic: 'late_customers' })).toContain('متأخرون');
    expect(ask({ topic: 'item_stock', itemId: 'oil' })).toBe('باقي في الشاحنة من زيت: 2 كرتون');
  });

  it('the request carries tracking, open notices and recent operations (newest first)', () => {
    const c = tracked();
    const r = buildRequest('x', TODAY, [rice, oil], [ahmed, ali], c.ops, true);
    expect(r.tracking).toBe(true);
    expect(r.notices).toEqual([{ id: noticeId(c), date: TODAY, amount: 300, from: 'علي', bank: 'CBE', status: 'not sent yet' }]);
    expect(r.recent[0]).toMatchObject({ type: 'تحصيل', customer: 'أحمد', amount: 1000 });
    expect(r.recent.some((o) => o.type === 'بيع' && o.docNo === 'S1' && o.amount === 3500)).toBe(true);
    // Transfers between wallets also appear.
    c.ops.push(ok(buildTransfer({ from: 'cash', to: 'cbe', amount: b(100) }, balances(c.ops), ctxOp(TODAY))));
    expect(buildRequest('x', TODAY, [rice], [ahmed], c.ops, true).recent[0]).toMatchObject({ type: 'تحويل', amount: 100 });
  });
});
