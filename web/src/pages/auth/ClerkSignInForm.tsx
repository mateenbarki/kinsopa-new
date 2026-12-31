import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useSignIn } from '@clerk/react';
import { Button } from '../../components/ui/Button';
import { TextInput } from '../../components/ui/Field';
import { PasswordInput } from '../../components/ui/PasswordInput';
import { OrDivider, SocialButtons, type SocialStrategy } from './SocialButtons';
import { useAuthDestination } from './clerkAuth';
import { useRequestCooldown } from './useRequestCooldown';

type Step = 'credentials' | 'second-factor' | 'reset-email' | 'reset-code' | 'reset-password';

const PASSWORD_RULE = 'Use at least 15 characters.';

const FALLBACK = {
  credentials: 'We could not sign you in. Please try again.',
  code: 'We could not check that code. Please try again.',
  reset: 'We could not start the reset. Please try again.',
  resetCode: 'We could not send the reset code. Please try again.',
  password: 'We could not save that password. Please try again.',
  social: 'That sign-in method is not available.',
  finalize: 'We could not finish signing you in.',
} as const;

/**
 * Our own sign-in form, driven by Clerk's sign-in API. No prebuilt component is
 * rendered, so the fields are the app's fields and the layout is ours.
 *
 * Clerk's own `errors` carry the message for each field, and the step only moves
 * on when Clerk's status says the previous one succeeded.
 */
export function ClerkSignInForm({ returnPath }: { returnPath: string }) {
  const { signIn, errors, fetchStatus } = useSignIn();
  const destination = useAuthDestination(returnPath);

  const [step, setStep] = useState<Step>('credentials');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [code, setCode] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const finished = useRef(false);
  const preparedFactor = useRef<string | null>(null);
  const codeCooldown = useRequestCooldown('sign-in-code');
  const resetCooldown = useRequestCooldown('sign-in-reset');

  const status = signIn?.status ?? 'needs_identifier';
  const busy = fetchStatus === 'fetching';
  const secondFactor = signIn?.supportedSecondFactors?.[0]?.strategy;
  const needsCode = secondFactor === 'email_code' || secondFactor === 'phone_code';

  const fieldMessage = (field: 'identifier' | 'password' | 'code') =>
    errors.fields[field]?.longMessage ?? errors.fields[field]?.message ?? null;
  const globalMessage = errors.global?.[0]?.longMessage ?? errors.global?.[0]?.message ?? null;

  // The sign-in status decides the step, so a second factor or a reset shows up
  // whatever call moved the attempt on.
  useEffect(() => {
    if (!signIn) return;

    if (status === 'complete') {
      if (finished.current) return;
      finished.current = true;
      void signIn
        .finalize({ navigate: destination })
        .then((result) => {
          if (result.error) {
            finished.current = false;
            setFailure(FALLBACK.finalize);
          }
        })
        .catch(() => {
          finished.current = false;
          setFailure(FALLBACK.finalize);
        });
      return;
    }

    if (status === 'needs_second_factor' || status === 'needs_client_trust') {
      setStep((current) => (current === 'reset-password' ? current : 'second-factor'));
      return;
    }

    if (status === 'needs_new_password') setStep('reset-password');
  }, [status, signIn, destination]);

  // Clerk sends the one-time code itself when the second factor is a code.
  useEffect(() => {
    if (step !== 'second-factor' || !signIn || !needsCode) return;
    if (preparedFactor.current === secondFactor) return;
    preparedFactor.current = secondFactor ?? null;
    const sent = secondFactor === 'phone_code' ? signIn.mfa.sendPhoneCode() : signIn.mfa.sendEmailCode();
    void sent
      .then((result) => {
        if (!result.error) codeCooldown.start();
      })
      .catch(() => {});
  }, [step, signIn, needsCode, secondFactor, codeCooldown.start]);

  const submitCredentials = async (event: FormEvent) => {
    event.preventDefault();
    if (!signIn || busy) return;
    setFailure(null);
    setNotice(null);
    try {
      const result = await signIn.password({ identifier: email.trim(), password });
      // A refusal stays here; Clerk's message shows under the field.
      if (result.error) return;
    } catch {
      setFailure(FALLBACK.credentials);
    }
  };

  const submitCode = async (event: FormEvent) => {
    event.preventDefault();
    if (!signIn || busy) return;
    setFailure(null);
    try {
      const result =
        secondFactor === 'totp'
          ? await signIn.mfa.verifyTOTP({ code })
          : secondFactor === 'backup_code'
            ? await signIn.mfa.verifyBackupCode({ code })
            : secondFactor === 'phone_code'
              ? await signIn.mfa.verifyPhoneCode({ code })
              : await signIn.mfa.verifyEmailCode({ code });
      if (result.error) return;
    } catch {
      setFailure(FALLBACK.code);
    }
  };

  const resendCode = async () => {
    if (!signIn || busy || codeCooldown.blocked) return;
    setFailure(null);
    setNotice(null);
    try {
      const result =
        secondFactor === 'phone_code' ? await signIn.mfa.sendPhoneCode() : await signIn.mfa.sendEmailCode();
      if (!result.error) {
        codeCooldown.start();
        setNotice('A new code is on its way.');
      }
    } catch {
      setFailure(FALLBACK.resetCode);
    }
  };

  const startReset = () => {
    setFailure(null);
    setNotice(null);
    setStep('reset-email');
  };

  const backToSignIn = async () => {
    setFailure(null);
    setNotice(null);
    setCode('');
    setStep('credentials');
    await signIn?.reset();
  };

  const submitResetEmail = async (event: FormEvent) => {
    event.preventDefault();
    if (!signIn || busy || resetCooldown.blocked) return;
    const identifier = email.trim();
    if (!identifier) return;
    setFailure(null);
    try {
      const created = await signIn.create({ identifier });
      if (created.error) return;
      const sent = await signIn.resetPasswordEmailCode.sendCode();
      if (sent.error) return;
      resetCooldown.start();
      setStep('reset-code');
    } catch {
      setFailure(FALLBACK.reset);
    }
  };

  const submitResetCode = async (event: FormEvent) => {
    event.preventDefault();
    if (!signIn || busy) return;
    setFailure(null);
    try {
      const result = await signIn.resetPasswordEmailCode.verifyCode({ code });
      if (result.error) return;
    } catch {
      setFailure(FALLBACK.code);
    }
  };

  const submitNewPassword = async (event: FormEvent) => {
    event.preventDefault();
    if (!signIn || busy) return;
    setFailure(null);
    try {
      const result = await signIn.resetPasswordEmailCode.submitPassword({ password: newPassword });
      if (result.error) return;
    } catch {
      setFailure(FALLBACK.password);
    }
  };

  const startSocial = async (strategy: SocialStrategy) => {
    if (!signIn || busy) return;
    setFailure(null);
    try {
      const result = await signIn.sso({
        strategy,
        redirectUrl: returnPath,
        redirectCallbackUrl: '/sign-in/sso-callback',
      });
      if (result.error) setFailure(FALLBACK.social);
    } catch {
      setFailure(FALLBACK.social);
    }
  };

  const formMessage = globalMessage ?? failure;
  const formError = formMessage ? (
    <p role="alert" className="text-[13px] leading-5 text-[#a3231f]">
      {formMessage}
    </p>
  ) : null;

  const noticeText = notice ? (
    <p role="status" className="text-[13px] leading-5 text-muted">
      {notice}
    </p>
  ) : null;

  const footerLink = (label: string, onClick: () => void, disabled = false) => (
    <div className="text-center text-[14px] text-muted">
      <button
        type="button"
        disabled={busy || disabled}
        onClick={onClick}
        className="rounded-full font-medium transition-colors hover:text-rose disabled:cursor-not-allowed disabled:opacity-60"
      >
        {label}
      </button>
    </div>
  );

  if (step === 'second-factor') {
    return (
      <form onSubmit={submitCode} className="space-y-4">
        <p className="text-[14px] leading-6 text-muted">
          {secondFactor === 'totp'
            ? 'Enter the code from your authenticator app.'
            : secondFactor === 'backup_code'
              ? 'Enter one of your backup codes.'
              : `Enter the code we sent to ${email.trim() || 'you'}.`}
        </p>
        <TextInput
          label="Code"
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
          required
          value={code}
          onChange={(event) => setCode(event.target.value)}
          error={fieldMessage('code')}
          className="h-12"
        />
        {formError}
        {noticeText}
        <Button type="submit" size="auth" loading={busy} className="w-full font-bold">
          Continue
        </Button>
        {needsCode
          ? footerLink(
              codeCooldown.blocked ? `Send a new code in ${codeCooldown.remaining}s` : 'Send a new code',
              () => void resendCode(),
              codeCooldown.blocked,
            )
          : null}
        {footerLink('Use a different account', () => void backToSignIn())}
      </form>
    );
  }

  if (step === 'reset-email') {
    return (
      <form onSubmit={submitResetEmail} className="space-y-4">
        <p className="text-[14px] leading-6 text-muted">
          Enter the email address on your account and we&apos;ll send you a code to set a new password.
        </p>
        <TextInput
          label="Email address"
          type="email"
          autoComplete="email"
          autoFocus
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          error={fieldMessage('identifier')}
          className="h-12"
        />
        {formError}
        <Button
          type="submit"
          size="auth"
          loading={busy}
          disabled={resetCooldown.blocked}
          className="w-full font-bold"
        >
          {resetCooldown.blocked ? `Send reset code in ${resetCooldown.remaining}s` : 'Send reset code'}
        </Button>
        {footerLink('Back to sign in', () => void backToSignIn())}
      </form>
    );
  }

  if (step === 'reset-code') {
    return (
      <form onSubmit={submitResetCode} className="space-y-4">
        <p className="text-[14px] leading-6 text-muted">Enter the code we sent to {email.trim()}.</p>
        <TextInput
          label="Code"
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
          required
          value={code}
          onChange={(event) => setCode(event.target.value)}
          error={fieldMessage('code')}
          className="h-12"
        />
        {formError}
        <Button type="submit" size="auth" loading={busy} className="w-full font-bold">
          Continue
        </Button>
        {footerLink('Back to sign in', () => void backToSignIn())}
      </form>
    );
  }

  if (step === 'reset-password') {
    return (
      <form onSubmit={submitNewPassword} className="space-y-4">
        <p className="text-[14px] leading-6 text-muted">Choose a new password for your account.</p>
        <PasswordInput
          label="New password"
          autoComplete="new-password"
          autoFocus
          required
          value={newPassword}
          onChange={(event) => setNewPassword(event.target.value)}
          hint={PASSWORD_RULE}
          error={fieldMessage('password')}
          className="h-12"
        />
        {formError}
        <Button type="submit" size="auth" loading={busy} className="w-full font-bold">
          Save password
        </Button>
      </form>
    );
  }

  return (
    <div className="space-y-7">
      <SocialButtons onSelect={(strategy) => void startSocial(strategy)} disabled={busy} />
      <OrDivider />
      <form onSubmit={submitCredentials} className="space-y-4">
        <TextInput
          label="Email address"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          error={fieldMessage('identifier')}
          className="h-12"
        />
        <PasswordInput
          label="Password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          error={fieldMessage('password')}
          className="h-12"
        />
        {/* Clerk's bot protection mounts its challenge here when it needs one. */}
        <div id="clerk-captcha" />
        {formError}
        <Button type="submit" size="auth" loading={busy} className="w-full font-bold">
          Continue
        </Button>
        {footerLink('Forgot your password?', startReset)}
      </form>
    </div>
  );
}
