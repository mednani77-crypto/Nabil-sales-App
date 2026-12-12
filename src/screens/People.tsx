import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { db } from '../db/db';
import { isViewOnly } from '../db/profiles';
import { deleteCustomer, DomainError, renameCustomer, updateCustomer } from '../db/repo';
import { useMoneyTracking } from '../hooks/useMoneyTracking';
import { useData } from '../hooks/useData';
import { allPostings, ledger } from '../domain/balances';
import { customerActivity } from '../domain/moneyOps';
import { fmtMoney } from '../domain/money';
import { customerAccount, type AccountKey, type Customer } from '../domain/types';
import { fmtDate, fmtDay, todayISO } from '../lib/dates';
import { describePosting } from '../lib/describe';
import type { AppData } from '../hooks/useData';
import { Icon } from '../ui/Icon';
import { SearchField, Sheet, TopBar, useToast } from '../ui/kit';
import { CustomerPicker } from '../ui/pickers';

type Filter = 'all' | 'debt' | 'late' | 'credit' | 'temp';

export function CustomersScreen() {
  const data = useData();
  const [params] = useSearchParams();
  const [q, setQ] = useState('');
  const [f, setF] = useState<Filter>((params.get('f') as Filter) || 'all');
  const [adding, setAdding] = useState(false);
  const today = todayISO();
  const rows = data.customers.map((c) => ({ c, a: customerActivity(data.ops, c.id, today) }));
  let recv = 0;
  let credit = 0;
  for (const r of rows) {
    if (r.a.balance > 0) recv += r.a.balance;
    else credit -= r.a.balance;
  }
  const list = rows
    .filter(({ c, a }) => {
      if (f === 'debt' && a.balance <= 0) return false;
      if (f === 'late' && !a.late) return false;
      if (f === 'credit' && a.balance >= 0) return false;
      if (f === 'temp' && !c.temp) return false;
      return !q.trim() || c.name.includes(q.trim()) || (c.phone ?? '').replace(/\s/g, '').includes(q.replace(/\s/g, ''));
    })
    .sort((x, y) => y.a.balance - x.a.balance);

  return (
    <div className="page anim">
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <h1 className="title" style={{ flex: 1 }}>العملاء</h1>
        {!isViewOnly() && <button className="chip on" onClick={() => setAdding(true)}><Icon name="plus" small />عميل</button>}
      </div>
      <div className="grid2" style={{ gap: 10 }}>
        <div style={{ background: 'var(--amber-soft)', borderRadius: 18, padding: 14 }}>
          <div style={{ fontSize: 12.5, color: 'var(--amber-ink)' }}>مستحق على العملاء</div>
          <div className="num" style={{ fontSize: 21, fontWeight: 700, color: '#5e3d00' }}>{fmtMoney(recv)}</div>
        </div>
        <div style={{ background: 'var(--teal-soft)', borderRadius: 18, padding: 14 }}>
          <div style={{ fontSize: 12.5, color: 'var(--teal-ink)' }}>أرصدة لصالح العملاء</div>
          <div className="num" style={{ fontSize: 21, fontWeight: 700, color: '#0a5e53' }}>{fmtMoney(credit)}</div>
        </div>
      </div>
      <SearchField value={q} onChange={setQ} placeholder="ابحث بالاسم أو الهاتف" label="بحث عن عميل" />
      <div className="hs">
        {([['all', 'الكل'], ['debt', 'عليهم دين'], ['late', 'متأخرون'], ['credit', 'لهم رصيد'], ['temp', 'ديون مؤقتة']] as [Filter, string][]).map(([k, l]) => (
          <button key={k} className={`chip${f === k ? ' on' : ''}`} onClick={() => setF(k)}>{l}</button>
        ))}
      </div>
      <div className="card list">
        {list.map(({ c, a }) => {
          const b = a.balance;
          return (
            <Link key={c.id} to={`/customers/${c.id}`} className="lrow">
              <span className="avatar" style={{ borderRadius: '50%', background: c.temp ? 'var(--amber-soft)' : undefined, color: c.temp ? 'var(--amber-ink)' : undefined }}>
                {c.temp ? '؟' : initial(c.name)}
              </span>
              <span className="grow">
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span className="name">{c.name}</span>
                  {a.late && <span className="pill red" style={{ fontSize: 11 }}>متأخر</span>}
                </span>
                <span className="meta num">
                  آخر بيع {a.lastSale ? fmtDay(a.lastSale) : '—'} · آخر تحصيل {a.lastPayment ? fmtDay(a.lastPayment) : '—'}
                </span>
              </span>
              <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2 }}>
                <b className="num" style={{ color: b > 0 ? 'var(--red)' : b < 0 ? 'var(--teal-ink)' : 'var(--ink2)' }}>{fmtMoney(Math.abs(b))}</b>
                <span className="sub" style={{ fontSize: 11.5 }}>{b > 0 ? 'عليه' : b < 0 ? 'له' : 'مسدد'}</span>
              </span>
            </Link>
          );
        })}
        {list.length === 0 && !data.loading && <div style={{ padding: 28, textAlign: 'center' }} className="sub">لا يوجد عملاء مطابقون</div>}
      </div>
      <CustomerPicker open={adding} onClose={() => setAdding(false)} data={data} onPick={() => setAdding(false)} />
    </div>
  );
}

function initial(name: string) {
  return name.replace(/^(بقالة|محل|متجر|مطعم|دكان|سوبرماركت)\s+/, '').charAt(0);
}

export function LedgerTable({ data, account }: { data: AppData; account: AccountKey }) {
  const l = ledger(data.ops, account);
  const byId = new Map(data.ops.map((o) => [o.id, o]));
  return (
    <div className="card list">
      <div className="ledger-head"><span>البيان</span><span className="n">مدين</span><span className="n">دائن</span><span className="n">الرصيد</span></div>
      {[...l.rows].reverse().map((r, i) => (
        <Link key={i} to={`/op/${r.posting.opId}`} className="ledger-row" style={{ color: 'var(--ink)', textDecoration: 'none' }}>
          <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
            <span>{describePosting(r.posting, byId.get(r.posting.opId), data.customersById)}</span>
            <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <span className="num sub" style={{ fontSize: 11 }}>{fmtDate(r.posting.date)}</span>
              {r.posting.unconfirmed && <span className="pill amber" style={{ fontSize: 10.5, padding: '2px 7px' }}>غير مؤكد</span>}
            </span>
          </span>
          <span className="num n" style={{ color: 'var(--red)' }}>{r.posting.debit ? fmtMoney(r.posting.debit) : ''}</span>
          <span className="num n" style={{ color: 'var(--teal-ink)' }}>{r.posting.credit ? fmtMoney(r.posting.credit) : ''}</span>
          <b className="num n">{r.balance < 0 ? `(${fmtMoney(-r.balance)})` : fmtMoney(r.balance)}</b>
        </Link>
      ))}
      {l.rows.length === 0 && <div style={{ padding: 20, textAlign: 'center' }} className="sub">لا توجد حركات بعد</div>}
    </div>
  );
}

export function CustomerScreen() {
  const { id } = useParams();
  const data = useData();
  const toast = useToast();
  const [name, setName] = useState('');
  const [editing, setEditing] = useState(false);
  const c = id ? data.customersById.get(id) : undefined;
  if (!c) return data.loading ? null : <div className="page"><TopBar title="عميل" /><p className="sub">العميل غير موجود</p></div>;
  const a = customerActivity(data.ops, c.id, todayISO());
  const b = a.balance;

  async function saveName() {
    try {
      await renameCustomer(db, c!.id, name);
      setName('');
      toast('حُفظ اسم صاحب الدين');
    } catch (e) {
      toast(e instanceof DomainError ? e.errors.join('\n') : 'تعذّر الحفظ', true);
    }
  }

  return (
    <div className="anim">
      <TopBar title={c.name}>
        {!isViewOnly() && (
          <button className="icbtn" aria-label="تعديل العميل" onClick={() => setEditing(true)}>
            <Icon name="edit" />
          </button>
        )}
        {c.phone && (
          <a className="icbtn" aria-label="اتصال" href={`tel:${c.phone.replace(/\s/g, '')}`} style={{ color: 'var(--teal-ink)' }}>
            <Icon name="phone" />
          </a>
        )}
      </TopBar>
      <div className="page" style={{ paddingTop: 4 }}>
        {c.temp && (
          <div style={{ background: 'var(--amber-soft)', borderRadius: 18, padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 13, color: '#5e3d00', fontWeight: 600 }}>دين مؤقت — سمِّ صاحبه حتى لا يختلط بغيره</div>
            <div style={{ display: 'flex', gap: 8 }}>
              <input className="inp" aria-label="اسم صاحب الدين" placeholder="اسم العميل" value={name} onChange={(e) => setName(e.target.value)} style={{ flex: 1 }} />
              <button className="btn btn-d" onClick={saveName}>حفظ</button>
            </div>
          </div>
        )}
        <div className="card pad" style={{ padding: 18, gap: 8 }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="lbl" style={{ flex: 1 }}>{b > 0 ? 'مستحق على العميل' : b < 0 ? 'رصيد لصالح العميل' : 'الحساب مسدد'}</span>
            {a.late && <span className="pill red">متأخر · {a.daysSincePayment} يومًا</span>}
          </span>
          <span className="num" style={{ fontSize: 32, fontWeight: 700, color: b > 0 ? 'var(--red)' : b < 0 ? 'var(--teal-ink)' : 'var(--ink)' }}>
            {fmtMoney(Math.abs(b))} <span className="sub" style={{ fontWeight: 500 }}>بر</span>
          </span>
          <span className="sub num" style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            {c.phone && <span>{c.phone}</span>}
            <span>آخر بيع {a.lastSale ? fmtDay(a.lastSale) : '—'}</span>
            <span>آخر تحصيل {a.lastPayment ? fmtDay(a.lastPayment) : '—'}</span>
          </span>
        </div>
        <div className="grid2" style={{ gridTemplateColumns: 'repeat(4,minmax(0,1fr))', gap: 8 }}>
          <Link className="qa" to={`/sale?customer=${c.id}`} style={{ minHeight: 84 }}>
            <span className="b" style={{ background: 'var(--amber-soft)', color: 'var(--amber-ink)' }}><Icon name="receipt" /></span>بيع
          </Link>
          <Link className="qa" to={`/collect?customer=${c.id}`} style={{ minHeight: 84 }}>
            <span className="b" style={{ background: 'var(--teal-soft)', color: 'var(--teal-ink)' }}><Icon name="down" /></span>تحصيل
          </Link>
          <Link className="qa" to={`/returns?customer=${c.id}`} style={{ minHeight: 84 }}>
            <span className="b" style={{ background: 'var(--red-soft)', color: 'var(--red)' }}><Icon name="ret" /></span>مرتجع
          </Link>
          <Link className="qa" to={`/reports?acct=${c.id}`} style={{ minHeight: 84 }}>
            <span className="b" style={{ background: 'var(--blue-soft)', color: 'var(--blue)' }}><Icon name="file" /></span>كشف حساب
          </Link>
        </div>
        {c.deleted && (
          <div className="note red" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ flex: 1 }}>هذا العميل محذوف ولا يظهر في القوائم.</span>
            {!isViewOnly() && <button className="chip" onClick={() => deleteCustomer(db, c.id, false)}>استعادة</button>}
          </div>
        )}
        <div className="sec">الحساب الجاري</div>
        <LedgerTable data={data} account={customerAccount(c.id)} />
      </div>
      <CustomerEditSheet open={editing} onClose={() => setEditing(false)} customer={c} balance={b} />
    </div>
  );
}

function CustomerEditSheet({ open, onClose, customer, balance }: { open: boolean; onClose: () => void; customer: Customer; balance: number }) {
  const toast = useToast();
  const nav = useNavigate();
  const [name, setName] = useState(customer.name);
  const [phone, setPhone] = useState(customer.phone ?? '');
  const [area, setArea] = useState(customer.area ?? '');
  const [ask, setAsk] = useState(false);

  async function save() {
    try {
      await updateCustomer(db, customer.id, { name, phone, area });
      toast('حُفظت بيانات العميل');
      onClose();
    } catch (e) {
      toast(e instanceof DomainError ? e.errors.join('\n') : 'تعذّر الحفظ', true);
    }
  }
  async function del() {
    await deleteCustomer(db, customer.id);
    toast(`حُذف ${customer.name}`);
    nav('/customers', { replace: true });
  }

  return (
    <Sheet open={open} onClose={onClose}>
      <div style={{ padding: '4px 16px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <h2>تعديل العميل</h2>
        <label className="field"><span className="lbl">الاسم</span><input className="inp" value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label className="field"><span className="lbl">الهاتف</span><input className="inp num" inputMode="tel" dir="ltr" style={{ textAlign: 'right' }} value={phone} onChange={(e) => setPhone(e.target.value)} /></label>
        <label className="field"><span className="lbl">المنطقة</span><input className="inp" value={area} onChange={(e) => setArea(e.target.value)} /></label>
        <button className="btn btn-p" onClick={save}>حفظ</button>
        {!customer.deleted && !ask && (
          <button className="btn btn-g" style={{ color: 'var(--red)', borderColor: '#e9a79f' }} onClick={() => setAsk(true)}>
            <Icon name="trash" small />
            حذف العميل
          </button>
        )}
        {ask && (
          <div className="note red" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <span>
              يختفي العميل من القوائم.
              {balance !== 0 ? ` رصيده ${fmtMoney(Math.abs(balance))} بر ${balance > 0 ? 'عليه' : 'له'} يبقى محسوبًا حتى تحذف عملياته.` : ''}
            </span>
            <button className="btn btn-d" style={{ background: 'var(--red)' }} onClick={del}>نعم، احذف العميل</button>
          </div>
        )}
      </div>
    </Sheet>
  );
}

export function CompanyScreen() {
  const data = useData();
  const trackingSetting = useMoneyTracking();
  let taken = 0;
  let paid = 0;
  let returned = 0;
  for (const p of allPostings(data.ops)) {
    if (p.account !== 'company') continue;
    taken += p.debit;
    if (p.opType === 'sale' || p.opType === 'collection' || p.opType === 'companyPayment') paid += p.credit;
    else returned += p.credit;
  }
  const tracking = Boolean(trackingSetting);
  return (
    <div className="anim">
      <TopBar title="حسابي مع الشركة" />
      <div className="page" style={{ paddingTop: 4 }}>
        <div className="hero" style={{ padding: 18 }}>
          <span className="muted">{data.company.balance >= 0 ? 'الباقي عليّ للشركة' : 'لي عند الشركة'}</span>
          <span className="big num" style={{ fontSize: 30 }}>{fmtMoney(Math.abs(data.company.balance))} <span style={{ fontSize: 14, color: '#b9c4d2', fontWeight: 500 }}>بر</span></span>
          <div className="grid2" style={{ gap: 8 }}>
            <div style={{ background: 'rgba(255,255,255,.08)', borderRadius: 14, padding: '10px 12px' }}>
              <div style={{ fontSize: 12, color: '#b9c4d2' }}>ما أخذته (مع الافتتاحي)</div>
              <div className="num" style={{ fontWeight: 700 }}>{fmtMoney(taken)}</div>
            </div>
            <div style={{ background: 'rgba(10,124,110,.22)', borderRadius: 14, padding: '10px 12px' }}>
              <div style={{ fontSize: 12, color: '#9fe3d6' }}>{tracking ? 'ما سُدّد للشركة' : 'ما استلمته من العملاء'}</div>
              <div className="num" style={{ fontWeight: 700, color: '#c9f1e9' }}>{fmtMoney(paid)}</div>
            </div>
          </div>
        </div>
        {data.company.unconfirmed > 0 && (
          <div className="note amber num" style={{ fontSize: 13 }}>منها سدادات غير مؤكدة من الشركة بعد: <b>{fmtMoney(data.company.unconfirmed)}</b> بر</div>
        )}
        <div className="note blue" style={{ fontSize: 13 }}>
          {tracking ? 'تتبع المال مُفعّل: المبالغ تبقى في محافظك، وينخفض الدين عند تسجيل «سداد للشركة».' : 'كل مبلغ تستلمه من العملاء (بيع نقدي أو تحصيل) يُخصم مباشرة من دينك للشركة.'}
          {returned > 0 && <> وخُصم أيضًا <b className="num">{fmtMoney(returned)}</b> بر مرتجعات قبلتها الشركة أو رصيد افتتاحي لصالحك.</>}
        </div>
        {tracking && (
          <div className="grid2" style={{ gap: 8 }}>
            <Link className="btn btn-p" to="/pay">سداد جديد</Link>
            <Link className="btn btn-g" to="/notices"><Icon name="chat" small />الإشعارات</Link>
          </div>
        )}
        <div className="grid2" style={{ gap: 8 }}>
          {!isViewOnly() && <Link className="btn btn-g" to="/receive">استلام بضاعة</Link>}
          <Link className="btn btn-g" to="/reports?acct=company"><Icon name="file" small />كشف PDF</Link>
        </div>
        <div className="sec">الحساب الجاري</div>
        <LedgerTable data={data} account="company" />
      </div>
    </div>
  );
}
