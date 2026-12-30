import type { ReactNode } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CircleSlash,
  Clock,
  FileText,
  Loader2,
  ShieldAlert,
  XCircle,
  type LucideIcon,
} from 'lucide-react';

export function Spinner({ label = 'Loading' }: { label?: string }) {
  return (
    <span className="inline-flex items-center gap-2 text-sm text-muted" role="status">
      <Loader2 className="size-4 animate-spin" aria-hidden="true" />
      <span>{label}…</span>
    </span>
  );
}

export function LoadingBlock({ label = 'Loading' }: { label?: string }) {
  return (
    <div className="flex items-center justify-center rounded-card border border-line bg-surface px-6 py-14">
      <Spinner label={label} />
    </div>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
}: {
  icon?: LucideIcon;
  title: string;
  description: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center rounded-card border border-dashed border-line bg-surface px-6 py-14 text-center">
      {Icon ? (
        <span className="mb-3 flex size-10 items-center justify-center rounded-full bg-canvas text-muted">
          <Icon className="size-5" aria-hidden="true" />
        </span>
      ) : null}
      <h3 className="font-heading text-[15px] font-semibold text-ink">{title}</h3>
      <p className="mt-1.5 max-w-md text-sm text-muted">{description}</p>
      {action ? <div className="mt-5">{action}</div> : null}
    </div>
  );
}

export function ErrorState({
  title = 'Something went wrong',
  message,
  onRetry,
}: {
  title?: string;
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex flex-col items-start gap-3 rounded-card border border-[#f0c9c7] bg-[#fdf4f3] px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex items-start gap-2.5">
        <XCircle className="mt-0.5 size-4 shrink-0 text-[#a3231f]" aria-hidden="true" />
        <div>
          <p className="text-sm font-medium text-[#7d1c19]">{title}</p>
          <p className="mt-0.5 text-[13px] text-[#8c3a36]">{message}</p>
        </div>
      </div>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="shrink-0 rounded-control border border-[#e0b4b1] bg-surface px-3 py-1.5 text-[13px] font-medium text-[#7d1c19] hover:bg-[#fbeeed]"
        >
          Try again
        </button>
      ) : null}
    </div>
  );
}

export function InfoNote({
  children,
  tone = 'neutral',
}: {
  children: ReactNode;
  tone?: 'neutral' | 'warning' | 'success';
}) {
  const tones = {
    neutral: 'border-line bg-canvas text-muted',
    warning: 'border-[#f0dcb4] bg-[#fdf8ed] text-[#6b5320]',
    success: 'border-[#c4e6d6] bg-[#f1faf6] text-deep-green',
  } as const;
  return (
    <div className={`rounded-control border px-3.5 py-2.5 text-[13px] ${tones[tone]}`}>{children}</div>
  );
}

type Tone = 'green' | 'pink' | 'amber' | 'red' | 'muted';

const TONES: Record<Tone, string> = {
  green: 'border-[#c4e6d6] bg-[#f1faf6] text-deep-green',
  pink: 'border-[#f6cfdf] bg-[#fdf3f7] text-deep-pink',
  amber: 'border-[#f0dcb4] bg-[#fdf8ed] text-[#6b5320]',
  red: 'border-[#f0c9c7] bg-[#fdf4f3] text-[#a3231f]',
  muted: 'border-line bg-canvas text-muted',
};

export function StatusPill({
  tone,
  icon: Icon,
  children,
}: {
  tone: Tone;
  icon: LucideIcon;
  children: ReactNode;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] font-medium ${TONES[tone]}`}
    >
      <Icon className="size-3.5 shrink-0" aria-hidden="true" />
      {children}
    </span>
  );
}

const STATUS_MAP: Record<string, { tone: Tone; icon: LucideIcon; label: string }> = {
  connected: { tone: 'green', icon: CheckCircle2, label: 'Connected' },
  expiring: { tone: 'amber', icon: Clock, label: 'Expiring' },
  reconnect_needed: { tone: 'red', icon: AlertTriangle, label: 'Reconnect needed' },
  permission_missing: { tone: 'amber', icon: ShieldAlert, label: 'Permission missing' },
  disconnected: { tone: 'muted', icon: CircleSlash, label: 'Disconnected' },
  draft: { tone: 'muted', icon: FileText, label: 'Draft' },
  queued: { tone: 'muted', icon: Clock, label: 'Queued' },
  publishing: { tone: 'pink', icon: Loader2, label: 'Publishing' },
  processing: { tone: 'pink', icon: Loader2, label: 'Processing' },
  published: { tone: 'green', icon: CheckCircle2, label: 'Published' },
  partially_published: { tone: 'amber', icon: AlertTriangle, label: 'Partially published' },
  failed: { tone: 'red', icon: XCircle, label: 'Failed' },
  needs_review: { tone: 'amber', icon: ShieldAlert, label: 'Needs review' },
};

export function AccountStatusPill({ status }: { status: string }) {
  const entry = STATUS_MAP[status] ?? { tone: 'muted' as Tone, icon: CircleSlash, label: status };
  return (
    <StatusPill tone={entry.tone} icon={entry.icon}>
      {entry.label}
    </StatusPill>
  );
}

export function PostStatusPill({ status }: { status: string }) {
  const entry = STATUS_MAP[status] ?? { tone: 'muted' as Tone, icon: CircleSlash, label: status };
  return (
    <StatusPill tone={entry.tone} icon={entry.icon}>
      {entry.label}
    </StatusPill>
  );
}
