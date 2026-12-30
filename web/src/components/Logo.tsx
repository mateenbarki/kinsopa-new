import { Link } from 'react-router-dom';
import { LOGO_PATH, LOGO_VIEWBOX } from './brand/logoPath';

/** The mark takes the text colour: black on light surfaces, white on dark. */
export function Logo({
  to,
  size = 28,
  tone = 'dark',
  className = '',
}: {
  to?: string;
  size?: number;
  tone?: 'dark' | 'light';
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
      <Link to={to} className={`inline-flex rounded-control ${className}`} aria-label="Kinsopa home">
        {content}
      </Link>
    );
  }
  return <span className={className}>{content}</span>;
}
