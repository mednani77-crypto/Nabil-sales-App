import { BANK_LABEL, WALLET_LABEL } from './labels';
import { goodsLabel } from '../domain/goods';
import type { Customer, Operation, PayDestination, Posting } from '../domain/types';

/** Arabic description of one posting line in a ledger (customer, company or wallet account). */
export function describePosting(p: Posting, op: Operation | undefined, customers?: Map<string, Customer>): string {
  if (!op) return '';
  const cname = (id: string | null | undefined) => (id ? customers?.get(id)?.name ?? 'عميل' : 'بيع نقدي');
  const ref = (r?: string) => (r ? ` · ${r}` : '');
  const onCustomer = p.account.startsWith('customer');
  const onWallet = p.account.startsWith('wallet');
  const where = (d: PayDestination | null) => (d ? (d.kind === 'wallet' ? WALLET_LABEL[d.wallet] : `${BANK_LABEL[d.bank]} (الشركة)`) : '');

  switch (op.type) {
    case 'opening':
      return 'رصيد افتتاحي';
    case 'receive':
      return `استلام بضاعة ${op.docNo}`;
    case 'sale':
      if (onCustomer && p.debit > 0) return `فاتورة بيع ${op.docNo}`;
      if (op.track) {
        if (p.account === 'company') return `تحويل مباشر من ${cname(op.customerId)} · ${where(op.destination)} · ${op.docNo}`;
        if (onWallet) return `فاتورة ${op.docNo} · ${cname(op.customerId)}`;
        return `دفعة مع الفاتورة ${op.docNo} · ${where(op.destination)}`;
      }
      if (onCustomer) return `دفعة مع الفاتورة ${op.docNo}`;
      return `${op.customerId ? `دفعة من ${cname(op.customerId)}` : 'بيع نقدي'} · ${op.docNo}`;
    case 'collection': {
      const g = op.goods ? ` · ${goodsLabel(op.goods)}` : '';
      if (op.track) {
        if (onCustomer) return `تحصيل${g} · ${where(op.destination)}${ref(op.ref)}`;
        if (onWallet) return `تحصيل من ${cname(op.customerId)}${g}`;
        return `تحويل مباشر من ${cname(op.customerId)}${g} · ${op.destination.kind === 'company' ? BANK_LABEL[op.destination.bank] : ''}${ref(op.ref)}`;
      }
      if (onCustomer) return `تحصيل${g}`;
      return `تحصيل من ${cname(op.customerId)}${g}`;
    }
    case 'transfer':
      return p.credit > 0 ? `تحويل إلى ${WALLET_LABEL[op.to]}` : `تحويل من ${WALLET_LABEL[op.from]}`;
    case 'companyPayment': {
      const g = op.goods ? ` · ${goodsLabel(op.goods)}` : '';
      if (onWallet) return `سداد للشركة${g} · ${BANK_LABEL[op.bank]}${ref(op.ref)}`;
      return `سداد من ${WALLET_LABEL[op.source]}${g} · ${BANK_LABEL[op.bank]}${ref(op.ref)}`;
    }
    case 'noticeStatus':
      return '';
    case 'customerReturn':
      if (onWallet) return `رد مبلغ مرتجع · ${cname(op.customerId)}`;
      if (p.account === 'company') return `رد مبلغ مرتجع نقدًا · ${cname(op.customerId)}`;
      if (p.debit > 0) return 'رد المبلغ نقدًا';
      return `مرتجع بضاعة${op.condition === 'damaged' ? ' (تالف)' : ''} · ${op.lines.map((l) => l.itemName).join('، ')}`;
    case 'companyReturn':
      return `مرتجع للشركة ${op.docNo}`;
    case 'companyReturnDecision':
      return `مرتجع مقبول من الشركة · ${op.lines.map((l) => l.itemName).join('، ')}`;
    case 'stockCount':
      return 'تسوية جرد';
    case 'void':
      return `حذف: ${describePosting({ ...p, debit: p.credit, credit: p.debit }, op.target, customers)}`;
  }
}

/** Short Arabic title of any operation (history lists, operation page). */
export function opLabel(op: Operation): string {
  switch (op.type) {
    case 'opening':
      return 'أرصدة افتتاحية';
    case 'receive':
      return `استلام ${op.docNo}`;
    case 'sale':
      return `بيع – فاتورة ${op.docNo}`;
    case 'collection':
      return op.goods ? `تحصيل ${goodsLabel(op.goods)}` : 'تحصيل من عميل';
    case 'transfer':
      return op.track ? `تحويل من ${WALLET_LABEL[op.from]} إلى ${WALLET_LABEL[op.to]}` : 'تحويل بين المحافظ (قديم)';
    case 'companyPayment':
      return op.track ? `سداد للشركة · ${BANK_LABEL[op.bank]}` : 'سداد للشركة (قديم — لم يعد يُحتسب)';
    case 'noticeStatus':
      return 'تحديث حالة إشعار';
    case 'customerReturn':
      return `مرتجع من عميل${op.condition === 'damaged' ? ' (تالف — خارج المتاح)' : ''}`;
    case 'companyReturn':
      return `مرتجع للشركة ${op.docNo}`;
    case 'companyReturnDecision':
      return op.decision === 'accepted' ? 'قبلت الشركة المرتجع' : 'رُفض المرتجع — أُعيد للشاحنة';
    case 'stockCount':
      return `تسوية جرد${op.adjustments.length === 1 ? ' – ' + op.adjustments[0].reason : ''}`;
    case 'void':
      return `${op.replacedBy ? 'تعديل' : 'حذف'}: ${opLabel(op.target)}`;
  }
}
