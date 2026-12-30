import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Loader2 } from 'lucide-react';

type Variant = 'primary' | 'secondary' | 'ghost' | 'inverse' | 'danger';
type Size = 'sm' | 'md' | 'lg';

const BASE =
  'inline-flex items-center justify-center gap-2 rounded-control font-semibold transition-[color,background-color,border-color,box-shadow,transform] duration-200 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2';

const VARIANTS: Record<Variant, string> = {
  // The brand gradient is the primary action everywhere: green below, pink above.
  primary:
    'bg-[linear-gradient(to_top,#2EBD7A,#F5C3A8,#F25C9A)] text-ink hover:-translate-y-0.5 hover:shadow-[0_10px_22px_-12px_rgba(242,92,154,0.6),0_6px_18px_-12px_rgba(46,189,122,0.65)] disabled:translate-y-0 disabled:bg-none disabled:bg-[#e3e5e1] disabled:text-[#7c837f] disabled:shadow-none',
  secondary: 'border border-line bg-white text-ink hover:bg-soft disabled:opacity-55',
  ghost: 'text-ink hover:bg-soft disabled:opacity-55',
  inverse: 'bg-white text-ink hover:bg-soft focus-visible:outline-white disabled:opacity-55',
  danger: 'bg-[#a3231f] text-white hover:bg-[#8c1d1a] disabled:opacity-55',
};

const SIZES: Record<Size, string> = {
  sm: 'h-8 px-3.5 text-[13px]',
  md: 'h-10 px-5 text-sm',
  lg: 'h-14 px-10 text-base',
};

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  loading?: boolean;
  icon?: ReactNode;
  iconRight?: ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', size = 'md', loading = false, icon, iconRight, className = '', children, disabled, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      className={`${BASE} ${VARIANTS[variant]} ${SIZES[size]} ${className}`}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : icon}
      {children}
      {iconRight}
    </button>
  );
});

interface ButtonLinkProps {
  to: string;
  variant?: Variant;
  size?: Size;
  className?: string;
  children: ReactNode;
  icon?: ReactNode;
  iconRight?: ReactNode;
}

export function ButtonLink({
  to,
  variant = 'primary',
  size = 'md',
  className = '',
  children,
  icon,
  iconRight,
}: ButtonLinkProps) {
  return (
    <Link to={to} className={`${BASE} ${VARIANTS[variant]} ${SIZES[size]} ${className}`}>
      {icon}
      {children}
      {iconRight}
    </Link>
  );
}

interface ExternalButtonLinkProps {
  href: string;
  variant?: Variant;
  size?: Size;
  className?: string;
  children: ReactNode;
  icon?: ReactNode;
}

export function ExternalButtonLink({
  href,
  variant = 'primary',
  size = 'md',
  className = '',
  children,
  icon,
}: ExternalButtonLinkProps) {
  return (
    <a
      href={href}
      className={`${BASE} ${VARIANTS[variant]} ${SIZES[size]} ${className}`}
      rel="noreferrer noopener"
    >
      {icon}
      {children}
    </a>
  );
}
