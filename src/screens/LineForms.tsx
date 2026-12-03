import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { db } from '../db/db';
import { DomainError, replaceReceive, replaceSale, saveReceive, saveSale } from '../db/repo';
import { useData } from '../hooks/useData';
import { balanceOf, stockByItem } from '../domain/balances';
import { fmtMoney, parseBirr, toBirrInput } from '../domain/money';
import { customerAccount, type CompanyBank, type OpLine, type Operation, type PayMode } from '../domain/types';
import { useMoneyTracking } from '../hooks/useMoneyTracking';
import { fromDestination, MethodPicker, toDestination, type Method } from './MoneyTracking';
import { fmtDate, todayISO } from '../lib/dates';
import { getDraft, markDraftSaved, type LineDraft } from '../lib/assistant';
import { Icon } from '../ui/Icon';
import { TopBar, useToast } from '../ui/kit';
import { addOrIncrement, LineEditor, linesTotalOf, toDraft, type LineState } from '../ui/LineEditor';
import { CustomerPicker, ItemPicker } from '../ui/pickers';

function QuickAdd({ data, onAdd }: { data: ReturnType<typeof useData>; onAdd: (id: string) => void }) {
  // Most-used items by number of sale lines; falls back to the item list.
  const freq = new Map<string, number>();
  for (const op of data.ops) if (op.type === 'sale') for (const l of op.lines) freq.set(l.itemId, (freq.get(l.itemId) ?? 0) + 1);
  const top = [...data.items].sort((a, b) => (freq.get(b.id) ?? 0) - (freq.get(a.id) ?? 0)).slice(0, 5);
  if (!top.length) return null;
  return (
    <div className="hs">
      {top.map((it) => (
        <button key={it.id} className="chip" onClick={() => onAdd(it.id)}>
          <Icon name="plus" small />
          {it.name}
        </button>
      ))}
    </div>
  );
}

function EmptyLines() {
  return (
    <div className="empty">
      <Icon name="box" style={{ width: 34, height: 34, color: '#8593a3' }} />
      <div style={{ fontWeight: 600 }}>لم تُضف أصنافًا بعد</div>
      <div className="sub">اختر من الأكثر استخدامًا بلمسة واحدة، أو ابحث عن أي صنف</div>
    </div>
  );
}

/** Date of the operation: today by default, any earlier day (e.g. entering older invoices). */
export function DateRow({ date, setDate, label }: { date: string; setDate: (d: string) => void; label: string }) {
  const today = todayISO();
  return (
    <div className="card" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px 8px 8px' }}>
      <span style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <span className="lbl">{label}</span>
        <span className="num" style={{ fontSize: 13, fontWeight: 600, color: date !== today ? 'var(--amber-ink)' : undefined }}>{date === today ? 'اليوم' : `تاريخ سابق · ${fmtDate(date)}`}</span>
      </span>
      {date !== today && <button className="chip" style={{ minHeight: 40, fontSize: 13 }} onClick={() => setDate(today)}>اليوم</button>}
      <input className="inp num" type="date" aria-label={label} value={date} max={today} onChange={(e) => e.target.value && setDate(e.target.value)} style={{ width: 160, minHeight: 44 }} />
    </div>
  );
}

/** Lines of a saved operation, back into editable form. */
function toLineState(lines: OpLine[]): LineState[] {
  return lines.map((l, i) => ({ key: `e${i}-${l.itemId}`, itemId: l.itemId, unitName: l.unitName, qty: String(l.qty), price: toBirrInput(l.unitPrice) }));
}

/** Lines proposed by the voice assistant, as editable form lines. */
function draftLines(lines: LineDraft[]): LineState[] {
  return lines.map((l, i) => ({ key: `a${i}-${l.itemId}`, itemId: l.itemId, unitName: l.unitName, qty: String(l.qty), price: toBirrInput(l.unitPrice) }));
}

/** Banner on a form opened from the assistant: nothing is saved until Nabil presses save. */
export function FromAssistant({ missingCustomer }: { missingCustomer?: string }) {
  return (
    <div className="note blue" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <b>جهّزها المساعد — راجعها ثم احفظ</b>
      {missingCustomer && <span style={{ color: 'var(--amber-ink)' }}>«{missingCustomer}» ليس في قائمة العملاء: اختره من القائمة أو أضفه.</span>}
    </div>
  );
}

/** The operation being edited (?edit=<id>), and the app data as it would be without it,
 *  so stock and balances shown in the form are right while correcting it. */
function useEditing<T extends Operation['type']>(data: ReturnType<typeof useData>, type: T) {
  const [params] = useSearchParams();
  const id = params.get('edit');
  const op = id ? (data.ops.find((o) => o.id === id && o.type === type) as Extract<Operation, { type: T }> | undefined) : undefined;
  const view = useMemo(() => {
    if (!op) return data;
    const ops = data.ops.filter((o) => o.id !== op.id);
    return { ...data, ops, stock: stockByItem(ops) };
  }, [data, op]);
  return { op, view };
}

/* ================= SALE (new or edit) ================= */

export function SaleScreen() {
  const data = useData();
  const nav = useNavigate();
  const toast = useToast();
  const [params] = useSearchParams();
  const { op: editing, view } = useEditing(data, 'sale');
  const draftId = params.get('draft');
  const [draft] = useState(() => (editing ? undefined : getDraft(draftId, 'sale')));
  const trackingSetting = useMoneyTracking();
  // An edit keeps the way the original was counted; a new sale follows the setting.
  const track = editing ? Boolean(editing.track) : Boolean(trackingSetting);
  const [method, setMethod] = useState<Method>('cash');
  const [bank, setBank] = useState<CompanyBank>('cbe');
  const [lines, setLines] = useState<LineState[]>([]);
  const [customerId, setCustomerId] = useState<string | null>(params.get('customer'));
  const [payMode, setPayMode] = useState<PayMode>(params.get('customer') ? 'credit' : 'cash');
  const [paidText, setPaidText] = useState('');
  const [date, setDate] = useState(todayISO());
  const [picker, setPicker] = useState<'item' | 'customer' | null>(null);
  const [busy, setBusy] = useState(false);

  const filled = useRef(false);
  useEffect(() => {
    if (!editing || filled.current) return;
    filled.current = true;
    setDate(editing.date);
    setLines(toLineState(editing.lines));
    setCustomerId(editing.customerId);
    setPayMode(editing.payMode);
    const d = fromDestination(editing.destination);
    setMethod(d.method);
    setBank(d.bank);
    if (editing.payMode === 'partial') setPaidText(toBirrInput(editing.paid));
  }, [editing]);

  // Opened from the voice assistant: fill once with what it understood.
  const drafted = useRef(false);
  useEffect(() => {
    if (!draft || drafted.current) return;
    drafted.current = true;
    setDate(draft.date);
    setLines(draftLines(draft.lines));
    setCustomerId(draft.customerId);
    setPayMode(draft.payMode);
    if (draft.payMode === 'partial' && draft.paid) setPaidText(toBirrInput(draft.paid));
    if (draft.method) setMethod(draft.method);
  }, [draft]);

  const customer = customerId ? data.customersById.get(customerId) : undefined;
  const total = linesTotalOf(lines);
  const paid = payMode === 'cash' ? total : payMode === 'credit' ? 0 : Math.min(total, parseBirr(paidText) ?? 0);
  const rem = total - paid;

  const add = (id: string) => {
    const it = data.itemsById.get(id);
    if (it) setLines(addOrIncrement(lines, it));
  };

  async function save() {
    setBusy(true);
    try {
      const sd = { customerId, lines: toDraft(lines), payMode, paid: parseBirr(paidText) ?? 0, destination: track ? toDestination(method, bank) : null, track };
      const r = editing ? await replaceSale(db, editing.id, sd, date) : await saveSale(db, sd, date);
      if (draft) markDraftSaved(draftId);
      if (editing) toast(`عُدّلت الفاتورة ${r.op.docNo}`);
      nav(`/invoices/${r.op.id}${editing ? '' : '?done=1'}`, { replace: true });
    } catch (e) {
      toast(e instanceof DomainError ? e.errors.join('\n') : 'تعذّر حفظ الفاتورة', true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="anim">
      <TopBar title={editing ? `تعديل الفاتورة ${editing.docNo}` : 'فاتورة بيع جديدة'} />
      <div className="page" style={{ paddingTop: 4 }}>
        {draft && <FromAssistant missingCustomer={!customerId ? draft.customerName : undefined} />}
        <button className="card" onClick={() => setPicker('customer')} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px', textAlign: 'right', cursor: 'pointer', minHeight: 64 }}>
          <span className="avatar"><Icon name="user" /></span>
          <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={{ fontWeight: 600 }}>{customer ? customer.name : 'بدون عميل'}</span>
            <span className="sub num">
              {customer ? `الرصيد الحالي: ${fmtBalance(balanceOf(view.ops, customerAccount(customer.id)))}` : 'بيع نقدي سريع — اختيار العميل اختياري'}
            </span>
          </span>
          <span style={{ fontSize: 13, color: 'var(--blue)', fontWeight: 600 }}>{customer ? 'تغيير' : 'اختيار'}</span>
        </button>

        {lines.length === 0 && <EmptyLines />}
        <QuickAdd data={data} onAdd={add} />
        <DateRow date={date} setDate={setDate} label="تاريخ الفاتورة" />
        <LineEditor lines={lines} setLines={setLines} data={view} checkStock />
        <button className="btn btn-g" style={{ border: '2px dashed var(--ink)', background: 'transparent' }} onClick={() => setPicker('item')}>
          <Icon name="search" />
          بحث وإضافة صنف
        </button>

        <div className="card pad" style={{ gap: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
            <span style={{ fontWeight: 600 }}>طريقة الدفع</span>
            <span className="sub">المجموع <b className="num" style={{ fontSize: 18, color: 'var(--ink)' }}>{fmtMoney(total)}</b></span>
          </div>
          <div className="seg" role="radiogroup" aria-label="طريقة الدفع">
            {(['cash', 'credit', 'partial'] as PayMode[]).map((m) => (
              <button key={m} role="radio" aria-checked={payMode === m} className={payMode === m ? 'on' : ''} onClick={() => setPayMode(m)}>
                {{ cash: 'نقدي', credit: 'آجل', partial: 'جزئي' }[m]}
              </button>
            ))}
          </div>
          {payMode === 'partial' && (
            <label className="field">
              <span className="lbl">المبلغ المدفوع الآن</span>
              <input className="inp num" inputMode="decimal" placeholder="0" value={paidText} onChange={(e) => setPaidText(e.target.value)} />
            </label>
          )}
          {track && paid > 0 && (
            <>
              <span className="lbl">أين وصل المبلغ المدفوع؟</span>
              <MethodPicker compact method={method} setMethod={setMethod} bank={bank} setBank={setBank} />
              {method === 'company' && <div className="note blue">يُسجَّل تلقائيًا كسداد للشركة مرة واحدة فقط، ويُتابع كإشعار حتى تؤكده الشركة.</div>}
            </>
          )}
          <div className="grid2" style={{ gap: 8 }}>
            <div style={{ background: 'var(--teal-soft)', borderRadius: 14, padding: '10px 12px' }}>
              <div style={{ fontSize: 12, color: 'var(--teal-ink)' }}>المدفوع</div>
              <div className="num" style={{ fontWeight: 700, fontSize: 17, color: '#0a5e53' }}>{fmtMoney(paid)}</div>
            </div>
            <div style={{ background: rem > 0 ? 'var(--red-soft)' : '#f3f5f8', borderRadius: 14, padding: '10px 12px', color: rem > 0 ? 'var(--red)' : 'var(--ink2)' }}>
              <div style={{ fontSize: 12 }}>المتبقي آجلًا</div>
              <div className="num" style={{ fontWeight: 700, fontSize: 17 }}>{fmtMoney(rem)}</div>
            </div>
          </div>
          {customer && total > 0 && (
            <div className={`note ${rem > 0 ? 'red' : 'blue'} num`} style={{ fontSize: 13.5, fontWeight: 600 }}>
              {rem === total
                ? `ستُسجَّل كاملة دَينًا على ${customer.name}: ${fmtMoney(rem)} بر`
                : rem > 0
                  ? `${customer.name} دفع ${fmtMoney(paid)} الآن، ويبقى عليه ${fmtMoney(rem)} بر`
                  : `${customer.name} دفع كامل المبلغ الآن — لن يبقى عليه شيء من هذه الفاتورة`}
            </div>
          )}
          {paid > 0 && !track && <div className="sub" style={{ fontSize: 12.5 }}>المبلغ المدفوع يُخصم مباشرة من دينك للشركة.</div>}
          {!customer && rem > 0 && (
            <div className="note amber">بيع آجل دون اسم: سيُنشأ دين مؤقت مستقل برقم خاص، يمكنك تسمية صاحبه لاحقًا.</div>
          )}
        </div>
      </div>
      <div className="foot">
        <button className="btn btn-p btn-block" style={{ minHeight: 56, fontSize: 16 }} disabled={busy} onClick={save}>
          <Icon name="check" />
          {editing ? 'حفظ التعديل' : 'حفظ الفاتورة'} · <span className="num">{fmtMoney(total)}</span> بر
        </button>
      </div>

      <ItemPicker open={picker === 'item'} onClose={() => setPicker(null)} data={data} onPick={(it) => { setLines(addOrIncrement(lines, it)); setPicker(null); }} />
      <CustomerPicker open={picker === 'customer'} onClose={() => setPicker(null)} data={data} allowNone onPick={(c) => { setCustomerId(c?.id ?? null); setPayMode(c ? 'credit' : 'cash'); setPicker(null); }} />
    </div>
  );
}

export function fmtBalance(b: number): string {
  return b > 0 ? `${fmtMoney(b)} عليه` : b < 0 ? `${fmtMoney(-b)} له` : 'مسدد بالكامل';
}

/* ================= RECEIVE ================= */
export function ReceiveScreen() {
  const data = useData();
  const nav = useNavigate();
  const toast = useToast();
  const { op: editing } = useEditing(data, 'receive');
  const [params] = useSearchParams();
  const draftId = params.get('draft');
  const [draft] = useState(() => (editing ? undefined : getDraft(draftId, 'receive')));
  const [lines, setLines] = useState<LineState[]>(() => (draft ? draftLines(draft.lines) : []));
  const [date, setDate] = useState(() => draft?.date ?? todayISO());
  const [picker, setPicker] = useState(false);
  const [busy, setBusy] = useState(false);
  const total = linesTotalOf(lines);

  const filled = useRef(false);
  useEffect(() => {
    if (!editing || filled.current) return;
    filled.current = true;
    setLines(toLineState(editing.lines));
    setDate(editing.date);
  }, [editing]);

  async function save() {
    setBusy(true);
    try {
      if (editing) {
        await replaceReceive(db, editing.id, toDraft(lines), date);
        toast(`عُدّل الاستلام ${editing.docNo}`);
        nav(-1);
      } else {
        const op = await saveReceive(db, toDraft(lines), date);
        if (draft) markDraftSaved(draftId);
        toast(`تم الاستلام ${op.docNo}: +${fmtMoney(total)} بر على حسابك مع الشركة`);
        nav('/truck', { replace: true });
      }
    } catch (e) {
      toast(e instanceof DomainError ? e.errors.join('\n') : 'تعذّر الحفظ', true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="anim">
      <TopBar title={editing ? `تعديل الاستلام ${editing.docNo}` : 'استلام بضاعة من الشركة'} />
      <div className="page" style={{ paddingTop: 4 }}>
        {draft && <FromAssistant />}
        <div className="card pad">
          <label className="field">
            <span className="lbl">تاريخ الاستلام</span>
            <input className="inp num" type="date" value={date} max={todayISO()} onChange={(e) => setDate(e.target.value)} />
          </label>
          <div className="note blue">تزيد كمية الشاحنة، وتزيد مديونيتك للشركة بقيمة الاستلام نفسها.</div>
        </div>
        {lines.length === 0 && <EmptyLines />}
        <QuickAdd data={data} onAdd={(id) => { const it = data.itemsById.get(id); if (it) setLines(addOrIncrement(lines, it)); }} />
        <LineEditor lines={lines} setLines={setLines} data={data} checkStock={false} />
        <button className="btn btn-g" style={{ border: '2px dashed var(--ink)', background: 'transparent' }} onClick={() => setPicker(true)}>
          <Icon name="search" />
          بحث وإضافة صنف
        </button>
      </div>
      <div className="foot">
        <button className="btn btn-d btn-block" style={{ minHeight: 56 }} disabled={busy} onClick={save}>
          <Icon name="check" />
          {editing ? 'حفظ التعديل' : 'حفظ الاستلام'} · <span className="num">{fmtMoney(total)}</span> بر
        </button>
      </div>
      <ItemPicker open={picker} onClose={() => setPicker(false)} data={data} onPick={(it) => { setLines(addOrIncrement(lines, it)); setPicker(false); }} />
    </div>
  );
}
