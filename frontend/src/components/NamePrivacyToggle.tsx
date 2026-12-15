import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Eye, EyeOff, Lock } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { showNamesIdentityCheckApi } from '../services/apiClient';
import { IdentityCheckDialog } from './IdentityCheckDialog';

// 15.2 Student name privacy (spec UI-001): on staff screens each Student name stays hidden until the staff member
// selects Show names and confirms it is them. The flag is shared by every tab of the browser sign-in and lapses
// 15 minutes after the last activity (AuthContext writes ACTIVITY_KEY).
const KEY = 'dentisys_student_names_shown';
const VERIFIED_KEY = 'dentisys_student_names_verified';
const REVEALED_KEY = 'dentisys_student_names_revealed';
const EVENT = 'dentisys-student-names';
const REQUEST_EVENT = 'dentisys-student-names-request';
const ACTIVITY_KEY = 'dentisys_auth_last_activity_at';
const SHOWN_FOR_MS = 15 * 60 * 1000;
const RECHECK_MS = 15 * 1000;

type ShowNamesRequest = { mode: 'all' | 'single'; studentKey?: string; resolve: (ok: boolean) => void };

const normalizeKey = (value: string) => value.trim().toLowerCase();
const read = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };
const readVerified = () => { try { return localStorage.getItem(VERIFIED_KEY) === '1' || localStorage.getItem(KEY) === '1'; } catch { return false; } };
const readRevealed = (): string[] => {
  try {
    const raw = localStorage.getItem(REVEALED_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string' && item.length > 0) : [];
  } catch {
    return [];
  }
};
const writeRevealed = (keys: string[]) => {
  try {
    if (keys.length > 0) localStorage.setItem(REVEALED_KEY, JSON.stringify(keys));
    else localStorage.removeItem(REVEALED_KEY);
  } catch {
  }
};
const notify = () => { window.dispatchEvent(new Event(EVENT)); };
const subscribe = (listener: () => void) => {
  window.addEventListener('storage', listener);
  window.addEventListener(EVENT, listener);
  return () => { window.removeEventListener('storage', listener); window.removeEventListener(EVENT, listener); };
};
const setStudentNamesShown = (shown: boolean) => {
  try {
    if (shown) {
      localStorage.setItem(KEY, '1');
      localStorage.setItem(VERIFIED_KEY, '1');
      localStorage.removeItem(REVEALED_KEY);
    } else {
      localStorage.removeItem(KEY);
      localStorage.removeItem(VERIFIED_KEY);
      localStorage.removeItem(REVEALED_KEY);
    }
  } catch {
  }
  notify();
};
export const revealStudentKey = (studentKey: string) => {
  const key = normalizeKey(studentKey);
  if (!key) return;
  try { localStorage.setItem(VERIFIED_KEY, '1'); } catch {}
  const current = readRevealed();
  if (!current.includes(key)) writeRevealed([...current, key]);
  notify();
};
export const hideStudentKey = (studentKey: string) => {
  const key = normalizeKey(studentKey);
  if (!key) return;
  writeRevealed(readRevealed().filter(item => item !== key));
  notify();
};
export const isStudentNamesVerified = () => readVerified();
export const getRevealedStudentKeys = () => readRevealed();
export const isStudentKeyShown = (studentKey: string) => {
  const key = normalizeKey(studentKey);
  return read() || (key.length > 0 && readRevealed().includes(key));
};
export const clearStudentNamesShown = () => setStudentNamesShown(false);
export const useStudentNamesShown = () => useSyncExternalStore(subscribe, read, () => false);
export const useStudentKeyShown = (studentKey: string) => useSyncExternalStore(subscribe, () => isStudentKeyShown(studentKey), () => false);
export const useRevealedStudentCount = () => useSyncExternalStore(subscribe, () => readRevealed().length, () => 0);

const expireIfIdle = () => {
  if (!read() && !readVerified() && readRevealed().length === 0) return;
  let lastActivity = 0;
  try { lastActivity = Number(localStorage.getItem(ACTIVITY_KEY)); } catch {}
  if (!Number.isFinite(lastActivity) || lastActivity <= 0 || Date.now() - lastActivity >= SHOWN_FOR_MS) clearStudentNamesShown();
};
if (typeof window !== 'undefined') {
  expireIfIdle();
  window.setInterval(expireIfIdle, RECHECK_MS);
}

const dispatchShowRequest = (mode: 'all' | 'single', studentKey?: string) => new Promise<boolean>(resolve => {
  window.dispatchEvent(new CustomEvent<ShowNamesRequest>(REQUEST_EVENT, { detail: { mode, studentKey, resolve } }));
});
export const requestShowAllNames = (): Promise<boolean> => {
  if (read()) return Promise.resolve(true);
  if (readVerified()) {
    setStudentNamesShown(true);
    return Promise.resolve(true);
  }
  return dispatchShowRequest('all');
};
export const requestShowStudent = (studentKey: string): Promise<boolean> => {
  const key = normalizeKey(studentKey);
  if (!key) return requestShowAllNames();
  if (isStudentKeyShown(key)) return Promise.resolve(true);
  if (readVerified()) {
    revealStudentKey(key);
    return Promise.resolve(true);
  }
  return dispatchShowRequest('single', key);
};
export const ensureStudentNamesShown = (): Promise<boolean> => (read() || readVerified() ? Promise.resolve(true) : dispatchShowRequest('all'));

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

export function HiddenName({
  text = 'Student name hidden',
  label = 'Name hidden. Select to show name',
  nested = false,
  studentKey,
}: {
  text?: string;
  label?: string;
  nested?: boolean;
  studentKey?: string;
}) {
  const tone = useTone();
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
      onClick={event => {
        event.stopPropagation();
        void (studentKey ? requestShowStudent(studentKey) : requestShowAllNames());
      }}
      title="Select to show name"
      aria-label={label}
      className={`group inline-flex max-w-full items-center gap-1.5 rounded-lg bg-slate-200/70 px-2 leading-4 text-left transition-colors hover:bg-slate-300/60 focus-visible:outline-none focus-visible:ring-2 ${TONES[tone].bar} dark:bg-slate-700/60 dark:hover:bg-slate-600/60`}
    >
      <Lock className="h-3 w-3 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden="true" />
      <span aria-hidden="true" className="select-none whitespace-nowrap font-bold text-slate-500 blur-[4px] dark:text-slate-400">{text}</span>
    </button>
  );
}

export function StudentName({ name, inline = false, nested = false, studentKey }: { name: string; inline?: boolean; nested?: boolean; studentKey?: string }) {
  const key = normalizeKey(studentKey ?? name);
  const allShown = useStudentNamesShown();
  const shown = useStudentKeyShown(key);
  const tone = useTone();
  if (!shown) {
    return <HiddenName text={inline ? 'Student' : undefined} nested={nested} studentKey={key} />;
  }
  if (!allShown && !inline && !nested && key) {
    return (
      <span className="inline-flex max-w-full items-center gap-1">
        <span>{name}</span>
        <button
          type="button"
          onClick={event => {
            event.stopPropagation();
            hideStudentKey(key);
          }}
          title="Hide name"
          aria-label="Hide name"
          className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-slate-400 transition-colors hover:bg-slate-200/70 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 ${TONES[tone].bar} dark:text-slate-500 dark:hover:bg-slate-700/70 dark:hover:text-slate-200`}
        >
          <EyeOff className="h-3 w-3" aria-hidden="true" />
        </button>
      </span>
    );
  }
  return <>{name}</>;
}

export function StudentEmail({ email, studentKey }: { email: string; studentKey?: string }) {
  const key = normalizeKey(studentKey ?? email);
  const shown = useStudentKeyShown(key);
  return shown ? <>{email}</> : <HiddenName text="Student email hidden" label="Email hidden. Select to show email" studentKey={key} />;
}

export function NamesToggle({ className = '' }: { className?: string }) {
  const allShown = useStudentNamesShown();
  const revealedCount = useRevealedStudentCount();
  const tone = useTone();
  if (allShown) {
    return (
      <button
        type="button"
        onClick={clearStudentNamesShown}
        aria-pressed={true}
        className={`inline-flex min-h-8 items-center gap-1 whitespace-nowrap rounded-md px-1.5 text-[11px] font-bold normal-case tracking-normal transition-colors focus-visible:outline-none focus-visible:ring-2 ${TONES[tone].toggle} ${className}`}
      >
        <EyeOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Hide all names
      </button>
    );
  }
  if (revealedCount > 0) {
    return (
      <span className={`inline-flex items-center gap-1 ${className}`}>
        <button
          type="button"
          onClick={() => { void requestShowAllNames(); }}
          aria-pressed={false}
          className={`inline-flex min-h-8 items-center gap-1 whitespace-nowrap rounded-md px-1.5 text-[11px] font-bold normal-case tracking-normal transition-colors focus-visible:outline-none focus-visible:ring-2 ${TONES[tone].toggle}`}
        >
          <Eye className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Show all names
        </button>
        <button
          type="button"
          onClick={clearStudentNamesShown}
          aria-pressed={true}
          className={`inline-flex min-h-8 items-center gap-1 whitespace-nowrap rounded-md px-1.5 text-[11px] font-bold normal-case tracking-normal transition-colors focus-visible:outline-none focus-visible:ring-2 ${TONES[tone].toggle}`}
        >
          <EyeOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Hide all
        </button>
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={() => { void requestShowAllNames(); }}
      aria-pressed={false}
      className={`inline-flex min-h-8 items-center gap-1 whitespace-nowrap rounded-md px-1.5 text-[11px] font-bold normal-case tracking-normal transition-colors focus-visible:outline-none focus-visible:ring-2 ${TONES[tone].toggle} ${className}`}
    >
      <Eye className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      Show all names
    </button>
  );
}

export function ShowNamesDialog() {
  const tone = useTone();
  const [open, setOpen] = useState(false);
  const waiting = useRef<ShowNamesRequest[]>([]);
  const succeeded = useRef(false);

  useEffect(() => {
    const onRequest = (event: Event) => {
      waiting.current.push((event as CustomEvent<ShowNamesRequest>).detail);
      setOpen(true);
    };
    window.addEventListener(REQUEST_EVENT, onRequest);
    return () => window.removeEventListener(REQUEST_EVENT, onRequest);
  }, []);

  const close = () => {
    const ok = succeeded.current;
    succeeded.current = false;
    for (const req of waiting.current.splice(0)) req.resolve(ok);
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
        const pending = waiting.current;
        const wantsAll = pending.some(req => req.mode === 'all' || !req.studentKey);
        if (wantsAll) {
          setStudentNamesShown(true);
        } else {
          for (const req of pending) {
            if (req.studentKey) revealStudentKey(req.studentKey);
          }
        }
      }}
    />
  );
}
