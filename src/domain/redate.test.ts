import { describe, expect, it } from 'vitest';
import { balanceOf, balances, companySummary, liveOps, salesOn, stockByItem } from './balances';
import { buildCollection, buildTransfer } from './moneyOps';
import { buildNoticeStatus, notices } from './notices';
import { buildOpening, buildReceive, buildSale } from './operations';
import { buildRedate } from './redate';
import { buildCompanyReturn, buildCompanyReturnDecision, buildVoid } from './stockOps';
import { customerAccount, walletAccount, type Item, type Operation } from './types';

const b = (birr: number) => birr * 100;
const T = '2026-11-01T00:00:00Z';
const rice: Item = { id: 'r', name: 'رز', units: [{ name: 'كنتال', factor: 1, lastPrice: b(1800) }], minStock: 0, createdAt: T, updatedAt: T };
const items = new Map([[rice.id, rice]]);
const TODAY = '2026-12-05';
let n = 0;
const ctx = (date = TODAY) => ({ id: `x${++n}`, date, createdAt: `2026-12-05T09:${String(n % 60).padStart(2, '0')}:00Z`, deviceId: 'd' });
function ok<V>(r: { ok: true; value: V } | { ok: false; errors: string[] }): V {
  if (!r.ok) throw new Error(r.errors.join());
  return r.value;
}
function world(): Operation[] {
  const ops: Operation[] = [ok(buildOpening({ company: 0, customers: [{ customerId: 'c1', balance: 0 }], wallets: { cash: 0, cbe: 0, ebirr: 0 }, stock: [] }, ctx('2026-11-01')))];
  ops.push(ok(buildReceive([{ itemId: 'r', unitName: 'كنتال', qty: 10, unitPrice: b(1700) }], items, { ...ctx('2026-11-02'), docNo: 'G1' })));
  return ops;
}
const redate = (ops: Operation[], id: string, date: string) => ok(buildRedate(id, date, TODAY, ops, () => ctx()));

describe('changing the date of a saved operation', () => {
  it('moves a sale to another day: same number and amounts, figures unchanged, old one voided', () => {
    const ops = world();
    const sale = ok(buildSale({ customerId: 'c1', lines: [{ itemId: 'r', unitName: 'كنتال', qty: 2, unitPrice: b(1800) }], payMode: 'credit', paid: 0, destination: null }, items, stockByItem(ops), { ...ctx('2026-12-05'), docNo: 'S-9', makeTempCustomer: () => { throw new Error(); } })).op;
    ops.push(sale);
    const before = { company: companySummary(ops).balance, cust: balanceOf(ops, customerAccount('c1')), stock: stockByItem(ops).get('r') };
    const out = redate(ops, sale.id, '2026-11-14');
    expect(out.map((o) => o.type)).toEqual(['void', 'sale']);
    expect(out[0]).toMatchObject({ targetOpId: sale.id, replacedBy: out[1].id, reason: 'تغيير التاريخ' });
    expect(out[1]).toMatchObject({ date: '2026-11-14', docNo: 'S-9', customerId: 'c1', lines: sale.lines });
    ops.push(...out);
    expect({ company: companySummary(ops).balance, cust: balanceOf(ops, customerAccount('c1')), stock: stockByItem(ops).get('r') }).toEqual(before);
    expect(salesOn(ops, '2026-12-05').count).toBe(0);
    expect(salesOn(ops, '2026-11-14')).toMatchObject({ count: 1, total: b(3600) });
  });

  it('a payment into a company account keeps its notice status (sent stays sent)', () => {
    const ops = world();
    const col = ok(buildCollection({ customerId: 'c1', amount: b(500), destination: { kind: 'company', bank: 'cbe' }, ref: 'FT1', track: true }, ctx('2026-12-05')));
    ops.push(col, ok(buildNoticeStatus(col.id, 'sent', [...ops, col], ctx())));
    const before = { company: companySummary(ops), cust: balanceOf(ops, customerAccount('c1')) };
    const out = redate(ops, col.id, '2026-11-20');
    expect(out.map((o) => o.type)).toEqual(['void', 'collection', 'noticeStatus']);
    ops.push(...out);
    const list = notices(ops);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ date: '2026-11-20', status: 'sent', amount: b(500) });
    expect({ company: companySummary(ops), cust: balanceOf(ops, customerAccount('c1')) }).toEqual(before);
  });

  it('a company return takes its decision with it', () => {
    const ops = world();
    const ret = ok(buildCompanyReturn({ lines: [{ itemId: 'r', unitName: 'كنتال', qty: 1, unitPrice: b(1700) }], reason: 'تالف' }, items, ops, { ...ctx('2026-12-05'), docNo: 'RC-1' }));
    ops.push(ret);
    ops.push(ok(buildCompanyReturnDecision(ret.id, 'accepted', ops, ctx())));
    const before = { company: companySummary(ops).balance, stock: stockByItem(ops).get('r') };
    const out = redate(ops, ret.id, '2026-11-30');
    expect(out.map((o) => o.type)).toEqual(['void', 'void', 'companyReturn', 'companyReturnDecision']);
    ops.push(...out);
    const live = liveOps(ops);
    expect(live.filter((o) => o.type === 'companyReturn')).toHaveLength(1);
    const dec = live.find((o) => o.type === 'companyReturnDecision');
    expect(dec).toMatchObject({ targetOpId: out[2].id, decision: 'accepted' });
    expect({ company: companySummary(ops).balance, stock: stockByItem(ops).get('r') }).toEqual(before);
  });

  it('a transfer between wallets moves without changing the wallets', () => {
    const ops = world();
    ops.push(ok(buildCollection({ customerId: 'c1', amount: b(300), destination: { kind: 'wallet', wallet: 'cash' }, track: true }, ctx('2026-12-05'))));
    const tr = ok(buildTransfer({ from: 'cash', to: 'cbe', amount: b(100) }, balances(ops), ctx('2026-12-05')));
    ops.push(tr, ...redate([...ops, tr], tr.id, '2026-11-25'));
    expect(balanceOf(ops, walletAccount('cbe'))).toBe(b(100));
    expect(liveOps(ops).find((o) => o.type === 'transfer')?.date).toBe('2026-11-25');
  });

  it('refuses a future date, the same date, a deleted operation, and kinds without a date of their own', () => {
    const ops = world();
    const g = ops[1];
    expect(buildRedate(g.id, '2026-12-09', TODAY, ops, () => ctx()).ok).toBe(false);
    expect(buildRedate(g.id, g.date, TODAY, ops, () => ctx()).ok).toBe(false);
    expect(buildRedate(g.id, '2026-13-40', TODAY, ops, () => ctx()).ok).toBe(false);
    const v = ok(buildVoid(g.id, 'حذف', ops, ctx()));
    expect(buildRedate(g.id, '2026-11-10', TODAY, [...ops, v], () => ctx()).ok).toBe(false);
    expect(buildRedate(v.id, '2026-11-10', TODAY, [...ops, v], () => ctx()).ok).toBe(false);
  });
});
