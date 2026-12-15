import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { formatGrade, percentageToGWAExact, roundPercent } from '../utils/gradeHelper.ts';

type Props = {
  /** Percentage the grade equivalent is derived from; without a finite one nothing is wrapped. */
  percentage: number | null | undefined;
  /** Rendered text, exactly as the page showed it before. */
  children?: React.ReactNode;
  className?: string;
  /** Kept for existing callers; the conversion is the same for Midterm, Final and course grades. */
  period?: 'Midterm' | 'Final';
  /** Saved grade shown in the tooltip instead of recomputing it (grades saved under an older scale keep their value). */
  grade?: number | null;
  /** Value before the whole-percent rounding (e.g. 83.77); without it the percentage itself is the first step. */
  raw?: number | null;
  /** Lecture-only courses: shows the single-rounding formula (rule L5) instead of the period steps. */
  lecture?: LectureHoverSteps | null;
};

export type LectureHoverSteps = { midterm: number; final: number; midtermShare: number; finalShare: number };

/** Midterm/Final whole percents and shares from a saved breakdown; null when anything is missing. */
export function lectureHoverSteps(
  components: Record<string, unknown> | null | undefined,
  fallbackRatio?: { midterm?: number | string | null; final?: number | string | null } | null,
): LectureHoverSteps | null {
  const periods = components?.periods as Record<string, { percentage?: unknown } | undefined> | undefined;
  const ratio = (components?.termRatio ?? fallbackRatio) as { midterm?: unknown; final?: unknown } | null | undefined;
  const nums = [periods?.midterm?.percentage, periods?.final?.percentage, ratio?.midterm, ratio?.final].map(v => (v === null || v === undefined || v === '' ? NaN : Number(v)));
  if (nums.some(v => !Number.isFinite(v))) return null;
  return { midterm: nums[0], final: nums[1], midtermShare: nums[2], finalShare: nums[3] };
}

const BUBBLE =
  'pointer-events-none fixed left-0 top-0 z-[1000] whitespace-nowrap rounded bg-slate-900 px-2 py-1 text-[11px] font-medium normal-case text-white shadow-lg dark:bg-slate-100 dark:text-slate-900 print:hidden';

// Plain .ts (no JSX) so the node --test runner can import it directly.
/**
 * Shows a grade as-is; hover, focus or tap reveals the steps (raw % -> whole % -> grade).
 * The tooltip element (role="tooltip", the aria-describedby target) is always in the DOM as screen-reader-only
 * text; the visible bubble is an aria-hidden copy portalled to <body> with fixed coordinates so scroll
 * containers and overflow:hidden cards cannot clip it.
 */
export default function GradeValue({ percentage, children, className, period = 'Final', grade, raw, lecture }: Props) {
  const id = useId();
  const triggerRef = useRef<HTMLSpanElement>(null);
  const bubbleRef = useRef<HTMLSpanElement>(null);
  const pinnedRef = useRef(false);
  const openedByPointerRef = useRef(false);
  const [shown, setShown] = useState(false);

  useLayoutEffect(() => {
    const trigger = triggerRef.current, bubble = bubbleRef.current;
    if (!shown || !trigger || !bubble) return;
    const t = trigger.getBoundingClientRect(), b = bubble.getBoundingClientRect();
    const vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
    const below = t.bottom + 4;
    const top = below + b.height > vh ? Math.max(0, t.top - 4 - b.height) : below;
    const left = Math.min(Math.max(4, t.left + t.width / 2 - b.width / 2), Math.max(4, vw - b.width - 4));
    bubble.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
  }, [shown]);

  useEffect(() => {
    if (!shown) return;
    const hide = () => {
      pinnedRef.current = false;
      setShown(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') hide();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (triggerRef.current && !triggerRef.current.contains(event.target as Node)) hide();
    };
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [shown]);

  const hasPct = typeof percentage === 'number' && Number.isFinite(percentage);
  const parsedChild =
    typeof children === 'number'
      ? children
      : typeof children === 'string' && children.trim() !== ''
        ? Number(children.trim())
        : NaN;
  const resolvedGrade =
    typeof grade === 'number' && Number.isFinite(grade)
      ? grade
      : hasPct
        ? percentageToGWAExact(roundPercent(percentage as number), period)
        : Number.isFinite(parsedChild)
          ? parsedChild
          : null;
  if (resolvedGrade === null) return React.createElement(React.Fragment, null, children);
  let tip = formatGrade(resolvedGrade);
  if (hasPct) {
    const pct = percentage as number;
    const whole = roundPercent(pct);
    const first = typeof raw === 'number' && Number.isFinite(raw) ? raw : pct;
    const lectureRaw = lecture ? (lecture.midterm * lecture.midtermShare + lecture.final * lecture.finalShare) / 100 : null;
    const lectureFirst = lectureRaw === null ? '' : `${lecture!.midterm} \u00d7 ${lecture!.midtermShare}% + ${lecture!.final} \u00d7 ${lecture!.finalShare}% = ${lectureRaw === whole ? whole : Number(lectureRaw.toFixed(2))} \u2192 `;
    tip = lecture
      ? `${lectureFirst}${lectureRaw === whole ? '' : `${whole} \u2192 `}${formatGrade(resolvedGrade)}`
      : `${first === whole ? '' : `${first.toFixed(2)} \u2192 `}${whole} \u2192 ${formatGrade(resolvedGrade)}`;
  }
  const label =
    resolvedGrade > 3.0
      ? 'Failed'
      : children !== undefined && children !== null && children !== ''
        ? children
        : formatGrade(resolvedGrade);
  return React.createElement(
    'span',
    {
      ref: triggerRef,
      tabIndex: 0,
      'aria-describedby': id,
      className: `cursor-help outline-none ${className ?? ''}`,
      onPointerDown: () => {
        if (!shown) openedByPointerRef.current = true;
      },
      onClick: (event: React.MouseEvent) => {
        event.stopPropagation();
        if (openedByPointerRef.current) {
          openedByPointerRef.current = false;
          pinnedRef.current = true;
          setShown(true);
        } else {
          const next = !pinnedRef.current;
          pinnedRef.current = next;
          setShown(next);
        }
      },
      onMouseEnter: () => setShown(true),
      onMouseLeave: () => {
        if (!pinnedRef.current) setShown(false);
      },
      onFocus: () => setShown(true),
      onBlur: () => {
        pinnedRef.current = false;
        setShown(false);
      },
    },
    label,
    React.createElement('span', { id, role: 'tooltip', hidden: true }, tip),
    shown && typeof document !== 'undefined'
      ? createPortal(React.createElement('span', { ref: bubbleRef, 'aria-hidden': true, 'data-grade-tip': '', className: BUBBLE }, tip), document.body)
      : null,
  );
}
