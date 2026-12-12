import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { db } from '../db/db';
import { addAttachment, DomainError, saveCompanyPayment, saveTransfer } from '../db/repo';
import { useData } from '../hooks/useData';
import { allPostings } from '../domain/balances';
import { findSimilarTransfers } from '../domain/moneyOps';
import { noticeCounts } from '../domain/notices';
import { fmtMoney, parseBirr, toBirrInput } from '../domain/money';
import { getDraft, markDraftSaved } from '../lib/assistant';
import { FromAssistant } from '../ui/FromAssistant';
import { useStartDate } from '../lib/carryDate';
import { DateRow } from '../ui/DateRow';
import { COMPANY_BANKS, walletAccount, WALLETS, type CompanyBank, type PayDestination, type WalletKey } from '../domain/types';
import { describePosting } from '../lib/describe';
import { fmtDate, fmtDay } from '../lib/dates';
import { BANK_LABEL, WALLET_LABEL, WALLET_SHORT } from '../lib/labels';
import { GoodsFields, ModeSwitch, useGoodsAmount } from '../ui/GoodsAmount';
import { Icon } from '../ui/Icon';
import { TopBar, useToast } from '../ui/kit';
import { PhotoPicker } from '../ui/PhotoPicker';

/* Money tracking (optional, Settings → «تتبع المال»): Nabil's wallets (cash, CBE, Ebirr),
 * transfers between them, payments to the company and bank notices. */

export function usePhoto() {
  const [blob, setBlob] = useState<Blob | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) return setUrl(null);
    const u = URL.createObjectURL(blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob]);
  return { blob, url, setBlob };
}

function AmountField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="field">
      <span className="lbl">{label}</span>
      <input className="inp num" inputMode="decimal" placeholder="0" value={value} onChange={(e) => onChange(e.target.value)} style={{ fontSize: 24, fontWeight: 700, minHeight: 60 }} />
    </label>
  );
}

export function BankChips({ bank, setBank }: { bank: CompanyBank; setBank: (b: CompanyBank) => void }) {
  return (
    <div className="chips">
      {COMPANY_BANKS.map((b) => (
        <button key={b} className={`chip${bank === b ? ' on' : ''}`} onClick={() => setBank(b)}>{BANK_LABEL[b]}</button>
      ))}
    </div>
  );
}

export function DuplicateWarning({ items, onForce }: { items: { date: string; amount: number; bank: CompanyBank; ref?: string }[]; onForce: () => void }) {
  return (
    <div className="note red" style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 14, borderRadius: 16 }}>
      <b style={{ display: 'flex', gap: 8, alignItems: 'center' }}><Icon name="alert" small />حوالة مشابهة مسجلة مسبقًا</b>
      {items.slice(0, 3).map((x, i) => (
        <span key={i} className="num">
          {fmtDate(x.date)} · {BANK_LABEL[x.bank]} · {fmtMoney(x.amount)} بر{x.ref ? ` · ${x.ref}` : ''}
        </span>
      ))}
      <span>نفس الرقم المرجعي، أو نفس المبلغ والبنك في اليوم نفسه. تأكد أنها ليست مكررة.</span>
      <button className="btn btn-g" onClick={onForce}>ليست مكررة — احفظ</button>
    </div>
  );
}

const WALLET_TAG: Record<WalletKey, [string, string, string]> = {
  cash: ['نقد', 'var(--teal-soft)', 'var(--teal-ink)'],
  cbe: ['CBE', '#f3e6ee', '#6a1b4d'],
  ebirr: ['eB', 'var(--blue-soft)', 'var(--blue)'],
};

export function WalletBadge({ w }: { w: WalletKey }) {
  return <span className="avatar h" style={{ background: WALLET_TAG[w][1], color: WALLET_TAG[w][2], fontSize: 12 }}>{WALLET_TAG[w][0]}</span>;
}

/* ---------- Where the money went (collection and the paid part of a sale) ---------- */

export type Method = WalletKey | 'company';
const METHODS: [Method, string, string, string, string, string][] = [
  ['cash', 'نقدًا في يدي', 'يزيد النقد لديك', 'نقد', 'var(--teal-soft)', 'var(--teal-ink)'],
  ['cbe', 'حسابي CBE', 'يزيد أموال العمل في CBE', 'CBE', '#f3e6ee', '#6a1b4d'],
  ['ebirr', 'حسابي Ebirr', 'يزيد أموال العمل في Ebirr', 'eB', 'var(--blue-soft)', 'var(--blue)'],
  ['company', 'حساب الشركة مباشرة', 'يُحتسب سدادًا للشركة تلقائيًا', 'SY', 'var(--ink)', 'var(--amber)'],
];

export function toDestination(method: Method, bank: CompanyBank): PayDestination {
  return method === 'company' ? { kind: 'company', bank } : { kind: 'wallet', wallet: method };
}

export function fromDestination(d: PayDestination | null | undefined): { method: Method; bank: CompanyBank } {
  if (!d) return { method: 'cash', bank: 'cbe' };
  return d.kind === 'company' ? { method: 'company', bank: d.bank } : { method: d.wallet, bank: 'cbe' };
}

export function MethodPicker({ method, setMethod, bank, setBank, compact }: { method: Method; setMethod: (m: Method) => void; bank: CompanyBank; setBank: (b: CompanyBank) => void; compact?: boolean }) {
  if (compact) {
    return (
      <>
        <div className="chips">
          {METHODS.map(([k, label]) => (
            <button key={k} className={`chip${method === k ? ' on' : ''}`} onClick={() => setMethod(k)}>{label}</button>
          ))}
        </div>
        {method === 'company' && <BankChips bank={bank} setBank={setBank} />}
      </>
    );
  }
  return (
    <>
      {METHODS.map(([k, label, sub, tag, bg, fg]) => {
        const on = method === k;
        return (
          <button key={k} role="radio" aria-checked={on} onClick={() => setMethod(k)} className="card" style={{ display: 'flex', alignItems: 'center', gap: 12, padding: on ? '11px 13px' : '12px 14px', minHeight: 60, textAlign: 'right', cursor: 'pointer', border: on ? '2px solid var(--ink)' : undefined, background: on ? 'var(--soft)' : undefined }}>
            <span className="avatar h" style={{ background: bg, color: fg, fontSize: 12 }}>{tag}</span>
            <span style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span style={{ fontWeight: 600, fontSize: 14.5 }}>{label}</span>
              <span className="sub" style={{ fontSize: 12 }}>{sub}</span>
            </span>
            <span style={{ width: 22, height: 22, borderRadius: '50%', border: '2px solid var(--ink)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              {on && <span style={{ width: 10, height: 10, borderRadius: '50%', background: 'var(--ink)' }} />}
            </span>
          </button>
        );
      })}
      {method === 'company' && (
        <div className="card pad">
          <span className="lbl">حساب الشركة المستلم</span>
          <BankChips bank={bank} setBank={setBank} />
          <div className="note blue">ينخفض دين العميل، ويُسجَّل نفس المبلغ كسداد للشركة في حسابك — عملية واحدة دون احتساب مرتين.</div>
        </div>
      )}
    </>
  );
}

/* ================= WALLETS ================= */
export function MoneyScreen() {
  const data = useData();
  const [wf, setWf] = useState<'all' | WalletKey>('all');
  const total = WALLETS.reduce((t, w) => t + (data.balances.get(walletAccount(w)) ?? 0), 0);
  const nc = noticeCounts(data.ops);
  const byId = new Map(data.ops.map((o) => [o.id, o]));
  const moves = allPostings(data.ops)
    .filter((p) => p.account.startsWith('wallet:') && (wf === 'all' || p.account === walletAccount(wf)))
    .reverse()
    .slice(0, 30);

  return (
    <div className="page anim">
      <div>
        <h1 className="title">المال</h1>
        <div className="sub">أموال العمل فقط — وليست كامل أرصدة حساباتك الشخصية</div>
      </div>
      {WALLETS.map((w) => {
        const v = data.balances.get(walletAccount(w)) ?? 0;
        const on = wf === w;
        return (
          <button key={w} className="card" onClick={() => setWf(on ? 'all' : w)} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '14px 16px', cursor: 'pointer', textAlign: 'right', border: on ? '2px solid var(--ink)' : undefined }}>
            <WalletBadge w={w} />
            <span style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
              <span className="sub">{WALLET_LABEL[w]}</span>
              <span className="num" style={{ fontSize: 22, fontWeight: 700 }}>{fmtMoney(v)}</span>
            </span>
            <span className="num sub">{total ? Math.round((v / total) * 100) : 0}%</span>
          </button>
        );
      })}
      <div className="grid2" style={{ gap: 8 }}>
        <Link className="btn btn-g" to="/transfer"><Icon name="swap" small />تحويل داخلي</Link>
        <Link className="btn btn-p" to="/pay"><Icon name="up" small />سداد للشركة</Link>
      </div>
      <Link to="/company" className="hero" style={{ padding: 16, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <span style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span className="muted" style={{ fontSize: 13 }}>حسابي مع الشركة</span>
          <span className="num" style={{ fontSize: 22, fontWeight: 700 }}>{fmtMoney(data.company.balance)}</span>
          <span style={{ fontSize: 12, color: '#f7c65c' }}>غير مؤكد <span className="num">{fmtMoney(data.company.unconfirmed)}</span></span>
        </span>
        <Icon name="chevron" />
      </Link>
      <Link to="/notices" className="card" style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '14px 16px', color: 'var(--ink)', textDecoration: 'none' }}>
        <span className="avatar" style={{ background: 'var(--teal-soft)', color: 'var(--teal-ink)' }}><Icon name="chat" /></span>
        <span style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span style={{ fontWeight: 600 }}>الإشعارات البنكية وواتساب</span>
          <span className="sub num" style={{ fontSize: 12.5 }}>{nc.recorded} لم يُرسل · {nc.sent} بانتظار التأكيد · {nc.confirmed} مؤكد</span>
        </span>
        {nc.recorded > 0 && <span className="pill num" style={{ background: 'var(--amber)', color: 'var(--ink)', fontSize: 13 }}>{nc.recorded}</span>}
      </Link>
      <div className="sec">حركة المحافظ</div>
      <div className="hs">
        {(['all', ...WALLETS] as const).map((k) => (
          <button key={k} className={`chip${wf === k ? ' on' : ''}`} onClick={() => setWf(k)}>{k === 'all' ? 'الكل' : WALLET_SHORT[k]}</button>
        ))}
      </div>
      <div className="card list">
        {moves.map((p, i) => {
          const amt = p.debit - p.credit;
          return (
            <Link key={p.opId + i} to={`/op/${p.opId}`} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px', borderBottom: '1px solid #eef1f5', color: 'var(--ink)', textDecoration: 'none' }}>
              <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span style={{ fontSize: 14 }}>{describePosting(p, byId.get(p.opId), data.customersById)}</span>
                <span className="num sub" style={{ fontSize: 12 }}>{fmtDay(p.date)} · {WALLET_SHORT[p.account.slice(7) as WalletKey]}</span>
              </span>
              <b className="num" style={{ color: amt > 0 ? 'var(--teal-ink)' : 'var(--red)' }}>{amt > 0 ? '+' : '−'}{fmtMoney(Math.abs(amt))}</b>
            </Link>
          );
        })}
        {moves.length === 0 && <div style={{ padding: 20, textAlign: 'center' }} className="sub">لا توجد حركات بعد</div>}
      </div>
    </div>
  );
}

/* ================= TRANSFER ================= */
export function TransferScreen() {
  const data = useData();
  const nav = useNavigate();
  const toast = useToast();
  const [params] = useSearchParams();
  const draftId = params.get('draft');
  const [draft] = useState(() => getDraft(draftId, 'transfer'));
  const [from, setFrom] = useState<WalletKey>(draft?.from ?? 'cash');
  const [to, setTo] = useState<WalletKey>(draft?.to ?? 'cbe');
  const [amount, setAmount] = useState(draft?.amount ? toBirrInput(draft.amount) : '');
  const { date, setDate, carried } = useStartDate(data.ops);
  const [busy, setBusy] = useState(false);
  const bal = (w: WalletKey) => data.balances.get(walletAccount(w)) ?? 0;
  const amt = parseBirr(amount) ?? 0;

  async function save() {
    setBusy(true);
    try {
      await saveTransfer(db, { from, to, amount: amt }, date);
      if (draft) markDraftSaved(draftId);
      toast('تم التحويل — مديونيتك للشركة لم تتغير');
      nav(-1);
    } catch (e) {
      toast(e instanceof DomainError ? e.errors.join('\n') : 'تعذّر الحفظ', true);
    } finally {
      setBusy(false);
    }
  }

  const pick = (side: 'from' | 'to') => (
    <div className="grid3" style={{ gap: 6 }}>
      {WALLETS.map((w) => {
        const on = (side === 'from' ? from : to) === w;
        return (
          <button key={w} className={`chip${on ? ' on' : ''}`} style={{ flexDirection: 'column', gap: 0, minHeight: 58, borderRadius: 14, padding: 6 }} onClick={() => (side === 'from' ? setFrom(w) : setTo(w))}>
            <span style={{ fontSize: 13 }}>{WALLET_SHORT[w]}</span>
            <span className="num" style={{ fontSize: 11.5, opacity: 0.8 }}>{fmtMoney(bal(w))}</span>
          </button>
        );
      })}
    </div>
  );

  return (
    <div className="anim">
      <TopBar title="تحويل بين المحافظ" />
      <div className="page" style={{ paddingTop: 4 }}>
        {draft && <FromAssistant />}
        <DateRow date={date} setDate={setDate} label="تاريخ التحويل" carried={carried} />
        <div className="card pad" style={{ gap: 12 }}>
          <span className="lbl">من</span>
          {pick('from')}
          <button className="icbtn" aria-label="تبديل الاتجاه" style={{ alignSelf: 'center', borderRadius: '50%' }} onClick={() => { setFrom(to); setTo(from); }}>
            <Icon name="swap" small style={{ transform: 'rotate(90deg)' }} />
          </button>
          <span className="lbl">إلى</span>
          {pick('to')}
          <AmountField label="المبلغ (بر)" value={amount} onChange={setAmount} />
        </div>
        <div className="card pad sub num" style={{ gap: 4 }}>
          {from === to ? (
            <span>اختر محفظتين مختلفتين</span>
          ) : (
            <>
              <span>{WALLET_SHORT[from]}: {fmtMoney(bal(from))} ← {fmtMoney(bal(from) - amt)}</span>
              <span>{WALLET_SHORT[to]}: {fmtMoney(bal(to))} ← {fmtMoney(bal(to) + amt)}</span>
            </>
          )}
          <span>التحويل الداخلي لا يغيّر مديونيتك للشركة.</span>
        </div>
      </div>
      <div className="foot">
        <button className="btn btn-d btn-block" style={{ minHeight: 56 }} disabled={busy} onClick={save}>تنفيذ التحويل</button>
      </div>
    </div>
  );
}

/* ================= PAY COMPANY ================= */
export function PayScreen() {
  const data = useData();
  const nav = useNavigate();
  const toast = useToast();
  const [params] = useSearchParams();
  const draftId = params.get('draft');
  const [draft] = useState(() => getDraft(draftId, 'companyPayment'));
  const [amount, setAmount] = useState(draft && !draft.goods && draft.amount ? toBirrInput(draft.amount) : '');
  const [source, setSource] = useState<WalletKey>(draft?.source ?? 'cbe');
  const [bank, setBank] = useState<CompanyBank>(draft?.bank ?? 'cbe');
  const [ref, setRef] = useState(draft?.ref ?? '');
  const [dupOk, setDupOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const photo = usePhoto();
  const { date, setDate, carried } = useStartDate(data.ops);
  const gs = useGoodsAmount(data.items, data.ops, 'company');
  // Opened from the voice assistant: amount or "worth of goods", once.
  const drafted = useRef(false);
  useEffect(() => {
    if (!draft || drafted.current) return;
    drafted.current = true;
    if (draft.goods) {
      gs.setMode('goods', false);
      gs.setG({ itemId: draft.goods.itemId, unitName: draft.goods.unitName, qty: String(draft.goods.qty), price: toBirrInput(draft.goods.unitPrice) });
    } else gs.setMode('money', false);
  }, [draft, gs]);
  const byGoods = gs.mode === 'goods';
  const amt = byGoods ? gs.amount : (parseBirr(amount) ?? 0);
  const bal = (w: WalletKey) => data.balances.get(walletAccount(w)) ?? 0;
  const dups = amt > 0 && !dupOk ? findSimilarTransfers(data.ops, { bank, amount: amt, ref, date }) : [];

  async function save(force = false) {
    if (dups.length && !force) return toast('راجع تنبيه الحوالة المشابهة أولًا', true);
    setBusy(true);
    try {
      const op = await saveCompanyPayment(db, { source, bank, amount: amt, ref, goods: byGoods ? gs.goods : undefined }, date);
      if (draft) markDraftSaved(draftId);
      if (photo.blob) await addAttachment(db, op.id, photo.blob);
      toast(`سُجّل السداد · انخفض دينك ${fmtMoney(amt)} بر — شارك الإشعار الآن`);
      nav('/notices?f=recorded', { replace: true });
    } catch (e) {
      toast(e instanceof DomainError ? e.errors.join('\n') : 'تعذّر الحفظ', true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="anim">
      <TopBar title="سداد للشركة" />
      <div className="page" style={{ paddingTop: 4 }}>
        {draft && <FromAssistant />}
        <DateRow date={date} setDate={setDate} label="تاريخ السداد" carried={carried} />
        <div className="card pad" style={{ gap: 12 }}>
          <ModeSwitch mode={gs.mode} setMode={(m) => { gs.setMode(m); setDupOk(false); }} />
          {byGoods ? (
            <GoodsFields s={gs} priceHint="سعر الشركة لك (آخر استلام) — يمكنك تعديله" />
          ) : (
            <AmountField label="مبلغ الحوالة (بر)" value={amount} onChange={(v) => { setAmount(v); setDupOk(false); }} />
          )}
          {amt > 0 && (
            <div className="note blue num" style={{ fontSize: 13 }}>
              دينك للشركة بعد السداد: {fmtMoney((data.balances.get('company') ?? 0) - amt)} بر
            </div>
          )}
          <span className="lbl">مصدر الأموال</span>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {WALLETS.map((w) => {
              const on = source === w;
              return (
                <button key={w} onClick={() => setSource(w)} className="card" style={{ display: 'flex', alignItems: 'center', gap: 12, padding: on ? '9px 11px' : '10px 12px', cursor: 'pointer', textAlign: 'right', border: on ? '2px solid var(--ink)' : undefined, background: on ? 'var(--soft)' : undefined }}>
                  <WalletBadge w={w} />
                  <span style={{ flex: 1, fontWeight: 600 }}>{WALLET_LABEL[w]}</span>
                  <span className="num sub">{fmtMoney(bal(w))}</span>
                </button>
              );
            })}
          </div>
          <span className="lbl">بنك الشركة المستلم</span>
          <BankChips bank={bank} setBank={(b) => { setBank(b); setDupOk(false); }} />
          <label className="field">
            <span className="lbl">الرقم المرجعي</span>
            <input className="inp num" dir="ltr" style={{ textAlign: 'right' }} placeholder="FT26298…" value={ref} onChange={(e) => { setRef(e.target.value); setDupOk(false); }} />
          </label>
        </div>
        <PhotoPicker preview={photo.url} onPick={photo.setBlob} />
        {dups.length > 0 && <DuplicateWarning items={dups} onForce={() => { setDupOk(true); void save(true); }} />}
        <div className="sub" style={{ padding: '0 4px', fontSize: 12.5 }}>
          يمكنك سداد عدة تحصيلات بحوالة واحدة — لا يلزم تحديد العملاء.
        </div>
      </div>
      <div className="foot">
        <button className="btn btn-p btn-block" style={{ minHeight: 56 }} disabled={busy} onClick={() => save()}>
          <Icon name="check" />
          تسجيل السداد{amt > 0 && <> · <span className="num">{fmtMoney(amt)}</span> بر</>}
        </button>
      </div>
    </div>
  );
}
