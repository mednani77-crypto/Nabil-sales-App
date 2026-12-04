import { describe, expect, it } from 'vitest';
import { balanceOf, balances, companySummary, stockByItem } from './balances';
import { buildCollection, buildCompanyPayment, buildTransfer } from './moneyOps';
import { buildOpening, buildReceive, buildSale } from './operations';
import { buildCustomerReturn } from './stockOps';
import type { Item, Operation } from './types';

/* Money tracking is a per-operation choice (Settings): turning it on or off changes how NEW
 * operations count, never the figures already recorded. */

const b = (birr: number) => birr * 100;
const T = '2026-12-01T00:00:00Z';
const rice: Item = { id: 'r', name: 'رز', units: [{ name: 'كنتال', factor: 1, lastPrice: b(18000) }], minStock: 0, createdAt: T, updatedAt: T };
const items = new Map([[rice.id, rice]]);
let n = 0;
const ctx = (date = '2026-12-02') => ({ id: `t${++n}`, date, createdAt: `${date}T08:${String(n).padStart(2, '0')}:00Z`, deviceId: 'd' });
function ok<V>(r: { ok: true; value: V } | { ok: false; errors: string[] }): V {
  if (!r.ok) throw new Error(r.errors.join());
  return r.value;
}
const sale = (ops: Operation[], d: Parameters<typeof buildSale>[0]) =>
  ok(buildSale(d, items, stockByItem(ops), { ...ctx(), docNo: `S-${n}`, makeTempCustomer: () => { throw new Error('no temp'); } })).op;

function start(): Operation[] {
  const ops: Operation[] = [ok(buildOpening({ company: b(10000), customers: [{ customerId: 'c1', balance: b(5000) }], wallets: { cash: 0, cbe: 0, ebirr: 0 }, stock: [] }, ctx('2026-12-01')))];
  ops.push(ok(buildReceive([{ itemId: 'r', unitName: 'كنتال', qty: 10, unitPrice: b(18000) }], items, { ...ctx('2026-12-01'), docNo: 'G1' })));
  return ops; // company 190,000
}

describe('optional money tracking', () => {
  it('off (default): money received pays the company at once; no wallets', () => {
    const ops = start();
    ops.push(sale(ops, { customerId: 'c1', lines: [{ itemId: 'r', unitName: 'كنتال', qty: 1, unitPrice: b(18000) }], payMode: 'cash', paid: 0, destination: null }));
    ops.push(ok(buildCollection({ customerId: 'c1', amount: b(2000), destination: null }, ctx())));
    expect(companySummary(ops).balance).toBe(b(190000 - 18000 - 2000));
    expect([...balances(ops).keys()].some((k) => k.startsWith('wallet'))).toBe(false);
  });

  it('on: money sits in wallets, and the company debt drops only with a payment to the company', () => {
    const ops = start();
    ops.push(sale(ops, { customerId: 'c1', lines: [{ itemId: 'r', unitName: 'كنتال', qty: 1, unitPrice: b(18000) }], payMode: 'cash', paid: 0, destination: { kind: 'wallet', wallet: 'cash' }, track: true }));
    ops.push(ok(buildCollection({ customerId: 'c1', amount: b(2000), destination: { kind: 'wallet', wallet: 'ebirr' }, track: true }, ctx())));
    expect(companySummary(ops).balance).toBe(b(190000));
    expect(balanceOf(ops, 'wallet:cash')).toBe(b(18000));
    expect(balanceOf(ops, 'wallet:ebirr')).toBe(b(2000));
    ops.push(ok(buildTransfer({ from: 'ebirr', to: 'cash', amount: b(2000) }, balances(ops), ctx())));
    ops.push(ok(buildCompanyPayment({ source: 'cash', bank: 'cbe', amount: b(20000) }, balances(ops), ctx())));
    expect(balanceOf(ops, 'wallet:cash')).toBe(0);
    expect(companySummary(ops)).toEqual({ balance: b(170000), unconfirmed: b(20000) });
    // A direct payment into a company bank lowers the debt (unconfirmed) without passing a wallet.
    ops.push(ok(buildCollection({ customerId: 'c1', amount: b(1000), destination: { kind: 'company', bank: 'ebirr' }, track: true }, ctx())));
    expect(companySummary(ops).balance).toBe(b(169000));
    expect(balanceOf(ops, 'customer:c1')).toBe(b(5000 - 2000 - 1000));
  });

  it('asks where the money went only when tracking is on', () => {
    const ops = start();
    const line = [{ itemId: 'r', unitName: 'كنتال', qty: 1, unitPrice: b(18000) }];
    expect(buildSale({ customerId: 'c1', lines: line, payMode: 'cash', paid: 0, destination: null, track: true }, items, stockByItem(ops), { ...ctx(), docNo: 'x', makeTempCustomer: () => { throw new Error(); } }).ok).toBe(false);
    expect(buildCollection({ customerId: 'c1', amount: b(1), destination: null, track: true }, ctx()).ok).toBe(false);
    expect(buildCollection({ customerId: 'c1', amount: b(1), destination: null }, ctx()).ok).toBe(true);
  });

  it('switching changes only new operations: past figures stay exactly the same', () => {
    const ops = start();
    ops.push(ok(buildCollection({ customerId: 'c1', amount: b(3000), destination: null }, ctx()))); // simple
    const before = companySummary(ops).balance;
    ops.push(ok(buildCollection({ customerId: 'c1', amount: b(1000), destination: { kind: 'wallet', wallet: 'cash' }, track: true }, ctx()))); // tracked
    expect(companySummary(ops).balance).toBe(before);
    expect(balanceOf(ops, 'wallet:cash')).toBe(b(1000));
    // Old payments to the company recorded before Dec 2026 (no flag) still move nothing.
    ops.push({ ...ctx(), type: 'companyPayment', source: 'cash', bank: 'cbe', amount: b(1000), syncState: 'synced' });
    expect(companySummary(ops).balance).toBe(before);
    expect(balanceOf(ops, 'wallet:cash')).toBe(b(1000));
  });

  it('opening money and cash refunds follow the same rule', () => {
    const tracked = ok(buildOpening({ company: b(10000), customers: [], wallets: { cash: b(500), cbe: 0, ebirr: 0 }, stock: [], track: true }, ctx()));
    expect(companySummary([tracked]).balance).toBe(b(10000));
    expect(balanceOf([tracked], 'wallet:cash')).toBe(b(500));
    const simple = ok(buildOpening({ company: b(10000), customers: [], wallets: { cash: b(500), cbe: 0, ebirr: 0 }, stock: [] }, ctx()));
    expect(companySummary([simple]).balance).toBe(b(9500));

    const ops = start();
    const ret = ok(buildCustomerReturn({ customerId: 'c1', lines: [{ itemId: 'r', unitName: 'كنتال', qty: 1, unitPrice: b(1000) }], condition: 'good', settle: 'cash', track: true }, items, ops, ctx()));
    ops.push(ret);
    expect(balanceOf(ops, 'wallet:cash')).toBe(-b(1000));
    expect(companySummary(ops).balance).toBe(b(190000));
  });
});
