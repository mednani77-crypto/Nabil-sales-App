import { allPostings, ledger, liveOps, stockByItem } from '../domain/balances';
import { notices } from '../domain/notices';
import { BANK_LABEL, WALLET_LABEL } from './labels';
import { customerActivity } from '../domain/moneyOps';
import { linesTotal } from '../domain/postings';
import { decompose, stockValue } from '../domain/units';
import type { Customer, Item, Operation, SaleOp, WalletKey } from '../domain/types';
import { describePosting } from './describe';
import { fmtDateDMY } from './statement';

const birr = (s: number) => Math.round(s) / 100;
const inRange = (d: string, from: string, to: string) => d >= from && d <= to;

/** All report tables for a period, as rows (first row = header). Used for Excel and on-screen reports. */
export function reportTables(ops: Operation[], items: Item[], customers: Customer[], from: string, to: string, today: string) {
  const cmap = new Map(customers.map((c) => [c.id, c]));
  const byId = new Map(ops.map((o) => [o.id, o]));
  const live = liveOps(ops); // deleted operations are left out entirely
  const cname = (id: string | null) => (id ? cmap.get(id)?.name ?? '' : 'نقدي – بدون عميل');

  const co = ledger(ops, 'company', from, to);
  const company: (string | number)[][] = [
    ['التاريخ', 'البيان', 'أخذت (مدين)', 'سدّدت (دائن)', 'الرصيد'],
    ['', 'الرصيد المرحّل من قبل الفترة', '', '', birr(co.carried)],
    ...co.rows.map((r) => [fmtDateDMY(r.posting.date), describePosting(r.posting, byId.get(r.posting.opId), cmap), birr(r.posting.debit), birr(r.posting.credit), birr(r.balance)]),
  ];

  const custRows: (string | number)[][] = [['العميل', 'الهاتف', 'الرصيد (موجب = عليه)', 'آخر بيع', 'آخر تحصيل', 'متأخر']];
  for (const c of customers) {
    const a = customerActivity(ops, c.id, today);
    custRows.push([c.name, c.phone ?? '', birr(a.balance), a.lastSale ? fmtDateDMY(a.lastSale) : '', a.lastPayment ? fmtDateDMY(a.lastPayment) : '', a.late ? 'نعم' : '']);
  }

  const sales = live.filter((o): o is SaleOp => o.type === 'sale' && inRange(o.date, from, to)).sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt));
  const salesRows: (string | number)[][] = [['التاريخ', 'الفاتورة', 'العميل', 'الصنف', 'الوحدة', 'الكمية', 'السعر', 'إجمالي السطر', 'إجمالي الفاتورة', 'المدفوع']];
  for (const s of sales) {
    s.lines.forEach((l, i) =>
      salesRows.push([fmtDateDMY(s.date), s.docNo, cname(s.customerId), l.itemName, l.unitName, l.qty, birr(l.unitPrice), birr(l.qty * l.unitPrice), i === 0 ? birr(linesTotal(s.lines)) : '', i === 0 ? birr(s.paid) : '']),
    );
  }

  const colRows: (string | number)[][] = [['التاريخ', 'العميل', 'المبلغ', 'بالكمية']];
  for (const o of live) {
    if (o.type !== 'collection' || !inRange(o.date, from, to)) continue;
    colRows.push([fmtDateDMY(o.date), cname(o.customerId), birr(o.amount), o.goods ? `${o.goods.qty} ${o.goods.unitName} ${o.goods.itemName}` : '']);
  }

  const stock = stockByItem(ops);
  const stockRows: (string | number)[][] = [['الصنف', 'المتوفر', 'بأصغر وحدة', 'القيمة']];
  for (const it of items) {
    const q = stock.get(it.id) ?? 0;
    stockRows.push([it.name, decompose(it, q).label, q, birr(stockValue(it, q))]);
  }

  // Money tracking (optional): payments to the company and wallet movements, when there are any.
  const extra: Record<string, (string | number)[][]> = {};
  const pays = notices(ops).filter((x) => inRange(x.date, from, to)).reverse();
  if (pays.length) {
    const STATUS = { recorded: 'لم يُرسل', sent: 'أُرسل · بانتظار الشركة', confirmed: 'مؤكد' } as const;
    extra['سدادات الشركة'] = [
      ['التاريخ', 'بنك الشركة', 'المبلغ', 'المرجع', 'المصدر', 'حالة الإشعار'],
      ...pays.map((n) => [fmtDateDMY(n.date), BANK_LABEL[n.bank], birr(n.amount), n.ref ?? '', n.from.kind === 'wallet' ? WALLET_LABEL[n.from.wallet] : `مباشر من ${cname(n.from.customerId)}`, STATUS[n.status]]),
    ];
  }
  const walletMoves = allPostings(ops).filter((p) => p.account.startsWith('wallet:') && inRange(p.date, from, to));
  if (walletMoves.length) {
    extra['حركة المحافظ'] = [
      ['التاريخ', 'المحفظة', 'البيان', 'داخل', 'خارج'],
      ...walletMoves.map((p) => [fmtDateDMY(p.date), WALLET_LABEL[p.account.slice(7) as WalletKey], describePosting(p, byId.get(p.opId), cmap), p.debit ? birr(p.debit) : '', p.credit ? birr(p.credit) : '']),
    ];
  }

  return {
    'كشف الشركة': company,
    'أرصدة العملاء': custRows,
    'المبيعات': salesRows,
    'التحصيلات': colRows,
    'مخزون الشاحنة': stockRows,
    ...(extra['سدادات الشركة'] ? { 'سدادات الشركة': extra['سدادات الشركة'] } : {}),
    ...(extra['حركة المحافظ'] ? { 'حركة المحافظ': extra['حركة المحافظ'] } : {}),
  };
}

export async function buildExcel(tables: Record<string, (string | number)[][]>): Promise<Blob> {
  const XLSX = await import('xlsx');
  const wb = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(tables)) {
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = rows[0].map((_, i) => ({ wch: Math.min(40, Math.max(10, ...rows.map((r) => String(r[i] ?? '').length + 2))) }));
    XLSX.utils.book_append_sheet(wb, ws, name.slice(0, 31));
  }
  wb.Workbook = { Views: [{ RTL: true }] };
  const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  return new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
