import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { db } from '../db/db';
import { addCustomer, saveNoticeStatus } from '../db/repo';
import { useData, type AppData } from '../hooks/useData';
import { useMoneyTracking } from '../hooks/useMoneyTracking';
import { fmtMoney } from '../domain/money';
import { notices } from '../domain/notices';
import { decompose } from '../domain/units';
import { answerQuestion, buildRequest, FORM_PATH, planFrom, putDraft, type AssistantPlan, type LineDraft, type PlanContext } from '../lib/assistant';
import { onBubbleLaunch } from '../lib/bubble';
import { carriedDate } from '../lib/carryDate';
import { ASK_ERROR_TEXT, askAssistant } from '../lib/assistantApi';
import { fmtDate, todayISO } from '../lib/dates';
import { BANK_LABEL, WALLET_LABEL } from '../lib/labels';
import { recognize, saveSpeechLang, savedSpeechLang, SPEECH_ERROR_TEXT, SPEECH_LANGS, SpeechError, speechSupported, stopRecognizing } from '../lib/speech';
import { Icon } from '../ui/Icon';
import { Sheet, useToast } from '../ui/kit';

/* Voice assistant: a floating bubble on every screen (drag it anywhere; it can also float over
 * other apps, see lib/bubble.ts). A tap opens the assistant and starts listening until Nabil taps
 * stop. He says what he did — any operation of the app — Claude proposes ONE thing, the app checks
 * it against its own data, and the normal screen opens filled in for him to review and save.
 * Questions are answered from the app's own figures. Nothing is saved without his tap. */

type Phase = 'idle' | 'listening' | 'thinking';

const KIND_LABEL: Record<AssistantPlan['kind'], string> = {
  sale: 'فاتورة بيع',
  collection: 'تحصيل من عميل',
  receive: 'استلام بضاعة',
  transfer: 'تحويل بين المحافظ',
  companyPayment: 'سداد للشركة',
  customerReturn: 'مرتجع من عميل',
  companyReturn: 'مرتجع إلى الشركة',
  stockCount: 'جرد الشاحنة',
  noticeStatus: 'إشعار بنكي',
  newCustomer: 'عميل جديد',
  open: 'فتح صفحة',
  question: 'سؤال',
  unclear: 'غير واضح',
};
const FORM_LABEL: Partial<Record<AssistantPlan['kind'], string>> = {
  sale: 'افتح الفاتورة للمراجعة',
  collection: 'افتح التحصيل للمراجعة',
  receive: 'افتح الاستلام للمراجعة',
  transfer: 'افتح التحويل للمراجعة',
  companyPayment: 'افتح السداد للمراجعة',
  customerReturn: 'افتح المرتجع للمراجعة',
  companyReturn: 'افتح المرتجع للمراجعة',
  stockCount: 'افتح الجرد للمراجعة',
};
const PAY_LABEL = { cash: 'نقدي', credit: 'آجل', partial: 'جزئي' } as const;
const where = (m: string, bank?: string) => (m === 'company' ? `حساب الشركة${bank ? ` ${BANK_LABEL[bank as keyof typeof BANK_LABEL]}` : ''}` : WALLET_LABEL[m as keyof typeof WALLET_LABEL]);

const SIZE = 60;
const POS_KEY = 'nabil.bubblePos';
type BubblePos = { side: 'left' | 'right'; bottom: number };
function loadPos(): BubblePos {
  try {
    const p = JSON.parse(localStorage.getItem(POS_KEY) ?? 'null') as BubblePos | null;
    if (p && (p.side === 'left' || p.side === 'right') && typeof p.bottom === 'number') return p;
  } catch {
    /* default */
  }
  return { side: 'right', bottom: 96 };
}
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Floating bubble on every screen: tap to talk, drag to move (it sticks to the nearest side). */
export function AssistantBubble() {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<BubblePos>(loadPos);
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const start = useRef<{ px: number; py: number; x: number; y: number; moved: boolean } | null>(null);
  const last = useRef<{ x: number; y: number } | null>(null);
  const dragged = useRef(false);

  // Opened by a tap on the bubble that floats over other apps.
  useEffect(() => onBubbleLaunch(() => setOpen(true)), []);

  function down(e: React.PointerEvent<HTMLButtonElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    start.current = { px: e.clientX, py: e.clientY, x: r.left, y: r.top, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function move(e: React.PointerEvent<HTMLButtonElement>) {
    const s = start.current;
    if (!s) return;
    const dx = e.clientX - s.px;
    const dy = e.clientY - s.py;
    if (!s.moved && Math.abs(dx) + Math.abs(dy) < 8) return;
    s.moved = true;
    last.current = { x: clamp(s.x + dx, 4, window.innerWidth - SIZE - 4), y: clamp(s.y + dy, 56, window.innerHeight - SIZE - 8) };
    setDrag(last.current);
  }
  function up() {
    const s = start.current;
    start.current = null;
    dragged.current = Boolean(s?.moved);
    if (!s?.moved || !last.current) return;
    const { x, y } = last.current;
    const p: BubblePos = { side: x + SIZE / 2 < window.innerWidth / 2 ? 'left' : 'right', bottom: Math.round(window.innerHeight - y - SIZE) };
    setPos(p);
    setDrag(null);
    try {
      localStorage.setItem(POS_KEY, JSON.stringify(p));
    } catch {
      /* not remembered */
    }
  }

  const bottom = clamp(pos.bottom, 16, Math.max(16, window.innerHeight - SIZE - 70));
  const style: React.CSSProperties = drag ? { left: drag.x, top: drag.y } : { [pos.side]: 14, bottom: `calc(${bottom}px + var(--safe-bottom))` };
  return (
    <>
      {!open && (
        <button
          className={`bubble${drag ? ' dragging' : ''}`}
          style={style}
          aria-label="المساعد الصوتي"
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          onClick={() => {
            if (dragged.current) dragged.current = false;
            else setOpen(true);
          }}
        >
          <Icon name="mic" style={{ width: 28, height: 28 }} />
        </button>
      )}
      <Sheet open={open} onClose={() => setOpen(false)}>
        <AssistantPanel onClose={() => setOpen(false)} />
      </Sheet>
    </>
  );
}

/** Mounted each time the sheet opens: fresh state, and it starts listening at once. */
function AssistantPanel({ onClose }: { onClose: () => void }) {
  const data = useData();
  const nav = useNavigate();
  const toast = useToast();
  const tracking = Boolean(useMoneyTracking());
  const [lang, setLang] = useState(savedSpeechLang);
  const [phase, setPhase] = useState<Phase>('idle');
  const [text, setText] = useState('');
  const [live, setLive] = useState('');
  const [plan, setPlan] = useState<AssistantPlan | null>(null);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  const typing = useRef(false);
  const canSpeak = speechSupported();
  const dataRef = useRef(data);
  dataRef.current = data;
  const trackRef = useRef(tracking);
  trackRef.current = tracking;

  useEffect(() => {
    alive.current = true;
    const t = canSpeak ? window.setTimeout(() => void mic(''), 250) : 0;
    return () => {
      alive.current = false;
      window.clearTimeout(t);
      void stopRecognizing();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const ctx = (): PlanContext => ({ items: dataRef.current.itemsById, customers: dataRef.current.customersById, ops: dataRef.current.ops, today: todayISO(), tracking: trackRef.current, defaultDate: carriedDate(dataRef.current.ops, todayISO(), Date.now()) });

  async function understand(said: string) {
    const t = said.trim();
    if (!t) return;
    if (phase === 'listening') {
      typing.current = true;
      void stopRecognizing();
    }
    setError('');
    setDone('');
    setPlan(null);
    setPhase('thinking');
    const d = dataRef.current;
    const r = await askAssistant(buildRequest(t, todayISO(), d.items, d.customers, d.ops, trackRef.current));
    if (!alive.current) return;
    setPhase('idle');
    if (!r.ok) return setError(ASK_ERROR_TEXT[r.error]);
    setPlan(planFrom(r.raw, ctx()));
  }

  /** Tap once to start, tap again when finished: pauses while he thinks do not stop it. */
  async function mic(base: string) {
    if (phase === 'listening') return void stopRecognizing();
    setError('');
    setDone('');
    setPlan(null);
    setPhase('listening');
    setLive(base);
    try {
      const heard = await recognize(lang, (t) => setLive(base ? `${base} ${t}` : t));
      if (!alive.current) return;
      setLive('');
      // He stopped listening himself to type: his typed text wins, and no error.
      if (typing.current) {
        typing.current = false;
        return;
      }
      setPhase('idle');
      if (!heard) {
        setText(base);
        return setError(SPEECH_ERROR_TEXT.failed);
      }
      const full = base ? `${base} ${heard}` : heard;
      setText(full);
      await understand(full);
    } catch (e) {
      if (!alive.current) return;
      setPhase('idle');
      setLive('');
      setError(e instanceof SpeechError ? SPEECH_ERROR_TEXT[e.reason] : SPEECH_ERROR_TEXT.failed);
    }
  }

  function again() {
    setText('');
    setPlan(null);
    setError('');
    setDone('');
    if (canSpeak) void mic('');
  }

  function go(path: string) {
    onClose();
    nav(path);
  }

  function openForm() {
    if (!plan) return;
    const path = FORM_PATH[plan.kind];
    if (!path) return;
    const id = putDraft(plan);
    go(`${path}${path.includes('?') ? '&' : '?'}draft=${id}`);
  }

  async function confirmNotices() {
    if (!plan || plan.kind !== 'noticeStatus' || !plan.noticeIds.length) return;
    setBusy(true);
    try {
      for (const id of plan.noticeIds) await saveNoticeStatus(db, id, plan.status);
      setDone(plan.status === 'sent' ? `سُجّل ${plan.noticeIds.length === 1 ? 'الإشعار' : `${plan.noticeIds.length} إشعارات`} كمُرسل إلى واتساب` : 'سُجّل تأكيد الشركة');
      setPlan(null);
      setText('');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'تعذّر الحفظ', true);
    } finally {
      setBusy(false);
    }
  }

  async function addNewCustomer(name: string, extra?: { phone?: string; area?: string }) {
    setBusy(true);
    try {
      const c = await addCustomer(db, { name, ...extra });
      if (plan && (plan.kind === 'sale' || plan.kind === 'collection' || plan.kind === 'customerReturn')) {
        setPlan({ ...plan, customerId: c.id, customerName: undefined, warnings: plan.warnings.filter((w) => !w.includes(`«${name}»`)) });
        toast(`أُضيف العميل ${c.name}`);
      } else {
        setDone(`أُضيف العميل ${c.name}`);
        setPlan(null);
        setText('');
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : 'تعذّرت الإضافة', true);
    } finally {
      setBusy(false);
    }
  }

  const exItem = data.items[0]?.name ?? 'رز';
  const exUnit = data.items[0]?.units[0]?.name ?? 'كنتال';
  const exCust = data.customers.find((c) => !c.temp)?.name ?? 'أحمد';
  const examples = [`بعت لـ${exCust} 3 ${exUnit} ${exItem} آجل`, `سدد لي ${exCust} 5000`, `استلمت من المخزن 10 ${exUnit} ${exItem}`, `رجّع ${exCust} ${exUnit} ${exItem}`, `كم على ${exCust}؟`, `افتح كشف حساب ${exCust}`];
  const formLabel = plan && !plan.needsTracking ? FORM_LABEL[plan.kind] : undefined;
  const listening = phase === 'listening';

  let primary: { label: string; icon: 'edit' | 'check' | 'chevron' | 'settings'; run: () => void; disabled?: boolean } | null = null;
  if (plan?.needsTracking) primary = { label: 'فتح الإعدادات لتفعيل تتبع المال', icon: 'settings', run: () => go('/settings') };
  else if (formLabel) primary = { label: formLabel, icon: 'edit', run: openForm };
  else if (plan?.kind === 'noticeStatus') primary = { label: plan.status === 'sent' ? 'تأكيد: أُرسل إلى واتساب' : 'تأكيد: أكدته الشركة', icon: 'check', run: () => void confirmNotices(), disabled: !plan.noticeIds.length || busy };
  else if (plan?.kind === 'newCustomer') primary = { label: 'إضافة العميل', icon: 'check', run: () => void addNewCustomer(plan.name, { phone: plan.phone, area: plan.area }), disabled: busy };
  else if (plan?.kind === 'open') primary = { label: `فتح: ${plan.label}`, icon: 'chevron', run: () => go(plan.path) };

  return (
    <>
      <div className="head" style={{ flexDirection: 'row', alignItems: 'center' }}>
        <h2 style={{ flex: 1 }}>المساعد</h2>
        {canSpeak && (
          <div className="hs" role="radiogroup" aria-label="لغة الكلام" style={{ flex: 'none', maxWidth: '72%' }}>
            {SPEECH_LANGS.map((l) => (
              <button key={l.code} role="radio" aria-checked={lang === l.code} disabled={listening} className={`chip${lang === l.code ? ' on' : ''}`} style={{ minHeight: 36, fontSize: 12.5, padding: '0 11px' }} onClick={() => { setLang(l.code); saveSpeechLang(l.code); }}>
                {l.label}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="body" style={{ padding: '0 16px 12px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, paddingTop: 6 }}>
          {canSpeak ? (
            <>
              <button className={`mic${listening ? ' on' : ''}`} aria-label={listening ? 'انتهيت' : 'تكلّم'} disabled={phase === 'thinking'} onClick={() => void mic(plan ? '' : text.trim())}>
                <Icon name={listening ? 'stop' : 'mic'} style={{ width: 38, height: 38 }} />
              </button>
              <div style={{ fontWeight: 600, fontSize: 15, textAlign: 'center' }}>
                {listening ? 'أستمع… تكلّم براحتك، واضغط الزر الأحمر عند الانتهاء' : phase === 'thinking' ? 'أفهم ما قلت…' : 'اضغط وقل ما فعلت أو ما تريد'}
              </div>
            </>
          ) : (
            <div className="sub" style={{ textAlign: 'center' }}>اكتب ما فعلت وسأفهمه وأجهّز العملية لك.</div>
          )}
        </div>
        <label className="field">
          <span className="lbl">{canSpeak ? 'ما قلته (يمكنك تصحيحه أو الكتابة مباشرة)' : 'ما فعلت'}</span>
          <textarea
            className="inp"
            rows={3}
            value={listening ? live : text}
            placeholder={listening ? '' : examples[0]}
            onFocus={() => {
              // Typing instead of talking: stop listening quietly and keep what was heard.
              if (phase === 'listening') {
                typing.current = true;
                setText(live);
                setLive('');
                setPhase('idle');
                void stopRecognizing();
              }
            }}
            onChange={(e) => { setText(e.target.value); setPlan(null); }}
            style={{ padding: '12px 14px', resize: 'none', lineHeight: 1.6 }}
          />
        </label>
        {!text && !plan && phase === 'idle' && !done && (
          <div className="hs">
            {examples.map((x) => (
              <button key={x} className="chip" style={{ fontSize: 13, minHeight: 38 }} onClick={() => setText(x)}>{x}</button>
            ))}
          </div>
        )}
        {phase === 'thinking' && (
          <div className="card pad" style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <span className="spin" aria-hidden="true" />
            <span className="sub">أفهم ما قلت وأطابقه مع أصنافك وعملائك…</span>
          </div>
        )}
        {error && <div className="note red" role="alert">{error}</div>}
        {done && <div className="note blue" role="status">{done}</div>}
        {plan && <PlanCard plan={plan} data={data} tracking={tracking} ctx={ctx()} onAddCustomer={(n) => void addNewCustomer(n)} />}
        <div className="sub" style={{ fontSize: 12 }}>المساعد لا يحفظ شيئًا بنفسه: يجهّز العملية وأنت تراجعها وتحفظها. يحتاج إنترنت.</div>
      </div>
      <div style={{ display: 'flex', gap: 8, padding: '10px 16px 14px', borderTop: '1px solid var(--line)' }}>
        {plan || done ? (
          <>
            {primary && (
              <button className="btn btn-p" style={{ flex: 1, minHeight: 54 }} disabled={primary.disabled} onClick={primary.run}>
                <Icon name={primary.icon} />
                {primary.label}
              </button>
            )}
            <button className={`btn ${primary ? 'btn-g' : 'btn-p'}`} style={{ flex: primary ? 'none' : 1, minHeight: 54 }} onClick={again}>
              <Icon name="mic" />
              {primary ? 'من جديد' : 'سؤال أو عملية جديدة'}
            </button>
          </>
        ) : (
          <button className="btn btn-p btn-block" style={{ minHeight: 54 }} disabled={!(listening ? live : text).trim() || phase === 'thinking'} onClick={() => understand(listening ? live : text)}>
            <Icon name="check" />
            فهم وتجهيز العملية
          </button>
        )}
      </div>
    </>
  );
}

function lineText(l: LineDraft, data: AppData) {
  const it = data.itemsById.get(l.itemId);
  return `${l.qty} ${l.unitName} ${it?.name ?? ''}`;
}

function Lines({ lines, data }: { lines: LineDraft[]; data: AppData }) {
  if (!lines.length) return null;
  const total = lines.reduce((t, l) => t + l.qty * l.unitPrice, 0);
  return (
    <div className="list" style={{ border: '1px solid var(--line)', borderRadius: 14 }}>
      {lines.map((l, i) => (
        <div key={i} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '10px 12px', borderBottom: i < lines.length - 1 ? '1px solid #eef1f5' : 0 }}>
          <span>{lineText(l, data)}</span>
          <span className="num sub">{fmtMoney(l.unitPrice)} × {l.qty} = <b style={{ color: 'var(--ink)' }}>{fmtMoney(l.qty * l.unitPrice)}</b></span>
        </div>
      ))}
      <div style={{ display: 'flex', justifyContent: 'space-between', padding: '10px 12px', background: 'var(--soft)', fontWeight: 700 }}>
        <span>المجموع</span>
        <span className="num">{fmtMoney(total)} بر</span>
      </div>
    </div>
  );
}

function PlanCard({ plan, data, tracking, ctx, onAddCustomer }: { plan: AssistantPlan; data: AppData; tracking: boolean; ctx: PlanContext; onAddCustomer: (name: string) => void }) {
  const today = todayISO();
  const tone = plan.kind === 'unclear' ? 'red' : plan.kind === 'question' || plan.kind === 'open' ? 'blue' : 'teal';
  const hasCustomer = plan.kind === 'sale' || plan.kind === 'collection' || plan.kind === 'customerReturn';
  const customer = hasCustomer && plan.customerId ? data.customersById.get(plan.customerId) : undefined;
  const big = (v: string) => <div className="num" style={{ fontSize: 20, fontWeight: 700, color: 'var(--teal-ink)' }}>{v}</div>;
  const goodsText = (g: { itemId: string; unitName: string; qty: number }) => `حق ${g.qty} ${g.unitName} ${data.itemsById.get(g.itemId)?.name ?? ''}`;
  return (
    <div className="card pad" style={{ gap: 12 }} aria-live="polite">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span className={`pill ${tone}`}>{KIND_LABEL[plan.kind]}</span>
        {'date' in plan && plan.date !== today && <span className="pill amber num">{fmtDate(plan.date)}</span>}
      </div>

      {plan.kind === 'question' ? (
        <div className="num" style={{ fontSize: 19, fontWeight: 700, lineHeight: 1.6 }}>{answerQuestion(plan, ctx)}</div>
      ) : (
        plan.summary && <div style={{ fontSize: 15, lineHeight: 1.7 }}>{plan.summary}</div>
      )}

      {hasCustomer && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span className="avatar" style={{ width: 36, height: 36 }}><Icon name="user" small /></span>
          <span style={{ fontWeight: 600, flex: 1 }}>{customer ? customer.name : plan.customerName ? `«${plan.customerName}» — غير موجود` : 'بدون عميل'}</span>
          {plan.customerName && (
            <button className="chip" style={{ minHeight: 40, fontSize: 13 }} onClick={() => onAddCustomer(plan.customerName!)}>
              <Icon name="plus" small />
              إضافته كعميل جديد
            </button>
          )}
        </div>
      )}

      {(plan.kind === 'sale' || plan.kind === 'receive' || plan.kind === 'customerReturn' || plan.kind === 'companyReturn') && <Lines lines={plan.lines} data={data} />}

      {plan.kind === 'sale' && (
        <div className="sub num">
          الدفع: <b style={{ color: 'var(--ink)' }}>{PAY_LABEL[plan.payMode]}</b>
          {plan.payMode === 'partial' && ` · دفع الآن ${fmtMoney(plan.paid)} بر`}
          {tracking && plan.method && plan.payMode !== 'credit' && ` · ${where(plan.method, plan.bank)}`}
        </div>
      )}
      {plan.kind === 'collection' && (
        <>
          {big(`${fmtMoney(plan.amount)} بر`)}
          {plan.goods && <div className="sub">{goodsText(plan.goods)}</div>}
          {tracking && plan.method && <div className="sub">وصل إلى: <b style={{ color: 'var(--ink)' }}>{where(plan.method, plan.bank)}</b>{plan.ref && ` · ${plan.ref}`}</div>}
        </>
      )}
      {plan.kind === 'transfer' && (
        <>
          {big(`${fmtMoney(plan.amount)} بر`)}
          <div className="sub">من <b style={{ color: 'var(--ink)' }}>{WALLET_LABEL[plan.from]}</b> إلى <b style={{ color: 'var(--ink)' }}>{WALLET_LABEL[plan.to]}</b></div>
        </>
      )}
      {plan.kind === 'companyPayment' && (
        <>
          {big(`${fmtMoney(plan.amount)} بر`)}
          {plan.goods && <div className="sub">{goodsText(plan.goods)}</div>}
          <div className="sub">من <b style={{ color: 'var(--ink)' }}>{WALLET_LABEL[plan.source]}</b> إلى حساب الشركة <b style={{ color: 'var(--ink)' }}>{BANK_LABEL[plan.bank]}</b>{plan.ref && ` · ${plan.ref}`}</div>
        </>
      )}
      {plan.kind === 'customerReturn' && (
        <div className="sub">الحالة: <b style={{ color: 'var(--ink)' }}>{plan.condition === 'good' ? 'سليم يعود للشاحنة' : 'تالف'}</b> · {plan.settle === 'balance' ? 'يُخصم من رصيده' : 'رددت له المبلغ نقدًا'}</div>
      )}
      {plan.kind === 'companyReturn' && <div className="sub">السبب: <b style={{ color: 'var(--ink)' }}>{plan.reason}</b></div>}
      {plan.kind === 'stockCount' && plan.counts.length > 0 && (
        <div className="list" style={{ border: '1px solid var(--line)', borderRadius: 14 }}>
          {plan.counts.map((c) => {
            const it = data.itemsById.get(c.itemId)!;
            const rec = data.stock.get(c.itemId) ?? 0;
            return (
              <div key={c.itemId} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '10px 12px', borderBottom: '1px solid #eef1f5' }}>
                <span>{it.name}: <b>{decompose(it, c.actual).label}</b></span>
                <span className="num sub" style={{ color: c.actual === rec ? undefined : 'var(--amber-ink)' }}>المسجّل {decompose(it, rec).label}</span>
              </div>
            );
          })}
        </div>
      )}
      {plan.kind === 'noticeStatus' && plan.noticeIds.length > 0 && (
        <div className="list" style={{ border: '1px solid var(--line)', borderRadius: 14 }}>
          {notices(data.ops)
            .filter((n) => plan.noticeIds.includes(n.op.id))
            .map((n) => (
              <div key={n.op.id} className="num" style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '10px 12px', borderBottom: '1px solid #eef1f5' }}>
                <span>{n.from.kind === 'wallet' ? WALLET_LABEL[n.from.wallet] : n.from.customerId ? data.customersById.get(n.from.customerId)?.name ?? 'عميل' : 'بيع نقدي'} · {BANK_LABEL[n.bank]} · {fmtDate(n.date)}</span>
                <b>{fmtMoney(n.amount)}</b>
              </div>
            ))}
        </div>
      )}
      {plan.kind === 'newCustomer' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <b style={{ fontSize: 17 }}>{plan.name}</b>
          {(plan.phone || plan.area) && <span className="sub num">{[plan.phone, plan.area].filter(Boolean).join(' · ')}</span>}
        </div>
      )}

      {plan.warnings.map((w) => (
        <div key={w} className="note amber">{w}</div>
      ))}
      {plan.kind === 'unclear' && <div className="sub">قل العملية بجملة واحدة: من، ماذا، كم، وبأي سعر.</div>}
    </div>
  );
}
