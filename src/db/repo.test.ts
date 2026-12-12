import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { AppDB } from './db';
import { addCustomer, addItem, DomainError, getMoneyTracking, setMoneyTracking, settleWalletsToCompany, replaceCollection, replaceReceive, replaceSale, saveCollection, saveCompanyReturn, saveCompanyReturnDecision, saveReceive, saveSale, saveVoid, stamp } from './repo';
import { loadDemo } from './seed';
import { balanceOf, balances, companySummary, ledger, liveOps, stockByItem } from '../domain/balances';
import { stockValue } from '../domain/units';
import { pendingCompanyReturnsValue } from '../domain/stockOps';

const b = (birr: number) => birr * 100;
let n = 0;
const freshDb = () => new AppDB(`test-${++n}`);

describe('repository', () => {
  it('creation stamps are strictly increasing even within one millisecond', () => {
    const xs = Array.from({ length: 50 }, () => stamp());
    for (let i = 1; i < xs.length; i++) expect(xs[i] > xs[i - 1]).toBe(true);
  });

  it('saves receive and sale atomically and numbers documents', async () => {
    const db = freshDb();
    const oil = await addItem(db, { name: 'زيت', units: [{ name: 'كرتون', factor: 6, lastPrice: b(6300) }, { name: 'حبة', factor: 1, lastPrice: b(1080) }] });
    await saveReceive(db, [{ itemId: oil.id, unitName: 'كرتون', qty: 2, unitPrice: b(6300) }], '2026-10-24');
    const s1 = await saveSale(db, { customerId: null, payMode: 'credit', paid: 0, destination: null, lines: [{ itemId: oil.id, unitName: 'حبة', qty: 3, unitPrice: b(1100) }] }, '2026-10-25');
    expect(s1.tempCustomer?.name).toMatch(/^دين مؤقت D-[A-Z]001$/);
    expect(s1.op.docNo).toMatch(/^[A-Z]-1001$/);

    const ops = await db.operations.toArray();
    expect(stockByItem(ops).get(oil.id)).toBe(9);
    expect(balanceOf(ops, `customer:${s1.op.customerId!}`)).toBe(b(3300));
    expect(companySummary(ops).balance).toBe(b(12600));
    // last price remembered as a suggestion
    expect((await db.items.get(oil.id))!.units[1].lastPrice).toBe(b(1100));
  });

  it('rolls back counters when a sale is rejected', async () => {
    const db = freshDb();
    const sugar = await addItem(db, { name: 'سكر', units: [{ name: 'جونية', factor: 1, lastPrice: b(7400) }] });
    const c = await addCustomer(db, { name: 'عميل' });
    await expect(
      saveSale(db, { customerId: c.id, payMode: 'credit', paid: 0, destination: null, lines: [{ itemId: sugar.id, unitName: 'جونية', qty: 1, unitPrice: b(7400) }] }, '2026-10-25'),
    ).rejects.toBeInstanceOf(DomainError);
    expect(await db.operations.count()).toBe(0);
    expect(await db.meta.get('counter:invoice')).toBeUndefined();
  });

  it('loads consistent demo data', async () => {
    const db = freshDb();
    await loadDemo(db);
    const ops = await db.operations.toArray();
    expect(ops.length).toBeGreaterThan(5);
    const company = companySummary(ops);
    expect(company.unconfirmed).toBe(0);
    expect([...balances(ops).keys()].some((k) => k.startsWith('wallet'))).toBe(false);
    for (const [, qty] of stockByItem(ops)) expect(qty).toBeGreaterThanOrEqual(0);
    expect((await db.customers.toArray()).some((c) => c.temp)).toBe(true);
    // Demo is consistent: what Nabil holds covers the company debt up to small price differences.
    const items = await db.items.toArray();
    const bal = balances(ops);
    let covered = 0;
    for (const it of items) covered += stockValue(it, stockByItem(ops).get(it.id) ?? 0);
    for (const [k, v] of bal) if (k !== 'company') covered += v;
    covered += pendingCompanyReturnsValue(ops);
    expect(Math.abs(company.balance - covered)).toBeLessThan(b(1000));
  });

  it('edits a sale: same number and date, new lines, old one gone from every figure', async () => {
    const db = freshDb();
    const oil = await addItem(db, { name: 'زيت', units: [{ name: 'كرتون', factor: 6, lastPrice: b(6300) }, { name: 'حبة', factor: 1, lastPrice: b(1080) }] });
    const c = await addCustomer(db, { name: 'عم خالد' });
    await saveReceive(db, [{ itemId: oil.id, unitName: 'كرتون', qty: 2, unitPrice: b(6300) }], '2026-11-01');
    // Sold everything; the edit must still be allowed (the old sale's stock comes back first).
    const s1 = await saveSale(db, { customerId: c.id, payMode: 'credit', paid: 0, destination: null, lines: [{ itemId: oil.id, unitName: 'كرتون', qty: 2, unitPrice: b(6300) }] }, '2026-11-02');
    const s2 = await replaceSale(db, s1.op.id, { customerId: c.id, payMode: 'partial', paid: b(5000), destination: null, lines: [{ itemId: oil.id, unitName: 'كرتون', qty: 1, unitPrice: b(6500) }] });
    expect(s2.op.docNo).toBe(s1.op.docNo);
    expect(s2.op.date).toBe('2026-11-02');
    // The date itself can be corrected too.
    const s3 = await replaceSale(db, s2.op.id, { customerId: c.id, payMode: 'partial', paid: b(5000), destination: null, lines: [{ itemId: oil.id, unitName: 'كرتون', qty: 1, unitPrice: b(6500) }] }, '2026-10-30');
    expect(s3.op.date).toBe('2026-10-30');
    expect(s3.op.docNo).toBe(s1.op.docNo);
    const ops = await db.operations.toArray();
    expect(stockByItem(ops).get(oil.id)).toBe(6);
    expect(balanceOf(ops, `customer:${c.id}`)).toBe(b(1500));
    expect(companySummary(ops).balance).toBe(b(12600 - 5000));
    expect(liveOps(ops).filter((o) => o.type === 'sale')).toHaveLength(1);
    expect(ledger(ops, `customer:${c.id}`).rows).toHaveLength(2); // the new invoice and its payment only
    await expect(replaceSale(db, s1.op.id, { customerId: c.id, payMode: 'credit', paid: 0, destination: null, lines: [] })).rejects.toBeInstanceOf(DomainError);
  });

  it('edits a receive and a collection, and deletes anything', async () => {
    const db = freshDb();
    const sugar = await addItem(db, { name: 'سكر', units: [{ name: 'جونية', factor: 1, lastPrice: b(7400) }] });
    const c = await addCustomer(db, { name: 'محمد' });
    const r = await saveReceive(db, [{ itemId: sugar.id, unitName: 'جونية', qty: 4, unitPrice: b(7400) }], '2026-11-01');
    await replaceReceive(db, r.id, [{ itemId: sugar.id, unitName: 'جونية', qty: 5, unitPrice: b(7400) }]);
    await saveSale(db, { customerId: c.id, payMode: 'credit', paid: 0, destination: null, lines: [{ itemId: sugar.id, unitName: 'جونية', qty: 2, unitPrice: b(7600) }] }, '2026-11-02');
    const col = await saveCollection(db, { customerId: c.id, amount: b(7600), destination: null }, '2026-11-03');
    await replaceCollection(db, col.id, { customerId: c.id, amount: b(15200), destination: null });
    let ops = await db.operations.toArray();
    expect(stockByItem(ops).get(sugar.id)).toBe(3);
    expect(balanceOf(ops, `customer:${c.id}`)).toBe(0);
    expect(companySummary(ops).balance).toBe(b(5 * 7400 - 15200));

    // A company return the company already accepted can still be deleted; its decision goes too.
    const rc = await saveCompanyReturn(db, { lines: [{ itemId: sugar.id, unitName: 'جونية', qty: 1, unitPrice: b(7400) }], reason: 'تالف' });
    await saveCompanyReturnDecision(db, rc.id, 'accepted');
    await saveVoid(db, rc.id, '');
    ops = await db.operations.toArray();
    expect(stockByItem(ops).get(sugar.id)).toBe(3);
    expect(companySummary(ops).balance).toBe(b(5 * 7400 - 15200));

    // Deleting the receive is allowed even though the stock goes below zero.
    const live = liveOps(ops).find((o) => o.type === 'receive')!;
    await saveVoid(db, live.id, 'خطأ');
    ops = await db.operations.toArray();
    expect(stockByItem(ops).get(sugar.id)).toBe(-2);
  });

  it('money tracking is a per-profile setting; turning it off can settle what is in the wallets', async () => {
    const db = freshDb();
    expect(await getMoneyTracking(db)).toBe(false);
    await setMoneyTracking(db, true);
    expect(await getMoneyTracking(db)).toBe(true);
    const c = await addCustomer(db, { name: 'زبون' });
    await saveCollection(db, { customerId: c.id, amount: b(3000), destination: { kind: 'wallet', wallet: 'cash' }, track: true }, '2026-12-03');
    await saveCollection(db, { customerId: c.id, amount: b(500), destination: { kind: 'wallet', wallet: 'ebirr' }, track: true }, '2026-12-03');
    let ops = await db.operations.toArray();
    expect(companySummary(ops).balance).toBe(0);
    expect(await settleWalletsToCompany(db, '2026-12-03')).toBe(2);
    ops = await db.operations.toArray();
    expect(balanceOf(ops, 'wallet:cash')).toBe(0);
    expect(balanceOf(ops, 'wallet:ebirr')).toBe(0);
    expect(companySummary(ops)).toEqual({ balance: -b(3500), unconfirmed: 0 });
  });
});
