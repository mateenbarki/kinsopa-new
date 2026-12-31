import type { ComponentProps } from 'react';
import { SignIn } from '@clerk/react';

type AuthAppearance = NonNullable<ComponentProps<typeof SignIn>['appearance']>;

/** Clerk's controls are 48px tall with the product's input corners. */
const CONTROL_HEIGHT = '48px';
const CONTROL_RADIUS = '14px';

/**
 * Clerk draws the sign-in and sign-up forms. These settings make them look like
 * the rest of the product: no card on the white page, the landing page's rose
 * pill button, light grey social buttons and 48px inputs. Colours and the font
 * come from the tokens in styles.css — nothing here is a new brand value.
 */
export const authAppearance: AuthAppearance = {
  options: {
    logoPlacement: 'none',
    socialButtonsPlacement: 'top',
    socialButtonsVariant: 'blockButton',
  },
  variables: {
    colorPrimary: 'var(--color-rose)',
    colorPrimaryForeground: '#ffffff',
    colorDanger: '#a3231f',
    colorBackground: 'var(--color-surface)',
    colorForeground: 'var(--color-ink)',
    colorMutedForeground: 'var(--color-muted)',
    colorMuted: 'var(--color-soft)',
    colorInput: 'var(--color-surface)',
    colorInputForeground: 'var(--color-ink)',
    colorBorder: 'var(--color-line)',
    fontFamily: 'var(--font-sans)',
    fontSize: '15px',
    borderRadius: CONTROL_RADIUS,
  },
  elements: {
    rootBox: { width: '100%' },
    cardBox: { width: '100%', border: 'none', background: 'transparent', boxShadow: 'none' },
    card: { width: '100%', padding: 0, border: 'none', background: 'transparent', boxShadow: 'none' },
    main: { width: '100%' },
    // We print the heading and the links around the form ourselves.
    footer: { display: 'none' },

    socialButtons: { width: '100%', display: 'flex', flexDirection: 'column', gap: '10px' },
    socialButtonsBlockButton: {
      width: '100%',
      height: CONTROL_HEIGHT,
      borderRadius: CONTROL_RADIUS,
      border: '1px solid var(--color-line)',
      backgroundColor: 'var(--color-soft)',
      color: 'var(--color-ink)',
      boxShadow: 'none',
      '&:hover': { backgroundColor: 'var(--color-line)' },
    },
    socialButtonsBlockButtonText: { fontSize: '15px', fontWeight: 600, color: 'var(--color-ink)' },
    socialButtonsProviderIcon: { width: '18px', height: '18px' },

    dividerRow: { margin: '22px 0' },
    dividerLine: { backgroundColor: 'var(--color-line)' },
    dividerText: {
      fontSize: '11px',
      fontWeight: 600,
      letterSpacing: '0.1em',
      textTransform: 'uppercase',
      color: 'var(--color-muted)',
    },

    form: { gap: '18px' },
    formField: { gap: '8px' },
    formFieldLabel: { fontSize: '14px', fontWeight: 600, color: 'var(--color-ink)' },
    formFieldInput: {
      height: CONTROL_HEIGHT,
      borderRadius: CONTROL_RADIUS,
      border: '1px solid var(--color-line)',
      backgroundColor: 'var(--color-surface)',
      fontSize: '15px',
      color: 'var(--color-ink)',
      boxShadow: 'none',
      padding: '0 16px',
      '&:focus': {
        borderColor: 'var(--color-rose)',
        boxShadow: '0 0 0 3px rgba(247, 45, 107, 0.15)',
        outline: 'none',
      },
    },
    formFieldInput__error: { borderColor: '#a3231f' },
    formFieldErrorText: { fontSize: '13px', color: '#a3231f' },
    formFieldAction: { fontSize: '13px', fontWeight: 600, color: 'var(--color-rose)' },

    formButtonPrimary: {
      width: '100%',
      height: CONTROL_HEIGHT,
      borderRadius: 'var(--radius-control)',
      backgroundColor: 'var(--color-rose)',
      color: '#ffffff',
      fontSize: '16px',
      fontWeight: 700,
      boxShadow: 'none',
      '&:hover': { backgroundColor: 'var(--color-rose-hover)' },
    },
    formButtonPrimary__loading: { backgroundColor: 'var(--color-rose)', color: '#ffffff' },

    otpCodeFieldInput: {
      height: CONTROL_HEIGHT,
      borderRadius: CONTROL_RADIUS,
      border: '1px solid var(--color-line)',
      fontSize: '18px',
    },

    alert: {
      borderRadius: CONTROL_RADIUS,
      backgroundColor: 'var(--color-accent-soft)',
      color: '#a3231f',
      padding: '12px 14px',
    },
    alertText: { fontSize: '13px', color: '#a3231f' },
    badge: { backgroundColor: 'var(--color-soft)', color: 'var(--color-muted)', fontSize: '11px', fontWeight: 600 },
    identityPreview: { borderRadius: CONTROL_RADIUS, border: '1px solid var(--color-line)' },
  },
};

/**
 * The first screen carries our own heading, so Clerk's is hidden there; on later
 * steps (a code, a password) its heading explains what to do and stays.
 */
export function authAppearanceFor({ hideHeader }: { hideHeader: boolean }): AuthAppearance {
  if (!hideHeader) return authAppearance;
  return {
    ...authAppearance,
    elements: {
      ...authAppearance.elements,
      header: { display: 'none' },
      formHeader: { display: 'none' },
    },
  };
}
