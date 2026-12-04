import { fmtDate, todayISO } from '../lib/dates';

/** Date of the operation. `carried`: the date came from the last operation added (see lib/carryDate). */
export function DateRow({ date, setDate, label, carried }: { date: string; setDate: (d: string) => void; label: string; carried?: boolean }) {
  const today = todayISO();
  return (
    <div className="card" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px 8px 8px', borderColor: carried ? 'var(--amber)' : undefined }}>
      <span style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <span className="lbl">{label}</span>
        <span className="num" style={{ fontSize: 13, fontWeight: 600, color: date !== today ? 'var(--amber-ink)' : undefined }}>{date === today ? 'اليوم' : `${carried ? 'تاريخ آخر عملية' : 'تاريخ سابق'} · ${fmtDate(date)}`}</span>
      </span>
      {date !== today && <button className="chip" style={{ minHeight: 40, fontSize: 13 }} onClick={() => setDate(today)}>اليوم</button>}
      <input className="inp num" type="date" aria-label={label} value={date} max={today} onChange={(e) => e.target.value && setDate(e.target.value)} style={{ width: 160, minHeight: 44 }} />
    </div>
  );
}
