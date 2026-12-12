import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { db } from '../db/db';
import { buildBackup, restoreBackup } from '../db/backup';
import { getDevice, resetAll, setMoneyTracking, settleWalletsToCompany } from '../db/repo';
import { useMoneyTracking } from '../hooks/useMoneyTracking';
import { useData } from '../hooks/useData';
import { fmtMoney } from '../domain/money';
import { walletAccount, WALLETS } from '../domain/types';
import { activeProfile, addProfile, listProfiles, MAIN_ID, removeProfile, renameProfile, switchProfile, viewerProfile, type Profile } from '../db/profiles';
import { loadDemo } from '../db/seed';
import { fmtDate, fmtTime, todayISO } from '../lib/dates';
import { resetAccountEverywhere, syncNow, useSyncStatus } from '../sync/service';
import { supabase, viewableAccounts } from '../sync/supabase';
import { Icon } from '../ui/Icon';
import { TopBar, useToast } from '../ui/kit';
import { PinPad, setPin, usePinEnabled } from '../ui/Lock';
import { Sheet } from '../ui/kit';
import { askOverlayPermission, bubbleStatus, outsideBubbleSupported, setOutsideBubble } from '../lib/bubble';

export function SettingsScreen() {
  const toast = useToast();
  const nav = useNavigate();
  const [busy, setBusy] = useState(false);
  const signedIn = Boolean(useSyncStatus().session);
  const [device, setDevice] = useState<{ code: string } | null>(null);
  useEffect(() => {
    getDevice(db).then(setDevice);
  }, []);
  const counts = useLiveQuery(async () => ({ ops: await db.operations.count(), items: await db.items.count(), customers: await db.customers.count() }), []);
  const view = activeProfile().viewOf;

  async function demo() {
    if (counts && counts.ops > 0 && !window.confirm('سيُستبدل كل ما على هذا الجهاز ببيانات تجريبية. متابعة؟')) return;
    setBusy(true);
    try {
      await loadDemo(db);
      toast('حُمّلت البيانات التجريبية');
      nav('/');
    } finally {
      setBusy(false);
    }
  }

  async function wipe() {
    if (signedIn) {
      if (!window.confirm('حذف كل البيانات من هذا الجهاز ومن السحابة ومن كل الأجهزة المرتبطة بالحساب؟')) return;
      if (!window.confirm('تأكيد أخير: كل العمليات والأصناف والعملاء ستُحذف نهائيًا ولا يمكن التراجع.')) return;
      setBusy(true);
      try {
        await resetAccountEverywhere();
        toast('حُذفت كل البيانات. الأجهزة الأخرى تُمسح عند مزامنتها التالية.');
        nav('/');
      } catch (e) {
        toast('لم يتم الحذف: ' + (e as Error).message, true);
      } finally {
        setBusy(false);
      }
      return;
    }
    if (!window.confirm('حذف كل البيانات من هذا الجهاز؟ لا يمكن التراجع.')) return;
    await resetAll(db);
    toast('حُذفت البيانات من هذا الجهاز');
    nav('/');
  }

  if (view) {
    return (
      <div className="anim">
        <TopBar title="الإعدادات" />
        <div className="page" style={{ paddingTop: 4 }}>
          <ViewOnlyCard label={view.label} />
          <ProfilesCard />
          <LockCard />
          <span className="sub num" style={{ padding: '0 4px' }}>
            عمليات: {counts?.ops ?? 0} · أصناف: {counts?.items ?? 0} · عملاء: {counts?.customers ?? 0}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="anim">
      <TopBar title="الإعدادات" />
      <div className="page" style={{ paddingTop: 4 }}>
        <ManagerCard />
        <ProfilesCard />
        <SyncCard />
        <MoneyTrackingCard />
        <BubbleCard />
        <LockCard />
        <BackupCard />

        <div className="sec">البيانات</div>
        <Link className="btn btn-g" to="/opening">الأرصدة الافتتاحية</Link>
        <span className="sub num" style={{ padding: '0 4px' }}>
          رمز هذا الجهاز: {device?.code ?? '…'} · عمليات: {counts?.ops ?? 0} · أصناف: {counts?.items ?? 0} · عملاء: {counts?.customers ?? 0}
        </span>

        <div className="sec">للتجربة</div>
        <button className="btn btn-d" disabled={busy || signedIn} onClick={demo}>تحميل بيانات تجريبية</button>
        {signedIn && <span className="sub" style={{ padding: '0 4px', fontSize: 12.5 }}>البيانات التجريبية متاحة فقط بدون تسجيل دخول، حتى لا تُرفع إلى حسابك.</span>}
        <button className="btn btn-g" style={{ color: 'var(--red)' }} disabled={busy} onClick={wipe}>{signedIn ? 'حذف كل البيانات (الجهاز والسحابة)' : 'حذف كل البيانات من هذا الجهاز'}</button>
        <div className="note amber">للتجربة فقط قبل بدء العمل الحقيقي. بعد بدء الاستخدام الفعلي سيُزال هذان الزران.</div>
      </div>
    </div>
  );
}

/* ---------------- Manager view ---------------- */

/** Accounts this sign-in may view (granted on the server). Shown only when there is at least one,
 *  so a rep never sees it. Tapping one opens that account's data read-only. */
function ManagerCard() {
  const st = useSyncStatus();
  const userId = st.session?.user.id;
  const [list, setList] = useState<{ ownerId: string; label: string }[]>([]);
  useEffect(() => {
    const sb = supabase();
    if (!sb || !userId || !st.online) return;
    let alive = true;
    viewableAccounts(sb, userId).then((l) => alive && setList(l));
    return () => {
      alive = false;
    };
  }, [userId, st.online]);
  if (!userId || !list.length) return null;
  const from = activeProfile().id;
  return (
    <div className="card pad" style={{ gap: 10 }}>
      <b>حسابات المندوبين (للمدير)</b>
      <span className="sub" style={{ fontSize: 12.5 }}>اضغط على الحساب لترى كل بياناته: المخزون والفواتير والعملاء وحساب الشركة والتقارير. للعرض فقط، لا يتغيّر شيء عنده.</span>
      {list.map((a) => (
        <button
          key={a.ownerId}
          className="lrow"
          style={{ border: 0, borderRadius: 14, background: 'var(--blue-soft)', width: '100%', textAlign: 'right', cursor: 'pointer' }}
          onClick={() => switchProfile(viewerProfile(a.ownerId, a.label, from, new Date().toISOString()).id)}
        >
          <span className="avatar" style={{ background: '#fff', color: 'var(--blue)' }}><Icon name="eye" /></span>
          <span className="grow"><span className="name">{a.label}</span><span className="meta">عرض البيانات</span></span>
          <Icon name="chevron" small style={{ color: 'var(--blue)' }} />
        </button>
      ))}
    </div>
  );
}

/** Status of the read-only copy, a refresh button and the way back. */
function ViewOnlyCard({ label }: { label: string }) {
  const toast = useToast();
  const st = useSyncStatus();
  const back = activeProfile().authFrom;
  return (
    <div className="card pad" style={{ gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <span className="avatar" style={{ background: 'var(--blue-soft)', color: 'var(--blue)' }}><Icon name="eye" /></span>
        <span style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <b>تشاهد حساب {label}</b>
          <span className="sub num" style={{ fontSize: 12.5 }}>
            للعرض فقط
            {st.lastAt ? ` · آخر تحديث ${fmtDate(st.lastAt.slice(0, 10)) === fmtDate(todayISO()) ? 'اليوم' : fmtDate(st.lastAt.slice(0, 10))} ${fmtTime(st.lastAt)}` : ''}
          </span>
        </span>
      </div>
      {!st.session && <div className="note amber">انتهى تسجيل دخولك. ارجع لحسابك وسجّل الدخول، ثم افتح {label} من جديد.</div>}
      {st.lastError && <div className="note red">{st.lastError}</div>}
      <div className="grid2" style={{ gap: 8 }}>
        <button className="btn btn-g" disabled={st.running || !st.online || !st.session} onClick={() => syncNow().then(() => toast('حُدّثت البيانات'))}>تحديث الآن</button>
        {back && <button className="btn btn-d" onClick={() => switchProfile(back)}>رجوع لحسابي</button>}
      </div>
    </div>
  );
}

/* ---------------- Several accounts on this phone ---------------- */
function ProfilesCard() {
  const toast = useToast();
  const [list, setList] = useState<Profile[]>(listProfiles);
  const active = activeProfile();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [edit, setEdit] = useState<Profile | null>(null);
  const [ask, setAsk] = useState<Profile | null>(null);

  function add() {
    try {
      const p = addProfile(name, new Date().toISOString());
      setName('');
      setAdding(false);
      setList(listProfiles());
      toast(`أُضيف «${p.name}» — اضغط «فتح» للعمل عليه`);
    } catch (e) {
      toast((e as Error).message, true);
    }
  }

  return (
    <div className="card pad" style={{ gap: 10 }}>
      <b>الحسابات على هذا الهاتف</b>
      <span className="sub" style={{ fontSize: 12.5 }}>لكل حساب بياناته وتسجيل دخوله المستقل — مثلًا: العمل الحالي، وحساب آخر لإدخال ومراجعة فترة سابقة.</span>
      {list.map((p) => {
        const on = p.id === active.id;
        return (
          <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 14, background: on ? 'var(--teal-soft)' : 'var(--soft)' }}>
            <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
              <b style={{ fontSize: 14.5 }}>{p.name}</b>
              <span className="sub" style={{ fontSize: 12, direction: 'ltr', textAlign: 'right' }}>{p.viewOf ? 'للعرض فقط' : p.email ?? 'لم يُربط ببريد بعد'}</span>
            </span>
            {on ? <span className="pill teal">مفتوح الآن</span> : <button className="chip on" onClick={() => switchProfile(p.id)}>فتح</button>}
            <button className="icbtn" aria-label={`تعديل ${p.name}`} onClick={() => { setEdit(p); setName(p.name); }} style={{ width: 40, height: 40 }}>
              <Icon name="edit" small />
            </button>
          </div>
        );
      })}
      {adding ? (
        <div style={{ display: 'flex', gap: 8 }}>
          <input className="inp" autoFocus placeholder="اسم الحساب، مثلًا: بيانات سابقة" value={name} onChange={(e) => setName(e.target.value)} style={{ flex: 1 }} />
          <button className="btn btn-d" onClick={add}>إضافة</button>
        </div>
      ) : (
        <button className="btn btn-g" onClick={() => { setAdding(true); setName(''); }}><Icon name="plus" small />إضافة حساب آخر</button>
      )}

      <Sheet open={Boolean(edit)} onClose={() => { setEdit(null); setAsk(null); }}>
        {edit && (
          <div style={{ padding: '4px 16px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
            <h2>تعديل الحساب</h2>
            <label className="field"><span className="lbl">الاسم</span><input className="inp" value={name} onChange={(e) => setName(e.target.value)} /></label>
            <button className="btn btn-p" onClick={() => { try { renameProfile(edit.id, name); setList(listProfiles()); setEdit(null); toast('حُفظ الاسم'); } catch (e) { toast((e as Error).message, true); } }}>حفظ</button>
            {edit.id !== MAIN_ID && edit.id !== active.id && !ask && (
              <button className="btn btn-g" style={{ color: 'var(--red)', borderColor: '#e9a79f' }} onClick={() => setAsk(edit)}>
                <Icon name="trash" small />
                إزالته من هذا الهاتف
              </button>
            )}
            {ask && (
              <div className="note red" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <span>تُمسح بياناته من هذا الهاتف فقط. إن كان مسجّلًا ببريد فبياناته باقية في السحابة وتعود عند فتحه من جديد.</span>
                <button className="btn btn-d" style={{ background: 'var(--red)' }} onClick={async () => { await removeProfile(ask.id); setList(listProfiles()); setAsk(null); setEdit(null); toast('أُزيل الحساب من الهاتف'); }}>نعم، أزله</button>
              </div>
            )}
            {(edit.id === MAIN_ID || edit.id === active.id) && <span className="sub" style={{ fontSize: 12 }}>{edit.id === active.id && edit.id !== MAIN_ID ? 'لإزالته افتح حسابًا آخر أولًا.' : 'الحساب الأساسي لا يُزال.'}</span>}
          </div>
        )}
      </Sheet>
    </div>
  );
}

/* ---------------- Optional money tracking ---------------- */
/** The assistant bubble over other apps (Android). Inside the app the bubble is always there. */
function BubbleCard() {
  const [st, setSt] = useState<{ enabled: boolean; canDraw: boolean } | null>(null);
  useEffect(() => {
    if (!outsideBubbleSupported()) return;
    const refresh = () => void bubbleStatus().then(setSt);
    refresh();
    // Coming back from Android's permission page.
    const onVis = () => document.visibilityState === 'visible' && refresh();
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);
  if (!outsideBubbleSupported()) return null;
  const on = Boolean(st?.enabled);
  const needsPermission = on && st?.canDraw === false;

  async function toggle() {
    const next = await setOutsideBubble(!on);
    setSt(next);
    if (!on && next && !next.canDraw) await askOverlayPermission();
  }

  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '14px 16px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <span style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <b>فقاعة المساعد فوق التطبيقات الأخرى</b>
          <span className="sub" style={{ fontSize: 12.5 }}>
            {on && !needsPermission
              ? 'مُفعّلة: عندما تخرج من التطبيق تبقى الفقاعة على الشاشة. اضغطها لتسجيل عملية بالصوت، واسحبها لتحريكها.'
              : 'داخل التطبيق الفقاعة موجودة دائمًا. فعّل هذا لتظهر أيضًا فوق واتساب وباقي التطبيقات.'}
          </span>
        </span>
        <button role="switch" aria-checked={on} aria-label="فقاعة المساعد فوق التطبيقات" className={on ? 'btn btn-g' : 'btn btn-d'} style={{ minHeight: 44, padding: '0 16px' }} onClick={toggle}>
          {on ? 'إيقاف' : 'تفعيل'}
        </button>
      </div>
      {needsPermission && (
        <div className="note amber" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ flex: 1 }}>اسمح لـ«مساعد نبيل» بالظهور فوق التطبيقات الأخرى، ثم ارجع إلى التطبيق.</span>
          <button className="chip" style={{ minHeight: 40 }} onClick={() => void askOverlayPermission()}>منح الإذن</button>
        </div>
      )}
    </div>
  );
}

function MoneyTrackingCard() {
  const toast = useToast();
  const data = useData();
  const on = useMoneyTracking();
  const [ask, setAsk] = useState<'on' | 'off' | null>(null);
  const held = WALLETS.reduce((t, w) => t + (data.balances.get(walletAccount(w)) ?? 0), 0);

  async function turnOn() {
    await setMoneyTracking(db, true);
    setAsk(null);
    toast('تتبع المال مُفعّل — ظهرت المحافظ والسداد للشركة');
  }
  async function turnOff(settle: boolean) {
    if (settle && held > 0) await settleWalletsToCompany(db, todayISO());
    await setMoneyTracking(db, false);
    setAsk(null);
    toast(settle && held > 0 ? 'أُوقف التتبع، واعتُبر ما في المحافظ مسددًا للشركة' : 'أُوقف تتبع المال');
  }

  return (
    <>
      <div className="card" style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '14px 16px' }}>
        <span style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <b>تتبع المال (المحافظ والسداد للشركة)</b>
          <span className="sub" style={{ fontSize: 12.5 }}>
            {on ? 'مُفعّل: المبالغ تذهب إلى محافظك، ودين الشركة ينخفض عند تسجيل السداد.' : 'غير مُفعّل: كل مبلغ من العملاء يُخصم مباشرة من دين الشركة.'}
          </span>
        </span>
        <button role="switch" aria-checked={Boolean(on)} aria-label="تتبع المال" className={on ? 'btn btn-g' : 'btn btn-d'} style={{ minHeight: 44, padding: '0 16px' }} onClick={() => setAsk(on ? 'off' : 'on')}>
          {on ? 'إيقاف' : 'تفعيل'}
        </button>
      </div>
      <Sheet open={ask !== null} onClose={() => setAsk(null)}>
        <div style={{ padding: '4px 16px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          {ask === 'on' ? (
            <>
              <h2>تفعيل تتبع المال</h2>
              <div className="sub" style={{ lineHeight: 1.8 }}>
                من الآن: تختار عند كل تحصيل أو بيع نقدي أين وصل المبلغ (نقد، CBE، Ebirr، أو حساب الشركة مباشرة).
                المال يبقى في محافظك، ودين الشركة ينخفض فقط عند تسجيل «سداد للشركة». وتعود الإشعارات البنكية وواتساب.
                <br />العمليات المسجلة قبل التفعيل لا تتغير أرقامها.
              </div>
              <button className="btn btn-p" onClick={turnOn}>تفعيل</button>
            </>
          ) : (
            <>
              <h2>إيقاف تتبع المال</h2>
              <div className="sub" style={{ lineHeight: 1.8 }}>
                من الآن: كل مبلغ من العملاء يُخصم مباشرة من دين الشركة. العمليات المسجلة قبل الإيقاف لا تتغير أرقامها.
              </div>
              {held > 0 ? (
                <>
                  <div className="note amber num">معك الآن <b>{fmtMoney(held)}</b> بر في المحافظ لم تُسجَّل كسداد للشركة.</div>
                  <button className="btn btn-p" onClick={() => turnOff(true)}>اعتبرها مسددة للشركة ثم أوقف</button>
                  <button className="btn btn-g" onClick={() => turnOff(false)}>أوقف دون تسوية (يبقى دين الشركة كما هو)</button>
                </>
              ) : (
                <button className="btn btn-d" onClick={() => turnOff(false)}>إيقاف</button>
              )}
            </>
          )}
          <button className="btn btn-g" onClick={() => setAsk(null)}>تراجع</button>
        </div>
      </Sheet>
    </>
  );
}

/* ---------------- Account & sync ---------------- */
function SyncCard() {
  const toast = useToast();
  const st = useSyncStatus();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  if (!st.configured) {
    return (
      <div className="card pad">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span className="avatar" style={{ background: 'var(--amber-soft)', color: 'var(--amber-ink)' }}><Icon name="cloud" /></span>
          <span style={{ flex: 1 }}><b>المزامنة غير مفعّلة بعد</b><div className="sub" style={{ fontSize: 12.5 }}>البيانات محفوظة على هذا الجهاز فقط وتعمل دون إنترنت.</div></span>
        </div>
      </div>
    );
  }

  async function auth(kind: 'in' | 'up') {
    const sb = supabase()!;
    setBusy(true);
    try {
      const r = kind === 'in' ? await sb.auth.signInWithPassword({ email: email.trim(), password }) : await sb.auth.signUp({ email: email.trim(), password });
      if (r.error) throw r.error;
      if (kind === 'up' && !r.data.session) toast('أُرسل رابط تأكيد إلى بريدك. افتحه ثم سجّل الدخول.');
      else toast('تم تسجيل الدخول — بدأت المزامنة');
      setPassword('');
    } catch (e) {
      const m = (e as Error).message;
      toast(/invalid login/i.test(m) ? 'البريد أو كلمة السر غير صحيحة' : /least 6/i.test(m) ? 'كلمة السر 6 أحرف على الأقل' : m, true);
    } finally {
      setBusy(false);
    }
  }

  if (!st.session) {
    return (
      <div className="card pad" style={{ gap: 12 }}>
        <b>الحساب والمزامنة</b>
        <span className="sub" style={{ fontSize: 13 }}>سجّل الدخول لحفظ بياناتك في السحابة والوصول إليها من هاتف آخر أو من الكمبيوتر. بياناتك الحالية على هذا الجهاز تبقى كما هي وتُرفع تلقائيًا.</span>
        <input className="inp" type="email" dir="ltr" style={{ textAlign: 'right' }} autoComplete="email" placeholder="البريد الإلكتروني" value={email} onChange={(e) => setEmail(e.target.value)} />
        <input className="inp" type="password" dir="ltr" style={{ textAlign: 'right' }} autoComplete="current-password" placeholder="كلمة السر" value={password} onChange={(e) => setPassword(e.target.value)} />
        <div className="grid2" style={{ gap: 8 }}>
          <button className="btn btn-d" disabled={busy} onClick={() => auth('in')}>دخول</button>
          <button className="btn btn-g" disabled={busy} onClick={() => auth('up')}>إنشاء الحساب</button>
        </div>
      </div>
    );
  }

  const tone = !st.online ? ['var(--amber-soft)', 'var(--amber-ink)', 'دون اتصال · الحفظ على الهاتف'] : st.lastError ? ['var(--red-soft)', 'var(--red)', 'تعذّرت آخر مزامنة — ستُعاد تلقائيًا'] : st.running || st.pending ? ['var(--blue-soft)', 'var(--blue)', 'جارٍ الرفع…'] : ['var(--teal-soft)', 'var(--teal-ink)', 'متصل · كل البيانات متزامنة'];
  return (
    <div className="card pad" style={{ gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <span className="avatar" style={{ background: tone[0], color: tone[1] }}><Icon name="cloud" /></span>
        <span style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <b>{tone[2]}</b>
          <span className="sub num" style={{ fontSize: 12.5 }}>
            {st.session.user.email}
            {st.lastAt ? ` · آخر مزامنة ${fmtDate(st.lastAt.slice(0, 10)) === fmtDate(todayISO()) ? 'اليوم' : fmtDate(st.lastAt.slice(0, 10))} ${fmtTime(st.lastAt)}` : ''}
          </span>
        </span>
      </div>
      <div className="grid2" style={{ gap: 8, textAlign: 'center' }}>
        <div style={{ background: 'var(--soft)', borderRadius: 12, padding: '10px 4px' }}><b className="num" style={{ fontSize: 18 }}>{st.pending}</b><div className="sub" style={{ fontSize: 11.5 }}>بانتظار الرفع</div></div>
        <div style={{ background: 'var(--soft)', borderRadius: 12, padding: '10px 4px' }}><b className="num" style={{ fontSize: 18 }}>{st.lastError ? 1 : 0}</b><div className="sub" style={{ fontSize: 11.5 }}>أخطاء</div></div>
      </div>
      {st.lastError && <div className="note red">{st.lastError}</div>}
      <div className="grid2" style={{ gap: 8 }}>
        <button className="btn btn-g" disabled={st.running || !st.online} onClick={() => syncNow().then(() => toast('اكتملت المزامنة'))}>مزامنة الآن</button>
        <button className="btn btn-g" onClick={async () => { await supabase()!.auth.signOut(); toast('خرجت من الحساب — بياناتك على الجهاز باقية'); }}>خروج</button>
      </div>
    </div>
  );
}

/* ---------------- PIN lock ---------------- */
function LockCard() {
  const toast = useToast();
  const enabled = usePinEnabled();
  const [step, setStep] = useState<'off' | 'new' | 'confirm'>('off');
  const first = useRef('');
  return (
    <>
      <div className="card" style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '14px 16px' }}>
        <span style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <b>قفل التطبيق برمز سري</b>
          <span className="sub" style={{ fontSize: 12.5 }}>{enabled ? 'مفعّل — يُطلب عند الفتح وبعد دقيقتين في الخلفية' : 'غير مفعّل'}</span>
        </span>
        {enabled ? (
          <button className="chip" onClick={async () => { await setPin(null); toast('أُلغي القفل'); }}>إلغاء</button>
        ) : (
          <button className="chip on" onClick={() => setStep('new')}>تفعيل</button>
        )}
      </div>
      <Sheet open={step !== 'off'} onClose={() => setStep('off')}>
        {step === 'new' && <PinPad title="اختر رمزًا من 4 أرقام" verify={async () => true} onOk={(p) => { first.current = p; setStep('confirm'); }} />}
        {step === 'confirm' && (
          <PinPad
            title="أعد إدخال الرمز"
            verify={async (p) => p === first.current}
            onOk={async (p) => { await setPin(p); setStep('off'); toast('فُعّل قفل التطبيق'); }}
          />
        )}
      </Sheet>
    </>
  );
}

/* ---------------- Backup ---------------- */
function BackupCard() {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  async function exportNow() {
    setBusy(true);
    try {
      const json = JSON.stringify(await buildBackup(db));
      const name = `nabil-backup-${todayISO()}.json`;
      if (Capacitor.isNativePlatform()) {
        const w = await Filesystem.writeFile({ path: name, data: json, directory: Directory.Cache, encoding: Encoding.UTF8 });
        await Share.share({ title: 'نسخة احتياطية', files: [w.uri], dialogTitle: 'حفظ النسخة الاحتياطية' });
      } else {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
        a.download = name;
        a.click();
        URL.revokeObjectURL(a.href);
      }
      await db.meta.put({ key: 'backup:lastAt', value: new Date().toISOString() });
      toast('جُهّزت النسخة الاحتياطية — احفظها في Drive أو أرسلها لنفسك');
    } catch (e) {
      if (!/cancel/i.test(String((e as Error).message))) toast('تعذّر إنشاء النسخة', true);
    } finally {
      setBusy(false);
    }
  }

  async function importFile(f: File) {
    setBusy(true);
    try {
      const r = await restoreBackup(db, JSON.parse(await f.text()));
      toast(`اكتملت الاستعادة: ${r.operations} عملية، ${r.items + r.customers} سجل، ${r.attachments} صورة — دون حذف أي شيء`);
    } catch (e) {
      toast((e as Error).message || 'تعذّرت الاستعادة', true);
    } finally {
      setBusy(false);
    }
  }

  const last = useLiveQuery(async () => (await db.meta.get('backup:lastAt'))?.value as string | undefined, []);
  return (
    <div className="card pad" style={{ gap: 10 }}>
      <b>النسخ الاحتياطي</b>
      <span className="sub" style={{ fontSize: 12.5 }}>
        ملف واحد فيه كل العمليات والعملاء والأصناف والصور. الاستعادة تدمج ولا تحذف شيئًا.
        {last ? ` آخر نسخة: ${fmtDate(last.slice(0, 10))}.` : ''}
      </span>
      <div className="grid2" style={{ gap: 8 }}>
        <button className="btn btn-g" disabled={busy} onClick={exportNow}>نسخة احتياطية الآن</button>
        <button className="btn btn-g" disabled={busy} onClick={() => input.current?.click()}>استعادة من ملف</button>
      </div>
      <input ref={input} type="file" accept="application/json,.json" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void importFile(f); }} />
    </div>
  );
}
