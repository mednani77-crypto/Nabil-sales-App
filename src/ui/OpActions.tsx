import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { db } from '../db/db';
import { isViewOnly } from '../db/profiles';
import { DomainError, saveVoid } from '../db/repo';
import { voidedIds } from '../domain/balances';
import { canVoid } from '../domain/stockOps';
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

/** Edit / delete buttons. Nabil may change or delete anything (owner's decision, Dec 2026). */
export function OpActions({ op, data, after }: { op: Operation; data: AppData; after?: string }) {
  const nav = useNavigate();
  const toast = useToast();
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  if (isViewOnly() || voidedIds(data.ops).has(op.id) || canVoid(op, data.ops)) return null;
  const edit = editPath(op);
  const deps = op.type === 'companyReturn' && data.ops.some((o) => o.type === 'companyReturnDecision' && o.targetOpId === op.id);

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
      <div className="grid2" style={{ gap: 8 }}>
        {edit ? (
          <button className="btn btn-g" onClick={() => nav(edit)}>
            <Icon name="edit" small />
            تعديل
          </button>
        ) : (
          <span />
        )}
        <button className="btn btn-g" style={{ color: 'var(--red)', borderColor: '#e9a79f' }} onClick={() => setAsk(true)}>
          <Icon name="trash" small />
          حذف
        </button>
      </div>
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
