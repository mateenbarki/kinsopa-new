import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, CheckCircle2, ExternalLink } from 'lucide-react';
import { PLATFORM_CAPABILITIES, PLATFORM_DISPLAY_ORDER } from '@kinsopa/shared';
import { Logo } from '../components/Logo';
import { Button } from '../components/ui/Button';
import { TextArea, TextInput } from '../components/ui/Field';
import { InfoNote } from '../components/ui/Feedback';
import { PlatformMark } from '../components/PlatformMark';
import { useToast } from '../components/ui/Toast';
import { useAuthState } from '../lib/auth';
import { useWorkspaceState } from '../lib/workspace';
import {
  useCreatePost,
  useCreateWorkspace,
} from '../lib/queries';
import { ApiClientError } from '../lib/api';

const STEP_KEY = 'kinsopa.onboarding.step';

const STEPS = ['Workspace', 'Accounts', 'First post'] as const;

export function OnboardingPage() {
  const { user } = useAuthState();
  const { workspaces, workspaceId, setWorkspaceId, me } = useWorkspaceState();
  const createWorkspace = useCreateWorkspace();
  const createPost = useCreatePost(workspaceId);
  const toast = useToast();
  const navigate = useNavigate();

  const [step, setStep] = useState(() => {
    const stored = window.localStorage.getItem(STEP_KEY);
    if (stored !== null) {
      const parsed = Number(stored);
      if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 2) return parsed;
    }
    return 0;
  });
  const [name, setName] = useState('');
  const [postBody, setPostBody] = useState('');
  const resumed = useRef(false);

  useEffect(() => {
    window.localStorage.setItem(STEP_KEY, String(step));
  }, [step]);

  // A returning user with a workspace skips straight past naming it.
  useEffect(() => {
    if (resumed.current || !me) return;
    resumed.current = true;
    if (window.localStorage.getItem(STEP_KEY) === null && workspaces.length > 0) setStep(1);
  }, [me, workspaces.length]);


  const finish = () => {
    window.localStorage.removeItem(STEP_KEY);
    navigate('/app/home', { replace: true });
  };

  if (me && !me.subscription.active && workspaces.length === 0) {
    return <Navigate to="/choose-plan" replace />;
  }

  return (
    <div className="min-h-screen bg-canvas">
      <header className="mx-auto flex w-full max-w-3xl items-center justify-between px-5 py-4">
        <Logo to="/" />
        <button
          type="button"
          onClick={finish}
          className="text-[13px] text-muted hover:text-ink"
        >
          Skip setup
        </button>
      </header>

      <div className="mx-auto h-px w-full max-w-3xl bg-line" aria-hidden="true" />

      <main className="mx-auto w-full max-w-3xl px-5 pb-20 pt-8">
        <p className="text-[12px] font-medium uppercase tracking-wide text-muted">
          Step {step + 1} of {STEPS.length} · {STEPS[step]}
        </p>
        <h1 className="mt-2 font-heading text-[26px] font-semibold tracking-tight text-ink">
          {step === 0
            ? `Welcome${user?.name ? `, ${user.name.split(' ')[0]}` : ''}`
            : step === 1
              ? 'Connect your accounts'
              : 'Write your first post'}
        </h1>

        <ol className="mt-6 flex items-center gap-2" aria-label="Onboarding progress">
          {STEPS.map((label, index) => (
            <li key={label} className="flex flex-1 items-center gap-2">
              <span
                className={`flex size-6 shrink-0 items-center justify-center rounded-full border text-[11px] font-semibold ${
                  index < step
                    ? 'brand-gradient border-transparent text-ink'
                    : index === step
                      ? 'border-deep-pink bg-surface text-deep-pink'
                      : 'border-line bg-surface text-muted'
                }`}
                aria-current={index === step ? 'step' : undefined}
              >
                {index < step ? <Check className="size-3" aria-hidden="true" /> : index + 1}
              </span>
              <span className={`text-[12.5px] ${index === step ? 'font-medium text-ink' : 'text-muted'}`}>
                {label}
              </span>
            </li>
          ))}
        </ol>

        <div className="mt-6 rounded-card border border-line bg-surface p-6">
          {step === 0 ? (
            <div className="space-y-4">
              {workspaces.length > 0 ? (
                <>
                  <InfoNote tone="success">
                    You already have a workspace. Pick it up where you left off.
                  </InfoNote>
                  <div className="space-y-2">
                    {workspaces.map((workspace) => (
                      <button
                        key={workspace.id}
                        type="button"
                        onClick={() => {
                          setWorkspaceId(workspace.id);
                          setStep(1);
                        }}
                        className="flex w-full items-center justify-between rounded-control border border-line px-3.5 py-2.5 text-left hover:bg-canvas"
                      >
                        <span className="text-[13.5px] font-medium text-ink">{workspace.name}</span>
                        <span className="text-[12px] capitalize text-muted">{workspace.role}</span>
                      </button>
                    ))}
                  </div>
                  <div className="border-t border-line pt-4">
                    <p className="text-[13px] text-muted">
                      Or create another workspace — your plan includes{' '}
                      {me?.limits.workspaceLimit ?? 1}.
                    </p>
                  </div>
                </>
              ) : null}

              <TextInput
                label="Workspace name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="e.g. North Studio"
                hint="Usually your studio, brand or client name. You can rename it later."
                maxLength={60}
                autoFocus
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  loading={createWorkspace.isPending}
                  disabled={name.trim().length < 2}
                  onClick={() =>
                    createWorkspace.mutate(name.trim(), {
                      onSuccess: (result) => {
                        setWorkspaceId(result.workspace.id);
                        setName('');
                        setStep(1);
                      },
                      onError: (error) =>
                        toast.error(
                          error instanceof ApiClientError
                            ? error.message
                            : 'The workspace could not be created.',
                        ),
                    })
                  }
                  iconRight={<ArrowRight className="size-4" aria-hidden="true" />}
                >
                  Continue
                </Button>
                {workspaces.length > 0 ? (
                  <Button variant="ghost" onClick={() => setStep(1)}>
                    Skip
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}

          {step === 1 ? (
            <div className="space-y-4">
              <p className="text-[13.5px] leading-6 text-muted">
                You’ll sign in on each platform’s own page. We never ask for a social password.
              </p>

              <ul className="divide-y divide-line">
                {PLATFORM_DISPLAY_ORDER.map((key) => {
                  const caps = PLATFORM_CAPABILITIES[key];
                  return (
                    <li key={key} className="flex items-start gap-3 py-3">
                      <PlatformMark platform={key} size={22} />
                      <div className="min-w-0 flex-1">
                        <p className="text-[13.5px] font-semibold text-ink">{caps.label}</p>
                        <p className="text-[12.5px] leading-5 text-muted">{caps.accountRequirement}</p>
                      </div>
                      <span className="shrink-0 text-xs font-semibold text-muted">
                        {caps.live ? null : 'Coming soon'}
                      </span>
                    </li>
                  );
                })}
              </ul>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Button onClick={() => setStep(2)} iconRight={<ArrowRight className="size-4" aria-hidden="true" />}>
                  Continue
                </Button>
                <Button variant="ghost" onClick={() => setStep(0)} icon={<ArrowLeft className="size-4" aria-hidden="true" />}>
                  Back
                </Button>
              </div>
            </div>
          ) : null}

          {step === 2 ? (
            <div className="space-y-4">
              <TextArea
                label="Post text"
                value={postBody}
                onChange={(event) => setPostBody(event.target.value)}
                placeholder="What do you want to say?"
                rows={5}
                hint="Saved as a draft. Nothing is published."
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  loading={createPost.isPending}
                  disabled={!workspaceId || postBody.trim().length === 0}
                  onClick={() =>
                    createPost.mutate(
                      { body: postBody.trim() },
                      {
                        onSuccess: () => {
                          toast.success('Draft saved.');
                          finish();
                        },
                        onError: (error) =>
                          toast.error(
                            error instanceof ApiClientError
                              ? error.message
                              : 'The draft could not be saved.',
                          ),
                      },
                    )
                  }
                  icon={<CheckCircle2 className="size-4" aria-hidden="true" />}
                >
                  Save draft and finish
                </Button>
                <Button variant="ghost" onClick={finish}>
                  Skip for now
                </Button>
                <Button variant="ghost" onClick={() => setStep(1)}>
                  Back
                </Button>
              </div>
            </div>
          ) : null}
        </div>

        <p className="mt-5 text-center text-[12px] text-muted">
          You can leave and come back — onboarding picks up where you stopped.
        </p>
      </main>
    </div>
  );
}
