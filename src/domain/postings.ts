import { lineAmount, type Santim } from './money';
import {
  customerAccount,
  WALLETS,
  type OpLine,
  type Operation,
  type Posting,
  type StockMove,
} from './types';

export function linesTotal(lines: OpLine[]): Santim {
  return lines.reduce((t, l) => t + lineAmount(l.qty, l.unitPrice), 0);
}

/** The single source of truth for how an operation affects money accounts. */
export function postingsOf(op: Operation): Posting[] {
  const base = { opId: op.id, opType: op.type, date: op.date };
  const out: Posting[] = [];
  const dr = (account: Posting['account'], amount: Santim, extra?: Partial<Posting>) => {
    if (amount !== 0) out.push({ ...base, account, debit: amount, credit: 0, ...extra });
  };
  const cr = (account: Posting['account'], amount: Santim, extra?: Partial<Posting>) => {
    if (amount !== 0) out.push({ ...base, account, debit: 0, credit: amount, ...extra });
  };
  // A negative opening balance is a credit balance.
  const signed = (account: Posting['account'], amount: Santim) =>
    amount >= 0 ? dr(account, amount) : cr(account, -amount);

  switch (op.type) {
    case 'receive':
      dr('company', linesTotal(op.lines));
      break;

    case 'sale': {
      const total = linesTotal(op.lines);
      if (op.customerId) {
        dr(customerAccount(op.customerId), total);
        cr(customerAccount(op.customerId), op.paid);
      }
      // Rule (Nov 2026, owner's decision): money Nabil receives counts as paid to the company at once.
      cr('company', op.paid);
      break;
    }

    case 'opening':
      signed('company', op.company);
      for (const c of op.customers) signed(customerAccount(c.customerId), c.balance);
      // Legacy: cash Nabil held at the start counts as already paid to the company.
      for (const w of WALLETS) cr('company', op.wallets?.[w] ?? 0);
      // Opening stock is intentionally NOT posted to the company account (spec rule 8).
      break;

    case 'collection':
      // However the money arrived (cash, Nabil's bank, the company's bank), it pays the company.
      cr(customerAccount(op.customerId), op.amount);
      cr('company', op.amount);
      break;

    case 'transfer':
    case 'companyPayment':
    case 'noticeStatus':
      // Legacy operations from before Nov 2026 (wallets, payments to the company, notices).
      // Collections already reduced the debt, so these no longer move money.
      break;

    case 'customerReturn': {
      const value = linesTotal(op.lines);
      if (op.customerId) cr(customerAccount(op.customerId), value);
      if (op.settle === 'cash') {
        // Cash handed back: the customer's credit is used up immediately.
        if (op.customerId) dr(customerAccount(op.customerId), value);
        dr('company', value); // money given back is no longer "paid" to the company
      }
      break;
    }

    case 'companyReturn':
      // Nothing yet: the debt drops only when the company accepts the return.
      break;

    case 'companyReturnDecision':
      if (op.decision === 'accepted') cr('company', linesTotal(op.lines));
      break;

    case 'stockCount':
      // Stock only (spec): a count never creates a payment, a return or a debt change.
      break;

    case 'void':
      // Exact mirror of the cancelled operation, dated on the day it was cancelled.
      for (const p of postingsOf(op.target)) {
        out.push({ ...base, account: p.account, debit: p.credit, credit: p.debit });
      }
      break;
  }
  return out;
}

export function stockMovesOf(op: Operation): StockMove[] {
  const base = { opId: op.id, opType: op.type, date: op.date };
  switch (op.type) {
    case 'receive':
      return op.lines.map((l) => ({ ...base, itemId: l.itemId, qty: l.qty * l.factor }));
    case 'sale':
      return op.lines.map((l) => ({ ...base, itemId: l.itemId, qty: -l.qty * l.factor }));
    case 'opening':
      return op.stock.filter((s) => s.qty !== 0).map((s) => ({ ...base, itemId: s.itemId, qty: s.qty }));
    case 'customerReturn':
      return op.condition === 'good' ? op.lines.map((l) => ({ ...base, itemId: l.itemId, qty: l.qty * l.factor })) : [];
    case 'companyReturn':
      return op.lines.map((l) => ({ ...base, itemId: l.itemId, qty: -l.qty * l.factor }));
    case 'companyReturnDecision':
      return op.decision === 'rejected' ? op.lines.map((l) => ({ ...base, itemId: l.itemId, qty: l.qty * l.factor })) : [];
    case 'stockCount':
      return op.adjustments
        .filter((a) => a.actual !== a.recorded)
        .map((a) => ({ ...base, itemId: a.itemId, qty: a.actual - a.recorded }));
    case 'void':
      return stockMovesOf(op.target).map((m) => ({ ...base, itemId: m.itemId, qty: -m.qty }));
    case 'collection':
    case 'transfer':
    case 'companyPayment':
    case 'noticeStatus':
      return [];
  }
}
