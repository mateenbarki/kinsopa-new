import { useId } from 'react';
import { Link } from 'react-router-dom';

interface LogoProps {
  /** Renders the wordmark next to the gradient mark. */
  withWordmark?: boolean;
  size?: number;
  className?: string;
  to?: string;
}

/**
 * The brand mark is the only place the gradient appears outside onboarding and
 * the marketing hero. Green sits at the bottom, pink at the top.
 */
export function Logo({ withWordmark = true, size = 28, className = '', to }: LogoProps) {
  // Unique per instance: a gradient defined inside a hidden copy would not paint.
  const gradientId = useId();
  const mark = (
    <span className="inline-flex items-center gap-2.5">
      <svg
        width={size}
        height={size}
        viewBox="0 0 32 32"
        role="img"
        aria-label="Kinsopa"
        className="shrink-0"
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="1" x2="0" y2="0">
            <stop offset="0%" stopColor="#2EBD7A" />
            <stop offset="55%" stopColor="#F5C3A8" />
            <stop offset="100%" stopColor="#F25C9A" />
          </linearGradient>
        </defs>
        <rect width="32" height="32" rx="9" fill={`url(#${gradientId})`} />
        <path
          d="M11 9v14M11 16.4l6.4-7.4M11 16.4 18.2 23"
          stroke="#17211D"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
        />
      </svg>
      {withWordmark ? (
        <span className="font-heading text-[17px] font-semibold tracking-tight text-ink">
          Kinsopa
        </span>
      ) : null}
    </span>
  );

  if (to) {
    return (
      <Link to={to} className={`inline-flex rounded-control ${className}`} aria-label="Kinsopa home">
        {mark}
      </Link>
    );
  }

  return <span className={className}>{mark}</span>;
}
