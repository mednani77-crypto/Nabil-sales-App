import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { db } from '../db/db';
import { isViewOnly } from '../db/profiles';
import { deleteItem, DomainError, updateItem } from '../db/repo';
import { useData } from '../hooks/useData';
import { movesOfItem } from '../domain/balances';
import { fmtMoney, parseBirr, toBirrInput } from '../domain/money';
import { decompose, stockValue } from '../domain/units';
import type { Item, Operation } from '../domain/types';
import { fmtDate } from '../lib/dates';
import { opLabel } from '../lib/describe';
import { Icon } from '../ui/Icon';
import { SearchField, Sheet, TopBar, useToast } from '../ui/kit';
import { NewItemSheet } from '../ui/pickers';

export function TruckScreen() {
  const data = useData();
  const [q, setQ] = useState('');
  const [newItem, setNewItem] = useState(false);
  const value = data.items.reduce((t, it) => t + stockValue(it, data.stock.get(it.id) ?? 0), 0);
  const open = data.items.filter((it) => decompose(it, data.stock.get(it.id) ?? 0).openPack).length;
  const low = data.items.filter((it) => it.minStock > 0 && (data.stock.get(it.id) ?? 0) < it.minStock).length;
  const list = data.items.filter((it) => !q.trim() || it.name.includes(q.trim()));

  return (
    <div className="page anim">
      <div>
        <h1 className="title">الشاحنة</h1>
        <div className="sub">مخزن متنقل — يُرحّل تلقائيًا من يوم لآخر</div>
      </div>
      <div style={{ background: 'var(--blue)', color: '#fff', borderRadius: 24, padding: 18, display: 'grid', gridTemplateColumns: 'repeat(3,minmax(0,1fr))', gap: 10 }}>
        <div style={{ gridColumn: '1 / -1' }}>
          <div style={{ fontSize: 13, color: '#d6e2fb' }}>قيمة البضاعة في الشاحنة</div>
          <div className="num" style={{ fontSize: 30, fontWeight: 700 }}>{fmtMoney(value)} <span style={{ fontSize: 14, fontWeight: 500, color: '#d6e2fb' }}>بر</span></div>
        </div>
        <Stat n={data.items.length} l="صنف" />
        <Stat n={open} l="عبوة مفتوحة" />
        <Stat n={low} l="منخفض" />
      </div>
      {!isViewOnly() && (
        <div className="hs">
          <Link className="chip on" to="/receive"><Icon name="plus" small />استلام بضاعة</Link>
          <Link className="chip" to="/count">جرد وتصحيح</Link>
          <Link className="chip" to="/returns?tab=co">مرتجع للشركة</Link>
          <button className="chip" onClick={() => setNewItem(true)}>صنف جديد</button>
        </div>
      )}
      <SearchField value={q} onChange={setQ} placeholder="ابحث عن صنف" label="بحث في الأصناف" />
      <div className="card list">
        {list.map((it) => {
          const qty = data.stock.get(it.id) ?? 0;
          const p = decompose(it, qty);
          const isLow = it.minStock > 0 && qty < it.minStock;
          return (
            <Link key={it.id} to={`/truck/${it.id}`} className="lrow" style={{ alignItems: 'flex-start', paddingTop: 14, paddingBottom: 14 }}>
              <span className="avatar" style={{ background: 'var(--blue-soft)', color: 'var(--blue)' }}><Icon name="box" /></span>
              <span className="grow" style={{ gap: 4 }}>
                <span className="name">{it.name}</span>
                <span className="num" style={{ fontSize: 14, fontWeight: 600, color: 'var(--blue)' }}>{p.label}</span>
                {(p.openPack || isLow) && (
                  <span style={{ display: 'flex', gap: 6 }}>
                    {p.openPack && <span className="pill amber">عبوة مفتوحة</span>}
                    {isLow && <span className="pill red">منخفض</span>}
                  </span>
                )}
              </span>
              <span className="num sub">{fmtMoney(stockValue(it, qty))}</span>
            </Link>
          );
        })}
        {data.items.length === 0 && !data.loading && (
          <div style={{ padding: 28, textAlign: 'center', display: 'flex', flexDirection: 'column', gap: 10, alignItems: 'center' }}>
            <b>لا توجد أصناف بعد</b>
            <span className="sub">أضف أصنافك بوحداتها وأسعارها، ثم سجّل استلام البضاعة.</span>
            {!isViewOnly() && <button className="btn btn-d" onClick={() => setNewItem(true)}>+ صنف جديد</button>}
          </div>
        )}
      </div>
      <NewItemSheet open={newItem} onClose={() => setNewItem(false)} onCreated={() => setNewItem(false)} />
    </div>
  );
}

function Stat({ n, l }: { n: number; l: string }) {
  return (
    <div>
      <div className="num" style={{ fontSize: 18, fontWeight: 700 }}>{n}</div>
      <div style={{ fontSize: 12, color: '#d6e2fb' }}>{l}</div>
    </div>
  );
}

function moveLabel(op: Operation | undefined): string {
  return op ? opLabel(op) : '';
}

export function ItemScreen() {
  const { id } = useParams();
  const data = useData();
  const [editing, setEditing] = useState(false);
  const item = id ? data.itemsById.get(id) : undefined;
  if (!item) return data.loading ? null : <div className="page"><TopBar title="صنف" /><p className="sub">الصنف غير موجود</p></div>;
  const qty = data.stock.get(item.id) ?? 0;
  const p = decompose(item, qty);
  const smallest = item.units[item.units.length - 1];
  const byId = new Map(data.ops.map((o) => [o.id, o]));
  const moves = movesOfItem(data.ops, item.id).reverse();

  return (
    <div className="anim">
      <TopBar title={item.name}>
        {!isViewOnly() && (
          <button className="icbtn" aria-label="تعديل الصنف" onClick={() => setEditing(true)}>
            <Icon name="edit" />
          </button>
        )}
      </TopBar>
      <ItemEditSheet open={editing} onClose={() => setEditing(false)} item={item} qty={qty} />
      <div className="page" style={{ paddingTop: 4 }}>
        {item.deleted && (
          <div className="note red" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ flex: 1 }}>هذا الصنف محذوف ولا يظهر في القوائم.</span>
            {!isViewOnly() && <button className="chip" onClick={() => deleteItem(db, item.id, false)}>استعادة</button>}
          </div>
        )}
        <div className="card pad" style={{ padding: 18, gap: 6 }}>
          <span className="lbl">المتوفر الآن</span>
          <span className="num" style={{ fontSize: 28, fontWeight: 700, color: 'var(--blue)' }}>{p.label}</span>
          <span className="sub num">
            {item.units.length > 1 ? `الإجمالي ${qty.toLocaleString('en-US')} ${smallest.name} · ` : ''}القيمة {fmtMoney(stockValue(item, qty))} بر
          </span>
        </div>
        <div className="sec">الوحدات وآخر الأسعار</div>
        <div className="card list">
          {item.units.map((u) => (
            <div key={u.name} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '14px 16px', borderBottom: '1px solid #eef1f5' }}>
              <span style={{ fontWeight: 600, flex: 1 }}>{u.name}</span>
              <span className="sub">{u.factor > 1 ? `= ${u.factor} ${smallest.name}` : 'أصغر وحدة'}</span>
              <b className="num">{fmtMoney(u.lastPrice)}</b>
            </div>
          ))}
        </div>
        <div className="sec">سجل الحركات</div>
        <div className="card list">
          {moves.map((m, i) => (
            <Link key={m.opId + i} to={`/op/${m.opId}`} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px', borderBottom: '1px solid #eef1f5', color: 'var(--ink)', textDecoration: 'none' }}>
              <span style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span style={{ fontSize: 14 }}>{moveLabel(byId.get(m.opId))}</span>
                <span className="num sub" style={{ fontSize: 12 }}>{fmtDate(m.date)}</span>
              </span>
              <b className="num" style={{ fontSize: 13.5, color: m.qty < 0 ? 'var(--red)' : 'var(--teal-ink)' }}>
                {m.qty < 0 ? '− ' : '+ '}{decompose(item, Math.abs(m.qty)).label}
              </b>
            </Link>
          ))}
          {moves.length === 0 && <div style={{ padding: 20, textAlign: 'center' }} className="sub">لا توجد حركات بعد</div>}
        </div>
      </div>
    </div>
  );
}

function ItemEditSheet({ open, onClose, item, qty }: { open: boolean; onClose: () => void; item: Item; qty: number }) {
  const toast = useToast();
  const nav = useNavigate();
  const [name, setName] = useState(item.name);
  const [min, setMin] = useState(String(Math.floor(item.minStock / item.units[0].factor) || ''));
  const [prices, setPrices] = useState<Record<string, string>>(Object.fromEntries(item.units.map((u) => [u.name, toBirrInput(u.lastPrice)])));
  const [ask, setAsk] = useState(false);

  async function save() {
    try {
      const p: Record<string, number> = {};
      for (const u of item.units) p[u.name] = parseBirr(prices[u.name] ?? '') ?? -1;
      await updateItem(db, item.id, { name, minStock: (parseInt(min, 10) || 0) * item.units[0].factor, prices: p });
      toast('حُفظ الصنف');
      onClose();
    } catch (e) {
      toast(e instanceof DomainError ? e.errors.join('\n') : 'تعذّر الحفظ', true);
    }
  }
  async function del() {
    await deleteItem(db, item.id);
    toast(`حُذف ${item.name}`);
    nav('/truck', { replace: true });
  }

  return (
    <Sheet open={open} onClose={onClose}>
      <div style={{ padding: '4px 16px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <h2>تعديل الصنف</h2>
        <label className="field"><span className="lbl">الاسم</span><input className="inp" value={name} onChange={(e) => setName(e.target.value)} /></label>
        {item.units.map((u) => (
          <label key={u.name} className="field">
            <span className="lbl">سعر {u.name}</span>
            <input className="inp num" inputMode="decimal" value={prices[u.name] ?? ''} onChange={(e) => setPrices({ ...prices, [u.name]: e.target.value })} />
          </label>
        ))}
        <label className="field"><span className="lbl">تنبيه عندما يقل عن ({item.units[0].name})</span><input className="inp num" inputMode="numeric" value={min} onChange={(e) => setMin(e.target.value.replace(/\D/g, ''))} /></label>
        <span className="sub" style={{ fontSize: 12 }}>حجم الوحدات لا يتغير. إن كان خاطئًا: احذف الصنف وأنشئه من جديد.</span>
        <button className="btn btn-p" onClick={save}>حفظ</button>
        {!item.deleted && !ask && (
          <button className="btn btn-g" style={{ color: 'var(--red)', borderColor: '#e9a79f' }} onClick={() => setAsk(true)}>
            <Icon name="trash" small />
            حذف الصنف
          </button>
        )}
        {ask && (
          <div className="note red" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <span>يختفي الصنف من القوائم.{qty !== 0 ? ' الكمية الموجودة في الشاحنة تبقى محسوبة حتى تحذف عملياتها.' : ''}</span>
            <button className="btn btn-d" style={{ background: 'var(--red)' }} onClick={del}>نعم، احذف الصنف</button>
          </div>
        )}
      </div>
    </Sheet>
  );
}
