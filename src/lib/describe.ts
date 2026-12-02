import { goodsLabel } from '../domain/goods';
import type { Customer, Operation, Posting } from '../domain/types';

/** Arabic description of one posting line in a ledger (customer or company account). */
export function describePosting(p: Posting, op: Operation | undefined, customers?: Map<string, Customer>): string {
  if (!op) return '';
  const cname = (id: string | null | undefined) => (id ? customers?.get(id)?.name ?? 'عميل' : 'بيع نقدي');
  const onCustomer = p.account.startsWith('customer');

  switch (op.type) {
    case 'opening':
      return 'رصيد افتتاحي';
    case 'receive':
      return `استلام بضاعة ${op.docNo}`;
    case 'sale':
      if (onCustomer && p.debit > 0) return `فاتورة بيع ${op.docNo}`;
      if (onCustomer) return `دفعة مع الفاتورة ${op.docNo}`;
      return `${op.customerId ? `دفعة من ${cname(op.customerId)}` : 'بيع نقدي'} · ${op.docNo}`;
    case 'collection': {
      const g = op.goods ? ` · ${goodsLabel(op.goods)}` : '';
      if (onCustomer) return `تحصيل${g}`;
      return `تحصيل من ${cname(op.customerId)}${g}`;
    }
    case 'transfer':
      return 'تحويل بين المحافظ (قديم)';
    case 'companyPayment':
      return 'سداد للشركة (قديم — لم يعد يُحتسب)';
    case 'noticeStatus':
      return '';
    case 'customerReturn':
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
      return 'تحويل بين المحافظ (قديم)';
    case 'companyPayment':
      return 'سداد للشركة (قديم — لم يعد يُحتسب)';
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
