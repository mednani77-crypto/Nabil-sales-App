import { balanceOf, companySummary, liveOps, salesOn, stockByItem } from '../domain/balances';
import { goodsPrice } from '../domain/goods';
import { fmtMoney, parseBirr, type Santim } from '../domain/money';
import { customerActivity } from '../domain/moneyOps';
import { noticeCounts, notices } from '../domain/notices';
import { linesTotal } from '../domain/postings';
import { COMPANY_BANKS, customerAccount, walletAccount, WALLETS, type CompanyBank, type Customer, type Item, type Operation, type PayMode, type WalletKey } from '../domain/types';
import { decompose } from '../domain/units';
import { addDaysISO } from './dates';

/* Voice assistant, app side (pure): what is sent to the `assistant` edge function, and how its
 * answer is checked before anything is shown. Claude only proposes; every id must exist here,
 * every number is re-checked, and the normal form opens for Nabil to review and save. */

export type AssistantMethod = 'cash' | 'cbe' | 'ebirr' | 'company';
export type QuestionTopic = 'customer_balance' | 'company_balance' | 'item_stock' | 'sales_today' | 'received_today' | 'wallets' | 'notices_pending' | 'late_customers';
export type OpenTarget = 'customer' | 'statement' | 'customers' | 'invoices' | 'operation' | 'truck' | 'item' | 'company' | 'money' | 'notices' | 'reports' | 'returns' | 'count' | 'opening' | 'settings' | 'home';

const WALLET_NAME: Record<WalletKey, string> = { cash: 'النقد في اليد', cbe: 'CBE الشخصي', ebirr: 'Ebirr الشخصي' };
const BANK_NAME: Record<CompanyBank, string> = { cbe: 'CBE', ebirr: 'Ebirr', abyssinia: 'Abyssinia', awash: 'Awash' };
const TYPE_NAME: Partial<Record<Operation['type'], string>> = {
  sale: 'بيع',
  receive: 'استلام',
  collection: 'تحصيل',
  transfer: 'تحويل',
  companyPayment: 'سداد للشركة',
  customerReturn: 'مرتجع عميل',
  companyReturn: 'مرتجع للشركة',
  stockCount: 'جرد',
  opening: 'أرصدة افتتاحية',
};

export interface AssistantRequest {
  text: string;
  today: string;
  tracking: boolean;
  items: { id: string; name: string; units: { name: string; price: number }[] }[];
  customers: { id: string; name: string }[];
  /** Bank notices still open (money tracking), newest first. */
  notices: { id: string; date: string; amount: number; from: string; bank: string; status: string }[];
  /** Recent operations, newest first, so he can say "open / edit / delete the last invoice". */
  recent: { id: string; type: string; docNo?: string; date: string; customer?: string; amount?: number }[];
}

const birr = (s: Santim) => s / 100; // display figure for the model only, never stored

/** What Claude matches his words against: live items, customers, open notices, recent operations. */
export function buildRequest(text: string, today: string, items: Item[], customers: Customer[], ops: Operation[] = [], tracking = false): AssistantRequest {
  const cname = new Map(customers.map((c) => [c.id, c.name]));
  const opAmount = (o: Operation): Santim | undefined => {
    switch (o.type) {
      case 'sale':
      case 'receive':
      case 'customerReturn':
      case 'companyReturn':
        return linesTotal(o.lines);
      case 'collection':
      case 'transfer':
      case 'companyPayment':
        return o.amount;
      default:
        return undefined;
    }
  };
  const recent = liveOps(ops)
    .filter((o) => TYPE_NAME[o.type])
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 40)
    .map((o) => {
      const cust = 'customerId' in o && o.customerId ? cname.get(o.customerId) : undefined;
      const amount = opAmount(o);
      return { id: o.id, type: TYPE_NAME[o.type]!, docNo: 'docNo' in o ? o.docNo : undefined, date: o.date, customer: cust, amount: amount === undefined ? undefined : birr(amount) };
    });
  const open = notices(ops)
    .filter((n) => n.status !== 'confirmed')
    .slice(0, 25)
    .map((n) => ({
      id: n.op.id,
      date: n.date,
      amount: birr(n.amount),
      from: n.from.kind === 'wallet' ? WALLET_NAME[n.from.wallet] : n.from.customerId ? cname.get(n.from.customerId) ?? 'عميل' : 'بيع نقدي',
      bank: BANK_NAME[n.bank],
      status: n.status === 'recorded' ? 'not sent yet' : 'sent, waiting for the company',
    }));
  return {
    text: text.trim(),
    today,
    tracking,
    items: items.filter((i) => !i.deleted).map((i) => ({ id: i.id, name: i.name, units: i.units.map((u) => ({ name: u.name, price: birr(u.lastPrice) })) })),
    customers: customers.filter((c) => !c.deleted).map((c) => ({ id: c.id, name: c.name })),
    notices: open,
    recent,
  };
}

/** As the edge function returns it (untrusted). */
export type RawInterpretation = Record<string, unknown>;

export interface LineDraft {
  itemId: string;
  unitName: string;
  qty: number;
  unitPrice: Santim;
  /** Nabil said this price (otherwise it is the usual one). */
  priceSaid: boolean;
}
export type GoodsDraft = Omit<LineDraft, 'priceSaid'>;

interface Common {
  summary: string;
  warnings: string[];
  /** The operation exists only with money tracking on (Settings). */
  needsTracking?: boolean;
}
export type AssistantPlan =
  | (Common & { kind: 'sale'; customerId: string | null; customerName?: string; lines: LineDraft[]; payMode: PayMode; paid: Santim; date: string; method?: AssistantMethod; bank?: CompanyBank; ref?: string })
  | (Common & { kind: 'collection'; customerId: string | null; customerName?: string; amount: Santim; goods?: GoodsDraft; date: string; method?: AssistantMethod; bank?: CompanyBank; ref?: string })
  | (Common & { kind: 'receive'; lines: LineDraft[]; date: string })
  | (Common & { kind: 'transfer'; from: WalletKey; to: WalletKey; amount: Santim })
  | (Common & { kind: 'companyPayment'; source: WalletKey; bank: CompanyBank; amount: Santim; goods?: GoodsDraft; ref?: string })
  | (Common & { kind: 'customerReturn'; customerId: string | null; customerName?: string; lines: LineDraft[]; condition: 'good' | 'damaged'; settle: 'balance' | 'cash' })
  | (Common & { kind: 'companyReturn'; lines: LineDraft[]; reason: string })
  | (Common & { kind: 'stockCount'; counts: { itemId: string; actual: number }[] })
  | (Common & { kind: 'noticeStatus'; noticeIds: string[]; status: 'sent' | 'confirmed' })
  | (Common & { kind: 'newCustomer'; name: string; phone?: string; area?: string })
  | (Common & { kind: 'open'; path: string; label: string })
  | (Common & { kind: 'question'; topic: QuestionTopic; customerId?: string; itemId?: string })
  | (Common & { kind: 'unclear' });

export interface PlanContext {
  items: Map<string, Item>;
  customers: Map<string, Customer>;
  ops: Operation[];
  today: string;
  tracking?: boolean;
  /** Date of an operation when none was said (the carried-over date, see lib/carryDate). */
  defaultDate?: string;
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const oneOf = <T extends string>(v: unknown, list: readonly T[]): T | undefined => (list.includes(str(v) as T) ? (str(v) as T) : undefined);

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

type PriceFor = (item: Item, unitName: string) => Santim;
const usualPrice: PriceFor = (item, unitName) => item.units.find((u) => u.name === unitName)?.lastPrice ?? 0;

function readLine(raw: unknown, ctx: PlanContext, priceFor: PriceFor, warnings: string[]): LineDraft | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const item = ctx.items.get(str(r.itemId));
  if (!item || item.deleted) {
    warnings.push('صنف لم أجده في قائمتك — أضفه من النموذج');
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

function readLines(raw: unknown, ctx: PlanContext, priceFor: PriceFor, warnings: string[]): LineDraft[] {
  const lines = (Array.isArray(raw) ? raw : []).map((l) => readLine(l, ctx, priceFor, warnings)).filter((l): l is LineDraft => l !== null);
  if (!lines.length) warnings.push('لم أفهم الأصناف — أضفها في النموذج');
  return lines;
}

function readDate(v: unknown, today: string, warnings: string[], fallback = today): string {
  const d = str(v);
  if (!d) return fallback;
  if (d === today) return today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d))) return today;
  if (d > today) {
    warnings.push('التاريخ المفهوم في المستقبل — استخدمت اليوم');
    return today;
  }
  if (d < addDaysISO(today, -366)) warnings.push('التاريخ المفهوم أقدم من سنة — راجعه');
  return d;
}

const METHODS: AssistantMethod[] = ['cash', 'cbe', 'ebirr', 'company'];
const TOPICS: QuestionTopic[] = ['customer_balance', 'company_balance', 'item_stock', 'sales_today', 'received_today', 'wallets', 'notices_pending', 'late_customers'];
const TARGETS: OpenTarget[] = ['customer', 'statement', 'customers', 'invoices', 'operation', 'truck', 'item', 'company', 'money', 'notices', 'reports', 'returns', 'count', 'opening', 'settings', 'home'];
const NEEDS_TRACKING = 'هذه العملية تعمل عند تفعيل «تتبع المال» من الإعدادات';

/** Where an "open" request goes. Edit and delete open the screens that already do it safely. */
export function openPath(target: OpenTarget, ids: { customerId?: string; itemId?: string; op?: Operation }, action: 'view' | 'edit' | 'delete', ctx: PlanContext): { path: string; label: string } | null {
  const c = ids.customerId ? ctx.customers.get(ids.customerId) : undefined;
  const it = ids.itemId ? ctx.items.get(ids.itemId) : undefined;
  switch (target) {
    case 'customer':
      return c ? { path: `/customers/${c.id}`, label: `صفحة ${c.name}` } : { path: '/customers', label: 'قائمة العملاء' };
    case 'statement':
      return { path: `/reports?acct=${c ? c.id : 'company'}`, label: c ? `كشف حساب ${c.name}` : 'كشف حساب الشركة' };
    case 'customers':
      return { path: '/customers', label: 'قائمة العملاء' };
    case 'invoices':
      return { path: '/invoices', label: 'الفواتير' };
    case 'operation': {
      const op = ids.op;
      if (!op) return null;
      const name = `${TYPE_NAME[op.type] ?? 'العملية'}${'docNo' in op ? ` ${op.docNo}` : ''}`;
      const editPath = op.type === 'sale' ? '/sale' : op.type === 'collection' ? '/collect' : op.type === 'receive' ? '/receive' : op.type === 'opening' ? '/opening' : null;
      if (action === 'edit' && editPath) return { path: `${editPath}?edit=${op.id}`, label: `تعديل ${name}` };
      return { path: op.type === 'sale' ? `/invoices/${op.id}` : `/op/${op.id}`, label: action === 'delete' ? `${name} — زر الحذف أسفل الصفحة` : name };
    }
    case 'truck':
      return { path: '/truck', label: 'الشاحنة' };
    case 'item':
      return it ? { path: `/truck/${it.id}`, label: `حركة ${it.name}` } : { path: '/truck', label: 'الشاحنة' };
    case 'company':
      return { path: '/company', label: 'حساب الشركة' };
    case 'money':
      return { path: '/money', label: ctx.tracking ? 'المال والمحافظ' : 'حساب الشركة' };
    case 'notices':
      return { path: '/notices', label: 'الإشعارات البنكية' };
    case 'reports':
      return { path: '/reports?tab=reports', label: 'التقارير و Excel' };
    case 'returns':
      return { path: '/returns', label: 'المرتجعات' };
    case 'count':
      return { path: '/count', label: 'جرد الشاحنة' };
    case 'opening':
      return { path: '/opening', label: 'الأرصدة الافتتاحية' };
    case 'settings':
      return { path: '/settings', label: 'الإعدادات' };
    case 'home':
      return { path: '/', label: 'الرئيسية' };
  }
}

/** Check Claude's answer against the app's own data. Unknown ids are dropped, never guessed. */
export function planFrom(raw: RawInterpretation, ctx: PlanContext): AssistantPlan {
  const warnings: string[] = [];
  const summary = str(raw.summary).slice(0, 400);
  const kind = str(raw.kind);
  const tracking = Boolean(ctx.tracking);

  for (const w of Array.isArray(raw.unknownItems) ? raw.unknownItems : []) {
    const s = str(w);
    if (s) warnings.push(`لا يوجد صنف باسم «${s.slice(0, 40)}» في قائمتك`);
  }

  const cust = ctx.customers.get(str(raw.customerId));
  const customerId = cust && !cust.deleted ? cust.id : null;
  const saidName = str(raw.customerName).slice(0, 60);
  const customerName = !customerId && saidName ? saidName : undefined;
  const namedCustomer = kind === 'sale' || kind === 'collection' || kind === 'customerReturn';
  if (customerName && namedCustomer) warnings.push(`«${customerName}» ليس في قائمة العملاء`);
  const method = oneOf(raw.method, METHODS);
  const bank = oneOf(raw.bank, COMPANY_BANKS);
  const ref = str(raw.ref).slice(0, 40) || undefined;
  const who = customerId ? { customerId } : null;
  const customerPrice: PriceFor = (item, unitName) => (who ? goodsPrice(ctx.ops, item, unitName, who) : usualPrice(item, unitName));
  const moneyWhere = () => {
    if (method && !tracking) warnings.push('تتبع المال غير مفعّل: المبلغ يُخصم من دين الشركة مباشرة');
  };

  switch (kind) {
    case 'sale': {
      const lines = readLines(raw.lines, ctx, customerPrice, warnings);
      const date = readDate(raw.date, ctx.today, warnings, ctx.defaultDate);
      const payMode: PayMode = oneOf(raw.payMode, ['cash', 'credit', 'partial'] as const) ?? (customerId || customerName ? 'credit' : 'cash');
      let paid = 0;
      if (payMode === 'partial') {
        paid = birrToSantim(raw.paid) ?? 0;
        if (!paid) warnings.push('لم أفهم المبلغ المدفوع الآن');
      }
      if (payMode !== 'credit') moneyWhere();
      return { kind, customerId, customerName, lines, payMode, paid, date, method, bank, ref, summary, warnings };
    }
    case 'receive': {
      const lines = readLines(raw.lines, ctx, usualPrice, warnings);
      return { kind, lines, date: readDate(raw.date, ctx.today, warnings, ctx.defaultDate), summary, warnings };
    }
    case 'collection': {
      const date = readDate(raw.date, ctx.today, warnings, ctx.defaultDate);
      let goods: GoodsDraft | undefined;
      let amount = 0;
      if (raw.goods && typeof raw.goods === 'object') {
        const line = readLine(raw.goods, ctx, customerPrice, warnings);
        if (line) {
          goods = { itemId: line.itemId, unitName: line.unitName, qty: line.qty, unitPrice: line.unitPrice };
          amount = line.qty * line.unitPrice;
        }
      }
      if (!goods) amount = birrToSantim(raw.amount) ?? 0;
      if (!amount) warnings.push('لم أفهم المبلغ المستلم');
      if (!customerId && !customerName) warnings.push('لم أفهم من العميل الذي دفع');
      moneyWhere();
      return { kind, customerId, customerName, amount, goods, date, method, bank, ref, summary, warnings };
    }
    case 'transfer': {
      const from = oneOf(raw.from, WALLETS) ?? 'cash';
      const to = oneOf(raw.to, WALLETS) ?? (from === 'cash' ? 'cbe' : 'cash');
      const amount = birrToSantim(raw.amount) ?? 0;
      if (from === to) warnings.push('اختر محفظتين مختلفتين');
      if (!amount) warnings.push('لم أفهم المبلغ');
      if (!tracking) warnings.push(NEEDS_TRACKING);
      return { kind, from, to, amount, summary, warnings, needsTracking: !tracking };
    }
    case 'companyPayment': {
      const source = oneOf(raw.from, WALLETS) ?? oneOf(raw.source, WALLETS) ?? 'cash';
      let goods: GoodsDraft | undefined;
      let amount = 0;
      if (raw.goods && typeof raw.goods === 'object') {
        const line = readLine(raw.goods, ctx, (item, unitName) => goodsPrice(ctx.ops, item, unitName, 'company'), warnings);
        if (line) {
          goods = { itemId: line.itemId, unitName: line.unitName, qty: line.qty, unitPrice: line.unitPrice };
          amount = line.qty * line.unitPrice;
        }
      }
      if (!goods) amount = birrToSantim(raw.amount) ?? 0;
      if (!amount) warnings.push('لم أفهم المبلغ');
      if (!tracking) warnings.push(NEEDS_TRACKING);
      return { kind, source, bank: bank ?? 'cbe', amount, goods, ref, summary, warnings, needsTracking: !tracking };
    }
    case 'customerReturn': {
      const lines = readLines(raw.lines, ctx, customerPrice, warnings);
      const condition = oneOf(raw.condition, ['good', 'damaged'] as const) ?? 'good';
      const settle = oneOf(raw.settle, ['balance', 'cash'] as const) ?? (customerId ? 'balance' : 'cash');
      return { kind, customerId, customerName, lines, condition, settle: !customerId && settle === 'balance' ? 'cash' : settle, summary, warnings };
    }
    case 'companyReturn': {
      const lines = readLines(raw.lines, ctx, usualPrice, warnings);
      return { kind, lines, reason: str(raw.reason).slice(0, 60) || 'تالف', summary, warnings };
    }
    case 'stockCount': {
      const base = new Map<string, number>();
      for (const c of Array.isArray(raw.counts) ? raw.counts : []) {
        if (!c || typeof c !== 'object') continue;
        const r = c as Record<string, unknown>;
        const item = ctx.items.get(str(r.itemId));
        const qty = num(r.qty);
        if (!item || item.deleted || qty === null || qty < 0) {
          warnings.push('عدد لم أفهمه في الجرد — راجعه في الشاشة');
          continue;
        }
        const unit = item.units.find((u) => u.name === str(r.unitName)) ?? item.units[0];
        const b = Math.round(qty * unit.factor * 1e6) / 1e6;
        if (!Number.isInteger(b)) {
          warnings.push(`عدد ${item.name} ليس عددًا صحيحًا — راجعه في الشاشة`);
          continue;
        }
        base.set(item.id, (base.get(item.id) ?? 0) + b);
      }
      const counts = [...base].map(([itemId, actual]) => ({ itemId, actual }));
      if (!counts.length) warnings.push('لم أفهم الأعداد — أدخلها في شاشة الجرد');
      return { kind, counts, summary, warnings };
    }
    case 'noticeStatus': {
      const open = new Map(notices(ctx.ops).map((n) => [n.op.id, n]));
      const status = oneOf(raw.noticeStatus, ['sent', 'confirmed'] as const) ?? 'sent';
      const ids = (Array.isArray(raw.noticeIds) ? raw.noticeIds : []).map(str).filter((id, i, a) => open.has(id) && a.indexOf(id) === i);
      const noticeIds = ids.filter((id) => {
        const s = open.get(id)!.status;
        return status === 'sent' ? s === 'recorded' : s !== 'confirmed';
      });
      if (!noticeIds.length) warnings.push(ids.length ? 'هذه الإشعارات بهذه الحالة مسبقًا' : 'لم أعرف أي إشعار تقصد — افتح شاشة الإشعارات');
      if (!tracking && !open.size) warnings.push(NEEDS_TRACKING);
      return { kind, noticeIds, status, summary, warnings, needsTracking: !tracking && !open.size };
    }
    case 'newCustomer': {
      const name = (saidName || str(raw.name)).slice(0, 60);
      if (!name) return { kind: 'unclear', summary: summary || 'لم أفهم اسم العميل الجديد', warnings };
      const exists = [...ctx.customers.values()].find((c) => !c.deleted && c.name === name);
      if (exists) warnings.push(`يوجد عميل باسم «${name}» مسبقًا`);
      return { kind, name, phone: str(raw.phone).slice(0, 30) || undefined, area: str(raw.area).slice(0, 40) || undefined, summary, warnings };
    }
    case 'open': {
      const target = oneOf(raw.target, TARGETS);
      const wanted = str(raw.opId);
      const op = wanted ? liveOps(ctx.ops).find((o) => o.id === wanted) : undefined;
      const action = oneOf(raw.action, ['view', 'edit', 'delete'] as const) ?? 'view';
      const dest = target ? openPath(target, { customerId: customerId ?? undefined, itemId: str(raw.itemId), op }, action, ctx) : null;
      if (!dest) return { kind: 'unclear', summary: summary || 'لم أعرف أي صفحة أو عملية تقصد', warnings };
      return { kind, path: dest.path, label: dest.label, summary, warnings };
    }
    case 'question': {
      const q = raw.question && typeof raw.question === 'object' ? (raw.question as Record<string, unknown>) : raw;
      const topic = oneOf(q.topic, TOPICS);
      if (!topic) break;
      const qc = ctx.customers.get(str(q.customerId));
      const qi = ctx.items.get(str(q.itemId));
      return { kind: 'question', topic, customerId: qc?.id ?? customerId ?? undefined, itemId: qi?.id ?? (ctx.items.get(str(raw.itemId))?.id), summary, warnings };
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
    case 'received_today': {
      let total = 0;
      for (const o of liveOps(ctx.ops)) {
        if (o.date !== ctx.today) continue;
        if (o.type === 'sale') total += o.paid;
        if (o.type === 'collection') total += o.amount;
      }
      return total ? `استلمت اليوم من العملاء ${fmtMoney(total)} بر` : 'لم تستلم أي مبلغ من العملاء اليوم';
    }
    case 'wallets': {
      const parts = WALLETS.map((w) => `${WALLET_NAME[w]} ${fmtMoney(balanceOf(ctx.ops, walletAccount(w)))}`);
      const total = WALLETS.reduce((t, w) => t + balanceOf(ctx.ops, walletAccount(w)), 0);
      if (!ctx.tracking && !total) return 'تتبع المال غير مفعّل: كل ما تستلمه يُخصم من دين الشركة مباشرة.';
      return `معك ${fmtMoney(total)} بر — ${parts.join('، ')}`;
    }
    case 'notices_pending': {
      const c = noticeCounts(ctx.ops);
      if (!c.recorded && !c.sent) return 'لا توجد إشعارات معلّقة';
      return `إشعارات لم تُرسل: ${c.recorded} · بانتظار تأكيد الشركة: ${c.sent}`;
    }
    case 'late_customers': {
      const late = [...ctx.customers.values()].filter((c) => !c.deleted && customerActivity(ctx.ops, c.id, ctx.today).late);
      return late.length ? `متأخرون في السداد: ${late.map((c) => c.name).join('، ')}` : 'لا يوجد عملاء متأخرون';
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

/** Form path for a plan that opens a form. */
export const FORM_PATH: Partial<Record<AssistantPlan['kind'], string>> = {
  sale: '/sale',
  collection: '/collect',
  receive: '/receive',
  transfer: '/transfer',
  companyPayment: '/pay',
  customerReturn: '/returns',
  companyReturn: '/returns?tab=co',
  stockCount: '/count',
};
