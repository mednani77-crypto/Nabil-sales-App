import { stockByItem, uniqueOps, voidedIds } from './balances';
import { checkStock, snapshotLines, type DraftLine, type OpContext, type Result } from './operations';
import { linesTotal } from './postings';
import {
  type CompanyReturnDecisionOp,
  type CompanyReturnOp,
  type CustomerReturnOp,
  type Item,
  type Operation,
  type StockAdjustment,
  type StockCountOp,
  type VoidableOp,
  type VoidOp,
} from './types';

/* ---------------- Customer returns ---------------- */

export interface CustomerReturnDraft {
  customerId: string | null;
  lines: DraftLine[];
  condition: 'good' | 'damaged';
  settle: 'balance' | 'cash';
  invoiceOpId?: string;
  /** Money tracking on: a cash refund comes out of the cash wallet. */
  track?: boolean;
}

export function buildCustomerReturn(
  d: CustomerReturnDraft,
  items: Map<string, Item>,
  _ops: Operation[],
  ctx: OpContext,
): Result<CustomerReturnOp> {
  const r = snapshotLines(d.lines, items);
  if (!r.ok) return r;
  const errors: string[] = [];
  if (d.settle === 'balance' && !d.customerId) errors.push('اختر العميل لخصم المرتجع من رصيده، أو اختر «رد المبلغ نقدًا»');
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: { ...ctx, type: 'customerReturn', customerId: d.customerId, lines: r.value, condition: d.condition, settle: d.settle, invoiceOpId: d.invoiceOpId || undefined, ...(d.track ? { track: true } : {}), syncState: 'local' },
  };
}

/* ---------------- Company returns ---------------- */

export function buildCompanyReturn(
  d: { lines: DraftLine[]; reason: string },
  items: Map<string, Item>,
  ops: Operation[],
  ctx: OpContext & { docNo: string },
): Result<CompanyReturnOp> {
  const r = snapshotLines(d.lines, items);
  if (!r.ok) return r;
  const errors = checkStock(r.value, items, stockByItem(ops));
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: { ...ctx, type: 'companyReturn', lines: r.value, reason: d.reason.trim() || 'تالف', syncState: 'local' } };
}

export type ReturnState = 'pending' | 'accepted' | 'rejected';

export function companyReturnStates(ops: Operation[]): { op: CompanyReturnOp; state: ReturnState; value: number }[] {
  const u = uniqueOps(ops);
  const voided = voidedIds(u);
  const decided = new Map<string, ReturnState>();
  for (const o of u) if (o.type === 'companyReturnDecision') decided.set(o.targetOpId, o.decision);
  return u
    .filter((o): o is CompanyReturnOp => o.type === 'companyReturn' && !voided.has(o.id))
    .map((op) => ({ op, state: decided.get(op.id) ?? 'pending', value: linesTotal(op.lines) }))
    .sort((a, b) => b.op.createdAt.localeCompare(a.op.createdAt));
}

export function pendingCompanyReturnsValue(ops: Operation[]): number {
  return companyReturnStates(ops)
    .filter((r) => r.state === 'pending')
    .reduce((t, r) => t + r.value, 0);
}

export function buildCompanyReturnDecision(
  targetOpId: string,
  decision: 'accepted' | 'rejected',
  ops: Operation[],
  ctx: OpContext,
): Result<CompanyReturnDecisionOp> {
  const st = companyReturnStates(ops).find((r) => r.op.id === targetOpId);
  if (!st) return { ok: false, errors: ['المرتجع غير موجود'] };
  if (st.state !== 'pending') return { ok: false, errors: ['سُجّل قرار الشركة لهذا المرتجع مسبقًا'] };
  return { ok: true, value: { ...ctx, type: 'companyReturnDecision', targetOpId, decision, lines: st.op.lines, syncState: 'local' } };
}

/* ---------------- Stock count ---------------- */

export function buildStockCount(
  counts: { itemId: string; actual: number; reason?: string }[],
  items: Map<string, Item>,
  ops: Operation[],
  ctx: OpContext,
): Result<StockCountOp> {
  const stock = stockByItem(ops);
  const errors: string[] = [];
  const adjustments: StockAdjustment[] = [];
  for (const c of counts) {
    const item = items.get(c.itemId);
    if (!item) continue;
    if (!Number.isInteger(c.actual) || c.actual < 0) {
      errors.push(`«${item.name}»: الكمية الفعلية غير صحيحة`);
      continue;
    }
    const recorded = stock.get(c.itemId) ?? 0;
    if (c.actual !== recorded) adjustments.push({ itemId: item.id, itemName: item.name, recorded, actual: c.actual, reason: c.reason?.trim() || 'خطأ عدّ' });
  }
  if (!errors.length && adjustments.length === 0) errors.push('لا توجد فروقات لحفظها');
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: { ...ctx, type: 'stockCount', adjustments, syncState: 'local' } };
}

/* ---------------- Delete (void) ---------------- */

/** Nabil may delete any operation (owner's decision, Dec 2026). Only a void itself, a notice
 *  status and an operation already deleted cannot be deleted again. */
export function canVoid(op: Operation, ops: Operation[]): string | null {
  if (op.type === 'void' || op.type === 'noticeStatus') return 'هذه العملية لا تُحذف';
  if (voidedIds(ops).has(op.id)) return 'العملية محذوفة مسبقًا';
  return null;
}

/** Operations deleted together with `target`: a company return takes its company decision with it. */
export function dependentsOf(target: Operation, ops: Operation[]): Operation[] {
  if (target.type !== 'companyReturn') return [];
  const voided = voidedIds(ops);
  return uniqueOps(ops).filter((o) => o.type === 'companyReturnDecision' && o.targetOpId === target.id && !voided.has(o.id));
}

/** Delete an operation by appending its void. Never blocked by stock or balances: if stock goes
 *  below zero the truck screen shows it, and Nabil corrects it himself. */
export function buildVoid(targetOpId: string, reason: string, ops: Operation[], ctx: OpContext, replacedBy?: string): Result<VoidOp> {
  const target = uniqueOps(ops).find((o) => o.id === targetOpId);
  if (!target) return { ok: false, errors: ['العملية غير موجودة'] };
  const why = canVoid(target, ops);
  if (why) return { ok: false, errors: [why] };
  return {
    ok: true,
    value: {
      ...ctx,
      type: 'void',
      targetOpId,
      reason: reason.trim() || (replacedBy ? 'تعديل' : 'حذف'),
      target: target as VoidableOp,
      ...(replacedBy ? { replacedBy } : {}),
      syncState: 'local',
    },
  };
}
