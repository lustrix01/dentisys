// Table sorting rules shared by components/SortableHeader.tsx and plain .ts helpers (docs/frontend.md "Table sorting").
export type SortDir = 'asc' | 'desc';
export type SortState<K extends string> = { key: K; dir: SortDir };

export const ariaSort = <K extends string>(sort: SortState<K>, key: K): 'ascending' | 'descending' | 'none' =>
  sort.key === key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none';

/** Next state after clicking `key`; `first` is the direction a column starts in (dates usually 'desc'). */
export const nextSort = <K extends string>(sort: SortState<K>, key: K, first: SortDir = 'asc'): SortState<K> =>
  sort.key === key ? { key, dir: sort.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: first };

/** Compare helper for client-side sorting: strings by locale (numbers inside sort naturally), empty values last. */
export function compareValues(a: unknown, b: unknown, dir: SortDir): number {
  if (a == null || a === '') return b == null || b === '' ? 0 : 1;
  if (b == null || b === '') return -1;
  const r = typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
  return dir === 'asc' ? r : -r;
}

export type PersonNameLike =
  | string
  | {
      name?: string | null;
      studentName?: string | null;
      firstName?: string | null;
      middleName?: string | null;
      lastName?: string | null;
    }
  | null
  | undefined;

const TRAILING_NAME_SUFFIX_RE = /(?:,\s*|\s+)(?:jr\.?|sr\.?|ii|iii|iv|v|d\.?m\.?d\.?|d\.?d\.?s\.?|ph\.?d\.?|m\.?sc\.?|m\.?d\.?|r\.?n\.?|l\.?p\.?t\.?|m\.?b\.?a\.?|m\.?p\.?h\.?|ed\.?d\.?|m\.?s\.?|m\.?a\.?|b\.?s\.?)$/i;
const LEADING_NAME_PREFIX_RE = /^(?:dr\.?|prof\.?|mr\.?|ms\.?|mrs\.?|mx\.?|engr\.?|atty\.?|hon\.?|rev\.?|fr\.?)\s+/i;
const SURNAME_PARTICLE_RE = /^(?:de|del|dela|delos|delas|dos|san|santa|sta\.?|sto\.?|van|von|da|di|du|la|los|las|mc|mac|st\.?)$/i;
const NAME_LOCALE_OPTIONS: Intl.CollatorOptions = { numeric: true, sensitivity: 'base' };

/** Extract last, first, middle and full name parts for consistent person-name sorting. */
export function personNameSortParts(person: PersonNameLike): { last: string; first: string; middle: string; full: string } {
  const rawFull = typeof person === 'string'
    ? person
    : (person?.name ?? person?.studentName ?? '');
  const full = rawFull.trim().replace(/\s+/g, ' ');

  if (person && typeof person === 'object') {
    const structuredLast = person.lastName?.trim() || '';
    if (structuredLast) {
      return {
        last: structuredLast,
        first: person.firstName?.trim() || '',
        middle: person.middleName?.trim() || '',
        full,
      };
    }
  }

  if (!full) return { last: '', first: '', middle: '', full: '' };

  let cleaned = full;
  while (TRAILING_NAME_SUFFIX_RE.test(cleaned)) {
    cleaned = cleaned.replace(TRAILING_NAME_SUFFIX_RE, '').trim();
  }

  const commaIndex = cleaned.indexOf(',');
  if (commaIndex !== -1) {
    return {
      last: cleaned.slice(0, commaIndex).trim(),
      first: cleaned.slice(commaIndex + 1).trim(),
      middle: '',
      full,
    };
  }

  while (LEADING_NAME_PREFIX_RE.test(cleaned)) {
    cleaned = cleaned.replace(LEADING_NAME_PREFIX_RE, '').trim();
  }

  const tokens = cleaned ? cleaned.split(/\s+/) : [];
  if (tokens.length === 0) return { last: '', first: '', middle: '', full };
  if (tokens.length === 1) return { last: tokens[0], first: '', middle: '', full };

  let lastStart = tokens.length - 1;
  while (lastStart > 1 && SURNAME_PARTICLE_RE.test(tokens[lastStart - 1])) {
    lastStart -= 1;
  }

  return {
    last: tokens.slice(lastStart).join(' '),
    first: tokens.slice(0, lastStart).join(' '),
    middle: '',
    full,
  };
}

/** Compare person names by last name, then first, middle, and full name; empty values always sort last. */
export function comparePersonNames(a: PersonNameLike, b: PersonNameLike, dir: SortDir): number {
  const pa = personNameSortParts(a);
  const pb = personNameSortParts(b);
  const emptyA = !pa.last && !pa.full;
  const emptyB = !pb.last && !pb.full;
  if (emptyA) return emptyB ? 0 : 1;
  if (emptyB) return -1;

  const cmp = pa.last.localeCompare(pb.last, undefined, NAME_LOCALE_OPTIONS)
    || pa.first.localeCompare(pb.first, undefined, NAME_LOCALE_OPTIONS)
    || pa.middle.localeCompare(pb.middle, undefined, NAME_LOCALE_OPTIONS)
    || pa.full.localeCompare(pb.full, undefined, NAME_LOCALE_OPTIONS);
  if (cmp === 0) return 0;
  return dir === 'asc' ? cmp : -cmp;
}
