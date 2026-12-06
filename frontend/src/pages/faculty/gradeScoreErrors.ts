import { createElement, Fragment, type ReactNode } from 'react';

export interface InvalidScoreEntry {
  key: string; // matches the input's data-score-key
  name: string;
  value: string;
  max: number;
}

const reason = ({ value, max }: InvalidScoreEntry): string =>
  `${value} (${parseFloat(value) < 0 ? 'cannot be negative' : `max ${max}`})`;
const describe = (entry: InvalidScoreEntry): string => `${entry.name} ${reason(entry)}`;
const lead = (entries: InvalidScoreEntry[]): string => `${entries.length} ${entries.length === 1 ? 'score needs' : 'scores need'} fixing: `;
const tail = (entries: InvalidScoreEntry[]): string => `${entries.length > 3 ? `, …and ${entries.length - 3} more` : ''}.`;

export function invalidScoresMessage(entries: InvalidScoreEntry[]): string {
  return `${lead(entries)}${entries.slice(0, 3).map(describe).join(', ')}${tail(entries)}`;
}

/** The same message with each Student name drawn by `renderName` (15.2: the hidden-name bar while names are hidden). */
export function invalidScoresNotice(entries: InvalidScoreEntry[], renderName: (name: string) => ReactNode): ReactNode {
  return createElement(
    Fragment,
    null,
    lead(entries),
    ...entries.slice(0, 3).flatMap((entry, index) => [index > 0 ? ', ' : '', renderName(entry.name), ` ${reason(entry)}`]),
    tail(entries),
  );
}

// Scrolls the first invalid score box to the middle of the screen and focuses it.
export function focusInvalidScore(key: string): void {
  if (typeof document === 'undefined') return;
  const input = document.querySelector<HTMLInputElement>(`[data-score-key="${key}"]`);
  input?.scrollIntoView({ block: 'center' });
  input?.focus();
}
