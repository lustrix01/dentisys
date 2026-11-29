import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sortRosterPreviewRows, type ParsedRosterStudent } from '../utils/rosterImportHelper.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const readSrc = (rel: string): string => fs.readFileSync(path.join(here, '..', rel), 'utf8');

function makeRow(overrides: Partial<ParsedRosterStudent> & { tempKey: string }): ParsedRosterStudent {
  return {
    tempKey: overrides.tempKey,
    studentId: overrides.studentId ?? '2026-0001',
    firstName: overrides.firstName ?? 'Juan',
    lastName: overrides.lastName ?? 'Dela Cruz',
    middleName: overrides.middleName ?? '',
    sex: overrides.sex ?? '',
    yearLevel: overrides.yearLevel ?? 3,
    contact: overrides.contact ?? '',
    email: overrides.email ?? 'juan@bicol-u.edu.ph',
    status: overrides.status ?? 'valid',
    included: overrides.included ?? false,
    reviewed: overrides.reviewed ?? false,
    requiresNameReview: overrides.requiresNameReview ?? false,
    possibleCrossedOut: overrides.possibleCrossedOut ?? false,
  };
}

test('Item 1: sortRosterPreviewRows applies 4-tier stable ordering and moves toggled flagged row to Selected', () => {
  const rows: ParsedRosterStudent[] = [
    makeRow({ tempKey: 'sel-1', included: true }),
    makeRow({ tempKey: 'unsel-1', included: false }),
    makeRow({ tempKey: 'flagged-name', included: false, requiresNameReview: true }),
    makeRow({ tempKey: 'err-1', status: 'error', included: false }),
    makeRow({ tempKey: 'sel-flagged', included: true, requiresNameReview: true }),
    makeRow({ tempKey: 'flagged-cross', included: false, possibleCrossedOut: true }),
    makeRow({ tempKey: 'unsel-2', included: false }),
    makeRow({ tempKey: 'err-2', status: 'error', included: false }),
    makeRow({ tempKey: 'sel-2', included: true }),
  ];

  const sorted = sortRosterPreviewRows(rows);
  assert.deepEqual(
    sorted.map(r => r.tempKey),
    [
      'err-1',
      'err-2',
      'flagged-name',
      'flagged-cross',
      'unsel-1',
      'unsel-2',
      'sel-1',
      'sel-flagged',
      'sel-2',
    ],
  );

  // Toggling included on an unselected flagged row moves it to Selected while preserving other unselected rows' order
  const toggled = rows.map(r => (r.tempKey === 'flagged-name' ? { ...r, included: true } : r));
  const resorted = sortRosterPreviewRows(toggled);
  assert.deepEqual(
    resorted.map(r => r.tempKey),
    [
      'err-1',
      'err-2',
      'flagged-cross',
      'unsel-1',
      'unsel-2',
      'sel-1',
      'flagged-name',
      'sel-flagged',
      'sel-2',
    ],
  );
});

test('Item 1: RosterImportModal uses sortRosterPreviewRows, attaches previewListRef to [role="table"], and resets scrollTop on select all', () => {
  const src = readSrc('components/RosterImportModal.tsx');
  assert.match(src, /const\s+orderedPreview\s*=\s*sortRosterPreviewRows\(filteredPreview\);/);
  assert.match(src, /const\s+previewListRef\s*=\s*useRef<HTMLDivElement>\(null\);/);
  assert.match(src, /<div\s+ref=\{previewListRef\}\s+role="table"\s+aria-label="Student roster preview"/);
  assert.match(src, /if\s*\(selected\s*&&\s*previewListRef\.current\)\s*\{\s*previewListRef\.current\.scrollTop\s*=\s*0;\s*\}/);
});

test('Item 2: Student RetentionMonitoring Active Courses has 5 columns, Actions View exam, mobile actions row, and neutral dash on submitted overall courses', () => {
  const src = readSrc('pages/student/RetentionMonitoring.tsx');
  assert.match(src, /<th[^>]*>[\s\S]*?Course[\s\S]*?<\/th>\s*<th[^>]*>Midterm<\/th>\s*<th[^>]*>Final Grade<\/th>\s*<th[^>]*>Standing<\/th>\s*<th[^>]*text-right[^>]*>Actions<\/th>/);
  assert.match(src, /<td\s+colSpan=\{5\}>/);
  // Neutral dash when cls.grade !== null and midtermEvaluation is not complete
  assert.match(src, /cls\.grade\s*!==\s*null\s*\?\s*\(\s*<span[^>]*>—<\/span>/);
  // Desktop Actions cell renders View exam or neutral dash
  assert.match(src, /<td[^>]*text-right[^>]*>\s*\{hasRemedial\s*\?\s*\([\s\S]*?View exam[\s\S]*?\)\s*:\s*\(\s*<span[^>]*>—<\/span>/);
  // Mobile card bottom-right actions row
  assert.match(src, /\{hasRemedial\s*&&\s*\(\s*<div\s+className="[^"]*\bflex justify-end\b[^"]*">[\s\S]*?View exam/);
});

test('Item 3: AttendanceMonitoring gates Current Session Edit button to scheduled status and locks Edit Session Modal when non-scheduled or 409', () => {
  const src = readSrc('pages/faculty/AttendanceMonitoring.tsx');
  // Current Session tab Edit button gated on scheduled
  assert.match(src, /\{liveCurrentSession\.status\s*===\s*'scheduled'\s*&&\s*\([\s\S]*?Edit session parameters/);
  // Upcoming Sessions still keeps Edit and Revoke actions
  assert.match(src, /Scheduled & Upcoming Sessions/);
  assert.match(src, /handleOpenEditSession\(session\)/);
  // Edit Session Modal lock banner and disabled fieldset / Save button
  assert.match(src, /Only scheduled sessions can be edited\./);
  assert.match(src, /ATTENDANCE_SESSION_NOT_EDITABLE/);
  assert.match(src, /<fieldset\s+disabled=\{editLocked\s*\|\|\s*submittingEdit\}/);
  assert.match(src, /disabled=\{editLocked\s*\|\|\s*submittingEdit\}/);
});

test('Item 4: Roll-call toolbar order, centered status/standing/stage/remarks pill headers, RetentionMonitoring text-right Actions, and .data-table-ruled parity', () => {
  const attendance = readSrc('pages/faculty/AttendanceMonitoring.tsx');
  const overriddenIdx = attendance.indexOf('aria-label="Overridden"');
  const recordedByIdx = attendance.indexOf('aria-label="Recorded by"');
  const bulkBtnIdx = attendance.indexOf('Mark all unrecorded as present');
  assert.ok(overriddenIdx > 0 && recordedByIdx > overriddenIdx && bulkBtnIdx > recordedByIdx,
    'Overridden and Recorded by selects must appear before Mark all unrecorded as present');

  const assertCenteredHeaders = (relPath: string, labels: string[]) => {
    const src = readSrc(relPath);
    for (const label of labels) {
      const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const pattern = new RegExp(`<th\\b[^>]*\\btext-center\\b[^>]*>\\s*(?:${escaped}|<SortableHeader\\b[^>]*label="${escaped}"[^>]*\\/>)\\s*<\\/th>`);
      assert.match(src, pattern, `${relPath}: "${label}" <th> must include text-center`);
    }
  };

  assertCenteredHeaders('pages/faculty/EmailManagement.tsx', [
    'Roster Invitation Status',
    'Role Standing',
    'Advisory email',
    'Email status',
  ]);
  assertCenteredHeaders('pages/faculty/AttendanceMonitoring.tsx', ['Attendance Status']);
  assertCenteredHeaders('pages/faculty/GradeComputation.tsx', ['Status', 'Remarks']);
  assertCenteredHeaders('pages/faculty/Reports.tsx', [
    'Remarks',
    'Remedial Program Status',
    'Recorded Status',
  ]);
  assertCenteredHeaders('pages/faculty/RetentionMonitoring.tsx', [
    'Risk Standing',
    'Status',
    'State',
    'Current Stage',
  ]);
  assertCenteredHeaders('components/email/EmailHistoryTable.tsx', ['Status']);
  assertCenteredHeaders('components/AuditTrailPage.tsx', ['Status']);
  assertCenteredHeaders('pages/student/RetentionMonitoring.tsx', ['Standing']);

  const retention = readSrc('pages/faculty/RetentionMonitoring.tsx');
  assert.match(retention, /<td[^>]*text-right[^>]*>\s*\{renderRemedialActions\(row,\s*false\)\}\s*<\/td>/);

  // Verify every .data-table-ruled table across frontend/src/ has matching th/td horizontal alignment and border-l dividers
  const roots = [path.join(here, '..', 'pages'), path.join(here, '..', 'components')];
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
      const full = path.join(dir, entry.name);
      return entry.isDirectory() ? walk(full) : full.endsWith('.tsx') ? [full] : [];
    });

  const alignOf = (tag: string): 'left' | 'center' | 'right' => {
    if (/\btext-right\b/.test(tag)) return 'right';
    if (/\btext-center\b/.test(tag)) return 'center';
    return 'left';
  };

  let ruledTableCount = 0;
  for (const file of roots.flatMap(walk)) {
    const src = fs.readFileSync(file, 'utf8');
    const rel = path.relative(path.join(here, '..'), file).split(path.sep).join('/');
    for (const match of src.matchAll(/<div[^>]*data-table-ruled[^>]*>\s*<table[\s\S]*?<\/table>/g)) {
      ruledTableCount += 1;
      const tableHtml = match[0];
      const thead = tableHtml.match(/<thead[\s\S]*?<\/thead>/)?.[0] ?? '';
      const tbody = tableHtml.match(/<tbody[\s\S]*?<\/tbody>/)?.[0] ?? '';
      const thTags = Array.from(thead.matchAll(/<th\b[^>]*>/g)).map(m => m[0]);
      // Extract the first non-empty-state data row in tbody (one that does not use colSpan)
      const trBlocks = Array.from(tbody.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/g)).map(m => m[0]);
      const dataRow = trBlocks.find(tr => !/colSpan=/.test(tr));
      if (!dataRow || thTags.length === 0) continue;
      const tdBlocks = Array.from(dataRow.matchAll(/<td\b[^>]*>[\s\S]*?<\/td>/g)).map(m => m[0]);
      if (tdBlocks.length !== thTags.length) continue;
      for (let i = 0; i < thTags.length; i += 1) {
        const thAlign = alignOf(thTags[i]);
        const tdOpen = tdBlocks[i].match(/^<td\b[^>]*>/)?.[0] ?? '';
        const tdAlign = alignOf(tdOpen) !== 'left' ? alignOf(tdOpen) : (/\bjustify-end\b/.test(tdBlocks[i]) ? 'right' : 'left');
        assert.equal(tdAlign, thAlign, `${rel}: .data-table-ruled column ${i + 1} th (${thAlign}) != td (${tdAlign})`);
        const thHasBorderL = /\bborder-l\b/.test(thTags[i]);
        const tdHasBorderL = /\bborder-l\b/.test(tdOpen);
        assert.equal(tdHasBorderL, thHasBorderL, `${rel}: .data-table-ruled column ${i + 1} th border-l (${thHasBorderL}) != td border-l (${tdHasBorderL})`);
      }
    }
  }
  assert.ok(ruledTableCount >= 10, `Expected at least 10 .data-table-ruled tables, found ${ruledTableCount}`);
});

test('Item 5: apiClient exposes getFacultyAttendanceSessionsApi and GradeComputation merges live sessions with fallback and editing link', () => {
  const api = readSrc('services/apiClient.ts');
  assert.match(api, /export\s+function\s+getFacultyAttendanceSessionsApi\s*\(/);
  assert.match(api, /\/faculty\/attendance\/sessions\?csId=\$\{encodeURIComponent\(String\(csId\)\)\}/);

  const grades = readSrc('pages/faculty/GradeComputation.tsx');
  assert.match(grades, /getFacultyAttendanceSessionsApi\(assClassId\)/);
  assert.match(grades, /useEffect\(\(\)\s*=>\s*\{[\s\S]*?isAssessmentModalOpen[\s\S]*?getFacultyAttendanceSessionsApi\(assClassId\)[\s\S]*?\.catch\(\(\)\s*=>\s*\{[\s\S]*?setLiveAttendanceSessions\(\[\]\)/);
  assert.match(grades, /session\.status\s*!==\s*'revoked'/);
  assert.match(grades, /editingAssessment\.attendanceSessionDate,\s*editingAssessment\.attendanceSessionCode/);
});
