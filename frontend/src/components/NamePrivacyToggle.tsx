import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Eye, EyeOff, Lock } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { showNamesIdentityCheckApi } from '../services/apiClient';
import { IdentityCheckDialog } from './IdentityCheckDialog';

// 15.2 Student name privacy (spec UI-001): on staff screens each Student name stays hidden until the staff member
// selects Show names and confirms it is them. The flag is shared by every tab of the browser sign-in and lapses
// 15 minutes after the last activity (AuthContext writes ACTIVITY_KEY).
const KEY = 'dentisys_student_names_shown';
const EVENT = 'dentisys-student-names';
const REQUEST_EVENT = 'dentisys-student-names-request';
const ACTIVITY_KEY = 'dentisys_auth_last_activity_at';
const SHOWN_FOR_MS = 15 * 60 * 1000;
const RECHECK_MS = 15 * 1000;

const read = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };
const subscribe = (notify: () => void) => {
  window.addEventListener('storage', notify);
  window.addEventListener(EVENT, notify);
  return () => { window.removeEventListener('storage', notify); window.removeEventListener(EVENT, notify); };
};
const setStudentNamesShown = (shown: boolean) => {
  try { if (shown) localStorage.setItem(KEY, '1'); else localStorage.removeItem(KEY); } catch { /* stays hidden */ }
  window.dispatchEvent(new Event(EVENT));
};
/** Sign-out and every forced logout call this. */
export const clearStudentNamesShown = () => setStudentNamesShown(false);
export const useStudentNamesShown = () => useSyncExternalStore(subscribe, read, () => false);

// A missing or older-than-15-minutes activity time counts as hidden.
const expireIfIdle = () => {
  if (!read()) return;
  let lastActivity = 0;
  try { lastActivity = Number(localStorage.getItem(ACTIVITY_KEY)); } catch { /* counts as hidden */ }
  if (!Number.isFinite(lastActivity) || lastActivity <= 0 || Date.now() - lastActivity >= SHOWN_FOR_MS) clearStudentNamesShown();
};
if (typeof window !== 'undefined') {
  // Runs at module load, before AuthContext's bootstrap overwrites the activity time with now, so a reload after 15+ idle minutes starts hidden.
  expireIfIdle();
  window.setInterval(expireIfIdle, RECHECK_MS);
}

/** Opens the identity check; resolves true once names are shown, false when the check is cancelled. */
const requestShowNames = () => new Promise<boolean>(resolve => {
  window.dispatchEvent(new CustomEvent<(ok: boolean) => void>(REQUEST_EVENT, { detail: resolve }));
});
/** Export and Print handlers start with `if (!(await ensureStudentNamesShown())) return;`. */
export const ensureStudentNamesShown = (): Promise<boolean> => (read() ? Promise.resolve(true) : requestShowNames());

/** Faculty green for Faculty, accent for Dean and Superadmin. */
const TONES = {
  clinical: {
    bar: 'focus-visible:ring-clinical-500',
    toggle: 'text-clinical-700 hover:bg-clinical-50 focus-visible:ring-clinical-500 dark:text-clinical-300 dark:hover:bg-clinical-950/40',
  },
  accent: {
    bar: 'focus-visible:ring-accent-500',
    toggle: 'text-accent-700 hover:bg-accent-50 focus-visible:ring-accent-500 dark:text-accent-300 dark:hover:bg-accent-950/40',
  },
};
const useTone = () => {
  const { user } = useAuth();
  return user?.role === 'admin' || user?.role === 'superadmin' ? 'accent' : 'clinical';
};

/** A hidden name or email: one fixed-width frosted bar (placeholder text, never the real value) with a lock; selecting it asks to show names. */
export function HiddenName({ text = 'Student name hidden', label = 'Name hidden. Select to show names', nested = false }: { text?: string; label?: string; nested?: boolean }) {
  const tone = useTone();
  // Inside another button (a clickable list row) the bar cannot be a button itself; the list's Show names toggle shows it.
  if (nested) {
    return (
      <span aria-label={label.split('.')[0]} role="img" className="inline-flex max-w-full items-center gap-1.5 rounded-lg bg-slate-200/70 px-2 leading-4 dark:bg-slate-700/60">
        <Lock className="h-3 w-3 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden="true" />
        <span aria-hidden="true" className="select-none whitespace-nowrap font-bold text-slate-500 blur-[4px] dark:text-slate-400">{text}</span>
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={event => { event.stopPropagation(); void requestShowNames(); }}
      title="Select to show names"
      aria-label={label}
      className={`group inline-flex max-w-full items-center gap-1.5 rounded-lg bg-slate-200/70 px-2 leading-4 text-left transition-colors hover:bg-slate-300/60 focus-visible:outline-none focus-visible:ring-2 ${TONES[tone].bar} dark:bg-slate-700/60 dark:hover:bg-slate-600/60`}
    >
      <Lock className="h-3 w-3 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden="true" />
      <span aria-hidden="true" className="select-none whitespace-nowrap font-bold text-slate-500 blur-[4px] dark:text-slate-400">{text}</span>
    </button>
  );
}

/** A list name (already formatted, e.g. by sheetName): shown as is, or as a HiddenName while names are hidden. `inline` is the short bar for names inside a sentence. */
export function StudentName({ name, inline = false, nested = false }: { name: string; inline?: boolean; nested?: boolean }) {
  return useStudentNamesShown() ? <>{name}</> : <HiddenName text={inline ? 'Student' : undefined} nested={nested} />;
}

/** A Student email: shown as is, or as the same bar while names are hidden. */
export function StudentEmail({ email }: { email: string }) {
  return useStudentNamesShown() ? <>{email}</> : <HiddenName text="Student email hidden" label="Email hidden. Select to show names" />;
}

/** Show names / Hide names toggle that sits on the name column (its header, or the list's header on phones). */
export function NamesToggle({ className = '' }: { className?: string }) {
  const shown = useStudentNamesShown();
  const tone = useTone();
  const Icon = shown ? EyeOff : Eye;
  return (
    <button
      type="button"
      onClick={() => { if (shown) clearStudentNamesShown(); else void requestShowNames(); }}
      aria-pressed={shown}
      className={`inline-flex min-h-8 items-center gap-1 whitespace-nowrap rounded-md px-1.5 text-[11px] font-bold normal-case tracking-normal transition-colors focus-visible:outline-none focus-visible:ring-2 ${TONES[tone].toggle} ${className}`}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {shown ? 'Hide names' : 'Show names'}
    </button>
  );
}

/** The one "Confirm It Is You" dialog of the app; every HiddenName, NamesToggle and export asks it through an event. */
export function ShowNamesDialog() {
  const tone = useTone();
  const [open, setOpen] = useState(false);
  const waiting = useRef<Array<(ok: boolean) => void>>([]);
  const succeeded = useRef(false);

  useEffect(() => {
    const onRequest = (event: Event) => {
      waiting.current.push((event as CustomEvent<(ok: boolean) => void>).detail);
      setOpen(true);
    };
    window.addEventListener(REQUEST_EVENT, onRequest);
    return () => window.removeEventListener(REQUEST_EVENT, onRequest);
  }, []);

  const close = () => {
    const ok = succeeded.current;
    succeeded.current = false;
    for (const resolve of waiting.current.splice(0)) resolve(ok);
    setOpen(false);
  };

  return (
    <IdentityCheckDialog
      open={open}
      task="show student names."
      submitLabel="Show names"
      tone={tone}
      onClose={close}
      onSubmit={async proof => {
        await showNamesIdentityCheckApi(proof);
        succeeded.current = true;
        setStudentNamesShown(true);
      }}
    />
  );
}
