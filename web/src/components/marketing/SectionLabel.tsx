import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

/** The small pink label that opens a product section. */
export function SectionLabel({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <p className="inline-flex items-center gap-2 rounded-full bg-accent-soft px-3.5 py-1.5 text-[12px] font-bold uppercase tracking-[0.14em] text-rose">
      <Icon className="size-4" aria-hidden="true" />
      {children}
    </p>
  );
}
