import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useSignUp } from '@clerk/react';
import { Button } from '../../components/ui/Button';
import { TextInput } from '../../components/ui/Field';
import { PasswordInput } from '../../components/ui/PasswordInput';
import { OrDivider, SocialButtons, type SocialStrategy } from './SocialButtons';
import { useAuthDestination } from './clerkAuth';
import { useRequestCooldown } from './useRequestCooldown';

type Step = 'form' | 'verify';

/** Clerk rejects anything shorter for this instance, so we say so up front. */
const PASSWORD_RULE = 'Use at least 15 characters.';

const FALLBACK = {
  details: 'We could not create your account. Please try again.',
  code: 'We could not send the code. Please try again.',
  verify: 'That code could not be checked. Please try again.',
  social: 'That sign-up method is not available.',
  finalize: 'We could not finish creating your account.',
} as const;

/**
 * Our own sign-up form, driven by Clerk's sign-up API: email and password, then
 * the emailed code, then a session. No prebuilt component is rendered.
 *
 * The step only moves on when Clerk says the current one succeeded: the form
 * reads Clerk's own `errors` (field by field, plus a global message) and never
 * sends a code or finalizes on a failed call.
 */
export function ClerkSignUpForm({ returnPath }: { returnPath: string }) {
  const { signUp, errors, fetchStatus } = useSignUp();
  const destination = useAuthDestination(returnPath);

  const [step, setStep] = useState<Step>('form');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const finished = useRef(false);
  const passwordAccepted = useRef(false);
  const codeRequested = useRef(false);
  const codeCooldown = useRequestCooldown('sign-up-code');

  const busy = fetchStatus === 'fetching';
  const status = signUp?.status;
  const needsEmailCode = signUp?.unverifiedFields?.includes('email_address') ?? false;

  const fieldMessage = (field: 'emailAddress' | 'password' | 'code' | 'captcha' | 'legalAccepted') =>
    errors.fields[field]?.longMessage ?? errors.fields[field]?.message ?? null;
  const globalMessage = errors.global?.[0]?.longMessage ?? errors.global?.[0]?.message ?? null;

  const sendCode = async () => {
    if (!signUp || codeRequested.current || codeCooldown.blocked) return;
    codeRequested.current = true;
    try {
      const result = await signUp.verifications.sendEmailCode();
      // A refused send leaves the user on the form with Clerk's message.
      if (result.error) return;
      codeCooldown.start();
      setStep('verify');
    } catch {
      setFailure(FALLBACK.code);
    }
  };

  useEffect(() => {
    if (!signUp) return;

    if (status === 'complete') {
      if (finished.current) return;
      finished.current = true;
      void signUp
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

    // Only after Clerk accepted the password and asked for an email code: send
    // it once. A failed password never gets here, so no code is sent.
    if (step === 'form' && passwordAccepted.current && needsEmailCode && !errors.fields.password) {
      void sendCode();
    }
  }, [signUp, status, step, needsEmailCode, errors.fields.password, destination]);

  const submitDetails = async (event: FormEvent) => {
    event.preventDefault();
    if (!signUp || busy) return;
    setFailure(null);
    setNotice(null);
    codeRequested.current = false;
    passwordAccepted.current = false;
    try {
      const result = await signUp.password({
        emailAddress: email.trim(),
        password,
        // The notice under the form is the agreement Clerk records.
        legalAccepted: true,
      });
      // Any refusal stays on this step; Clerk's message shows under the field.
      if (result.error) return;
      passwordAccepted.current = true;
      if (signUp.status === 'complete') return; // the effect finalizes
      if (signUp.unverifiedFields.includes('email_address')) await sendCode();
    } catch {
      setFailure(FALLBACK.details);
    }
  };

  const submitCode = async (event: FormEvent) => {
    event.preventDefault();
    if (!signUp || busy) return;
    setFailure(null);
    try {
      const result = await signUp.verifications.verifyEmailCode({ code });
      if (result.error) return; // stay on the code step
    } catch {
      setFailure(FALLBACK.verify);
    }
  };

  const resendCode = async () => {
    if (!signUp || busy || codeCooldown.blocked) return;
    setFailure(null);
    setNotice(null);
    try {
      const result = await signUp.verifications.sendEmailCode();
      if (!result.error) {
        codeCooldown.start();
        setNotice('A new code is on its way.');
      }
    } catch {
      setFailure(FALLBACK.code);
    }
  };

  const startSocial = async (strategy: SocialStrategy) => {
    if (!signUp || busy) return;
    setFailure(null);
    try {
      const result = await signUp.sso({
        strategy,
        redirectUrl: returnPath,
        redirectCallbackUrl: '/sign-up/sso-callback',
      });
      if (result.error) setFailure(FALLBACK.social);
    } catch {
      setFailure(FALLBACK.social);
    }
  };

  const captchaMessage = fieldMessage('captcha');
  const legalMessage = fieldMessage('legalAccepted');
  const formMessage = globalMessage ?? captchaMessage ?? legalMessage ?? failure;
  const formError = formMessage ? (
    <p role="alert" className="text-[13px] leading-5 text-[#a3231f]">
      {formMessage}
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
          error={fieldMessage('code')}
          className="h-12"
        />
        {formError}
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
            disabled={busy || codeCooldown.blocked}
            onClick={() => void resendCode()}
            className="rounded-full font-medium transition-colors hover:text-rose disabled:cursor-not-allowed disabled:opacity-60"
          >
            {codeCooldown.blocked ? `Send a new code in ${codeCooldown.remaining}s` : 'Send a new code'}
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
          error={fieldMessage('emailAddress')}
          className="h-12"
        />
        <PasswordInput
          label="Password"
          autoComplete="new-password"
          required
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          hint={PASSWORD_RULE}
          error={fieldMessage('password')}
          className="h-12"
        />
        {/* Clerk's bot protection mounts its challenge here when it needs one. */}
        <div id="clerk-captcha" />
        {formError}
        <Button type="submit" size="auth" loading={busy} className="w-full font-bold">
          Create account
        </Button>
      </form>
    </div>
  );
}
