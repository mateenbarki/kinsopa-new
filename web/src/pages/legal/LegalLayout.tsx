import type { ReactNode } from 'react';

export function LegalLayout({
  title,
  updated,
  children,
}: {
  title: string;
  updated: string;
  children: ReactNode;
}) {
  return (
    <article className="mx-auto w-full max-w-3xl px-5 py-14">
      <header className="border-b border-line pb-6">
        <h1 className="font-heading text-3xl font-semibold tracking-tight text-ink">{title}</h1>
        <p className="mt-2 text-[13px] text-muted">Last updated {updated}</p>
      </header>
      <div className="legal mt-8 space-y-7 text-[14px] leading-7 text-ink/90">{children}</div>
    </article>
  );
}

export function LegalSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="mb-2 font-heading text-[16px] font-semibold text-ink">{title}</h2>
      <div className="space-y-3 text-muted">{children}</div>
    </section>
  );
}
