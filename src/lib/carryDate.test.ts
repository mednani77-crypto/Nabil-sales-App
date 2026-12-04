import { describe, expect, it } from 'vitest';
import type { Operation } from '../domain/types';
import { CARRY_HOURS, carriedDate } from './carryDate';

const TODAY = '2026-12-05';
const NOW = new Date(2026, 11, 5, 20, 0).getTime(); // 8 pm local time
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
let n = 0;
const op = (type: 'sale' | 'collection' | 'receive' | 'transfer', date: string, createdAt: string): Operation =>
  ({ id: `o${++n}`, type, date, createdAt, deviceId: 'd', syncState: 'synced', ...(type === 'collection' || type === 'transfer' ? { amount: 100 } : { lines: [] }) }) as unknown as Operation;

describe('date of a new operation', () => {
  it('is today with nothing entered yet', () => {
    expect(carriedDate([], TODAY, NOW)).toBe(TODAY);
  });

  it('follows the last one ADDED (not the latest date) while entering a past month', () => {
    const ops = [op('sale', '2026-11-28', hoursAgo(1)), op('collection', '2026-11-12', hoursAgo(0.2))];
    expect(carriedDate(ops, TODAY, NOW)).toBe('2026-11-12');
  });

  it('goes back to today after a pause of more than the carry-over time', () => {
    const ops = [op('receive', '2026-11-20', hoursAgo(CARRY_HOURS + 0.5))];
    expect(carriedDate(ops, TODAY, NOW)).toBe(TODAY);
    expect(carriedDate([op('receive', '2026-11-20', hoursAgo(CARRY_HOURS - 0.5))], TODAY, NOW)).toBe('2026-11-20');
  });

  it('ignores deleted operations and operations without a date to pick (opening balances)', () => {
    const sale = op('sale', '2026-11-03', hoursAgo(2));
    const later = op('sale', '2026-11-09', hoursAgo(1));
    const voidIt = { id: 'v1', type: 'void', targetOpId: later.id, reason: 'x', date: TODAY, createdAt: hoursAgo(0.5), deviceId: 'd', syncState: 'synced' } as unknown as Operation;
    const opening = { id: 'op1', type: 'opening', date: TODAY, createdAt: hoursAgo(0.1), deviceId: 'd', syncState: 'synced', company: 0, customers: [], wallets: { cash: 0, cbe: 0, ebirr: 0 }, stock: [] } as unknown as Operation;
    expect(carriedDate([sale, later, voidIt, opening], TODAY, NOW)).toBe('2026-11-03');
    // Every other kind entered with a date carries it (transfers, payments, returns, counts).
    expect(carriedDate([sale, op('transfer', '2026-11-07', hoursAgo(0.1))], TODAY, NOW)).toBe('2026-11-07');
  });

  it('starts on today on a new working day, even if the last one was added a few hours ago', () => {
    const lateLastNight = new Date(2026, 11, 4, 23, 0).toISOString();
    expect(carriedDate([op('sale', '2026-11-30', lateLastNight)], TODAY, new Date(2026, 11, 5, 7, 0).getTime())).toBe(TODAY);
  });

  it('never carries a date after today', () => {
    expect(carriedDate([op('sale', '2026-12-09', hoursAgo(1))], TODAY, NOW)).toBe(TODAY);
  });
});
