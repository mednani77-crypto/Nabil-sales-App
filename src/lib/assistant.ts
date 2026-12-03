import { balanceOf, companySummary, salesOn, stockByItem } from '../domain/balances';
import { goodsPrice } from '../domain/goods';
import { fmtMoney, parseBirr, type Santim } from '../domain/money';
import { customerAccount, type Customer, type Item, type Operation, type PayMode } from '../domain/types';
import { decompose } from '../domain/units';
import { addDaysISO } from './dates';

/* Voice assistant, app side (pure): what is sent to the `assistant` edge function, and how its
 * answer is checked before anything is shown. Claude only proposes; every id must exist here,
 * every number is re-checked, and the normal form opens for Nabil to review and save. */

export type AssistantMethod = 'cash' | 'cbe' | 'ebirr' | 'company';
export type QuestionTopic = 'customer_balance' | 'company_balance' | 'item_stock' | 'sales_today';

export interface AssistantRequest {
  text: string;
  today: string;
  items: { id: string; name: string; units: { name: string; price: number }[] }[];
  customers: { id: string; name: string }[];
}

/** The catalogue Claude matches names against: live items and customers only. */
export function buildRequest(text: string, today: string, items: Item[], customers: Customer[]): AssistantRequest {
  return {
    text: text.trim(),
    today,
    items: items.filter((i) => !i.deleted).map((i) => ({ id: i.id, name: i.name, units: i.units.map((u) => ({ name: u.name, price: u.lastPrice / 100 })) })),
    customers: customers.filter((c) => !c.deleted).map((c) => ({ id: c.id, name: c.name })),
  };
}

/** As the edge function returns it (untrusted). */
export interface RawInterpretation {
  kind?: unknown;
  customerId?: unknown;
  customerName?: unknown;
  lines?: unknown;
  payMode?: unknown;
  paid?: unknown;
  amount?: unknown;
  goods?: unknown;
  method?: unknown;
  date?: unknown;
  question?: unknown;
  unknownItems?: unknown;
  summary?: unknown;
}

export interface LineDraft {
  itemId: string;
  unitName: string;
  qty: number;
  unitPrice: Santim;
  /** Nabil said this price (otherwise it is the usual one). */
  priceSaid: boolean;
}

interface Common {
  summary: string;
  warnings: string[];
}
export type AssistantPlan =
  | (Common & { kind: 'sale'; customerId: string | null; customerName?: string; lines: LineDraft[]; payMode: PayMode; paid: Santim; date: string; method?: AssistantMethod })
  | (Common & { kind: 'collection'; customerId: string | null; customerName?: string; amount: Santim; goods?: Omit<LineDraft, 'priceSaid'>; date: string; method?: AssistantMethod })
  | (Common & { kind: 'receive'; lines: LineDraft[]; date: string })
  | (Common & { kind: 'question'; topic: QuestionTopic; customerId?: string; itemId?: string })
  | (Common & { kind: 'unclear' });

export interface PlanContext {
  items: Map<string, Item>;
  customers: Map<string, Customer>;
  ops: Operation[];
  today: string;
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);

/** Birr number from the model → santim, with the app's own parser (max 2 decimals). */
export function birrToSantim(v: unknown): Santim | null {
  const n = num(v);
  if (n === null || n < 0) return null;
  return parseBirr(n.toFixed(2));
}

/** A quantity that is not whole in the unit said ("نص كنتال") moves to a smaller unit when
 *  that makes it whole; otherwise it cannot be recorded (quantities are whole base units). */
function wholeQty(item: Item, unitName: string, qty: number): { unitName: string; qty: number } | null {
  const unit = item.units.find((u) => u.name === unitName) ?? item.units[0];
  if (Number.isInteger(qty)) return { unitName: unit.name, qty };
  const base = Math.round(qty * unit.factor * 1e6) / 1e6;
  if (!Number.isInteger(base) || base <= 0) return null;
  const u = item.units.find((x) => base % x.factor === 0)!; // the smallest unit has factor 1
  return { unitName: u.name, qty: base / u.factor };
}

function readLine(raw: unknown, ctx: PlanContext, priceFor: (item: Item, unitName: string) => Santim, warnings: string[]): LineDraft | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const item = ctx.items.get(str(r.itemId));
  if (!item || item.deleted) {
    warnings.push('صنف لم أجده في قائمتك — أضفه من شاشة الفاتورة');
    return null;
  }
  const qty = num(r.qty);
  if (qty === null || qty <= 0) {
    warnings.push(`لم أفهم كمية ${item.name}`);
    return null;
  }
  let unitName = str(r.unitName);
  if (!item.units.some((u) => u.name === unitName)) {
    if (unitName) warnings.push(`لا توجد وحدة «${unitName}» لـ${item.name} — استخدمت ${item.units[0].name}`);
    unitName = item.units[0].name;
  }
  const whole = wholeQty(item, unitName, qty);
  if (!whole) {
    warnings.push(`الكمية ${qty} ${unitName} من ${item.name} ليست عددًا صحيحًا — صحّحها في النموذج`);
    return null;
  }
  const said = birrToSantim(r.unitPrice);
  let unitPrice: Santim;
  if (said !== null && said > 0) {
    // A price said for the original unit, carried over if the quantity moved to a smaller unit.
    const from = item.units.find((u) => u.name === unitName)!.factor;
    const to = item.units.find((u) => u.name === whole.unitName)!.factor;
    unitPrice = from === to ? said : Math.round((said * to) / from);
  } else unitPrice = priceFor(item, whole.unitName);
  return { itemId: item.id, unitName: whole.unitName, qty: whole.qty, unitPrice, priceSaid: said !== null && said > 0 };
}

function readDate(v: unknown, today: string, warnings: string[]): string {
  const d = str(v);
  if (!d || d === today) return today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d))) return today;
  if (d > today) {
    warnings.push('التاريخ المفهوم في المستقبل — استخدمت اليوم');
    return today;
  }
  if (d < addDaysISO(today, -366)) {
    warnings.push('التاريخ المفهوم أقدم من سنة — راجعه');
  }
  return d;
}

const METHODS: AssistantMethod[] = ['cash', 'cbe', 'ebirr', 'company'];
const TOPICS: QuestionTopic[] = ['customer_balance', 'company_balance', 'item_stock', 'sales_today'];

/** Check Claude's answer against the app's own data. Unknown ids are dropped, never guessed. */
export function planFrom(raw: RawInterpretation, ctx: PlanContext): AssistantPlan {
  const warnings: string[] = [];
  const summary = str(raw.summary).slice(0, 400);
  const kind = str(raw.kind);

  for (const w of Array.isArray(raw.unknownItems) ? raw.unknownItems : []) {
    const s = str(w);
    if (s) warnings.push(`لا يوجد صنف باسم «${s.slice(0, 40)}» في قائمتك`);
  }

  const cust = ctx.customers.get(str(raw.customerId));
  const customerId = cust && !cust.deleted ? cust.id : null;
  const saidName = str(raw.customerName).slice(0, 60);
  const customerName = !customerId && saidName ? saidName : undefined;
  if (customerName) warnings.push(`«${customerName}» ليس في قائمة العملاء`);
  const method = METHODS.includes(str(raw.method) as AssistantMethod) ? (str(raw.method) as AssistantMethod) : undefined;

  if (kind === 'sale' || kind === 'receive') {
    const who = kind === 'sale' && customerId ? { customerId } : null;
    const priceFor = (item: Item, unitName: string) => (who ? goodsPrice(ctx.ops, item, unitName, who) : (item.units.find((u) => u.name === unitName)?.lastPrice ?? 0));
    const lines = (Array.isArray(raw.lines) ? raw.lines : []).map((l) => readLine(l, ctx, priceFor, warnings)).filter((l): l is LineDraft => l !== null);
    if (!lines.length) warnings.push('لم أفهم الأصناف — أضفها في النموذج');
    const date = readDate(raw.date, ctx.today, warnings);
    if (kind === 'receive') return { kind, lines, date, summary, warnings };

    const said = str(raw.payMode) as PayMode;
    const payMode: PayMode = ['cash', 'credit', 'partial'].includes(said) ? said : customerId || customerName ? 'credit' : 'cash';
    let paid = 0;
    if (payMode === 'partial') {
      paid = birrToSantim(raw.paid) ?? 0;
      if (!paid) warnings.push('لم أفهم المبلغ المدفوع الآن');
    }
    return { kind, customerId, customerName, lines, payMode, paid, date, method, summary, warnings };
  }

  if (kind === 'collection') {
    const date = readDate(raw.date, ctx.today, warnings);
    let goods: Omit<LineDraft, 'priceSaid'> | undefined;
    let amount = 0;
    if (raw.goods && typeof raw.goods === 'object') {
      const who = customerId ? { customerId } : null;
      const line = readLine(raw.goods, ctx, (item, unitName) => (who ? goodsPrice(ctx.ops, item, unitName, who) : (item.units.find((u) => u.name === unitName)?.lastPrice ?? 0)), warnings);
      if (line) {
        goods = { itemId: line.itemId, unitName: line.unitName, qty: line.qty, unitPrice: line.unitPrice };
        amount = line.qty * line.unitPrice;
      }
    }
    if (!goods) amount = birrToSantim(raw.amount) ?? 0;
    if (!amount) warnings.push('لم أفهم المبلغ المستلم');
    if (!customerId && !customerName) warnings.push('لم أفهم من العميل الذي دفع');
    return { kind, customerId, customerName, amount, goods, date, method, summary, warnings };
  }

  if (kind === 'question' && raw.question && typeof raw.question === 'object') {
    const q = raw.question as Record<string, unknown>;
    const topic = str(q.topic) as QuestionTopic;
    if (TOPICS.includes(topic)) {
      const qc = ctx.customers.get(str(q.customerId));
      const qi = ctx.items.get(str(q.itemId));
      return { kind: 'question', topic, customerId: qc?.id ?? customerId ?? undefined, itemId: qi?.id, summary, warnings };
    }
  }

  return { kind: 'unclear', summary: summary || 'لم أفهم ما تريد تسجيله', warnings };
}

/** Answers come from the app's own figures, never from the model. */
export function answerQuestion(plan: Extract<AssistantPlan, { kind: 'question' }>, ctx: PlanContext): string {
  switch (plan.topic) {
    case 'customer_balance': {
      const c = plan.customerId ? ctx.customers.get(plan.customerId) : undefined;
      if (!c) return 'لم أعرف أي عميل تقصد. قل اسمه كما هو في قائمة العملاء.';
      const b = balanceOf(ctx.ops, customerAccount(c.id));
      return b > 0 ? `على ${c.name} ${fmtMoney(b)} بر` : b < 0 ? `لـ${c.name} عندك ${fmtMoney(-b)} بر` : `${c.name} مسدد بالكامل`;
    }
    case 'company_balance':
      return `الباقي عليك لشركة SYSCO: ${fmtMoney(companySummary(ctx.ops).balance)} بر`;
    case 'item_stock': {
      const it = plan.itemId ? ctx.items.get(plan.itemId) : undefined;
      if (!it) return 'لم أعرف أي صنف تقصد.';
      return `باقي في الشاحنة من ${it.name}: ${decompose(it, stockByItem(ctx.ops).get(it.id) ?? 0).label}`;
    }
    case 'sales_today': {
      const s = salesOn(ctx.ops, ctx.today);
      if (!s.count) return 'لم تسجّل أي بيع اليوم بعد';
      return `مبيعات اليوم ${fmtMoney(s.total)} بر في ${s.count} ${s.count === 1 ? 'فاتورة' : 'فواتير'} — نقدًا ${fmtMoney(s.paid)} وآجل ${fmtMoney(s.total - s.paid)}`;
    }
  }
}

/* Hand-off to the forms: a plan waits here under an id passed in the URL (?draft=…). Kept in
 * memory only; reading it does not remove it, so going back and forth keeps the same draft. */
const drafts = new Map<string, { plan: AssistantPlan; saved: boolean }>();
let nextDraft = 1;
export function putDraft(plan: AssistantPlan): string {
  const id = `a${nextDraft++}`;
  drafts.set(id, { plan, saved: false });
  return id;
}
/** The draft for this form, unless it was already saved once (no double entry by going back). */
export function getDraft<K extends AssistantPlan['kind']>(id: string | null, kind: K): Extract<AssistantPlan, { kind: K }> | undefined {
  const d = id ? drafts.get(id) : undefined;
  return d && !d.saved && d.plan.kind === kind ? (d.plan as Extract<AssistantPlan, { kind: K }>) : undefined;
}
export function markDraftSaved(id: string | null) {
  const d = id ? drafts.get(id) : undefined;
  if (d) d.saved = true;
}
export function draftSaved(id: string | null): boolean {
  return Boolean(id && drafts.get(id)?.saved);
}
