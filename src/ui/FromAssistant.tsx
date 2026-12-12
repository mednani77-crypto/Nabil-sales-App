/** Banner on a form opened from the voice assistant: nothing is saved until Nabil presses save. */
export function FromAssistant({ missingCustomer }: { missingCustomer?: string }) {
  return (
    <div className="note blue" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <b>جهّزها المساعد — راجعها ثم احفظ</b>
      {missingCustomer && <span style={{ color: 'var(--amber-ink)' }}>«{missingCustomer}» ليس في قائمة العملاء: اختره من القائمة أو أضفه.</span>}
    </div>
  );
}
