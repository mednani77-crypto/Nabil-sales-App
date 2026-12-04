import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { db } from '../db/db';
import { addAttachment, DomainError, replaceCollection, saveCollection } from '../db/repo';
import { useData } from '../hooks/useData';
import { liveOps } from '../domain/balances';
import { customerActivity } from '../domain/moneyOps';
import { fmtMoney, parseBirr, toBirrInput } from '../domain/money';
import { linesTotal } from '../domain/postings';
import type { CollectionOp, SaleOp } from '../domain/types';
import { fmtDay, todayISO } from '../lib/dates';
import { GoodsFields, ModeSwitch, useGoodsAmount } from '../ui/GoodsAmount';
import { Icon } from '../ui/Icon';
import { TopBar, useToast } from '../ui/kit';
import { CustomerPicker } from '../ui/pickers';
import { DateRow, fmtBalance } from './LineForms';
import { FromAssistant } from '../ui/FromAssistant';
import { getDraft, markDraftSaved } from '../lib/assistant';
import { useStartDate } from '../lib/carryDate';
import { DuplicateWarning, fromDestination, MethodPicker, toDestination, usePhoto, type Method } from './MoneyTracking';
import { useMoneyTracking } from '../hooks/useMoneyTracking';
import { PhotoPicker } from '../ui/PhotoPicker';
import { findSimilarTransfers } from '../domain/moneyOps';
import { WALLET_LABEL } from '../lib/labels';
import type { CompanyBank } from '../domain/types';

function AmountField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="field">
      <span className="lbl">{label}</span>
      <input className="inp num" inputMode="decimal" placeholder="0" value={value} onChange={(e) => onChange(e.target.value)} style={{ fontSize: 24, fontWeight: 700, minHeight: 60 }} />
    </label>
  );
}

/* ================= COLLECT (new or edit) =================
 * Simple mode: every birr received pays the company at once. With money tracking on (Settings),
 * Nabil says where the money went: a wallet, or straight into a company bank. */
export function CollectScreen() {
  const data = useData();
  const nav = useNavigate();
  const toast = useToast();
  const [params] = useSearchParams();
  const editId = params.get('edit');
  const editing = editId ? data.ops.find((o): o is CollectionOp => o.id === editId && o.type === 'collection') : undefined;
  const draftId = params.get('draft');
  const [draft] = useState(() => (editId ? undefined : getDraft(draftId, 'collection')));
  const [customerId, setCustomerId] = useState<string | null>(params.get('customer'));
  const [amount, setAmount] = useState('');
  const [invoiceOpId, setInvoiceOpId] = useState<string>('');
  const [picker, setPicker] = useState(false);
  const [busy, setBusy] = useState(false);
  const today = todayISO();
  const { date, setDate, carried } = useStartDate(data.ops);
  const trackingSetting = useMoneyTracking();
  // An edit keeps the way the original was counted; a new collection follows the setting.
  const track = editing ? Boolean(editing.track) : Boolean(trackingSetting);
  const [method, setMethod] = useState<Method>('cash');
  const [bank, setBank] = useState<CompanyBank>('cbe');
  const [ref, setRef] = useState('');
  const [dupOk, setDupOk] = useState(false);
  const photo = usePhoto();

  const customer = customerId ? data.customersById.get(customerId) : undefined;
  const who = useMemo(() => (customerId ? { customerId } : null), [customerId]);
  const gs = useGoodsAmount(data.items, data.ops, who);
  const byGoods = gs.mode === 'goods';
  const amt = byGoods ? gs.amount : (parseBirr(amount) ?? 0);

  // Editing: fill the form once with the saved collection.
  const filled = useRef(false);
  useEffect(() => {
    if (!editing || filled.current) return;
    filled.current = true;
    setCustomerId(editing.customerId);
    setDate(editing.date);
    setInvoiceOpId(editing.invoiceOpId ?? '');
    const d = fromDestination(editing.destination);
    setMethod(d.method);
    setBank(d.bank);
    setRef(editing.ref ?? '');
    if (editing.goods) {
      gs.setMode('goods', false);
      gs.setG({ itemId: editing.goods.itemId, unitName: editing.goods.unitName, qty: String(editing.goods.qty), price: toBirrInput(editing.goods.unitPrice) });
    } else {
      gs.setMode('money', false);
      setAmount(toBirrInput(editing.amount));
    }
  }, [editing, gs]);

  // Opened from the voice assistant: fill once with what it understood.
  const drafted = useRef(false);
  useEffect(() => {
    if (!draft || drafted.current) return;
    drafted.current = true;
    setCustomerId(draft.customerId);
    setDate(draft.date);
    if (draft.method) setMethod(draft.method);
    if (draft.bank) setBank(draft.bank);
    if (draft.ref) setRef(draft.ref);
    if (draft.goods) {
      gs.setMode('goods', false);
      gs.setG({ itemId: draft.goods.itemId, unitName: draft.goods.unitName, qty: String(draft.goods.qty), price: toBirrInput(draft.goods.unitPrice) });
    } else {
      gs.setMode('money', false);
      if (draft.amount) setAmount(toBirrInput(draft.amount));
    }
  }, [draft, gs]);

  // When editing, show the balance as it would be without the old collection.
  const opsForBalance = editing ? data.ops.filter((o) => o.id !== editing.id) : data.ops;
  const act = customer ? customerActivity(opsForBalance, customer.id, today) : null;
  const openInvoices = customer
    ? liveOps(data.ops)
        .filter((o): o is SaleOp => o.type === 'sale' && o.customerId === customer.id && linesTotal(o.lines) > o.paid)
        .sort((a, b) => b.date.localeCompare(a.date))
        .slice(0, 6)
    : [];

  const dups = track && method === 'company' && amt > 0 && !dupOk ? findSimilarTransfers(editing ? opsForBalance : data.ops, { bank, amount: amt, ref, date }) : [];

  async function save(force = false) {
    if (dups.length && !force) return toast('راجع تنبيه الحوالة المشابهة أولًا', true);
    setBusy(true);
    try {
      const cd = {
        customerId,
        amount: amt,
        destination: track ? toDestination(method, bank) : null,
        ref: track && method !== 'cash' ? ref : undefined,
        invoiceOpId: invoiceOpId || undefined,
        goods: byGoods ? gs.goods : undefined,
        track,
      };
      const op = editing ? await replaceCollection(db, editing.id, cd, date) : await saveCollection(db, cd, date);
      if (draft) markDraftSaved(draftId);
      if (track && photo.blob && method !== 'cash') await addAttachment(db, op.id, photo.blob);
      if (editing) toast('عُدّل التحصيل');
      else if (!track) toast(`تم التحصيل · انخفض دينك للشركة ${fmtMoney(amt)} بر`);
      else if (method === 'company') {
        toast('تم التحصيل وسُجّل كسداد للشركة — شارك الإشعار الآن');
        nav('/notices?f=recorded', { replace: true });
        return;
      } else toast(`تم التحصيل وأُضيف إلى ${WALLET_LABEL[method]}`);
      nav(-1);
    } catch (e) {
      toast(e instanceof DomainError ? e.errors.join('\n') : 'تعذّر الحفظ', true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="anim">
      <TopBar title={editing ? 'تعديل التحصيل' : 'تسجيل تحصيل من عميل'} />
      <div className="page" style={{ paddingTop: 4 }}>
        {draft && <FromAssistant missingCustomer={!customerId ? draft.customerName : undefined} />}
        <button className="card" onClick={() => setPicker(true)} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px', textAlign: 'right', cursor: 'pointer', minHeight: 64 }}>
          <span className="avatar"><Icon name="user" /></span>
          <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={{ fontWeight: 600 }}>{customer ? customer.name : 'اختر العميل'}</span>
            <span className="sub num">{act ? `الرصيد: ${fmtBalance(act.balance)}` : track ? 'التحصيل يُخصم من رصيد العميل' : 'التحصيل يُخصم من رصيده ومن دينك للشركة'}</span>
          </span>
          <span style={{ fontSize: 13, color: 'var(--blue)', fontWeight: 600 }}>{customer ? 'تغيير' : 'اختيار'}</span>
        </button>

        <DateRow date={date} setDate={setDate} label="تاريخ التحصيل" carried={carried && !editing} />
        <div className="card pad" style={{ gap: 12 }}>
          <ModeSwitch mode={gs.mode} setMode={(m) => gs.setMode(m)} />
          {byGoods ? (
            <GoodsFields s={gs} priceHint={customer ? `السعر الذي بعت به لـ${customer.name} آخر مرة — يمكنك تعديله` : 'اختر العميل ليظهر سعر البيع له'} />
          ) : (
            <>
              <AmountField label="المبلغ المستلم (بر)" value={amount} onChange={setAmount} />
              <div className="hs">
                {act && act.balance > 0 && (
                  <button className="chip" style={{ fontSize: 13 }} onClick={() => setAmount(toBirrInput(act.balance))}>كامل الرصيد <span className="num">{fmtMoney(act.balance)}</span></button>
                )}
                {[5000, 10000, 20000].map((v) => (
                  <button key={v} className="chip num" style={{ fontSize: 13 }} onClick={() => setAmount(String(v))}>{fmtMoney(v * 100)}</button>
                ))}
              </div>
            </>
          )}
          {act && amt > 0 && (
            <div className="note blue num" style={{ fontSize: 13 }}>
              بعد الحفظ: {fmtBalance(act.balance - amt).replace('مسدد بالكامل', 'يصبح مسددًا بالكامل')}
            </div>
          )}
        </div>

        {track && (
          <>
            <span className="lbl" style={{ margin: '0 4px' }}>كيف وصل المبلغ؟</span>
            <MethodPicker method={method} setMethod={(m) => { setMethod(m); setDupOk(false); }} bank={bank} setBank={(b) => { setBank(b); setDupOk(false); }} />
            {method !== 'cash' && (
              <label className="field">
                <span className="lbl">الرقم المرجعي للحوالة (اختياري)</span>
                <input className="inp num" dir="ltr" style={{ textAlign: 'right' }} placeholder="FT26298…" value={ref} onChange={(e) => { setRef(e.target.value); setDupOk(false); }} />
              </label>
            )}
            {method !== 'cash' && <PhotoPicker preview={photo.url} onPick={photo.setBlob} label="إرفاق صورة إثبات التحويل (اختياري)" />}
          </>
        )}

        {openInvoices.length > 0 && (
          <>
            <span className="lbl" style={{ margin: '0 4px' }}>ربط بفاتورة (اختياري)</span>
            <div className="hs">
              <button className={`chip${!invoiceOpId ? ' on' : ''}`} onClick={() => setInvoiceOpId('')}>من إجمالي الرصيد</button>
              {openInvoices.map((s) => (
                <button key={s.id} className={`chip num${invoiceOpId === s.id ? ' on' : ''}`} style={{ fontSize: 13 }} onClick={() => setInvoiceOpId(s.id)}>
                  {s.docNo} · {fmtDay(s.date)} · {fmtMoney(linesTotal(s.lines) - s.paid)}
                </button>
              ))}
            </div>
          </>
        )}
        {dups.length > 0 && <DuplicateWarning items={dups} onForce={() => { setDupOk(true); void save(true); }} />}
        {!track && <div className="sub" style={{ padding: '0 4px', fontSize: 12.5 }}>كل مبلغ تستلمه من العملاء يُخصم مباشرة من دينك للشركة.</div>}
      </div>
      <div className="foot">
        <button className="btn btn-p btn-block" style={{ minHeight: 56 }} disabled={busy} onClick={() => save()}>
          <Icon name="check" />
          {editing ? 'حفظ التعديل' : 'حفظ التحصيل'}{amt > 0 && <> · <span className="num">{fmtMoney(amt)}</span> بر</>}
        </button>
      </div>
      <CustomerPicker open={picker} onClose={() => setPicker(false)} data={data} onPick={(c) => { setCustomerId(c?.id ?? null); setInvoiceOpId(''); setPicker(false); }} />
    </div>
  );
}
