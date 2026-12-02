import { type Santim } from './money';
import type { OpContext, Result } from './operations';
import { liveOps } from './balances';
import { postingsOf } from './postings';
import { checkGoods } from './goods';
import {
  customerAccount,
  type CollectionOp,
  type GoodsRef,
  type ISODate,
  type Operation,
  type PayDestination,
} from './types';

function checkAmount(amount: Santim, errors: string[]) {
  if (!Number.isInteger(amount) || amount <= 0) errors.push('أدخل مبلغًا صحيحًا أكبر من صفر');
}

function cleanRef(ref?: string) {
  const r = ref?.trim();
  return r ? r : undefined;
}

export interface CollectionDraft {
  customerId: string | null;
  amount: Santim;
  destination: PayDestination | null;
  ref?: string;
  invoiceOpId?: string;
  goods?: GoodsRef;
}

export function buildCollection(d: CollectionDraft, ctx: OpContext): Result<CollectionOp> {
  const errors: string[] = [];
  if (!d.customerId) errors.push('اختر العميل أولًا');
  checkAmount(d.amount, errors);
  checkGoods(d.goods, d.amount, errors);
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      ...ctx,
      type: 'collection',
      customerId: d.customerId!,
      amount: d.amount,
      // Where the money landed no longer matters (it all pays the company); kept for old records.
      destination: d.destination ?? { kind: 'wallet', wallet: 'cash' },
      ref: cleanRef(d.ref),
      invoiceOpId: d.invoiceOpId || undefined,
      ...(d.goods ? { goods: d.goods } : {}),
      syncState: 'local',
    },
  };
}

export interface CustomerActivity {
  balance: Santim;
  lastSale: ISODate | null;
  lastPayment: ISODate | null;
  /** Owes money and paid nothing for more than `lateDays` days. */
  late: boolean;
  daysSincePayment: number | null;
}

function daysBetween(a: ISODate, b: ISODate): number {
  return Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
}

export function customerActivity(ops: Operation[], customerId: string, today: ISODate, lateDays = 7): CustomerActivity {
  const acc = customerAccount(customerId);
  let balance = 0;
  let lastSale: ISODate | null = null;
  let lastPayment: ISODate | null = null;
  let firstDebit: ISODate | null = null;
  for (const op of liveOps(ops)) {
    for (const p of postingsOf(op)) {
      if (p.account !== acc) continue;
      balance += p.debit - p.credit;
      if (p.debit > 0 && (!firstDebit || p.date < firstDebit)) firstDebit = p.date;
      if (op.type === 'sale' && p.debit > 0 && (!lastSale || p.date > lastSale)) lastSale = p.date;
      if (p.credit > 0 && (op.type === 'collection' || op.type === 'sale') && (!lastPayment || p.date > lastPayment)) lastPayment = p.date;
    }
  }
  const since = lastPayment ?? firstDebit;
  const daysSincePayment = since ? daysBetween(since, today) : null;
  return { balance, lastSale, lastPayment, late: balance > 0 && daysSincePayment !== null && daysSincePayment > lateDays, daysSincePayment };
}
