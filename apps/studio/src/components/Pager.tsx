import { useState } from 'react';

interface PagerProps {
  page: number;
  size: number;
  total: number;
  label: string;
  onChange: (page: number) => void;
}

export function Pager({ page, size, total, label, onChange }: PagerProps) {
  if (total <= size) return null;
  const last = Math.ceil(total / size) - 1;
  return (
    <nav aria-label={label} className="pager">
      <button type="button" disabled={!page} onClick={() => onChange(page - 1)}>Previous</button>
      <span aria-live="polite">{page * size + 1}–{Math.min(total, (page + 1) * size)} of {total}</span>
      <button type="button" disabled={page >= last} onClick={() => onChange(page + 1)}>Next</button>
    </nav>
  );
}

export function usePage<T>(rows: readonly T[], label: string, scope = '', size = 10) {
  const [cursor, setCursor] = useState({ scope, page: 0 });
  if (cursor.scope !== scope) setCursor({ scope, page: 0 });
  const page = cursor.scope === scope ? Math.min(cursor.page, Math.max(0, Math.ceil(rows.length / size) - 1)) : 0;
  return {
    items: rows.slice(page * size, (page + 1) * size),
    controls: <Pager page={page} label={label} size={size} total={rows.length}
      onChange={(next) => setCursor({ scope, page: next })} />,
  };
}
