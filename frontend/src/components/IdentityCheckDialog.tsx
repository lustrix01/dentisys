import React, { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { Modal } from './Modal';
import { getMfaSettingsApi } from '../services/apiClient';

export interface IdentityProof { password?: string; code?: string }

interface IdentityCheckDialogProps {
  open: boolean;
  /** Ends with "for {course} ({section})." and follows "Enter your password to " / "Enter the current code from your authenticator app to ". */
  task: string;
  submitLabel: string;
  /** Role colour (docs/frontend.md "Selected colour"): Faculty clinical, Dean accent. */
  tone: 'clinical' | 'accent';
  onClose: () => void;
  /** Sends the action with the proof; throws the API error to keep the dialog open. */
  onSubmit: (proof: IdentityProof) => Promise<void>;
}

/** GRD-004: asks for the account password, or the authenticator code when the account has 2FA, before a grade action. */
const TONE = {
  clinical: { ring: 'focus:ring-clinical-500', keyRing: 'focus-visible:ring-clinical-500', button: 'bg-clinical-600 hover:bg-clinical-700' },
  accent: { ring: 'focus:ring-accent-500', keyRing: 'focus-visible:ring-accent-500', button: 'bg-accent-600 hover:bg-accent-700' },
};

export function IdentityCheckDialog({ open, task, submitLabel, tone, onClose, onSubmit }: IdentityCheckDialogProps) {
  const [kind, setKind] = useState<'password' | 'code' | null>(null);
  const [value, setValue] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setKind(null);
    setValue('');
    setShowPassword(false);
    setError('');
    getMfaSettingsApi()
      .then(response => { if (active) setKind(response.two_factor.authenticator_enabled ? 'code' : 'password'); })
      .catch(() => { if (active) setKind('password'); });
    return () => { active = false; };
  }, [open]);

  useEffect(() => {
    if (open && kind !== null) {
      inputRef.current?.focus();
    }
  }, [open, kind]);

  const canSubmit = !busy && (kind === 'code' ? value.length === 6 : kind === 'password' && value.length > 0);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setError('');
    try {
      await onSubmit(kind === 'code' ? { code: value } : { password: value });
      onClose();
    } catch (requestError) {
      const apiError = requestError as { code?: string; message?: string };
      if (apiError?.code === 'TWO_FACTOR_REQUIRED') setKind('code');
      if (apiError?.code === 'PASSWORD_REQUIRED') setKind('password');
      setValue('');
      setError(apiError?.message || 'Something went wrong.');
      inputRef.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal isOpen={open} onClose={() => { if (!busy) onClose(); }} title="Confirm It Is You" size="sm">
      <form onSubmit={submit} className="space-y-4">
        {kind === null ? (
          <p role="status" className="py-2 text-sm text-slate-500 dark:text-slate-400">Checking your sign-in method...</p>
        ) : (
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {kind === 'code' ? 'Enter the current code from your authenticator app to ' : 'Enter your password to '}{task}
          </p>
        )}
        {kind === 'code' && (
          <label className="block max-w-xs text-xs font-bold text-slate-600 dark:text-slate-300">
            Authenticator Code
            <input
              ref={inputRef}
              aria-label="Authenticator code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              value={value}
              onChange={event => setValue(event.target.value.replace(/\D/g, '').slice(0, 6))}
              className={`mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 font-mono tracking-widest text-slate-800 outline-none focus:ring-2 ${TONE[tone].ring} dark:border-slate-800 dark:bg-slate-950 dark:text-slate-100`}
              placeholder="000000"
            />
          </label>
        )}
        {kind === 'password' && (
          <div>
            <label htmlFor="identity-check-password" className="block text-xs font-bold text-slate-600 dark:text-slate-300">Password</label>
            <div className="relative mt-1.5">
              <input
                ref={inputRef}
                type={showPassword ? 'text' : 'password'}
                name="current-password"
                id="identity-check-password"
                autoComplete="current-password"
                required
                value={value}
                onChange={event => setValue(event.target.value)}
                placeholder="Enter current password"
                className={`w-full px-3.5 py-2.5 pr-12 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-sm text-slate-800 dark:text-slate-100 outline-none focus:ring-2 ${TONE[tone].ring}`}
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                aria-label={showPassword ? 'Hide current password' : 'Show current password'}
                aria-pressed={showPassword}
                aria-controls="identity-check-password"
                className={`absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-xl text-slate-500 transition-colors hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset ${TONE[tone].keyRing}`}
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>
        )}
        {error && <div role="alert" className="rounded-xl border border-rose-500/20 bg-rose-500/10 p-3 text-xs font-semibold text-rose-700 dark:text-rose-400">{error}</div>}
        <div className="flex justify-end gap-2">
          <button type="button" disabled={busy} onClick={onClose} className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-bold dark:border-slate-700">Cancel</button>
          <button
            type="submit"
            disabled={!canSubmit}
            className={`rounded-lg px-4 py-2 text-sm font-bold text-white ${TONE[tone].button} disabled:opacity-50`}
          >{submitLabel}</button>
        </div>
      </form>
    </Modal>
  );
}
