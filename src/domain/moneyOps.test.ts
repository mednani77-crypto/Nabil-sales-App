import { describe, expect, it } from 'vitest';
import { balanceOf, balances, companySummary } from './balances';
import { buildCollection, customerActivity } from './moneyOps';
import { buildOpening } from './operations';
import type { Operation } from './types';

const b = (birr: number) => birr * 100;
let n = 0;
const ctx = (date = '2026-10-25') => ({ id: `m${++n}`, date, createdAt: `${date}T08:${String(n % 60).padStart(2, '0')}:00Z`, deviceId: 'dev' });

function start(): Operation[] {
  const r = buildOpening(
    { company: b(100000), customers: [{ customerId: 'c1', balance: b(20000) }], wallets: { cash: b(10000), cbe: b(5000), ebirr: 0 }, stock: [] },
    ctx('2026-10-01'),
  );
  if (!r.ok) throw new Error();
  return [r.value];
}
function ok<T>(r: { ok: true; value: T } | { ok: false; errors: string[] }): T {
  if (!r.ok) throw new Error(r.errors.join());
  return r.value;
}

describe('collections', () => {
  it('money collected lowers the customer debt and the company debt at once (owner rule, Dec 2026)', () => {
    const ops = start(); // company 100,000 − cash held at start 15,000
    expect(companySummary(ops).balance).toBe(b(85000));
    ops.push(ok(buildCollection({ customerId: 'c1', amount: b(5000), destination: null }, ctx())));
    expect(balanceOf(ops, 'customer:c1')).toBe(b(15000));
    expect(companySummary(ops)).toEqual({ balance: b(80000), unconfirmed: 0 });
  });

  it('counts the same however the money arrived (old records with a bank still count once)', () => {
    const ops = start();
    ops.push(ok(buildCollection({ customerId: 'c1', amount: b(8000), destination: { kind: 'company', bank: 'cbe' }, ref: ' FT1 ' }, ctx())));
    ops.push(ok(buildCollection({ customerId: 'c1', amount: b(2000), destination: { kind: 'wallet', wallet: 'ebirr' } }, ctx())));
    expect(balanceOf(ops, 'customer:c1')).toBe(b(10000));
    expect(companySummary(ops).balance).toBe(b(75000));
    expect([...balances(ops).keys()].some((k) => k.startsWith('wallet'))).toBe(false);
  });

  it('allows overpayment, leaving a credit balance for the customer', () => {
    const ops = start();
    ops.push(ok(buildCollection({ customerId: 'c1', amount: b(25000), destination: null }, ctx())));
    expect(balanceOf(ops, 'customer:c1')).toBe(-b(5000));
  });

  it('requires a customer and an amount', () => {
    expect(buildCollection({ customerId: null, amount: b(1), destination: null }, ctx()).ok).toBe(false);
    expect(buildCollection({ customerId: 'c1', amount: 0, destination: null }, ctx()).ok).toBe(false);
    expect(buildCollection({ customerId: 'c1', amount: b(1), destination: null }, ctx()).ok).toBe(true);
  });
});

describe('customer activity', () => {
  it('marks customers late when they owe and have not paid for more than 7 days', () => {
    const ops = start();
    expect(customerActivity(ops, 'c1', '2026-10-25').late).toBe(true);
    ops.push(ok(buildCollection({ customerId: 'c1', amount: b(1000), destination: { kind: 'wallet', wallet: 'cash' } }, ctx('2026-10-22'))));
    const a = customerActivity(ops, 'c1', '2026-10-25');
    expect(a.late).toBe(false);
    expect(a.lastPayment).toBe('2026-10-22');
    expect(a.balance).toBe(b(19000));
  });
});
