import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Button, ButtonLink, type ButtonVariant } from '../ui/Button';

type Variant = Extract<ButtonVariant, 'primary' | 'secondary' | 'outline'>;
type Size = 'nav' | 'md';

/** The site's buttons are the shared button, only larger and bolder. */
const SIZES = { nav: 'nav', md: 'cta' } as const;

const MARKETING = 'font-bold';

interface MarketingButtonLinkProps {
  to: string;
  state?: { scrollTo?: string };
  variant?: Variant;
  size?: Size;
  arrow?: boolean;
  className?: string;
  children: ReactNode;
}

export function MarketingButtonLink({
  to,
  state,
  variant = 'primary',
  size = 'md',
  arrow = false,
  className = '',
  children,
}: MarketingButtonLinkProps) {
  return (
    <ButtonLink
      to={to}
      state={state}
      variant={variant}
      size={SIZES[size]}
      arrow={arrow}
      className={`${MARKETING} ${className}`}
    >
      {children}
    </ButtonLink>
  );
}

interface MarketingButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  arrow?: boolean;
  loading?: boolean;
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
    <Button
      type="button"
      variant={variant}
      size={SIZES[size]}
      arrow={arrow}
      className={`${MARKETING} ${className}`}
      {...rest}
    >
      {children}
    </Button>
  );
}
