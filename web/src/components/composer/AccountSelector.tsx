import { useMemo, useState } from 'react';
import { Check, Search } from 'lucide-react';
import { PLATFORM_CAPABILITIES, type PlatformKey } from '@kinsopa/shared';
import { PlatformIcon } from '../brand/PlatformIcon';
import type { Composer } from './useComposer';

function initial(name: string): string {
  return name.trim().slice(0, 1).toUpperCase() || 'K';
}

/**
 * The accounts a post can go to: avatar with a platform badge, multi-select,
 * search, and a remembered selection for the next post.
 */
export function AccountSelector({ composer }: { composer: Composer }) {
  const [query, setQuery] = useState('');
  const { eligible, selected, toggleAccount, setAllAccounts, remember, setRemember } = composer;

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return eligible;
    return eligible.filter(
      (account) =>
        account.displayName.toLowerCase().includes(needle) ||
        PLATFORM_CAPABILITIES[account.platform as PlatformKey]?.label.toLowerCase().includes(needle),
    );
  }, [eligible, query]);

  return (
    <section className="rounded-card border border-line bg-surface" aria-label="Accounts">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2.5">
        <label className="relative min-w-[150px] flex-1">
          <span className="sr-only">Search accounts</span>
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted" aria-hidden="true" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search accounts"
            className="w-full rounded-control border border-line bg-canvas py-1.5 pl-8 pr-2.5 text-[12.5px] text-ink placeholder:text-muted/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-deep-pink"
          />
        </label>
        <button
          type="button"
          onClick={() => setAllAccounts(selected.length !== eligible.length)}
          className="rounded-control px-2 py-1 text-[12px] font-semibold text-rose hover:text-rose-hover"
        >
          {selected.length === eligible.length ? 'Clear all' : 'Select all'}
        </button>
        <label className="flex cursor-pointer items-center gap-1.5 text-[12px] text-muted">
          <input
            type="checkbox"
            checked={remember}
            onChange={(event) => setRemember(event.target.checked)}
            className="size-3.5 accent-[var(--color-rose)]"
          />
          Remember selection
        </label>
      </div>

      {eligible.length === 0 ? (
        <p className="px-3 py-4 text-[12.5px] text-muted">
          No connected account can publish this kind of post yet.
        </p>
      ) : (
        <ul className="flex flex-wrap gap-1.5 px-3 py-2.5">
          {visible.map((account) => {
            const on = selected.includes(account.id);
            const platform = account.platform as PlatformKey;
            return (
              <li key={account.id}>
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggleAccount(account.id)}
                  title={`${PLATFORM_CAPABILITIES[platform]?.label ?? account.platform} · ${account.displayName}`}
                  className={`relative flex items-center gap-1.5 rounded-control border py-1 pl-1 pr-2.5 transition-colors ${
                    on
                      ? 'border-rose bg-accent-soft text-ink'
                      : 'border-line bg-surface text-muted hover:bg-soft hover:text-ink'
                  }`}
                >
                  <span className="relative inline-flex size-7 shrink-0 items-center justify-center">
                    {account.avatarUrl ? (
                      <img src={account.avatarUrl} alt="" className="size-7 rounded-full object-cover" />
                    ) : (
                      <span className="flex size-7 items-center justify-center rounded-full bg-[#c9a48a] text-[11px] font-semibold text-white">
                        {initial(account.displayName)}
                      </span>
                    )}
                    <span className="absolute -bottom-1 -right-1 rounded-full bg-surface p-0.5 shadow-sm">
                      <PlatformIcon platform={platform} size={11} />
                    </span>
                    {on ? (
                      <span className="absolute -right-1 -top-1 rounded-full bg-rose p-0.5 text-white">
                        <Check className="size-2.5" aria-hidden="true" />
                      </span>
                    ) : null}
                  </span>
                  <span className="max-w-[130px] truncate text-[12.5px] font-medium">
                    {account.displayName}
                  </span>
                </button>
              </li>
            );
          })}
          {visible.length === 0 ? (
            <li className="px-1 py-1 text-[12.5px] text-muted">No account matches “{query}”.</li>
          ) : null}
        </ul>
      )}
    </section>
  );
}
