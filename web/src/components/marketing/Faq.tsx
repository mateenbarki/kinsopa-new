import type { ReactNode } from 'react';
import { Plus } from 'lucide-react';
import { PLATFORM_CAPABILITIES, PLATFORM_DISPLAY_ORDER } from '@kinsopa/shared';
import { PlatformRow } from '../brand/PlatformRow';

function platformAnswer(): string {
  const names = (live: boolean) =>
    PLATFORM_DISPLAY_ORDER.filter((key) => PLATFORM_CAPABILITIES[key].live === live)
      .map((key) => PLATFORM_CAPABILITIES[key].label)
      .join(', ');
  const open = names(true);
  const soon = names(false);
  if (!open) return `None is open for publishing yet. Coming soon: ${soon}.`;
  return soon ? `${open}. Coming soon: ${soon}.` : `${open}.`;
}

export function Faq() {
  return (
    <div className="divide-y divide-line border-y border-line text-left">
      <Item question="Which platforms can I post to?">
        <p>{platformAnswer()}</p>
        <PlatformRow size="small" className="mt-4 flex" />
      </Item>
      <Item question="Do you store my files?">
        No. Your media passes through and is then deleted. We keep your text and the links to your posts.
      </Item>
      <Item question="Do you need my social passwords?">
        No. You sign in on each platform’s own page, and you can disconnect an account at any time.
      </Item>
      <Item question="Can I schedule posts?">Coming soon.</Item>
      <Item question="Can I cancel?">
        Yes, any time from Billing. You keep access until the end of the period you paid for, and nothing is deleted.
      </Item>
    </div>
  );
}

function Item({ question, children }: { question: string; children: ReactNode }) {
  return (
    <details className="group">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-5 font-heading font-bold text-ink [&::-webkit-details-marker]:hidden">
        {question}
        <Plus className="size-5 shrink-0 transition-transform group-open:rotate-45" aria-hidden="true" />
      </summary>
      <div className="pb-5 text-[15px] leading-7 text-muted">{children}</div>
    </details>
  );
}
