import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useSignUp } from '@clerk/react';
import { Button } from '../../components/ui/Button';
import { TextInput } from '../../components/ui/Field';
import { OrDivider, SocialButtons, type SocialStrategy } from './SocialButtons';
import { authErrorMessage, useAuthDestination } from './clerkAuth';

type Step = 'form' | 'verify';

/**
 * Our own sign-up form, driven by Clerk's sign-up API: email and password, then
 * the emailed code, then a session. No prebuilt component is rendered.
 */
export function ClerkSignUpForm({ returnPath }: { returnPath: string }) {
  const { signUp, fetchStatus } = useSignUp();
  const destination = useAuthDestination(returnPath);

  const [step, setStep] = useState<Step>('form');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const finished = useRef(false);
  const codeRequested = useRef(false);

  const busy = fetchStatus === 'fetching';
  const status = signUp?.status;
  const needsEmailCode = signUp?.unverifiedFields?.includes('email_address') ?? false;

  useEffect(() => {
    if (!signUp) return;

    if (status === 'complete') {
      if (finished.current) return;
      finished.current = true;
      void signUp.finalize({ navigate: destination }).then((result) => {
        if (result.error) {
          finished.current = false;
          setError(authErrorMessage(result.error, 'We could not finish creating your account.'));
        }
      });
      return;
    }

    // The password sign-up leaves the email unverified: send the code once and
    // ask for it.
    if (step === 'form' && needsEmailCode && !codeRequested.current) {
      codeRequested.current = true;
      void signUp.verifications.sendEmailCode().then((result) => {
        if (result.error) {
          codeRequested.current = false;
          setError(authErrorMessage(result.error, 'We could not send the code.'));
          return;
        }
        setStep('verify');
      });
    }
  }, [signUp, status, step, needsEmailCode, destination]);

  const submitDetails = async (event: FormEvent) => {
    event.preventDefault();
    if (!signUp) return;
    setError(null);
    setNotice(null);
    const result = await signUp.password({ emailAddress: email.trim(), password });
    if (result.error) setError(authErrorMessage(result.error, 'We could not create your account.'));
  };

  const submitCode = async (event: FormEvent) => {
    event.preventDefault();
    if (!signUp) return;
    setError(null);
    const result = await signUp.verifications.verifyEmailCode({ code });
    if (result.error) setError(authErrorMessage(result.error, 'That code did not work.'));
  };

  const resendCode = async () => {
    if (!signUp) return;
    setError(null);
    const result = await signUp.verifications.sendEmailCode();
    if (result.error) setError(authErrorMessage(result.error, 'We could not send another code.'));
    else setNotice('A new code is on its way.');
  };

  const startSocial = async (strategy: SocialStrategy) => {
    if (!signUp) return;
    setError(null);
    const result = await signUp.sso({
      strategy,
      redirectUrl: returnPath,
      redirectCallbackUrl: '/sign-up/sso-callback',
    });
    if (result.error) setError(authErrorMessage(result.error, 'That sign-up method is not available.'));
  };

  const errorText = error ? (
    <p role="alert" className="text-[13px] leading-5 text-[#a3231f]">
      {error}
    </p>
  ) : null;

  if (step === 'verify') {
    return (
      <form onSubmit={submitCode} className="space-y-4">
        <p className="text-[14px] leading-6 text-muted">
          We sent a code to {email.trim()}. Enter it to finish creating your account.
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
        {notice ? (
          <p role="status" className="text-[13px] leading-5 text-muted">
            {notice}
          </p>
        ) : null}
        <Button type="submit" size="auth" loading={busy} className="w-full font-bold">
          Create account
        </Button>
        <div className="text-center text-[14px] text-muted">
          <button
            type="button"
            onClick={() => void resendCode()}
            className="rounded-full font-medium transition-colors hover:text-rose"
          >
            Send a new code
          </button>
        </div>
      </form>
    );
  }

  return (
    <div className="space-y-7">
      <SocialButtons onSelect={(strategy) => void startSocial(strategy)} disabled={busy} />
      <OrDivider />
      <form onSubmit={submitDetails} className="space-y-4">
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
          autoComplete="new-password"
          required
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          className="h-12"
        />
        {/* Clerk's bot protection mounts its challenge here when it needs one. */}
        <div id="clerk-captcha" />
        {errorText}
        <Button type="submit" size="auth" loading={busy} className="w-full font-bold">
          Create account
        </Button>
      </form>
    </div>
  );
}
