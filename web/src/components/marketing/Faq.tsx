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
    <div className="divide-y divide-line rounded-[24px] border border-line px-5 text-left sm:px-7">
      <Item question="Which platforms can I post to?">
        <p>{platformAnswer()}</p>
        <PlatformRow size="small" className="mt-4 flex" />
      </Item>
      <Item question="Do you store my files?">
        For as long as a post needs them. Files stay on your device until you post or schedule. They
        are then stored so each platform can fetch them, and can be deleted once no post needs them.
        We keep your text and the links to your posts.
      </Item>
      <Item question="Do you need my social passwords?">
        No. You sign in on each platform’s own page, and you can disconnect an account at any time.
      </Item>
      <Item question="Can I schedule posts?">
        Yes. Pick a day and a time in the composer, in your own time zone, and the post goes out
        then.
      </Item>
      <Item question="Can I cancel?">
        Yes, any time from Billing. You keep access until the end of the period you paid for, and nothing is deleted.
      </Item>
    </div>
  );
}

function Item({ question, children }: { question: string; children: ReactNode }) {
  return (
    <details className="group">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-5 text-[18px] font-bold text-ink transition-colors hover:text-rose [&::-webkit-details-marker]:hidden">
        {question}
        <Plus className="size-5 shrink-0 text-rose transition-transform group-open:rotate-45" aria-hidden="true" />
      </summary>
      <div className="pb-5 text-[16px] leading-[1.6] text-muted">{children}</div>
    </details>
  );
}
