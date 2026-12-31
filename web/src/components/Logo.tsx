import { Link } from 'react-router-dom';
import { LOGO_PATH, LOGO_VIEWBOX } from './brand/logoPath';

/**
 * The mark takes the text colour: black on light surfaces, white on dark.
 *
 * `to` makes it a link home. `interactive` makes a mark that is not a link still
 * behave like a control — pointer, hover, press and keyboard focus — without
 * going anywhere; nothing else is clickable, so it stays plain text.
 */
export function Logo({
  to,
  size = 28,
  tone = 'dark',
  interactive = false,
  className = '',
}: {
  to?: string;
  size?: number;
  tone?: 'dark' | 'light';
  interactive?: boolean;
  className?: string;
}) {
  const content = (
    <span className={`inline-flex items-center gap-2 ${tone === 'light' ? 'text-white' : 'text-black'}`}>
      <svg viewBox={LOGO_VIEWBOX} width={size} height={size} fill="currentColor" aria-hidden="true">
        <path d={LOGO_PATH} />
      </svg>
      <span className="font-heading text-[19px] font-extrabold tracking-tight">Kinsopa</span>
    </span>
  );

  if (to) {
    return (
      <Link
        to={to}
        className={`btn inline-flex rounded-control transition-opacity hover:opacity-80 ${className}`}
        aria-label="Kinsopa home"
      >
        {content}
      </Link>
    );
  }

  if (interactive) {
    return (
      <button
        type="button"
        aria-label="Kinsopa"
        className={`btn inline-flex rounded-control px-1 hover:bg-soft ${className}`}
      >
        {content}
      </button>
    );
  }

  return <span className={className}>{content}</span>;
}
