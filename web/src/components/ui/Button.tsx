import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Loader2 } from 'lucide-react';
import { usePressFeedback } from '../../lib/pressFeedback';

export type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'inverse' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg' | 'nav' | 'auth' | 'cta';

/**
 * The one button in the product. Hover lifts it and adds a soft shadow, a press
 * compresses it, a disabled one reads as inactive, and `loading` swaps in a
 * spinner while blocking the second click.
 */
const BASE =
  'btn group relative inline-flex items-center justify-center gap-2 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed';

const SURFACE = 'btn-surface rounded-control';
const DISABLED_SURFACE = 'disabled:border-[#eef0f3] disabled:bg-[#f2f3f5] disabled:text-[#a2a7b4]';

const VARIANTS: Record<ButtonVariant, string> = {
  primary: `${SURFACE} bg-rose text-white enabled:hover:bg-rose-hover disabled:bg-[#eceef2] disabled:text-[#a2a7b4]`,
  secondary: `${SURFACE} border border-line bg-white text-ink enabled:hover:bg-soft ${DISABLED_SURFACE}`,
  outline: `${SURFACE} border border-line bg-white text-ink enabled:hover:bg-soft ${DISABLED_SURFACE}`,
  ghost: 'rounded-control text-ink enabled:hover:bg-soft disabled:text-[#b4b8c3]',
  inverse: `${SURFACE} bg-white text-ink enabled:hover:bg-soft focus-visible:outline-white disabled:bg-[#f2f3f5] disabled:text-[#a2a7b4]`,
  danger: `${SURFACE} bg-[#a3231f] text-white enabled:hover:bg-[#8c1d1a] disabled:bg-[#f3e7e7] disabled:text-[#b3a3a3]`,
};

const SIZES: Record<ButtonSize, string> = {
  sm: 'h-8 px-3.5 text-[13px]',
  md: 'h-10 px-5 text-sm',
  lg: 'h-14 px-10 text-base',
  nav: 'h-11 px-6 text-[15px]',
  auth: 'h-12 px-6 text-[15px]',
  cta: 'h-[52px] px-8 text-[17px]',
};

/** The arrow leans 3px forward on hover, with the button. */
export function ButtonArrow() {
  return (
    <span className="btn-arrow" aria-hidden="true">
      <ArrowRight className="size-[18px]" />
    </span>
  );
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  icon?: ReactNode;
  iconRight?: ReactNode;
  arrow?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'primary',
    size = 'md',
    loading = false,
    icon,
    iconRight,
    arrow = false,
    className = '',
    children,
    disabled,
    ...rest
  },
  ref,
) {
  const press = usePressFeedback();

  return (
    <button
      ref={ref}
      className={`${BASE} ${VARIANTS[variant]} ${SIZES[size]} ${className}`}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
      {...press.handlers}
      data-pressed={press.pressed ? 'true' : undefined}
    >
      {loading ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : icon}
      {children}
      {arrow ? <ButtonArrow /> : iconRight}
    </button>
  );
});

interface ButtonLinkProps {
  to: string;
  /** Router state, e.g. the homepage section a link should scroll to. */
  state?: { scrollTo?: string };
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
  children: ReactNode;
  icon?: ReactNode;
  iconRight?: ReactNode;
  arrow?: boolean;
}

export function ButtonLink({
  to,
  state,
  variant = 'primary',
  size = 'md',
  className = '',
  children,
  icon,
  iconRight,
  arrow = false,
}: ButtonLinkProps) {
  const press = usePressFeedback();

  return (
    <Link
      to={to}
      state={state}
      className={`${BASE} ${VARIANTS[variant]} ${SIZES[size]} ${className}`}
      {...press.handlers}
      data-pressed={press.pressed ? 'true' : undefined}
    >
      {icon}
      {children}
      {arrow ? <ButtonArrow /> : iconRight}
    </Link>
  );
}

interface ExternalButtonLinkProps {
  href: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
  children: ReactNode;
  icon?: ReactNode;
  arrow?: boolean;
}

export function ExternalButtonLink({
  href,
  variant = 'primary',
  size = 'md',
  className = '',
  children,
  icon,
  arrow = false,
}: ExternalButtonLinkProps) {
  const press = usePressFeedback();

  return (
    <a
      href={href}
      className={`${BASE} ${VARIANTS[variant]} ${SIZES[size]} ${className}`}
      rel="noreferrer noopener"
      {...press.handlers}
      data-pressed={press.pressed ? 'true' : undefined}
    >
      {icon}
      {children}
      {arrow ? <ButtonArrow /> : null}
    </a>
  );
}
