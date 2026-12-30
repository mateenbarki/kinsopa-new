import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';

type Variant = 'primary' | 'secondary' | 'outline';
type Size = 'nav' | 'md';

/** Every marketing button is a full pill; the primary one carries the arrow. */
const BASE =
  'group inline-flex items-center justify-center gap-2 rounded-full font-bold transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-60';

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-rose text-white hover:bg-rose-hover',
  secondary: 'border border-line bg-white text-ink hover:bg-soft',
  outline: 'border border-line bg-white text-ink hover:bg-soft',
};

const SIZES: Record<Size, string> = {
  nav: 'h-11 px-6 text-[15px]',
  md: 'h-[52px] px-8 text-[17px]',
};

/** The arrow leans forward a little on hover. */
function Arrow() {
  return (
    <span className="transition-transform duration-200 group-hover:translate-x-[3px]" aria-hidden="true">
      <ArrowRight className="size-[18px]" />
    </span>
  );
}

interface MarketingButtonLinkProps {
  to: string;
  variant?: Variant;
  size?: Size;
  arrow?: boolean;
  className?: string;
  children: ReactNode;
}

export function MarketingButtonLink({
  to,
  variant = 'primary',
  size = 'md',
  arrow = false,
  className = '',
  children,
}: MarketingButtonLinkProps) {
  return (
    <Link to={to} className={`${BASE} ${VARIANTS[variant]} ${SIZES[size]} ${className}`}>
      {children}
      {arrow ? <Arrow /> : null}
    </Link>
  );
}

interface MarketingButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  arrow?: boolean;
}

export function MarketingButton({
  variant = 'primary',
  size = 'md',
  arrow = false,
  className = '',
  children,
  ...rest
}: MarketingButtonProps) {
  return (
    <button type="button" className={`${BASE} ${VARIANTS[variant]} ${SIZES[size]} ${className}`} {...rest}>
      {children}
      {arrow ? <Arrow /> : null}
    </button>
  );
}
