import { useEffect, useState, type ReactNode } from 'react';
import { Dialog } from './ui/Dialog';
import { Button } from './ui/Button';
import { TextInput } from './ui/Field';

/** Confirmation for destructive actions, optionally requiring a typed phrase. */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  typeToConfirm,
  busy,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  typeToConfirm?: string;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const [typed, setTyped] = useState('');

  useEffect(() => {
    if (!open) setTyped('');
  }, [open]);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      busy={busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="danger"
            onClick={onConfirm}
            loading={busy}
            disabled={Boolean(typeToConfirm) && typed !== typeToConfirm}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-[13px] leading-6 text-muted">{description}</p>
        {typeToConfirm ? (
          <TextInput
            label={`Type ${typeToConfirm} to confirm`}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            autoComplete="off"
          />
        ) : null}
      </div>
    </Dialog>
  );
}
