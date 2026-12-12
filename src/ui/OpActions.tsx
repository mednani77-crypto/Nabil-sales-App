import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { db } from '../db/db';
import { isViewOnly } from '../db/profiles';
import { changeOpDate, DomainError, saveVoid } from '../db/repo';
import { voidedIds } from '../domain/balances';
import { REDATABLE } from '../domain/redate';
import { canVoid } from '../domain/stockOps';
import { fmtDate, todayISO } from '../lib/dates';
import type { Operation } from '../domain/types';
import type { AppData } from '../hooks/useData';
import { Icon } from './Icon';
import { Sheet, useToast } from './kit';

/** Where each kind of operation is edited. Others are deleted and entered again. */
export function editPath(op: Operation): string | null {
  switch (op.type) {
    case 'sale':
      return `/sale?edit=${op.id}`;
    case 'receive':
      return `/receive?edit=${op.id}`;
    case 'collection':
      return `/collect?edit=${op.id}`;
    case 'opening':
      return `/opening?edit=${op.id}`;
    default:
      return null;
  }
}

/** Edit / change date / delete. Nabil may change or delete anything (owner's decision, Dec 2026). */
export function OpActions({ op, data, after }: { op: Operation; data: AppData; after?: string }) {
  const nav = useNavigate();
  const toast = useToast();
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dating, setDating] = useState(false);
  const [newDate, setNewDate] = useState(op.date);
  if (isViewOnly() || voidedIds(data.ops).has(op.id) || canVoid(op, data.ops)) return null;
  const edit = editPath(op);
  const deps = op.type === 'companyReturn' && data.ops.some((o) => o.type === 'companyReturnDecision' && o.targetOpId === op.id);

  async function redate() {
    setBusy(true);
    try {
      const moved = await changeOpDate(db, op.id, newDate);
      setDating(false);
      toast(`نُقلت العملية إلى ${fmtDate(newDate)}`);
      if (moved.type === 'sale') nav(`/invoices/${moved.id}`, { replace: true });
      else if (moved.type !== 'opening') nav(`/op/${moved.id}`, { replace: true });
    } catch (e) {
      toast(e instanceof DomainError ? e.errors.join('\n') : 'تعذّر تغيير التاريخ', true);
    } finally {
      setBusy(false);
    }
  }

  async function del() {
    setBusy(true);
    try {
      await saveVoid(db, op.id, 'حذف');
      setAsk(false);
      toast('حُذفت العملية');
      if (after) nav(after, { replace: true });
    } catch (e) {
      toast(e instanceof DomainError ? e.errors.join('\n') : 'تعذّر الحذف', true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${1 + (edit ? 1 : 0) + (REDATABLE.has(op.type) ? 1 : 0)}, 1fr)`, gap: 8 }}>
        {edit && (
          <button className="btn btn-g" onClick={() => nav(edit)}>
            <Icon name="edit" small />
            تعديل
          </button>
        )}
        {REDATABLE.has(op.type) && (
          <button className="btn btn-g" onClick={() => { setNewDate(op.date); setDating(true); }}>
            <Icon name="calendar" small />
            التاريخ
          </button>
        )}
        <button className="btn btn-g" style={{ color: 'var(--red)', borderColor: '#e9a79f' }} onClick={() => setAsk(true)}>
          <Icon name="trash" small />
          حذف
        </button>
      </div>
      <Sheet open={dating} onClose={() => setDating(false)}>
        <div style={{ padding: '4px 16px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h2>تغيير تاريخ العملية</h2>
          <div className="sub num">التاريخ الحالي: {fmtDate(op.date)} — تبقى العملية كما هي، ويتغيّر يومها فقط في الكشوف والتقارير.</div>
          <label className="field">
            <span className="lbl">التاريخ الجديد</span>
            <input className="inp num" type="date" aria-label="التاريخ الجديد" value={newDate} max={todayISO()} onChange={(e) => e.target.value && setNewDate(e.target.value)} style={{ minHeight: 52 }} />
          </label>
          <button className="btn btn-p" disabled={busy || newDate === op.date} onClick={redate}>
            <Icon name="check" />
            حفظ التاريخ
          </button>
          <button className="btn btn-g" onClick={() => setDating(false)}>تراجع</button>
        </div>
      </Sheet>
      <Sheet open={ask} onClose={() => setAsk(false)}>
        <div style={{ padding: '4px 16px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h2>حذف العملية؟</h2>
          <div className="sub" style={{ lineHeight: 1.7 }}>
            تختفي من الأرصدة والمخزون والكشوف كأنها لم تُسجَّل.
            {deps ? ' ويُحذف معها قرار الشركة على هذا المرتجع.' : ''}
          </div>
          <button className="btn btn-d" style={{ background: 'var(--red)' }} disabled={busy} onClick={del}>نعم، احذف</button>
          <button className="btn btn-g" onClick={() => setAsk(false)}>تراجع</button>
        </div>
      </Sheet>
    </>
  );
}
