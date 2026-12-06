import type { ReportColumn, ReportValue } from './reportWorkbook.ts';
import { ibuHeader, ibuTitleRow, type Cell, type XlsxSheet } from './xlsxDownload.ts';
import type { StudentPeriodEvaluation } from './periodGradingHelper.ts';
import type { FacultyRemedialProgression } from '../services/apiClient.ts';
import { formatGrade, percentageToGWAExact } from './gradeHelper.ts';

export interface FacultyAcademicSummaryValues {
  studentNumber: string;
  studentName: string;
  midtermLecture?: string;
  midtermLaboratory?: string;
  midterm: string;
  finalsLecture?: string;
  finalsLaboratory?: string;
  finals: string;
  grade: string;
  remarks: string;
}

export interface FacultyAcademicSummaryTable {
  columns: ReportColumn[];
  rows: ReportValue[][];
}

/** Builds the same single table shown in Faculty Reports → Grades & Assessment Summary. */
export function buildFacultyAcademicSummaryTable(
  lectureLaboratory: boolean,
  values: FacultyAcademicSummaryValues[],
): FacultyAcademicSummaryTable {
  const columns: ReportColumn[] = [
    { header: 'Student No.', width: 14 },
    { header: 'Student Name', width: 24, wrap: true },
    ...(lectureLaboratory ? [
      { header: 'Midterm Lecture', width: 16 },
      { header: 'Midterm Laboratory', width: 18 },
    ] : []),
    { header: 'Midterm', width: 13 },
    ...(lectureLaboratory ? [
      { header: 'Finals Lecture', width: 16 },
      { header: 'Finals Laboratory', width: 18 },
    ] : []),
    { header: lectureLaboratory ? 'Finals' : 'Final', width: 13 },
    { header: 'Grade', width: 10 },
    { header: 'Remarks', width: 22 },
  ];
  const rows: ReportValue[][] = values.map(value => [
    value.studentNumber,
    value.studentName,
    ...(lectureLaboratory ? [value.midtermLecture ?? '', value.midtermLaboratory ?? ''] : []),
    value.midterm,
    ...(lectureLaboratory ? [value.finalsLecture ?? '', value.finalsLaboratory ?? ''] : []),
    value.finals,
    value.grade,
    value.remarks,
  ]);
  return { columns, rows };
}

/** Builds the Reports grade table in the same ledger layout used by Grade Computation exports. */
export function buildFacultyAcademicSummarySheet(input: {
  table: FacultyAcademicSummaryTable;
  lectureLaboratory: boolean;
  courseLabel: string;
  section: string;
  term: string;
  by: string;
  generated: string;
}): XlsxSheet {
  const width = input.table.columns.length;
  const blankRow = (): Cell[] => Array.from({ length: width }, () => null);
  const titleLines = [
    'Republic of the Philippines',
    'BICOL UNIVERSITY',
    'COLLEGE OF DENTAL MEDICINE',
    'CLASS GRADE LEDGER REPORT',
    input.courseLabel,
    `Section: ${input.section}`,
    input.term,
    `Date: ${input.generated} · Faculty: ${input.by}`,
  ];
  const data: Cell[][] = titleLines.map((value, index) => {
    const row = blankRow();
    row[0] = ibuTitleRow({ value, columnSpan: width, align: index < 3 ? 'center' : 'left' }, index) as Cell;
    return row;
  });
  data.push(blankRow());
  const header = blankRow();
  const headerCell = (value: string, span: number, rowSpan = 1) => ibuHeader({ value, columnSpan: span, rowSpan, align: 'center', wrap: true }) as Cell;
  if (input.lectureLaboratory) {
    header[0] = headerCell('STUDENT NO.', 1, 2);
    header[1] = headerCell('STUDENT NAME', 1, 2);
    header[2] = headerCell('MIDTERM', 3);
    header[5] = headerCell('FINALS', 3);
    header[8] = headerCell('FINAL GRADE', 1, 2);
    header[9] = headerCell('REMARKS', 1, 2);
    const detailHeader = blankRow();
    ['LECTURE %', 'LABORATORY %', 'MIDTERM %', 'LECTURE %', 'LABORATORY %', 'FINALS %'].forEach((label, index) => {
      detailHeader[index + 2] = headerCell(label, 1);
    });
    data.push(header, detailHeader);
  } else {
    input.table.columns.forEach((column, index) => { header[index] = headerCell(column.header, 1); });
    data.push(header);
  }
  for (const row of input.table.rows) data.push(row.map(value => value === null || value === undefined ? '' : value));

  return {
    sheet: 'Grade Ledger',
    data,
    columns: input.table.columns.map(column => ({ width: column.width })),
    stickyRowsCount: input.lectureLaboratory ? 11 : 10,
    stickyColumnsCount: 2,
    orientation: 'landscape',
  };
}

export const FACULTY_ACADEMIC_SUMMARY_CSV_HEADERS = [
  '#',
  'ID NUMBER',
  'LASTNAME',
  'FIRSTNAME MIDDLENAME',
  'MIDTERM',
  'TENTATIVE FINAL',
  'FINAL',
  'REMARKS',
  'NOTE',
] as const;

export interface FacultyAcademicSummaryCsvInput {
  studentNumber: string;
  firstName?: string | null;
  middleName?: string | null;
  lastName?: string | null;
  suffix?: string | null;
  studentName: string;
  evaluation: StudentPeriodEvaluation;
  remedialProgression?: FacultyRemedialProgression | null;
}

const compareCsvText = (a: string, b: string): number => a.localeCompare(b, 'en', { sensitivity: 'base' });

function resolveCsvNameParts(entry: FacultyAcademicSummaryCsvInput): { lastName: string; firstMiddle: string } {
  const explicitLastName = entry.lastName?.trim() ?? '';
  const trimmedStudentName = entry.studentName.trim();

  if (explicitLastName) {
    const lastName = explicitLastName.toUpperCase();
    let firstMiddle = [entry.firstName?.trim(), entry.middleName?.trim(), entry.suffix?.trim()]
      .filter(Boolean)
      .join(' ')
      .toUpperCase();
    if (!firstMiddle && trimmedStudentName && trimmedStudentName.toUpperCase() !== lastName) {
      const tokens = trimmedStudentName.split(/\s+/).filter(Boolean);
      if (tokens.length > 1) {
        firstMiddle = tokens.slice(0, -1).join(' ').toUpperCase();
      }
    }
    return { lastName, firstMiddle };
  }

  const tokens = trimmedStudentName.split(/\s+/).filter(Boolean);
  if (tokens.length > 1) {
    return {
      lastName: tokens[tokens.length - 1].toUpperCase(),
      firstMiddle: tokens.slice(0, -1).join(' ').toUpperCase(),
    };
  }
  if (tokens.length === 1) {
    return { lastName: tokens[0].toUpperCase(), firstMiddle: '' };
  }
  return { lastName: '', firstMiddle: '' };
}

function resolveCsvNote(
  evaluation: StudentPeriodEvaluation,
  remedialProgression?: FacultyRemedialProgression | null,
): string {
  const rawReasons = [
    ...(evaluation.midtermReasons ?? []),
    ...(evaluation.finalReasons ?? []),
    ...(evaluation.midtermComponents?.lecture.reasons ?? []),
    ...(evaluation.midtermComponents?.laboratory.reasons ?? []),
    ...(evaluation.finalComponents?.lecture.reasons ?? []),
    ...(evaluation.finalComponents?.laboratory.reasons ?? []),
  ];
  const uniqueReasons = Array.from(new Set(
    rawReasons
      .map(reason => reason.trim())
      .filter(reason => reason !== '' && reason !== 'Pending Computation'),
  ));

  if (uniqueReasons.includes('Missing Assessment Score')) {
    return 'lack activity';
  }
  if (uniqueReasons.length > 0) {
    return uniqueReasons.join('; ');
  }
  if (remedialProgression && remedialProgression.stage !== 'none') {
    switch (remedialProgression.stage) {
      case 'attempt_1_pending':
        return 'Remedial attempt 1 scheduled';
      case 'attempt_2_available':
        return 'Remedial attempt 1 failed';
      case 'attempt_2_pending':
        return 'Remedial attempt 2 scheduled';
      case 'cost_recovery_required':
        return 'Cost recovery required';
      case 'cost_recovery_passed':
        return 'Cost recovery passed';
      case 'cost_recovery_failed':
        return 'Cost recovery failed';
      case 'passed':
        return `Remedial attempt ${remedialProgression.passedAttempt ?? ''} passed`.replace('  ', ' ').trim();
      default:
        return '';
    }
  }
  return '';
}

function escapeCsvCell(value: string): string {
  const safe = /^[\t\r\n ]*[=+\-@]/.test(value) ? `'${value}` : value;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function buildFacultyAcademicSummaryCsv(entries: FacultyAcademicSummaryCsvInput[]): string {
  const sorted = entries
    .map(entry => ({ entry, ...resolveCsvNameParts(entry) }))
    .sort((a, b) =>
      compareCsvText(a.lastName, b.lastName)
      || compareCsvText(a.firstMiddle, b.firstMiddle)
      || compareCsvText(a.entry.studentNumber, b.entry.studentNumber),
    );

  const lines: string[] = [
    FACULTY_ACADEMIC_SUMMARY_CSV_HEADERS.map(escapeCsvCell).join(','),
  ];

  sorted.forEach(({ entry, lastName, firstMiddle }, index) => {
    const { evaluation } = entry;
    const midterm = evaluation.midtermStatus === 'computed' && evaluation.midtermPercentage !== null
      ? formatGrade(percentageToGWAExact(evaluation.midtermPercentage))
      : evaluation.midtermStatus === 'incomplete'
        ? 'INC'
        : '';
    const tentativeFinal = evaluation.finalStatus === 'computed' && evaluation.finalPercentage !== null
      ? formatGrade(percentageToGWAExact(evaluation.finalPercentage))
      : evaluation.finalStatus === 'incomplete'
        ? 'INC'
        : '';
    const finalGrade = evaluation.overallGwa !== null
      ? formatGrade(evaluation.overallGwa)
      : midterm === 'INC' || tentativeFinal === 'INC' || (evaluation.isPeriodMode && evaluation.statusText === 'INCOMPLETE')
        ? 'INC'
        : '';
    const note = resolveCsvNote(evaluation, entry.remedialProgression);

    const row = [
      String(index + 1),
      entry.studentNumber,
      lastName,
      firstMiddle,
      midterm,
      tentativeFinal,
      finalGrade,
      '',
      note,
    ];
    lines.push(row.map(escapeCsvCell).join(','));
  });

  return `\uFEFF${lines.join('\r\n')}`;
}

export function downloadCsv(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
