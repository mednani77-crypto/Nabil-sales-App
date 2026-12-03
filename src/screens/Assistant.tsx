import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { db } from '../db/db';
import { addCustomer } from '../db/repo';
import { useData, type AppData } from '../hooks/useData';
import { useMoneyTracking } from '../hooks/useMoneyTracking';
import { fmtMoney } from '../domain/money';
import { answerQuestion, buildRequest, draftSaved, planFrom, putDraft, type AssistantPlan, type LineDraft, type PlanContext } from '../lib/assistant';
import { ASK_ERROR_TEXT, askAssistant } from '../lib/assistantApi';
import { fmtDate, todayISO } from '../lib/dates';
import { WALLET_LABEL } from '../lib/labels';
import { recognize, saveSpeechLang, savedSpeechLang, SPEECH_ERROR_TEXT, SPEECH_LANGS, SpeechError, speechSupported, stopRecognizing } from '../lib/speech';
import { Icon } from '../ui/Icon';
import { TopBar, useToast } from '../ui/kit';

/* Voice assistant: Nabil says what he did ("بعت لأحمد 3 كنتال رز آجل"), Claude proposes ONE
 * operation, the app checks it against its own data, and the normal form opens filled in for
 * him to review and save. Questions are answered from the app's own figures. */

type Phase = 'idle' | 'listening' | 'thinking';

// Survives a trip to the form and back (in memory only).
let session: { text: string; plan: AssistantPlan | null; draftId: string | null } = { text: '', plan: null, draftId: null };

const KIND_LABEL: Record<AssistantPlan['kind'], string> = { sale: 'فاتورة بيع', collection: 'تحصيل من عميل', receive: 'استلام بضاعة', question: 'سؤال', unclear: 'غير واضح' };
const FORM: Partial<Record<AssistantPlan['kind'], { path: string; label: string }>> = {
  sale: { path: '/sale', label: 'افتح الفاتورة للمراجعة' },
  collection: { path: '/collect', label: 'افتح التحصيل للمراجعة' },
  receive: { path: '/receive', label: 'افتح الاستلام للمراجعة' },
};
const PAY_LABEL = { cash: 'نقدي', credit: 'آجل', partial: 'جزئي' } as const;

export function AssistantScreen() {
  const data = useData();
  const nav = useNavigate();
  const toast = useToast();
  const tracking = Boolean(useMoneyTracking());
  const [lang, setLang] = useState(savedSpeechLang);
  const [phase, setPhase] = useState<Phase>('idle');
  const [text, setText] = useState(session.text);
  const [interim, setInterim] = useState('');
  const [plan, setPlan] = useState<AssistantPlan | null>(session.plan);
  const [error, setError] = useState('');
  const [savedNote, setSavedNote] = useState(false);
  const alive = useRef(true);

  // Back from a form that was saved: start fresh for the next operation.
  useEffect(() => {
    if (session.draftId && draftSaved(session.draftId)) {
      session = { text: '', plan: null, draftId: null };
      setText('');
      setPlan(null);
      setSavedNote(true);
    }
    return () => {
      alive.current = false;
      void stopRecognizing();
    };
  }, []);
  useEffect(() => {
    session = { ...session, text, plan };
  }, [text, plan]);

  const ctx = (): PlanContext => ({ items: data.itemsById, customers: data.customersById, ops: data.ops, today: todayISO() });

  async function understand(said: string) {
    const t = said.trim();
    if (!t) return;
    setError('');
    setPlan(null);
    setSavedNote(false);
    setPhase('thinking');
    const r = await askAssistant(buildRequest(t, todayISO(), data.items, data.customers));
    if (!alive.current) return;
    setPhase('idle');
    if (!r.ok) return setError(ASK_ERROR_TEXT[r.error]);
    setPlan(planFrom(r.raw, ctx()));
  }

  async function mic() {
    if (phase === 'listening') return void stopRecognizing();
    if (phase !== 'idle') return;
    setError('');
    setSavedNote(false);
    setPhase('listening');
    setInterim('');
    try {
      const heard = await recognize(lang, setInterim);
      if (!alive.current) return;
      setInterim('');
      setPhase('idle');
      if (!heard) return setError(SPEECH_ERROR_TEXT.failed);
      // A pause can cut a sentence: a new recording continues the text already there.
      const full = text.trim() && !plan ? `${text.trim()} ${heard}` : heard;
      setText(full);
      await understand(full);
    } catch (e) {
      if (!alive.current) return;
      setPhase('idle');
      setInterim('');
      setError(e instanceof SpeechError ? SPEECH_ERROR_TEXT[e.reason] : SPEECH_ERROR_TEXT.failed);
    }
  }

  function reset() {
    setText('');
    setPlan(null);
    setError('');
    session = { text: '', plan: null, draftId: null };
  }

  function open() {
    if (!plan) return;
    const f = FORM[plan.kind];
    if (!f) return;
    const id = putDraft(plan);
    session = { ...session, draftId: id };
    nav(`${f.path}?draft=${id}`);
  }

  async function addAsCustomer(name: string) {
    if (!plan || (plan.kind !== 'sale' && plan.kind !== 'collection')) return;
    try {
      const c = await addCustomer(db, { name });
      setPlan({ ...plan, customerId: c.id, customerName: undefined, warnings: plan.warnings.filter((w) => !w.includes(`«${name}»`)) });
      toast(`أُضيف العميل ${c.name}`);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'تعذّرت الإضافة', true);
    }
  }

  const exItem = data.items[0]?.name ?? 'رز';
  const exUnit = data.items[0]?.units[0]?.name ?? 'كنتال';
  const exCust = data.customers.find((c) => !c.temp)?.name ?? 'أحمد';
  const examples = [`بعت لـ${exCust} 3 ${exUnit} ${exItem} آجل`, `سدد لي ${exCust} 5000`, `استلمت من المخزن 10 ${exUnit} ${exItem}`, `كم على ${exCust}؟`];
  const canSpeak = speechSupported();
  const form = plan ? FORM[plan.kind] : undefined;

  return (
    <div className="anim">
      <TopBar title="المساعد" />
      <div className="page" style={{ paddingTop: 4 }}>
        {canSpeak && (
          <div className="hs" role="radiogroup" aria-label="لغة الكلام">
            {SPEECH_LANGS.map((l) => (
              <button key={l.code} role="radio" aria-checked={lang === l.code} className={`chip${lang === l.code ? ' on' : ''}`} style={{ minHeight: 38, fontSize: 13 }} onClick={() => { setLang(l.code); saveSpeechLang(l.code); }}>
                {l.label}
              </button>
            ))}
          </div>
        )}

        <div className="card pad" style={{ alignItems: 'center', gap: 12, paddingTop: 22 }}>
          {canSpeak ? (
            <>
              <button className={`mic${phase === 'listening' ? ' on' : ''}`} aria-label={phase === 'listening' ? 'إيقاف الاستماع' : 'تكلّم'} disabled={phase === 'thinking'} onClick={mic}>
                <Icon name={phase === 'listening' ? 'stop' : 'mic'} style={{ width: 40, height: 40 }} />
              </button>
              <div style={{ fontWeight: 600, fontSize: 15 }}>{phase === 'listening' ? 'أستمع… تكلّم الآن' : phase === 'thinking' ? 'أفهم ما قلت…' : 'اضغط وقل ما فعلت'}</div>
              {phase === 'listening' && interim && <div className="sub" style={{ textAlign: 'center' }}>{interim}</div>}
            </>
          ) : (
            <div className="sub" style={{ textAlign: 'center' }}>اكتب ما فعلت وسأفهمه وأجهّز العملية لك.</div>
          )}
          <label className="field" style={{ width: '100%' }}>
            <span className="lbl">{canSpeak ? 'ما قلته (يمكنك تصحيحه أو الكتابة مباشرة)' : 'ما فعلت'}</span>
            <textarea className="inp" rows={3} value={text} placeholder={examples[0]} onChange={(e) => { setText(e.target.value); setPlan(null); }} style={{ padding: '12px 14px', resize: 'none', lineHeight: 1.6 }} />
          </label>
          {!text && !plan && (
            <div className="hs" style={{ width: '100%' }}>
              {examples.map((x) => (
                <button key={x} className="chip" style={{ fontSize: 13, minHeight: 38 }} onClick={() => setText(x)}>{x}</button>
              ))}
            </div>
          )}
        </div>

        {savedNote && <div className="note blue">سُجّلت العملية. قل العملية التالية.</div>}
        {phase === 'thinking' && (
          <div className="card pad" style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <span className="spin" aria-hidden="true" />
            <span className="sub">أفهم ما قلت وأطابقه مع أصنافك وعملائك…</span>
          </div>
        )}
        {error && <div className="note red" role="alert">{error}</div>}
        {plan && <PlanCard plan={plan} data={data} tracking={tracking} ctx={ctx()} onAddCustomer={addAsCustomer} />}
        <div className="sub" style={{ padding: '0 4px', fontSize: 12 }}>المساعد لا يحفظ شيئًا بنفسه: يجهّز العملية وأنت تراجعها وتحفظها. يحتاج إنترنت.</div>
      </div>

      <div className="foot" style={{ display: 'flex', gap: 8 }}>
        {plan && (form || plan.kind === 'question' || plan.kind === 'unclear') ? (
          <>
            {form && (
              <button className="btn btn-p" style={{ flex: 1, minHeight: 56 }} onClick={open}>
                <Icon name="edit" />
                {form.label}
              </button>
            )}
            <button className={`btn ${form ? 'btn-g' : 'btn-p'}`} style={{ flex: form ? 'none' : 1, minHeight: 56 }} onClick={reset}>
              <Icon name="mic" />
              {form ? 'من جديد' : 'سؤال أو عملية جديدة'}
            </button>
          </>
        ) : (
          <button className="btn btn-p btn-block" style={{ minHeight: 56 }} disabled={!text.trim() || phase !== 'idle'} onClick={() => understand(text)}>
            <Icon name="check" />
            فهم وتجهيز العملية
          </button>
        )}
      </div>
    </div>
  );
}

function lineText(l: LineDraft, data: AppData) {
  const it = data.itemsById.get(l.itemId);
  return `${l.qty} ${l.unitName} ${it?.name ?? ''}`;
}

function PlanCard({ plan, data, tracking, ctx, onAddCustomer }: { plan: AssistantPlan; data: AppData; tracking: boolean; ctx: PlanContext; onAddCustomer: (name: string) => void }) {
  const today = todayISO();
  const tone = plan.kind === 'unclear' ? 'red' : plan.kind === 'question' ? 'blue' : 'teal';
  const total = plan.kind === 'sale' || plan.kind === 'receive' ? plan.lines.reduce((t, l) => t + l.qty * l.unitPrice, 0) : 0;
  const customer = (plan.kind === 'sale' || plan.kind === 'collection') && plan.customerId ? data.customersById.get(plan.customerId) : undefined;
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

      {(plan.kind === 'sale' || plan.kind === 'collection') && (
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

      {(plan.kind === 'sale' || plan.kind === 'receive') && plan.lines.length > 0 && (
        <div className="list" style={{ border: '1px solid var(--line)', borderRadius: 14 }}>
          {plan.lines.map((l, i) => (
            <div key={i} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '10px 12px', borderBottom: i < plan.lines.length - 1 ? '1px solid #eef1f5' : 0 }}>
              <span>{lineText(l, data)}</span>
              <span className="num sub">{fmtMoney(l.unitPrice)} × {l.qty} = <b style={{ color: 'var(--ink)' }}>{fmtMoney(l.qty * l.unitPrice)}</b></span>
            </div>
          ))}
          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '10px 12px', background: 'var(--soft)', fontWeight: 700 }}>
            <span>المجموع</span>
            <span className="num">{fmtMoney(total)} بر</span>
          </div>
        </div>
      )}

      {plan.kind === 'sale' && (
        <div className="sub num">الدفع: <b style={{ color: 'var(--ink)' }}>{PAY_LABEL[plan.payMode]}</b>{plan.payMode === 'partial' && ` · دفع الآن ${fmtMoney(plan.paid)} بر`}{tracking && plan.method && plan.payMode !== 'credit' && ` · ${plan.method === 'company' ? 'إلى حساب الشركة' : WALLET_LABEL[plan.method]}`}</div>
      )}
      {plan.kind === 'collection' && (
        <div className="num" style={{ fontSize: 20, fontWeight: 700, color: 'var(--teal-ink)' }}>
          {fmtMoney(plan.amount)} بر
          {plan.goods && <span className="sub" style={{ fontWeight: 500, marginInlineStart: 8 }}>حق {plan.goods.qty} {plan.goods.unitName} {data.itemsById.get(plan.goods.itemId)?.name}</span>}
          {tracking && plan.method && <span className="sub" style={{ fontWeight: 500, marginInlineStart: 8 }}>· {plan.method === 'company' ? 'إلى حساب الشركة' : WALLET_LABEL[plan.method]}</span>}
        </div>
      )}

      {plan.warnings.map((w) => (
        <div key={w} className="note amber">{w}</div>
      ))}
      {plan.kind === 'unclear' && <div className="sub">قل العملية بجملة واحدة: من، ماذا، كم، وبأي سعر.</div>}
    </div>
  );
}
