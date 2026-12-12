import { buildRedate } from '../domain/redate';
import type { AppDB, Attachment } from './db';
import { buildCompanyReturn, buildCompanyReturnDecision, buildCustomerReturn, buildStockCount, buildVoid, dependentsOf, type CustomerReturnDraft } from '../domain/stockOps';
import { balances, stockByItem } from '../domain/balances';
import { buildCollection, buildCompanyPayment, buildTransfer, type CollectionDraft } from '../domain/moneyOps';
import { buildNoticeStatus } from '../domain/notices';
import {
  buildOpening,
  buildReceive,
  buildSale,
  type DraftLine,
  type OpeningDraft,
  type Result,
  type SaleDraft,
} from '../domain/operations';
import { normaliseUnits } from '../domain/units';
import {
  walletAccount,
  WALLETS,
  type CollectionOp,
  type CompanyBank,
  type CompanyPaymentOp,
  type Customer,
  type GoodsRef,
  type Item,
  type NoticeStatus,
  type Operation,
  type OpLine,
  type ReceiveOp,
  type SaleOp,
  type TransferOp,
  type Unit,
  type VoidOp,
  type WalletKey,
} from '../domain/types';
import { newId, todayISO } from '../lib/dates';
import { isViewOnly } from './profiles';

/** Manager view shows another account's data: nothing may be added or changed there. */
function writable() {
  if (isViewOnly()) throw new DomainError(['هذا الحساب للعرض فقط — لا يمكن الإضافة أو التعديل']);
}

/**
 * Strictly increasing creation timestamps on this device, so two operations saved in the same
 * millisecond (e.g. "sent" then "confirmed") keep their real order.
 */
let lastStamp = 0;
export function stamp(): string {
  const now = Date.now();
  lastStamp = now > lastStamp ? now : lastStamp + 1;
  return new Date(lastStamp).toISOString();
}

export class DomainError extends Error {
  constructor(public errors: string[]) {
    super(errors.join('\n'));
  }
}

function unwrap<T>(r: Result<T>): T {
  if (!r.ok) throw new DomainError(r.errors);
  return r.value;
}

export interface Device {
  id: string;
  code: string;
}

export async function getDevice(db: AppDB): Promise<Device> {
  const row = await db.meta.get('device');
  if (row) return row.value as Device;
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const device: Device = { id: newId(), code: letters[Math.floor(Math.random() * letters.length)] };
  await db.meta.put({ key: 'device', value: device });
  return device;
}

type CounterKind = 'invoice' | 'grn' | 'temp' | 'rc';
const COUNTER_START: Record<CounterKind, number> = { invoice: 1000, grn: 0, temp: 0, rc: 0 };

async function nextCounter(db: AppDB, kind: CounterKind): Promise<number> {
  const key = `counter:${kind}`;
  const row = await db.meta.get(key);
  const next = ((row?.value as number | undefined) ?? COUNTER_START[kind]) + 1;
  await db.meta.put({ key, value: next });
  return next;
}

/** Remember the last price per unit as a suggestion (master data, not history). */
async function rememberPrices(db: AppDB, lines: OpLine[], now: string) {
  for (const l of lines) {
    const item = await db.items.get(l.itemId);
    if (!item) continue;
    const units = item.units.map((u) => (u.name === l.unitName ? { ...u, lastPrice: l.unitPrice } : u));
    await db.items.put({ ...item, units, updatedAt: now });
  }
}

async function itemsMap(db: AppDB) {
  return new Map((await db.items.toArray()).map((i) => [i.id, i]));
}

export async function saveReceive(db: AppDB, lines: DraftLine[], date: string): Promise<ReceiveOp> {
  writable();
  const device = await getDevice(db);
  return db.transaction('rw', db.operations, db.items, db.meta, async () => {
    const seq = await nextCounter(db, 'grn');
    const now = stamp();
    const op = unwrap(
      buildReceive(lines, await itemsMap(db), {
        id: newId(),
        date,
        createdAt: now,
        deviceId: device.id,
        docNo: `GRN-${device.code}${String(seq).padStart(4, '0')}`,
      }),
    );
    await db.operations.add(op);
    await rememberPrices(db, op.lines, now);
    return op;
  });
}

/** Builds and stores a sale (new, or the corrected version of an existing invoice). */
async function storeSale(
  db: AppDB,
  device: Device,
  draft: SaleDraft,
  ops: Operation[],
  meta: { id: string; date: string; docNo: string; createdAt: string },
): Promise<{ op: SaleOp; tempCustomer?: Customer }> {
  const items = await itemsMap(db);
  const stock = stockByItem(ops);
  const tempId = newId();
  const result = buildSale(draft, items, stock, {
    ...meta,
    deviceId: device.id,
    makeTempCustomer: () => ({ id: tempId, name: '', temp: true, createdAt: meta.createdAt, updatedAt: meta.createdAt }),
  });
  const value = unwrap(result);
  if (value.tempCustomer) {
    // The temp code is reserved lazily, only if the sale really needs a temporary debt.
    const tempSeq = await nextCounter(db, 'temp');
    value.tempCustomer.name = `دين مؤقت D-${device.code}${String(tempSeq).padStart(3, '0')}`;
    await db.customers.add(value.tempCustomer);
  }
  await db.operations.add(value.op);
  await rememberPrices(db, value.op.lines, meta.createdAt);
  return value;
}

export async function saveSale(db: AppDB, draft: SaleDraft, date: string): Promise<{ op: SaleOp; tempCustomer?: Customer }> {
  writable();
  const device = await getDevice(db);
  return db.transaction('rw', [db.operations, db.items, db.customers, db.meta], async () => {
    const seq = await nextCounter(db, 'invoice');
    return storeSale(db, device, draft, await db.operations.toArray(), { id: newId(), date, docNo: `${device.code}-${seq}`, createdAt: stamp() });
  });
}

/* ---------- Edit = delete the old operation + save the corrected one (same date and number) ---------- */

async function voidForEdit(db: AppDB, device: Device, oldId: string, newOpId: string): Promise<{ old: Operation; ops: Operation[] }> {
  const ops = await db.operations.toArray();
  const v = unwrap(buildVoid(oldId, 'تعديل', ops, { id: newId(), date: todayISO(), createdAt: stamp(), deviceId: device.id }, newOpId));
  await db.operations.add(v);
  return { old: v.target, ops: [...ops, v] };
}

export async function replaceSale(db: AppDB, oldId: string, draft: SaleDraft, date?: string) {
  writable();
  const device = await getDevice(db);
  return db.transaction('rw', [db.operations, db.items, db.customers, db.meta], async () => {
    const id = newId();
    const { old, ops } = await voidForEdit(db, device, oldId, id);
    if (old.type !== 'sale') throw new DomainError(['هذه ليست فاتورة بيع']);
    return storeSale(db, device, draft, ops, { id, date: date ?? old.date, docNo: old.docNo, createdAt: stamp() });
  });
}

export async function replaceReceive(db: AppDB, oldId: string, lines: DraftLine[], date?: string) {
  writable();
  const device = await getDevice(db);
  return db.transaction('rw', [db.operations, db.items, db.meta], async () => {
    const id = newId();
    const { old } = await voidForEdit(db, device, oldId, id);
    if (old.type !== 'receive') throw new DomainError(['هذا ليس استلام بضاعة']);
    const now = stamp();
    const op = unwrap(buildReceive(lines, await itemsMap(db), { id, date: date ?? old.date, createdAt: now, deviceId: device.id, docNo: old.docNo }));
    await db.operations.add(op);
    await rememberPrices(db, op.lines, now);
    return op;
  });
}

export async function replaceCollection(db: AppDB, oldId: string, draft: CollectionDraft, date?: string) {
  writable();
  const device = await getDevice(db);
  return db.transaction('rw', [db.operations], async () => {
    const id = newId();
    const { old } = await voidForEdit(db, device, oldId, id);
    if (old.type !== 'collection') throw new DomainError(['هذا ليس تحصيلًا']);
    const op = unwrap(buildCollection(draft, { id, date: date ?? old.date, createdAt: stamp(), deviceId: device.id }));
    await db.operations.add(op);
    return op;
  });
}

export async function replaceOpening(db: AppDB, oldId: string, draft: OpeningDraft) {
  writable();
  const device = await getDevice(db);
  return db.transaction('rw', [db.operations], async () => {
    const id = newId();
    const { old } = await voidForEdit(db, device, oldId, id);
    if (old.type !== 'opening') throw new DomainError(['هذه ليست أرصدة افتتاحية']);
    const op = unwrap(buildOpening(draft, { id, date: old.date, createdAt: stamp(), deviceId: device.id }));
    await db.operations.add(op);
    return op;
  });
}

export async function saveOpening(db: AppDB, draft: OpeningDraft, date: string) {
  writable();
  const device = await getDevice(db);
  const op = unwrap(buildOpening(draft, { id: newId(), date, createdAt: stamp(), deviceId: device.id }));
  await db.operations.add(op);
  return op;
}

export interface NewItemInput {
  name: string;
  units: Unit[];
  minStock?: number;
}

export async function addItem(db: AppDB, input: NewItemInput): Promise<Item> {
  writable();
  const name = input.name.trim();
  if (!name) throw new DomainError(['اكتب اسم الصنف']);
  let units: Unit[];
  try {
    units = normaliseUnits(input.units);
  } catch (e) {
    throw new DomainError([(e as Error).message]);
  }
  const dup = await db.items.filter((i) => i.name.trim() === name && !i.deleted).first();
  if (dup) throw new DomainError([`الصنف «${name}» موجود مسبقًا`]);
  const now = stamp();
  const item: Item = { id: newId(), name, units, minStock: input.minStock ?? 0, createdAt: now, updatedAt: now };
  await db.items.add(item);
  return item;
}

export async function addCustomer(db: AppDB, input: { name: string; phone?: string; area?: string }): Promise<Customer> {
  writable();
  const name = input.name.trim();
  if (!name) throw new DomainError(['اكتب اسم العميل']);
  const now = stamp();
  const c: Customer = { id: newId(), name, phone: input.phone?.trim() || undefined, area: input.area?.trim() || undefined, createdAt: now, updatedAt: now };
  await db.customers.add(c);
  return c;
}

export async function renameCustomer(db: AppDB, id: string, name: string) {
  writable();
  const n = name.trim();
  if (!n) throw new DomainError(['اكتب الاسم']);
  await db.customers.update(id, { name: n, temp: false, updatedAt: stamp() });
}

/* ---------- Customers and items: edit and delete (master data, last write wins in sync) ---------- */

export async function updateCustomer(db: AppDB, id: string, input: { name: string; phone?: string; area?: string }) {
  writable();
  const name = input.name.trim();
  if (!name) throw new DomainError(['اكتب اسم العميل']);
  await db.customers.update(id, { name, phone: input.phone?.trim() || undefined, area: input.area?.trim() || undefined, temp: false, updatedAt: stamp() });
}

/** Hides the customer everywhere. Their past operations stay (delete those separately if wanted). */
export async function deleteCustomer(db: AppDB, id: string, deleted = true) {
  writable();
  await db.customers.update(id, { deleted, updatedAt: stamp() });
}

/** Name, alert level and suggested prices. Unit sizes stay fixed: stock is stored in the smallest unit. */
export async function updateItem(db: AppDB, id: string, input: { name: string; minStock: number; prices: Record<string, number> }) {
  writable();
  const name = input.name.trim();
  if (!name) throw new DomainError(['اكتب اسم الصنف']);
  const item = await db.items.get(id);
  if (!item) throw new DomainError(['الصنف غير موجود']);
  const dup = await db.items.filter((i) => i.id !== id && i.name.trim() === name && !i.deleted).first();
  if (dup) throw new DomainError([`الصنف «${name}» موجود مسبقًا`]);
  const units = item.units.map((u) => ({ ...u, lastPrice: input.prices[u.name] ?? u.lastPrice }));
  if (units.some((u) => !Number.isInteger(u.lastPrice) || u.lastPrice < 0)) throw new DomainError(['سعر غير صحيح']);
  await db.items.put({ ...item, name, minStock: Math.max(0, Math.round(input.minStock)), units, updatedAt: stamp() });
}

export async function deleteItem(db: AppDB, id: string, deleted = true) {
  writable();
  await db.items.update(id, { deleted, updatedAt: stamp() });
}

export async function resetAll(db: AppDB) {
  await db.transaction('rw', [db.operations, db.items, db.customers, db.meta, db.attachments], async () => {
    await Promise.all([db.operations.clear(), db.items.clear(), db.customers.clear(), db.attachments.clear()]);
    const device = await db.meta.get('device');
    await db.meta.clear();
    if (device) await db.meta.put(device);
  });
}

/* ---------- Phase 2: money ---------- */

export async function saveCollection(db: AppDB, draft: CollectionDraft, date: string): Promise<CollectionOp> {
  writable();
  const device = await getDevice(db);
  const op = unwrap(buildCollection(draft, { id: newId(), date, createdAt: stamp(), deviceId: device.id }));
  await db.operations.add(op);
  return op;
}

/* ---------- Money tracking (optional, Settings) ---------- */

const TRACK_KEY = 'setting:moneyTracking';

export async function getMoneyTracking(db: AppDB): Promise<boolean> {
  return Boolean((await db.meta.get(TRACK_KEY))?.value);
}

export async function setMoneyTracking(db: AppDB, on: boolean) {
  await db.meta.put({ key: TRACK_KEY, value: on });
}

export async function saveTransfer(db: AppDB, d: { from: WalletKey; to: WalletKey; amount: number }, date: string): Promise<TransferOp> {
  writable();
  const device = await getDevice(db);
  return db.transaction('rw', db.operations, async () => {
    const op = unwrap(buildTransfer(d, balances(await db.operations.toArray()), { id: newId(), date, createdAt: stamp(), deviceId: device.id }));
    await db.operations.add(op);
    return op;
  });
}

export async function saveCompanyPayment(
  db: AppDB,
  d: { source: WalletKey; bank: CompanyBank; amount: number; ref?: string; goods?: GoodsRef },
  date: string,
): Promise<CompanyPaymentOp> {
  writable();
  const device = await getDevice(db);
  return db.transaction('rw', db.operations, async () => {
    const op = unwrap(buildCompanyPayment(d, balances(await db.operations.toArray()), { id: newId(), date, createdAt: stamp(), deviceId: device.id }));
    await db.operations.add(op);
    return op;
  });
}

export async function saveNoticeStatus(db: AppDB, targetOpId: string, status: NoticeStatus) {
  writable();
  const device = await getDevice(db);
  return db.transaction('rw', db.operations, async () => {
    const ops = await db.operations.toArray();
    const op = unwrap(buildNoticeStatus(targetOpId, status, ops, { id: newId(), date: todayISO(), createdAt: stamp(), deviceId: device.id }));
    await db.operations.add(op);
    return op;
  });
}

/** Turning money tracking off while Nabil still holds money in his wallets: count that money as
 *  paid to the company (one confirmed payment per wallet), so nothing is left hidden. */
export async function settleWalletsToCompany(db: AppDB, date: string) {
  writable();
  const device = await getDevice(db);
  return db.transaction('rw', db.operations, async () => {
    const ops = await db.operations.toArray();
    const bal = balances(ops);
    const out: Operation[] = [];
    for (const w of WALLETS) {
      const amount = bal.get(walletAccount(w)) ?? 0;
      if (amount <= 0) continue;
      const pay = unwrap(buildCompanyPayment({ source: w, bank: 'cbe', amount, ref: 'تسوية عند إيقاف تتبع المال' }, bal, { id: newId(), date, createdAt: stamp(), deviceId: device.id }));
      out.push(pay, unwrap(buildNoticeStatus(pay.id, 'confirmed', [...ops, pay], { id: newId(), date, createdAt: stamp(), deviceId: device.id })));
    }
    await db.operations.bulkAdd(out);
    return out.length / 2;
  });
}

export async function addAttachment(db: AppDB, opId: string, blob: Blob) {
  writable();
  const a: Attachment = { id: newId(), opId, blob, mime: blob.type || 'image/jpeg', createdAt: stamp() };
  await db.attachments.add(a);
  return a;
}

export async function latestAttachment(db: AppDB, opId: string): Promise<Attachment | undefined> {
  const list = await db.attachments.where('opId').equals(opId).sortBy('createdAt');
  return list[list.length - 1];
}

/* ---------- Phase 4: returns, stock count, void ---------- */

async function ctxFor(db: AppDB, date = todayISO()) {
  const device = await getDevice(db);
  return { device, ctx: { id: newId(), date, createdAt: stamp(), deviceId: device.id } };
}

export async function saveCustomerReturn(db: AppDB, d: CustomerReturnDraft, date?: string) {
  writable();
  const { ctx } = await ctxFor(db, date);
  return db.transaction('rw', [db.operations, db.items], async () => {
    const op = unwrap(buildCustomerReturn(d, await itemsMap(db), await db.operations.toArray(), ctx));
    await db.operations.add(op);
    return op;
  });
}

export async function saveCompanyReturn(db: AppDB, d: { lines: DraftLine[]; reason: string }, date?: string) {
  writable();
  const { device, ctx } = await ctxFor(db, date);
  return db.transaction('rw', [db.operations, db.items, db.meta], async () => {
    const seq = await nextCounter(db, 'rc');
    const op = unwrap(buildCompanyReturn(d, await itemsMap(db), await db.operations.toArray(), { ...ctx, docNo: `RC-${device.code}${String(seq).padStart(4, '0')}` }));
    await db.operations.add(op);
    return op;
  });
}

export async function saveCompanyReturnDecision(db: AppDB, targetOpId: string, decision: 'accepted' | 'rejected') {
  writable();
  const { ctx } = await ctxFor(db);
  return db.transaction('rw', db.operations, async () => {
    const op = unwrap(buildCompanyReturnDecision(targetOpId, decision, await db.operations.toArray(), ctx));
    await db.operations.add(op);
    return op;
  });
}

export async function saveStockCount(db: AppDB, counts: { itemId: string; actual: number; reason?: string }[], date?: string) {
  writable();
  const { ctx } = await ctxFor(db, date);
  return db.transaction('rw', [db.operations, db.items], async () => {
    const op = unwrap(buildStockCount(counts, await itemsMap(db), await db.operations.toArray(), ctx));
    await db.operations.add(op);
    return op;
  });
}

/** Move a saved operation to another date (void + identical copy; see domain/redate). The photo of
 *  a bank transfer stays with it. Returns the operation as it now is. */
export async function changeOpDate(db: AppDB, opId: string, date: string): Promise<Operation> {
  writable();
  const device = await getDevice(db);
  return db.transaction('rw', [db.operations, db.attachments], async () => {
    const ops = await db.operations.toArray();
    const out = unwrap(buildRedate(opId, date, todayISO(), ops, () => ({ id: newId(), date: todayISO(), createdAt: stamp(), deviceId: device.id })));
    await db.operations.bulkAdd(out);
    const moved = out.find((o) => o.type !== 'void' && o.type !== 'noticeStatus' && o.type !== 'companyReturnDecision')!;
    for (const a of await db.attachments.where('opId').equals(opId).toArray()) await db.attachments.add({ ...a, id: newId(), opId: moved.id });
    return moved;
  });
}

/** Delete an operation (a void is appended; nothing is ever erased, so sync stays safe).
 *  A company return takes its company decision with it. */
export async function saveVoid(db: AppDB, targetOpId: string, reason: string) {
  writable();
  const device = await getDevice(db);
  return db.transaction('rw', [db.operations], async () => {
    const ops = await db.operations.toArray();
    const target = ops.find((o) => o.id === targetOpId);
    const ctx = () => ({ id: newId(), date: todayISO(), createdAt: stamp(), deviceId: device.id });
    const out: VoidOp[] = [];
    for (const d of target ? dependentsOf(target, ops) : []) {
      const v = unwrap(buildVoid(d.id, reason, ops, ctx()));
      ops.push(v);
      out.push(v);
    }
    const v = unwrap(buildVoid(targetOpId, reason, ops, ctx()));
    out.push(v);
    await db.operations.bulkAdd(out);
    return v;
  });
}
