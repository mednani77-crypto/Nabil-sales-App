import { activeProfile, listProfiles, MAIN_ID } from '../db/profiles';
import { Link } from 'react-router-dom';
import { useData } from '../hooks/useData';
import { allPostings, liveOps, salesOn, voidedIds } from '../domain/balances';
import { customerActivity } from '../domain/moneyOps';
import { companyReturnStates, pendingCompanyReturnsValue } from '../domain/stockOps';
import { fmtMoney } from '../domain/money';
import { linesTotal } from '../domain/postings';
import { stockValue } from '../domain/units';
import { customerAccount, walletAccount, WALLETS, type SaleOp } from '../domain/types';
import { noticeCounts } from '../domain/notices';
import { useMoneyTracking } from '../hooks/useMoneyTracking';
import { addDaysISO, fmtDay, fmtLongDate, fmtTime, shortWeekday, todayISO } from '../lib/dates';
import { Icon, type IconName } from '../ui/Icon';
import { useSyncStatus } from '../sync/service';
import { invoiceStatus } from './Invoices';

export function HomeScreen() {
  const data = useData();
  const today = todayISO();
  const sToday = salesOn(data.ops, today);
  const tracking = Boolean(useMoneyTracking());
  const money = WALLETS.reduce((t, w) => t + (data.balances.get(walletAccount(w)) ?? 0), 0);

  let recv = 0;
  let credit = 0;
  for (const c of data.customers) {
    const b = data.balances.get(customerAccount(c.id)) ?? 0;
    if (b > 0) recv += b;
    else credit -= b;
  }
  // Money received today from customers (cash sales, partial payments, collections) — it all pays the company.
  const receivedToday = allPostings(data.ops)
    .filter((p) => p.account === 'company' && p.date === today && (p.opType === 'sale' || p.opType === 'collection'))
    .reduce((t, p) => t + p.credit, 0);
  const truckValue = [...data.itemsById.values()].reduce((t, it) => t + stockValue(it, data.stock.get(it.id) ?? 0), 0);
  const pendRet = pendingCompanyReturnsValue(data.ops);
  const covered = truckValue + recv - credit + money + pendRet;
  const diff = data.company.balance - covered;

  const days = Array.from({ length: 7 }, (_, i) => addDaysISO(today, i - 6));
  const totals = days.map((d) => salesOn(data.ops, d).total);
  const max = Math.max(1, ...totals);

  const low = data.items.filter((it) => it.minStock > 0 && (data.stock.get(it.id) ?? 0) < it.minStock);
  const temps = data.customers.filter((c) => c.temp && (data.balances.get(customerAccount(c.id)) ?? 0) > 0);
  const alerts: { n: number; title: string; sub: string; to: string; tone: string }[] = [];
  const late = data.customers.filter((c) => customerActivity(data.ops, c.id, today).late);
  if (late.length) alerts.push({ n: late.length, title: 'عملاء متأخرون في السداد', sub: late.map((c) => c.name).join('، '), to: '/customers?f=late', tone: 'red' });
  const pendCount = companyReturnStates(data.ops).filter((r) => r.state === 'pending').length;
  if (pendCount) alerts.push({ n: pendCount, title: 'مرتجعات بانتظار قبول الشركة', sub: `${fmtMoney(pendRet)} بر`, to: '/returns?tab=co', tone: 'grey' });
  if (low.length) alerts.push({ n: low.length, title: 'مخزون منخفض في الشاحنة', sub: low.map((i) => i.name).join('، '), to: '/truck', tone: 'grey' });
  if (tracking) {
    const nc = noticeCounts(data.ops);
    if (nc.recorded) alerts.push({ n: nc.recorded, title: 'إشعارات لم تُرسل إلى واتساب', sub: 'شاركها في مجموعة التحصيلات', to: '/notices?f=recorded', tone: 'amber' });
    if (nc.sent) alerts.push({ n: nc.sent, title: 'سدادات بانتظار تأكيد الشركة', sub: `${fmtMoney(data.company.unconfirmed)} بر غير مؤكد بعد`, to: '/notices?f=sent', tone: 'blue' });
  }
  if (temps.length) alerts.push({ n: temps.length, title: 'ديون مؤقتة بلا اسم', sub: 'سمِّ أصحابها حتى لا تختلط الديون', to: '/customers?f=temp', tone: 'amber' });

  const recent = liveOps(data.ops)
    .filter((o): o is SaleOp => o.type === 'sale')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 3);

  const view = activeProfile().viewOf;
  if (!data.loading && data.items.length === 0) return view ? <ViewLoading label={view.label} /> : <Welcome />;

  return (
    <div className="page anim">
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <div className="h" style={{ width: 46, height: 46, borderRadius: 15, background: 'var(--ink)', color: 'var(--amber)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontSize: 20 }}>ن</div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="sub">{fmtLongDate(today)}</div>
          <div className="h" style={{ fontSize: 19, fontWeight: 700 }}>{view ? `حساب ${view.label}` : 'أهلًا يا نبيل'}</div>
        </div>
        <ProfileChip />
        <Link className="icbtn" to="/settings" aria-label="الإعدادات">
          <Icon name="settings" />
        </Link>
      </div>

      <Link to="/company" className="hero">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span className="muted">الباقي عليّ لشركة SYSCO</span>
          <span className="pill" style={{ background: 'rgba(244,161,0,.18)', color: '#f7c65c' }}>حساب جارٍ</span>
        </div>
        <div className="big num">
          {fmtMoney(data.company.balance)} <span style={{ fontSize: 15, fontWeight: 500, color: '#b9c4d2' }}>بر</span>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
          {tracking || data.company.unconfirmed ? (
            <span className="tag">غير مؤكد لدى الشركة <b className="num" style={{ color: '#f7c65c' }}>{fmtMoney(data.company.unconfirmed)}</b></span>
          ) : (
            <span className="tag">ما أخذته من المخزن − ما استلمته من العملاء</span>
          )}
        </div>
        <span className="road" />
      </Link>

      <div className="grid2">
        <Link to="/customers" className="card kpi">
          <span className="sub">ديون العملاء</span>
          <span className="v num">{fmtMoney(recv)}</span>
          {credit > 0 && <span style={{ fontSize: 12, color: 'var(--teal-ink)', fontWeight: 600 }}>أرصدة لصالحهم {fmtMoney(credit)}</span>}
        </Link>
        {tracking || money ? (
          <Link to="/money" className="card kpi">
            <span className="sub">أموال العمل لديّ</span>
            <span className="v num">{fmtMoney(money)}</span>
            <span style={{ fontSize: 12, color: 'var(--teal-ink)', fontWeight: 600 }}>نقد · CBE · Ebirr</span>
          </Link>
        ) : (
          <Link to="/company" className="card kpi">
            <span className="sub">استلمت اليوم من العملاء</span>
            <span className="v num">{fmtMoney(receivedToday)}</span>
            <span style={{ fontSize: 12, color: 'var(--teal-ink)', fontWeight: 600 }}>خُصم من دين الشركة</span>
          </Link>
        )}
      </div>

      <div className="card pad" style={{ gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
          <div style={{ flex: 1 }}>
            <div className="sub">مبيعات اليوم</div>
            <div className="num" style={{ fontSize: 26, fontWeight: 700 }}>
              {fmtMoney(sToday.total)} <span className="sub" style={{ fontWeight: 500 }}>بر</span>
            </div>
            <div className="sub num">{sToday.count} فاتورة · نقدًا {fmtMoney(sToday.paid)} · آجل {fmtMoney(sToday.total - sToday.paid)}</div>
          </div>
          <Link className="chip" to="/invoices">الفواتير</Link>
        </div>
        <div className="bars" aria-label="مبيعات آخر 7 أيام">
          {days.map((d, i) => {
            const isToday = d === today;
            const t = totals[i];
            return (
              <div className="col" key={d}>
                <span className="num" style={{ fontSize: 10, color: 'var(--ink2)' }}>{t ? (t >= 100000 ? `${(t / 100000).toFixed(1)}k` : fmtMoney(t)) : '—'}</span>
                <div className="bar" style={{ height: Math.max(6, Math.round((t / max) * 62)), background: isToday ? 'var(--amber)' : t ? 'var(--ink)' : 'var(--line)' }} />
                <span style={{ fontSize: 11, color: 'var(--ink2)', fontWeight: isToday ? 700 : 500 }}>{isToday ? 'اليوم' : shortWeekday(d)}</span>
              </div>
            );
          })}
        </div>
      </div>

      {alerts.length > 0 && (
        <>
          <div className="sec">تحتاج انتباهك</div>
          <div className="card list">
            {alerts.map((a) => (
              <Link key={a.title} to={a.to} className="lrow">
                <span className={`avatar num pill ${a.tone === 'grey' ? '' : a.tone}`} style={{ borderRadius: 13, fontSize: 16, padding: 0 }}>{a.n}</span>
                <span className="grow">
                  <span className="name">{a.title}</span>
                  <span className="meta" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{a.sub}</span>
                </span>
                <Icon name="chevron" small style={{ color: '#8593a3' }} />
              </Link>
            ))}
          </div>
        </>
      )}

      <div className="sec">اختصارات</div>
      <div className="grid3">
        {view ? (
          <>
            <QA to="/truck" icon="truck" label="مخزون الشاحنة" bg="var(--blue-soft)" fg="var(--blue)" />
            <QA to="/invoices" icon="receipt" label="الفواتير" bg="var(--teal-soft)" fg="var(--teal-ink)" />
            <QA to="/returns" icon="ret" label="المرتجعات" bg="var(--red-soft)" fg="var(--red)" />
            <QA to="/company" icon="wallet" label="حساب الشركة" bg="var(--ground)" fg="#33414f" />
          </>
        ) : (
          <>
            <QA to="/receive" icon="truck" label="استلام بضاعة" bg="var(--blue-soft)" fg="var(--blue)" />
            <QA to="/collect" icon="down" label="تحصيل" bg="var(--teal-soft)" fg="var(--teal-ink)" />
            {tracking && <QA to="/pay" icon="up" label="سداد للشركة" bg="var(--amber-soft)" fg="var(--amber-ink)" />}
            {tracking && <QA to="/transfer" icon="swap" label="تحويل" bg="var(--ground)" fg="#33414f" />}
            <QA to="/returns" icon="ret" label="مرتجع" bg="var(--red-soft)" fg="var(--red)" />
            <QA to="/count" icon="count" label="جرد الشاحنة" bg="var(--ground)" fg="#33414f" />
          </>
        )}
        <QA to="/reports" icon="file" label="كشف حساب" bg="var(--blue-soft)" fg="var(--blue)" />
        <QA to="/reports?tab=reports" icon="menu" label="التقارير و Excel" bg="var(--ground)" fg="#33414f" />
        {tracking && <QA to="/notices" icon="chat" label="الإشعارات" bg="var(--ground)" fg="#33414f" />}
      </div>

      <div className="card pad" style={{ gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontWeight: 600, fontSize: 15, flex: 1 }}>هل يغطي ما لديّ دين الشركة؟</span>
          <span className="num sub">{fmtMoney(covered)}</span>
        </div>
        <CoverageBar parts={[[truckValue, 'var(--blue)', 'بضاعة الشاحنة'], [recv - credit, 'var(--amber)', 'ديون العملاء'], ...(money ? [[money, 'var(--teal)', 'أموال العمل'] as [number, string, string]] : []), ...(pendRet ? [[pendRet, '#8593a3', 'مرتجعات معلّقة'] as [number, string, string]] : [])]} />
        <div style={{ fontSize: 12.5, fontWeight: 600, color: Math.abs(diff) <= 100000 ? 'var(--teal-ink)' : 'var(--red)' }}>
          {Math.abs(diff) < 100
            ? 'مطابق تمامًا لدين الشركة'
            : diff > 0
              ? `ينقص ${fmtMoney(diff)} بر عن الدين — راجع الأسعار أو الإدخالات`
              : `يزيد ${fmtMoney(-diff)} بر عن الدين — غالبًا فروق أسعار بيع`}
        </div>
      </div>

      {recent.length > 0 && (
        <>
          <div style={{ display: 'flex', alignItems: 'center' }}>
            <div className="sec" style={{ flex: 1 }}>آخر الفواتير</div>
            <Link to="/invoices" style={{ fontSize: 14, fontWeight: 600, padding: '10px 4px' }}>عرض الكل</Link>
          </div>
          <div className="card list">
            {recent.map((s) => {
              const st = invoiceStatus(s, voidedIds(data.ops));
              return (
                <Link key={s.id} to={`/invoices/${s.id}`} className="lrow">
                  <span className="grow">
                    <span className="name">{s.customerId ? data.customersById.get(s.customerId)?.name : 'نقدي – بدون عميل'}</span>
                    <span className="meta num">{s.docNo} · {fmtDay(s.date)} · {fmtTime(s.createdAt)}</span>
                  </span>
                  <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
                    <b className="num">{fmtMoney(linesTotal(s.lines))}</b>
                    <span className={`pill ${st.tone}`}>{st.label}</span>
                  </span>
                </Link>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

function QA({ to, icon, label, bg, fg, soon }: { to?: string; icon: IconName; label: string; bg: string; fg: string; soon?: string }) {
  const inner = (
    <>
      <span className="b" style={{ background: bg, color: fg }}><Icon name={icon} /></span>
      {label}
      {soon && <span style={{ fontSize: 10.5, color: 'var(--ink2)', fontWeight: 500 }}>{soon}</span>}
    </>
  );
  return to ? <Link to={to} className="qa">{inner}</Link> : <div className="qa soon" aria-disabled="true">{inner}</div>;
}

function CoverageBar({ parts }: { parts: [number, string, string][] }) {
  const tot = Math.max(1, parts.reduce((t, p) => t + Math.max(0, p[0]), 0));
  return (
    <>
      <div style={{ display: 'flex', height: 14, borderRadius: 7, overflow: 'hidden', gap: 2, background: 'var(--ground)' }}>
        {parts.map(([v, c, l]) => <div key={l} style={{ width: `${(Math.max(0, v) / tot) * 100}%`, background: c }} />)}
      </div>
      <div className="grid3" style={{ gap: 8, fontSize: 12, color: 'var(--ink2)' }}>
        {parts.map(([v, c, l]) => (
          <div key={l} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}><i style={{ width: 8, height: 8, borderRadius: 2, background: c }} />{l}</span>
            <b className="num" style={{ color: 'var(--ink)', fontSize: 13 }}>{fmtMoney(v)}</b>
          </div>
        ))}
      </div>
    </>
  );
}

/** Which account is open — shown only when the phone holds more than one. */
function ProfileChip() {
  if (listProfiles().length < 2) return null;
  const p = activeProfile();
  return (
    <Link to="/settings" className="pill" style={{ background: p.id === MAIN_ID ? 'var(--teal-soft)' : 'var(--amber-soft)', color: p.id === MAIN_ID ? 'var(--teal-ink)' : 'var(--amber-ink)', maxWidth: 140, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textDecoration: 'none' }}>
      {p.name}
    </Link>
  );
}

/** Manager view opened for the first time: the data is still downloading. */
function ViewLoading({ label }: { label: string }) {
  const st = useSyncStatus();
  return (
    <div className="page anim" style={{ paddingTop: 40, gap: 14 }}>
      <h1 className="title" style={{ fontSize: 22 }}>حساب {label}</h1>
      {st.lastError ? (
        <div className="note red">{st.lastError}</div>
      ) : !st.session ? (
        <div className="note amber">سجّل الدخول بحسابك أولًا من الإعدادات، ثم افتح حساب {label} من جديد.</div>
      ) : (
        <p className="sub" style={{ fontSize: 15, lineHeight: 1.7 }}>{st.online ? 'جارٍ تنزيل البيانات… تظهر هنا خلال لحظات.' : 'لا يوجد اتصال بالإنترنت. تظهر البيانات عند عودة الاتصال.'}</p>
      )}
      <Link className="btn btn-g" to="/settings">الإعدادات</Link>
    </div>
  );
}

function Welcome() {
  const multi = listProfiles().length > 1;
  return (
    <div className="page anim" style={{ paddingTop: 40, gap: 18 }}>
      {multi && (
        <div className="note amber" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ flex: 1 }}>أنت في حساب «{activeProfile().name}» وهو فارغ. سجّل الدخول من الإعدادات لتنزيل بياناته، أو ابدأ بالإدخال.</span>
          <Link className="chip" to="/settings">الإعدادات</Link>
        </div>
      )}
      <div className="h" style={{ width: 72, height: 72, borderRadius: 24, background: 'var(--ink)', color: 'var(--amber)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 32, fontWeight: 800 }}>ن</div>
      <div>
        <h1 className="title" style={{ fontSize: 26 }}>مساعدك على الطريق</h1>
        <p className="sub" style={{ fontSize: 15, lineHeight: 1.7 }}>ابدأ بإضافة أصنافك من شاشة الشاحنة، أو جرّب التطبيق ببيانات تجريبية جاهزة.</p>
      </div>
      <Link className="btn btn-p" to="/truck">إضافة الأصناف</Link>
      <Link className="btn btn-g" to="/opening">الأرصدة الافتتاحية</Link>
      <Link className="btn btn-g" to="/settings">{multi ? 'الحسابات وتسجيل الدخول' : 'تحميل بيانات تجريبية'}</Link>
    </div>
  );
}
