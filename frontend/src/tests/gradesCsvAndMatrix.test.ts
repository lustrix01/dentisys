import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FACULTY_ACADEMIC_SUMMARY_CSV_HEADERS,
  buildFacultyAcademicSummaryCsv,
  type FacultyAcademicSummaryCsvInput,
} from '../utils/facultyAcademicSummaryExport.ts';
import {
  extractPeriodEvaluation,
  type StudentPeriodEvaluation,
} from '../utils/periodGradingHelper.ts';
import type { FacultyPeriodModeComputedResult, FacultyPeriodModeIncompleteResult } from '../services/apiClient.ts';

const makeEval = (overrides: Partial<StudentPeriodEvaluation> = {}): StudentPeriodEvaluation => ({
  isPeriodMode: true,
  midtermStatus: 'computed',
  midtermPercentage: 84,
  midtermReasons: [],
  midtermComponents: undefined,
  finalStatus: 'computed',
  finalPercentage: 89,
  finalReasons: [],
  finalComponents: undefined,
  overallGwa: 2.3,
  overallPercentage: 84.5,
  retentionState: 'active',
  historicalGwa: null,
  isIncomplete: false,
  statusText: 'PASS',
  ...overrides,
});

test('FACULTY_ACADEMIC_SUMMARY_CSV_HEADERS and buildFacultyAcademicSummaryCsv emit UTF-8 BOM, CRLF, and exact headers', () => {
  assert.deepEqual(FACULTY_ACADEMIC_SUMMARY_CSV_HEADERS, [
    '#',
    'ID NUMBER',
    'LASTNAME',
    'FIRSTNAME MIDDLENAME',
    'MIDTERM',
    'TENTATIVE FINAL',
    'FINAL',
    'REMARKS',
    'NOTE',
  ]);

  const csv = buildFacultyAcademicSummaryCsv([
    {
      studentNumber: '2023-0001',
      firstName: 'Maria',
      middleName: 'Clara',
      lastName: 'Santos',
      studentName: 'Maria Clara Santos',
      evaluation: makeEval(),
    },
  ]);

  assert.ok(csv.startsWith('\uFEFF'), 'CSV must start with UTF-8 BOM');
  assert.ok(csv.includes('\r\n'), 'CSV must use CRLF line endings');
  assert.equal(csv.replace(/\r\n/g, '').includes('\n'), false, 'CSV must not contain bare LF');

  const lines = csv.slice(1).split('\r\n');
  assert.equal(
    lines[0],
    '#,ID NUMBER,LASTNAME,FIRSTNAME MIDDLENAME,MIDTERM,TENTATIVE FINAL,FINAL,REMARKS,NOTE',
  );
  assert.equal(lines[1], '1,2023-0001,SANTOS,MARIA CLARA,2.5,2.0,2.3,,');
});

test('15.8: FIRSTNAME MIDDLENAME ends with the suffix; no suffix leaves it unchanged', () => {
  const lines = buildFacultyAcademicSummaryCsv([
    { studentNumber: '2023-0001', firstName: 'Juan', middleName: 'Miguel', lastName: 'Dela Cruz', suffix: 'Jr.', studentName: 'Juan Miguel Dela Cruz Jr.', evaluation: makeEval() },
    { studentNumber: '2023-0002', firstName: 'Ana', middleName: null, lastName: 'Reyes', suffix: 'III', studentName: 'Ana Reyes III', evaluation: makeEval() },
    { studentNumber: '2023-0003', firstName: 'Zoe', middleName: 'Lim', lastName: 'Santos', suffix: null, studentName: 'Zoe Lim Santos', evaluation: makeEval() },
  ]).slice(1).split('\r\n');
  const cols = lines.slice(1, 4).map(line => line.split(','));
  assert.deepEqual(cols.map(r => [r[2], r[3]]), [['DELA CRUZ', 'JUAN MIGUEL JR.'], ['REYES', 'ANA III'], ['SANTOS', 'ZOE LIM']]);
});

test('buildFacultyAcademicSummaryCsv sorts A-Z by LASTNAME (case-insensitive), tie-breaks by FIRSTNAME MIDDLENAME then ID NUMBER, and numbers sequentially', () => {
  const entries: FacultyAcademicSummaryCsvInput[] = [
    {
      studentNumber: '2023-0005',
      firstName: 'Zoe',
      lastName: 'Zeta',
      studentName: 'Zoe Zeta',
      evaluation: makeEval(),
    },
    {
      studentNumber: '2023-0004',
      firstName: 'Ana',
      middleName: 'B.',
      lastName: 'alvarez',
      studentName: 'Ana B. alvarez',
      evaluation: makeEval(),
    },
    {
      studentNumber: '2023-0002',
      firstName: 'Ana',
      middleName: 'B.',
      lastName: 'ALVAREZ',
      studentName: 'Ana B. ALVAREZ',
      evaluation: makeEval(),
    },
    {
      studentNumber: '2023-0003',
      firstName: 'Ana',
      middleName: 'A.',
      lastName: 'Alvarez',
      studentName: 'Ana A. Alvarez',
      evaluation: makeEval(),
    },
    {
      studentNumber: '2023-0001',
      studentName: 'Carlo Miguel Reyes',
      evaluation: makeEval(),
    },
  ];

  const lines = buildFacultyAcademicSummaryCsv(entries).slice(1).split('\r\n');
  assert.equal(lines.length, 6);

  const parsed = lines.slice(1).map(line => line.split(','));
  assert.deepEqual(
    parsed.map(r => [r[0], r[1], r[2], r[3]]),
    [
      ['1', '2023-0003', 'ALVAREZ', 'ANA A.'],
      ['2', '2023-0002', 'ALVAREZ', 'ANA B.'],
      ['3', '2023-0004', 'ALVAREZ', 'ANA B.'],
      ['4', '2023-0001', 'REYES', 'CARLO MIGUEL'],
      ['5', '2023-0005', 'ZETA', 'ZOE'],
    ],
  );
});

test('buildFacultyAcademicSummaryCsv handles ALL CAPS names with middle name, without middle name, and studentName fallback', () => {
  const entries: FacultyAcademicSummaryCsvInput[] = [
    {
      studentNumber: 'S-1',
      firstName: 'juan',
      middleName: 'dela',
      lastName: 'cruz',
      studentName: 'juan dela cruz',
      evaluation: makeEval(),
    },
    {
      studentNumber: 'S-2',
      firstName: 'bea',
      middleName: null,
      lastName: 'lim',
      studentName: 'bea lim',
      evaluation: makeEval(),
    },
    {
      studentNumber: 'S-3',
      studentName: 'paolo antonio mendoza',
      evaluation: makeEval(),
    },
    {
      studentNumber: 'S-4',
      studentName: 'Cher',
      evaluation: makeEval(),
    },
  ];

  const rows = buildFacultyAcademicSummaryCsv(entries).slice(1).split('\r\n').slice(1).map(l => l.split(','));
  assert.deepEqual(
    rows.map(r => [r[1], r[2], r[3]]),
    [
      ['S-4', 'CHER', ''],
      ['S-1', 'CRUZ', 'JUAN DELA'],
      ['S-2', 'LIM', 'BEA'],
      ['S-3', 'MENDOZA', 'PAOLO ANTONIO'],
    ],
  );
});

test('buildFacultyAcademicSummaryCsv formats GWA equivalents, INC, blank pending, always-blank REMARKS, and NOTE rules', () => {
  const emptyRange = { startDate: null, endDate: null };
  const computedMidterm = { period: 'Midterm' as const, status: 'computed' as const, percentage: 84, categories: [], incomplete: [], attendanceDateRange: emptyRange };
  const computedFinal = { period: 'Final' as const, status: 'computed' as const, percentage: 89, categories: [], incomplete: [], attendanceDateRange: emptyRange };
  const computedResult: FacultyPeriodModeComputedResult = {
    status: 'computed',
    enrollmentId: '101',
    studentId: '1',
    percentage: 84.5,
    gwa: 2.3,
    retentionState: 'active',
    periods: {
      midterm: computedMidterm,
      final: computedFinal,
    },
    breakdown: {
      calculationMode: 'authoritative_periods',
      termRatio: { midterm: 40, final: 60 },
      periods: { midterm: computedMidterm, final: computedFinal },
      retentionThreshold: 2.5,
      percentage: 84.5,
      gwa: 2.3,
      retentionState: 'active',
    },
  };

  const incompleteFinal = {
    period: 'Final' as const,
    status: 'incomplete' as const,
    percentage: null,
    categories: [],
    incomplete: [{ categoryId: 1, name: 'Final Exam', sourceKind: 'assessment' as const, reason: 'missing_assessment_score' as const }],
    attendanceDateRange: emptyRange,
  };
  const incompleteMissingScore: FacultyPeriodModeIncompleteResult = {
    status: 'incomplete_period',
    enrollmentId: '102',
    studentId: '2',
    periods: {
      midterm: computedMidterm,
      final: incompleteFinal,
    },
    breakdown: {
      calculationMode: 'authoritative_periods',
      termRatio: { midterm: 40, final: 60 },
      periods: { midterm: computedMidterm, final: incompleteFinal },
      retentionThreshold: 2.5,
    },
    previouslyPersisted: false,
    previousPercentage: null,
    previousGwa: null,
  };

  const evalComputed = extractPeriodEvaluation(undefined, computedResult, 'periods');
  const evalIncompleteMissing = extractPeriodEvaluation(undefined, incompleteMissingScore, 'periods');
  const evalComponentMissing = makeEval({
    midtermStatus: 'incomplete',
    midtermPercentage: null,
    midtermReasons: [],
    midtermComponents: {
      lecture: { status: 'computed', percentage: 85, reasons: [] },
      laboratory: { status: 'incomplete', percentage: null, reasons: ['Missing Assessment Score'] },
    },
    finalStatus: 'computed',
    finalPercentage: 89,
    overallGwa: null,
    isIncomplete: true,
    statusText: 'INCOMPLETE',
  });
  const evalOtherReasons = makeEval({
    midtermStatus: 'incomplete',
    midtermPercentage: null,
    midtermReasons: ['Missing Attendance', 'No Assessments Created'],
    finalStatus: 'incomplete',
    finalPercentage: null,
    finalReasons: ['Pending Computation'],
    overallGwa: null,
    isIncomplete: true,
    statusText: 'INCOMPLETE',
  });
  const evalPending = makeEval({
    isPeriodMode: true,
    midtermStatus: 'pending',
    midtermPercentage: null,
    finalStatus: 'pending',
    finalPercentage: null,
    overallGwa: null,
    isIncomplete: true,
    statusText: 'PENDING',
  });

  const entries: FacultyAcademicSummaryCsvInput[] = [
    {
      studentNumber: 'DENT-01',
      firstName: 'A',
      lastName: 'Alpha',
      studentName: 'A Alpha',
      evaluation: evalComputed,
    },
    {
      studentNumber: 'DENT-02',
      firstName: 'B',
      lastName: 'Bravo',
      studentName: 'B Bravo',
      evaluation: evalIncompleteMissing,
    },
    {
      studentNumber: 'DENT-03',
      firstName: 'C',
      lastName: 'Charlie',
      studentName: 'C Charlie',
      evaluation: evalComponentMissing,
    },
    {
      studentNumber: 'DENT-04',
      firstName: 'D',
      lastName: 'Delta',
      studentName: 'D Delta',
      evaluation: evalOtherReasons,
    },
    {
      studentNumber: 'DENT-05',
      firstName: 'E',
      lastName: 'Echo',
      studentName: 'E Echo',
      evaluation: evalPending,
    },
    {
      studentNumber: 'DENT-06',
      firstName: 'F',
      lastName: 'Foxtrot',
      studentName: 'F Foxtrot',
      evaluation: evalComputed,
      remedialProgression: {
        stage: 'attempt_1_pending',
        passedAttempt: null,
        legacyUnclassified: false,
        costRecovery: null,
        attempts: [],
      },
    },
    {
      studentNumber: 'DENT-07',
      firstName: 'G',
      lastName: 'Golf',
      studentName: 'G Golf',
      evaluation: evalComputed,
      remedialProgression: {
        stage: 'cost_recovery_required',
        passedAttempt: null,
        legacyUnclassified: false,
        costRecovery: null,
        attempts: [],
      },
    },
  ];

  const rows = buildFacultyAcademicSummaryCsv(entries).slice(1).split('\r\n').slice(1).map(l => l.split(','));

  // Alpha: computed -> 2.5, 2.0, 2.3, blank REMARKS, blank NOTE
  assert.deepEqual(rows[0].slice(4), ['2.5', '2.0', '2.3', '', '']);
  // Bravo: missing_assessment_score -> 2.5, INC, INC, blank REMARKS, lack activity
  assert.deepEqual(rows[1].slice(4), ['2.5', 'INC', 'INC', '', 'lack activity']);
  // Charlie: component-level Missing Assessment Score -> INC, 2.0, INC, blank REMARKS, lack activity
  assert.deepEqual(rows[2].slice(4), ['INC', '2.0', 'INC', '', 'lack activity']);
  // Delta: other incomplete reasons joined with '; ' (Pending Computation filtered out)
  assert.deepEqual(rows[3].slice(4), ['INC', 'INC', 'INC', '', 'Missing Attendance; No Assessments Created']);
  // Echo: pending -> blank MIDTERM, blank TENTATIVE FINAL, blank FINAL, blank REMARKS, blank NOTE
  assert.deepEqual(rows[4].slice(4), ['', '', '', '', '']);
  // Foxtrot: remedial attempt_1_pending
  assert.deepEqual(rows[5].slice(4), ['2.5', '2.0', '2.3', '', 'Remedial attempt 1 scheduled']);
  // Golf: remedial cost_recovery_required
  assert.deepEqual(rows[6].slice(4), ['2.5', '2.0', '2.3', '', 'Cost recovery required']);
});

test('buildFacultyAcademicSummaryCsv guards against CSV formula injection and applies RFC 4180 quoting', () => {
  const entries: FacultyAcademicSummaryCsvInput[] = [
    {
      studentNumber: '=CMD()',
      firstName: '+Alice',
      lastName: 'A, "Quoted"',
      studentName: '+Alice A, "Quoted"',
      evaluation: makeEval({
        midtermStatus: 'incomplete',
        midtermPercentage: null,
        midtermReasons: ['-Formula, "Check"'],
        overallGwa: null,
        isIncomplete: true,
        statusText: 'INCOMPLETE',
      }),
    },
    {
      studentNumber: '@SUM(A1)',
      firstName: '-Bob',
      lastName: 'Bravo',
      studentName: '-Bob Bravo',
      evaluation: makeEval(),
    },
  ];

  const lines = buildFacultyAcademicSummaryCsv(entries).slice(1).split('\r\n');
  assert.equal(
    lines[1],
    '1,\'=CMD(),"A, ""QUOTED""",\'+ALICE,INC,2.0,INC,,"' + "'-Formula, \"\"Check\"\"" + '"',
  );
  assert.equal(
    lines[2],
    '2,\'@SUM(A1),BRAVO,\'-BOB,2.5,2.0,2.3,,',
  );
});

test('GradebookMatrix.tsx keeps row selection attributes and ignores interactive descendants', () => {
  const matrixPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '../components/GradebookMatrix.tsx');
  const source = fs.readFileSync(matrixPath, 'utf8');

  assert.match(source, /data-selected=\{selectedStudentId === student\.id \? 'true' : undefined\}/);
  assert.match(source, /aria-selected=\{selectedStudentId === student\.id\}/);
  assert.match(source, /const handleRowClick = \(studentId: string, event: React\.MouseEvent<HTMLTableRowElement>\) => \{/);
  assert.match(source, /closest\('input, button, a, select, textarea'\)/);
});
