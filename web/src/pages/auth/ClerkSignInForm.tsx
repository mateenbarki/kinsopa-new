import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useSignIn } from '@clerk/react';
import { Button } from '../../components/ui/Button';
import { TextInput } from '../../components/ui/Field';
import { OrDivider, SocialButtons, type SocialStrategy } from './SocialButtons';
import { authErrorMessage, useAuthDestination } from './clerkAuth';

type Step = 'credentials' | 'second-factor' | 'reset-email' | 'reset-code' | 'reset-password';

/**
 * Our own sign-in form, driven by Clerk's sign-in API. No prebuilt component is
 * rendered, so the fields are the app's fields and the layout is ours.
 */
export function ClerkSignInForm({ returnPath }: { returnPath: string }) {
  const { signIn, fetchStatus } = useSignIn();
  const destination = useAuthDestination(returnPath);

  const [step, setStep] = useState<Step>('credentials');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const finished = useRef(false);
  const preparedFactor = useRef<string | null>(null);

  const status = signIn?.status ?? 'needs_identifier';
  const busy = fetchStatus === 'fetching';
  const secondFactor = signIn?.supportedSecondFactors?.[0]?.strategy;
  const needsCode = secondFactor === 'email_code' || secondFactor === 'phone_code';

  // The sign-in status decides the step, so a second factor or a reset shows up
  // whatever call moved the attempt on.
  useEffect(() => {
    if (!signIn) return;

    if (status === 'complete') {
      if (finished.current) return;
      finished.current = true;
      void signIn.finalize({ navigate: destination }).then((result) => {
        if (result.error) {
          finished.current = false;
          setError(authErrorMessage(result.error, 'We could not finish signing you in.'));
        }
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
    if (secondFactor === 'phone_code') void signIn.mfa.sendPhoneCode();
    else void signIn.mfa.sendEmailCode();
  }, [step, signIn, needsCode, secondFactor]);

  const submitCredentials = async (event: FormEvent) => {
    event.preventDefault();
    if (!signIn) return;
    setError(null);
    setNotice(null);
    const result = await signIn.password({ identifier: email.trim(), password });
    if (result.error) setError(authErrorMessage(result.error, 'That email and password did not match.'));
  };

  const submitCode = async (event: FormEvent) => {
    event.preventDefault();
    if (!signIn) return;
    setError(null);
    const result =
      secondFactor === 'totp'
        ? await signIn.mfa.verifyTOTP({ code })
        : secondFactor === 'backup_code'
          ? await signIn.mfa.verifyBackupCode({ code })
          : secondFactor === 'phone_code'
            ? await signIn.mfa.verifyPhoneCode({ code })
            : await signIn.mfa.verifyEmailCode({ code });
    if (result.error) setError(authErrorMessage(result.error, 'That code did not work.'));
  };

  const resendCode = async () => {
    if (!signIn) return;
    setError(null);
    const result = secondFactor === 'phone_code' ? await signIn.mfa.sendPhoneCode() : await signIn.mfa.sendEmailCode();
    if (result.error) setError(authErrorMessage(result.error, 'We could not send another code.'));
    else setNotice('A new code is on its way.');
  };

  const startReset = () => {
    setError(null);
    setNotice(null);
    setStep('reset-email');
  };

  const backToSignIn = async () => {
    setError(null);
    setNotice(null);
    setCode('');
    setStep('credentials');
    await signIn?.reset();
  };

  const submitResetEmail = async (event: FormEvent) => {
    event.preventDefault();
    if (!signIn) return;
    const identifier = email.trim();
    if (!identifier) return;
    setError(null);
    const created = await signIn.create({ identifier });
    if (created.error) {
      setError(authErrorMessage(created.error, 'We could not start the reset.'));
      return;
    }
    const sent = await signIn.resetPasswordEmailCode.sendCode();
    if (sent.error) {
      setError(authErrorMessage(sent.error, 'We could not send the reset code.'));
      return;
    }
    setStep('reset-code');
  };

  const submitResetCode = async (event: FormEvent) => {
    event.preventDefault();
    if (!signIn) return;
    setError(null);
    const result = await signIn.resetPasswordEmailCode.verifyCode({ code });
    if (result.error) setError(authErrorMessage(result.error, 'That code did not work.'));
  };

  const submitNewPassword = async (event: FormEvent) => {
    event.preventDefault();
    if (!signIn) return;
    setError(null);
    const result = await signIn.resetPasswordEmailCode.submitPassword({ password: newPassword });
    if (result.error) setError(authErrorMessage(result.error, 'We could not save that password.'));
  };

  const startSocial = async (strategy: SocialStrategy) => {
    if (!signIn) return;
    setError(null);
    const result = await signIn.sso({
      strategy,
      redirectUrl: returnPath,
      redirectCallbackUrl: '/sign-in/sso-callback',
    });
    if (result.error) setError(authErrorMessage(result.error, 'That sign-in method is not available.'));
  };

  const errorText = error ? (
    <p role="alert" className="text-[13px] leading-5 text-[#a3231f]">
      {error}
    </p>
  ) : null;

  const noticeText = notice ? (
    <p role="status" className="text-[13px] leading-5 text-muted">
      {notice}
    </p>
  ) : null;

  const footerLink = (label: string, onClick: () => void) => (
    <div className="text-center text-[14px] text-muted">
      <button type="button" onClick={onClick} className="rounded-full font-medium transition-colors hover:text-rose">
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
          className="h-12"
        />
        {errorText}
        {noticeText}
        <Button type="submit" size="auth" loading={busy} className="w-full font-bold">
          Continue
        </Button>
        {needsCode ? footerLink('Send a new code', () => void resendCode()) : null}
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
          className="h-12"
        />
        {errorText}
        <Button type="submit" size="auth" loading={busy} className="w-full font-bold">
          Send reset code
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
          className="h-12"
        />
        {errorText}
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
        <TextInput
          label="New password"
          type="password"
          autoComplete="new-password"
          autoFocus
          required
          value={newPassword}
          onChange={(event) => setNewPassword(event.target.value)}
          className="h-12"
        />
        {errorText}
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
          className="h-12"
        />
        <TextInput
          label="Password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          className="h-12"
        />
        {errorText}
        <Button type="submit" size="auth" loading={busy} className="w-full font-bold">
          Continue
        </Button>
        {footerLink('Forgot your password?', startReset)}
      </form>
    </div>
  );
}
