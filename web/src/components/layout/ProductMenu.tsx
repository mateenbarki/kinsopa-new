import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown } from 'lucide-react';

/**
 * The three homepage sections the Product menu opens. They are reached through
 * router state (`scrollTo`) rather than `/#section`, so the address stays "/".
 */
export const PRODUCT_ITEMS = [
  {
    section: 'cross-posting',
    title: 'Cross-posting',
    description: 'Write once, then publish everywhere.',
  },
  {
    section: 'scheduling',
    title: 'Scheduling',
    description: 'Plan the week ahead of time.',
  },
  {
    section: 'platforms',
    title: 'Platforms',
    description: 'Every network Kinsopa posts to.',
  },
];

const ITEM_CLASS = 'block rounded-[14px] px-3 py-2.5 transition-colors hover:bg-soft focus-visible:bg-soft';

export function ProductMenu({ active }: { active: boolean }) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<Array<HTMLAnchorElement | null>>([]);
  const focusFirst = useRef(false);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent) {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  useEffect(() => {
    if (!open || !focusFirst.current) return;
    focusFirst.current = false;
    itemRefs.current[0]?.focus();
  }, [open]);

  const close = (returnFocus = false) => {
    setOpen(false);
    if (returnFocus) buttonRef.current?.focus();
  };

  const move = (from: number, step: number) => {
    const items = itemRefs.current.filter((item): item is HTMLAnchorElement => Boolean(item));
    if (items.length === 0) return;
    items[(from + step + items.length) % items.length]?.focus();
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-haspopup="true"
        aria-controls="product-menu"
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            if (open) itemRefs.current[0]?.focus();
            else {
              focusFirst.current = true;
              setOpen(true);
            }
          }
          if (event.key === 'Escape' && open) {
            event.preventDefault();
            close(true);
          }
        }}
        className={`inline-flex items-center gap-1 rounded-full px-3.5 py-2 text-[15px] font-medium transition-colors ${
          active ? 'bg-accent-soft text-rose' : 'text-muted hover:bg-soft hover:text-ink'
        }`}
      >
        Product
        <ChevronDown
          className={`size-3.5 transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </button>

      {open ? (
        <div
          id="product-menu"
          role="menu"
          aria-label="Product"
          onKeyDown={(event) => {
            const index = itemRefs.current.findIndex((item) => item === document.activeElement);
            if (event.key === 'Escape') {
              event.preventDefault();
              close(true);
            } else if (event.key === 'ArrowDown') {
              event.preventDefault();
              move(index, 1);
            } else if (event.key === 'ArrowUp') {
              event.preventDefault();
              move(index, -1);
            } else if (event.key === 'Home') {
              event.preventDefault();
              itemRefs.current[0]?.focus();
            } else if (event.key === 'End') {
              event.preventDefault();
              itemRefs.current[PRODUCT_ITEMS.length - 1]?.focus();
            } else if (event.key === 'Tab') {
              close();
            }
          }}
          className="absolute left-1/2 top-[calc(100%+10px)] z-40 w-[320px] -translate-x-1/2 rounded-[24px] border border-line bg-white p-2 text-left shadow-[0_26px_60px_-24px_rgba(31,36,51,0.25)]"
        >
          {PRODUCT_ITEMS.map((item, index) => (
            <Link
              key={item.section}
              ref={(node) => {
                itemRefs.current[index] = node;
              }}
              to="/"
              state={{ scrollTo: item.section }}
              role="menuitem"
              onClick={() => close()}
              className={ITEM_CLASS}
            >
              <span className="block text-[15px] font-semibold text-ink">{item.title}</span>
              <span className="mt-0.5 block text-[13px] leading-5 text-muted">{item.description}</span>
            </Link>
          ))}
        </div>
      ) : null}
    </div>
  );
}
