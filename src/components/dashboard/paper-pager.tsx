"use client";

import { Button } from "../ui/controls";

export function PaperPager({ page, total, onChange, label }: {
  page: number; total: number; onChange: (page: number) => void; label: string;
}) {
  if (!total) return null;
  return <nav aria-label={label} className="paper-pager">
    <Button type="button" className="secondary-button text-xs" disabled={page === 0} onPress={() => onChange(page - 1)}>Previous</Button>
    <span className="text-xs text-muted" role="status">{page + 1} of {total}</span>
    <Button type="button" className="secondary-button text-xs" disabled={page >= total - 1} onPress={() => onChange(page + 1)}>Next</Button>
  </nav>;
}
