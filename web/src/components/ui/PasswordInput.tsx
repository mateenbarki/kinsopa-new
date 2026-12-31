import { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { TextInput, type TextInputProps } from './Field';

type PasswordInputProps = Omit<TextInputProps, 'type' | 'trailing'>;

/**
 * A password field with the usual show/hide toggle. The value is the caller's
 * state; only the input's `type` changes, so revealing never alters what Clerk
 * receives.
 */
export function PasswordInput({ className = '', ...rest }: PasswordInputProps) {
  const [visible, setVisible] = useState(false);

  return (
    <TextInput
      {...rest}
      type={visible ? 'text' : 'password'}
      className={className}
      trailing={
        <button
          type="button"
          onClick={() => setVisible((current) => !current)}
          aria-label={visible ? 'Hide password' : 'Show password'}
          aria-pressed={visible}
          title={visible ? 'Hide password' : 'Show password'}
          className="flex h-8 w-8 items-center justify-center rounded-full text-muted transition-colors hover:text-rose focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-deep-pink"
        >
          {visible ? (
            <EyeOff className="h-4 w-4" aria-hidden="true" />
          ) : (
            <Eye className="h-4 w-4" aria-hidden="true" />
          )}
        </button>
      }
    />
  );
}
