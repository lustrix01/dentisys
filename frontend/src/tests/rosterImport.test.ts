import test from 'node:test';
import assert from 'node:assert/strict';
import { catalogUnitsNote, compareRosterHeader, findClassMatchingHeader, newClassBlockers, parseCSVRoster, parseCSVText, parsePDFRoster, parseScheduleLines, termForHeader, parsePDFRosterPages, splitFullName, nameSplitIsAmbiguous, validateRosterStudents, type RosterPDFPage } from '../utils/rosterImportHelper.ts';

const domains = ['bicol-u.edu.ph', 'example.edu'];

test('structured CSV preserves complete identifiers, Unicode names, contact and individual years', () => {
  const rows = validateRosterStudents(parseCSVText('\uFEFFStudent No.,Last Name,First Name,Middle Name,Email,Gender,Year Level,Contact #,Unrelated\r\n2099-1234-56789,Peña,José,Reyes,actual@example.edu,Male,3rd Year,09123456789,ignored\r\n2099-01-12345,Dela Cruz,Ana,,other@bicol-u.edu.ph,Female,2,09187654321,ignored'), domains);
  assert.deepEqual(rows.map(row => row.studentId), ['2099-1234-56789', '2099-01-12345']);
  assert.equal(rows[0].lastName, 'Peña');
  assert.equal(rows[0].firstName, 'José');
  assert.equal(rows[0].contact, '09123456789');
  assert.deepEqual(rows.map(row => row.yearLevel), [3, 2]);
  assert.deepEqual(rows.map(row => row.sex), ['M', 'F']);
  assert.ok(rows.every(row => row.status === 'valid' && row.included));
  assert.equal(rows[0].email, 'actual@example.edu');
});

test('quoted full names and multiline fields stay intact and need explicit name review', () => {
  const rows = parseCSVText('Student ID,Name,Email\n2099-1234-56789,"Dela Cruz, Ana\nMaria Reyes",actual@example.edu');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].lastName, 'Dela Cruz');
  assert.equal(rows[0].firstName, 'Ana Maria');
  assert.equal(rows[0].middleName, 'Reyes');
  assert.equal(rows[0].included, false);
  assert.equal(validateRosterStudents(rows, domains)[0].status, 'warning');
  assert.equal(validateRosterStudents(rows, domains)[0].validationMessage, 'Review the source and name fields before selecting this row.');
  assert.throws(() => parseCSVText('Student ID,Name\n2099,"unfinished'), /Unclosed/);
});

test('TSV, semicolon and headerless full-name inputs retain preview support', () => {  for (const delimiter of ['\t', ';']) {
    const row = parseCSVText(['Student ID', 'First Name', 'Last Name', 'Email'].join(delimiter) + '\n' + ['2099-1234-56789', 'Ana', 'Reyes', 'ana@example.edu'].join(delimiter))[0];
    assert.equal(row.studentId, '2099-1234-56789');
    assert.equal(row.included, true);
    for (const blankPrefix of ['\n \t \r\n', '""\r\n', delimiter.repeat(2) + '\n']) {
      const text = blankPrefix + ['Student ID', 'First Name', 'Last Name', 'Email'].join(delimiter) + '\n' + ['2099-1234-56789', 'Ana', 'Reyes', 'ana@example.edu'].join(delimiter);
      assert.equal(parseCSVText(text)[0].studentId, row.studentId);
      assert.equal(validateRosterStudents(parseCSVText(text), domains)[0].status, 'valid');
    }
  }
  assert.equal(parseCSVText('2099-1234-56789,"Reyes, Ana",actual@example.edu')[0].included, false);
  const positional = parseCSVText('2099-1234-56789,Reyes,Ana,M,actual@example.edu,3')[0];
  assert.equal(positional.firstName, 'Ana');
  assert.equal(positional.lastName, 'Reyes');
  assert.equal(positional.middleName, 'M');
  assert.equal(positional.included, false);
});

test('a headerless roster is read positionally and flagged for the amber warning', () => {
  const parsed = parseCSVRoster('2099-1234-56789,Juan Cruz,juan@example.edu\n2099-1234-56790,Ana Reyes,ana@example.edu');
  assert.equal(parsed.positional, true);
  assert.equal(parsed.students.length, 2);
  assert.equal(parsed.students[0].studentId, '2099-1234-56789');
});

test('an unusable CSV layout is rejected instead of read as students', () => {
  assert.throws(() => parseCSVRoster('Foo,Bar\n1,2'), /student number and include an email/);
});

test('missing optional values stay absent; malformed and duplicate rows are blocked', () => {
  const absent = validateRosterStudents(parseCSVText('Student ID,First Name,Last Name\n2099-1234-56789,Ana,Reyes'), domains)[0];
  assert.equal(absent.email, '');
  assert.equal(absent.yearLevel, null);
  assert.equal(absent.status, 'error');
  assert.match(absent.validationMessage!, /Institutional email is required/);
  const withEmail = validateRosterStudents([{ ...absent, email: 'ana@example.edu' }], domains)[0];
  assert.equal(withEmail.status, 'valid');
  assert.equal(withEmail.yearLevel, null);
  assert.equal(withEmail.contact, undefined);
  const duplicate = validateRosterStudents(parseCSVText('Student ID,First Name,Last Name,Email,Year Level\nABC-123,Ana,Reyes,wrong@outside.edu,4foo\nabc-123,Bea,Santos,,4'), domains);
  assert.ok(duplicate.every(row => row.status === 'error'));
  assert.match(duplicate[0].validationMessage!, /Duplicate.*official.*Year/);
});

test('institutional email headers are parsed and blank or invalid email blocks import', () => {
  for (const header of ['Institutional Email', 'Institutional Email Address', 'BU E-mail', 'Student Email']) {
    const rows = validateRosterStudents(parseCSVText(`Student ID,First Name,Last Name,${header}\nABC-123,Ana,Reyes,ANA@EXAMPLE.EDU`), domains);
    assert.equal(rows[0].email, 'ana@example.edu');
    assert.equal(rows[0].status, 'valid');
  }
  const row = parseCSVText('Student ID,First Name,Last Name,Email\nABC-123,Ana,Reyes,ana@example.edu')[0];
  for (const email of ['', '   ', 'ana', 'ana@outside.edu']) {
    assert.equal(validateRosterStudents([{ ...row, email }], domains)[0].status, 'error');
  }
});

function samplePage(page: number): RosterPDFPage {
  const item = (text: string, x: number, y: number, width = 20) => ({ text, x, y, width, height: 9 });
  return {
    page, width: 595, height: 842, redMarkBands: page === 1 ? [{ top: 121, bottom: 123 }] : [],
    items: [
      item('#', 31, 100, 5), item('Student No.', 60, 100, 40), item('Name', 178, 100, 22),
      item('Gender', 272, 100, 24), item('Year Level', 305, 100, 31), item('Contact #', 350, 100, 38),
      item('1', 31, 123), item(page === 1 ? '2099-1234-56789' : '2099-01-12345', 43, 123, 64),
      item('Peña, José Miguel Reyes', 111, 116, 140), item('actual@example.edu', 111, 126, 110),
      item('Male', 270, 123), item('3rd Year', 303, 123), item('09123456789', 343, 123, 48),
    ],
  };
}

test('multi-page PDF geometry separates identity/email and flags marks without importing them', () => {
  const rows = validateRosterStudents(parsePDFRosterPages([samplePage(1), samplePage(2)]), domains);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(row => row.studentId), ['2099-1234-56789', '2099-01-12345']);
  assert.equal(rows[0].originalName, 'Peña, José Miguel Reyes');
  assert.equal(rows[0].firstName, 'José Miguel');
  assert.equal(rows[0].middleName, 'Reyes');
  assert.equal(rows[0].email, 'actual@example.edu');
  assert.equal(rows[0].contact, '09123456789');
  assert.equal(rows[0].yearLevel, 3);
  assert.equal(rows[0].sex, 'M');
  assert.equal(rows[0].possibleCrossedOut, true);
  assert.equal(rows[1].possibleCrossedOut, false);
  assert.ok(rows.every(row => !row.included && !row.reviewed));
  assert.equal(validateRosterStudents([{ ...rows[0], reviewed: true, included: true }], domains)[0].status, 'valid');
});

test('PDF without an institutional email stays blank and is blocked until corrected', () => {
  const page = samplePage(1);
  const rows = validateRosterStudents(parsePDFRosterPages([{ ...page, items: page.items.filter(item => item.text !== 'actual@example.edu') }]), domains);
  assert.equal(rows[0].email, '');
  assert.equal(rows[0].status, 'error');
  assert.match(rows[0].validationMessage!, /Institutional email is required/);
  assert.equal(rows[0].included, false);
  assert.equal(validateRosterStudents([{ ...rows[0], email: 'actual@example.edu', reviewed: true, included: true }], domains)[0].status, 'valid');
});

test('database field limits block unsupported values without truncating the source', () => {
  const row = parseCSVText('Student ID,First Name,Last Name,Email\nABC-123,Ana,Reyes,ana@example.edu')[0];
  const oversized = { ...row, studentId: 'A'.repeat(51), contact: '1'.repeat(51), email: 'a'.repeat(250) + '@example.edu', sex: 'Unspecified' };
  const validated = validateRosterStudents([oversized], domains)[0];
  assert.equal(validated.status, 'error');
  assert.match(validated.validationMessage!, /Student number.*50.*Philippine mobile number.*Email.*254/);
  assert.equal(validated.studentId, oversized.studentId);
  assert.equal(validated.contact, oversized.contact);
  assert.equal(validateRosterStudents([{ ...row, sex: ' male ' }], domains)[0].sex, 'M');
  assert.equal(validateRosterStudents([{ ...row, sex: '' }], domains)[0].sex, '');
});

test('sex outside Male/Female becomes blank and contact must be a Philippine mobile number', () => {
  const row = { ...parseCSVText('Student ID,First Name,Last Name,Email'+String.fromCharCode(10)+'ABC-123,Ana,Reyes,ana@example.edu')[0], contact: undefined };
  const check = (overrides: Record<string, unknown>) => validateRosterStudents([{ ...row, ...overrides }], domains)[0];
  assert.equal(check({ sex: 'Unspecified' }).sex, '');
  assert.equal(check({ sex: 'Unspecified' }).status, 'valid');
  assert.equal(check({ sex: 'F' }).sex, 'F');
  for (const contact of ['0917 123 4567', '+63 917-123-4567', '(0917) 1234567', '639171234567']) {
    assert.equal(check({ contact }).contact, '09171234567');
    assert.equal(check({ contact }).status, 'valid');
  }
  assert.equal(check({ contact: '' }).status, 'valid');
  const bad = check({ contact: '001234' });
  assert.equal(bad.status, 'error');
  assert.match(bad.validationMessage!, /Philippine mobile number/);
});

test('preview applies server name-byte limits without truncating names', () => {
  const row = parseCSVText('Student ID,First Name,Last Name,Email\nABC-123,Ana,Reyes,ana@example.edu')[0];
  for (const field of ['firstName', 'middleName', 'lastName', 'prefix', 'suffix'] as const) {
    const max = field === 'prefix' || field === 'suffix' ? 50 : 100;
    const value = 'Ñ'.repeat(max / 2);
    assert.equal(validateRosterStudents([{ ...row, [field]: value }], domains)[0].status, 'valid');
    const invalid = validateRosterStudents([{ ...row, [field]: value + 'a' }], domains)[0];
    assert.equal(invalid.status, 'error');
    assert.match(invalid.validationMessage!, new RegExp(`${max} UTF-8 bytes`));
    assert.equal(invalid[field], value + 'a');
  }
  assert.equal(validateRosterStudents([{ ...row, firstName: 'Ana' + ' '.repeat(150) + 'Maria' }], domains)[0].status, 'valid');
  assert.equal(validateRosterStudents([{ ...row, firstName: 'A'.repeat(97) + ' jr' }], domains)[0].status, 'error');
  assert.equal(validateRosterStudents([{ ...row, firstName: 'A'.repeat(96) + ' jr.' }], domains)[0].status, 'valid');
});

test('unsupported PDF layouts fail instead of guessing student fields', () => {
  assert.throws(() => parsePDFRosterPages([{ page: 1, width: 595, height: 842, items: [], redMarkBands: [] }]), /this page has no class list table/);
});

test('PDF rows follow visual coordinates even when stream objects are reversed', () => {
  const page = samplePage(1);
  page.redMarkBands = [];
  const secondRow = samplePage(2).items.filter(item => item.y > 100).map(item => ({ ...item, y: item.y + 26 }));
  const ordered = parsePDFRosterPages([{ ...page, items: [...page.items, ...secondRow] }]);
  const reversed = parsePDFRosterPages([{ ...page, items: [...page.items, ...secondRow].reverse() }]);
  assert.equal(ordered.length, 2);
  assert.deepEqual(reversed, ordered);
  assert.deepEqual(reversed.map(row => row.studentId), ['2099-1234-56789', '2099-01-12345']);
});

test('PDF student-number fragments form one complete row without inserted spaces', () => {
  const page = samplePage(1);
  page.items = page.items.flatMap(item => item.text === '2099-1234-56789'
    ? [{ ...item, text: '2099-', width: 23 }, { ...item, text: '1234-', x: item.x + 23, width: 23 }, { ...item, text: '56789', x: item.x + 46, width: 18 }]
    : item.text === 'actual@example.edu'
      ? [{ ...item, text: 'actual@', width: 30 }, { ...item, text: 'example.edu', x: item.x + 30, width: 80 }]
      : item.text === '09123456789'
        ? [{ ...item, text: '091234', width: 26 }, { ...item, text: '56789', x: item.x + 26, width: 22 }]
    : [item]);
  const rows = parsePDFRosterPages([{ ...page, items: page.items.reverse() }]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].studentId, '2099-1234-56789');
  assert.equal(rows[0].email, 'actual@example.edu');
  assert.equal(rows[0].contact, '09123456789');
  assert.equal(rows[0].possibleCrossedOut, true);
  const spaced = page.items.map(item => item.text === '56789' && item.x > 300 ? { ...item, x: item.x + 6 } : item);
  assert.equal(parsePDFRosterPages([{ ...page, items: spaced }])[0].contact, '091234 56789');
});

// Synthetic official-layout fixture: Program column, header block, optional "No University Email".
function officialPage(page: number, rows: Array<{ id: string; name: string; email: string }>, extra: Array<[string, number, number]> = []): RosterPDFPage {
  const item = (text: string, x: number, y: number, width = 20) => ({ text, x, y, width, height: 9 });
  return {
    page, width: 595, height: 842, redMarkBands: [],
    items: [
      item('AY 2026-2027 1st Semester', 200, 20, 120), item('Course Code: DM 100', 30, 40, 80), item('Class Section: DMD-1A', 400, 40, 90),
      item('Course Title:Fixture Studies', 30, 52, 100),
      item('#', 31, 100, 5), item('Student No.', 60, 100, 40), item('Program', 130, 100, 30), item('Name', 178, 100, 22),
      item('Gender', 272, 100, 24), item('Year Level', 305, 100, 31), item('Contact #', 350, 100, 38),
      ...rows.flatMap((row, i) => {
        const y = 123 + i * 26;
        return [item(String(i + 1), 31, y), item(row.id, 43, y, 64), item('DMD', 130, y, 22), item(row.name, 178, y - 7, 80), item(row.email, 178, y + 3, 90),
          item('Male', 270, y), item('1st Year', 303, y), item('09170000000', 343, y, 48)];
      }),
      ...extra.map(([text, x, y]) => item(text, x, y, 100)),
    ],
  };
}
const fixtureRows = [
  { id: '2099-01-00001', name: 'Reyes, Ana Maria', email: 'ana.fixture@bicol-u.edu.ph' },
  { id: '2099-7003-00002', name: 'Santos, Ben', email: 'No University Email' },
];

test('official Program column is ignored and "No University Email" means a missing email', () => {
  const rows = validateRosterStudents(parsePDFRosterPages([officialPage(1, fixtureRows)]), domains);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(row => row.studentId), ['2099-01-00001', '2099-7003-00002']);
  assert.deepEqual(rows.map(row => row.firstName), ['Ana', 'Ben']);
  assert.deepEqual(rows.map(row => row.middleName), ['Maria', '']);
  assert.ok(rows.every(row => !/DMD|University/i.test(row.originalName ?? '')));
  assert.equal(rows[0].email, 'ana.fixture@bicol-u.edu.ph');
  assert.equal(rows[1].email, '');
  assert.equal(rows[1].status, 'error');
  assert.equal(rows[1].yearLevel, 1);
});

test('a last page with only the total is allowed; other table-less pages still fail', () => {
  const totalOnly = { page: 2, width: 595, height: 842, redMarkBands: [], items: [{ text: 'Total Number of Students: 2', x: 30, y: 60, width: 120, height: 9 }, { text: '*** NOTHING FOLLOWS ***', x: 30, y: 80, width: 120, height: 9 }] };
  const result = parsePDFRoster([officialPage(1, fixtureRows), totalOnly]);
  assert.equal(result.students.length, 2);
  assert.equal(result.total, 2);
  assert.equal(result.official, true);
  const stray = { ...totalOnly, items: [{ text: 'Something else', x: 30, y: 60, width: 60, height: 9 }] };
  assert.throws(() => parsePDFRoster([officialPage(1, fixtureRows), stray]), /Page 2: this page has no class list table/);
  // The total may also sit under the table; it is never read as a student row.
  assert.deepEqual(parsePDFRoster([officialPage(1, fixtureRows, [['Total Number of Students: 3', 30, 300]])]).total, 3);
  assert.equal(parsePDFRoster([officialPage(1, fixtureRows, [['Total Number of Students: 3', 30, 300]])]).students.length, 2);
  assert.equal(parsePDFRoster([samplePage(1)]).total, null);
  assert.equal(parsePDFRoster([samplePage(1)]).official, false);
});

test('header is parsed and compared with the class ignoring case, spaces and hyphens', () => {
  const { header } = parsePDFRoster([officialPage(1, fixtureRows)]);
  assert.deepEqual(header, { courseCode: 'DM 100', section: 'DMD-1A', schoolYear: '2026-2027', semester: '1ST', courseTitle: 'Fixture Studies' });
  const same = { courseCode: 'dm100', block: 'DMD 1A', schoolYear: '2026-2027', semester: '1ST' };
  assert.deepEqual(compareRosterHeader(header, same), []);
  assert.deepEqual(compareRosterHeader(header, { courseCode: 'DM 102', block: 'DMD 2', schoolYear: '2025-2026', semester: '2ND' }), [
    'Course code: file DM 100, class DM 102', 'Section: file DMD-1A, class DMD 2', 'School year: file 2026-2027, class 2025-2026', 'Semester: file 1st Semester, class 2nd Semester',
  ]);
  assert.deepEqual(compareRosterHeader({}, same), []);
  // The section is the class name (e.g. DMD-1A); the block letter alone must not raise a warning.
  assert.deepEqual(compareRosterHeader(header, { ...same, csName: 'DMD-1A', block: 'A' }), []);
});

const officialHeader: Array<[string, number, number]> = [
  ['Year Level: 1st Year', 250, 52], ['Academic Units: 2.0', 30, 58], ['Lab Units: 0.0', 250, 58], ['Faculty: Someone Else', 30, 64], ['Schedules:', 30, 70],
  ['Mon (09:00 AM - 11:00 AM) | Lecture | CDM 1', 30, 76], ['Thu, Fri (12:00 PM - 05:00 PM) | Laboratory | CDM2', 30, 82],
  ['Wed (12:00 PM - 06:00 PM) | Laboratory | ---', 30, 88], ['Sat (TBA) | Laboratory | CDM 4', 30, 94],
];

test('header also gives title, year level, units and one meeting per day; unreadable lines are kept apart', () => {
  const { header } = parsePDFRoster([officialPage(1, fixtureRows, officialHeader)]);
  assert.equal(header.courseTitle, 'Fixture Studies');
  assert.equal(header.yearLevel, 1);
  assert.equal(header.lectureUnits, 2);
  assert.equal(header.labUnits, 0);
  assert.deepEqual(header.meetings, [
    { component: 'Lecture', day: 'Mon', startTime: '09:00', endTime: '11:00', room: 'CDM 1' },
    { component: 'Laboratory', day: 'Thu', startTime: '12:00', endTime: '17:00', room: 'CDM2' },
    { component: 'Laboratory', day: 'Fri', startTime: '12:00', endTime: '17:00', room: 'CDM2' },
    { component: 'Laboratory', day: 'Wed', startTime: '12:00', endTime: '18:00', room: '' },
  ]);
  assert.deepEqual(header.notRead, ['Sat (TBA) | Laboratory | CDM 4']);
  assert.equal(parsePDFRoster([officialPage(1, fixtureRows)]).header.meetings, undefined);
});

test('schedule lines: 12:00 PM is noon, 12:00 AM is midnight, backwards or odd lines are not read', () => {
  const { meetings, notRead } = parseScheduleLines(['Tue (12:00 PM - 01:30 PM) | Lecture | Room 1', 'Mon (12:00 AM - 01:00 AM) | Lecture | ---', 'Mon (05:00 PM - 04:00 PM) | Lecture | X', 'nonsense']);
  assert.deepEqual(meetings.map(m => [m.day, m.startTime, m.endTime, m.room]), [['Tue', '12:00', '13:30', 'Room 1'], ['Mon', '00:00', '01:00', '']]);
  assert.deepEqual(notRead, ['Mon (05:00 PM - 04:00 PM) | Lecture | X', 'nonsense']);
});

test('new class decisions: own matching class, Dean term, past year, DentiSys units and blockers', () => {
  const header = { courseCode: 'DM 100', section: 'DMD-1A', schoolYear: '2026-2027', semester: '1ST' as const, lectureUnits: 2, labUnits: 0 };
  const mine = { courseCode: 'DM 100', csName: 'DM 100-DMD-1A', block: 'DMD-1A', schoolYear: '2026-2027', semester: '1ST' };
  assert.equal(findClassMatchingHeader(header, [{ ...mine, block: 'X', csName: 'DM 100-X' }, mine]), mine);
  assert.equal(findClassMatchingHeader(header, [{ ...mine, semester: '2ND' }, { ...mine, schoolYear: '2025-2026' }, { ...mine, courseCode: 'DM 102' }]), undefined);
  assert.equal(findClassMatchingHeader({ ...header, section: undefined }, [mine]), undefined);
  // A class made by Create Class or from a file keeps the section in block, so it raises no false warning.
  assert.deepEqual(compareRosterHeader(header, mine), []);
  const terms = [{ id: 7, schoolYear: '2026-2027', semester: '1ST' }];
  assert.deepEqual(termForHeader(header, '2026-2027', terms), { termId: '7' });
  assert.equal(termForHeader({ ...header, semester: '2ND' }, '2026-2027', terms).noTerm, 'No defined term matches S.Y. 2026\u20132027 2nd Semester. Choose a term from the list or ask the Associate Dean to add it.');
  assert.equal(termForHeader({ ...header, schoolYear: '2025-2026' }, '2026-2027', terms).noTerm, 'This file is for S.Y. 2025–2026. Choose a S.Y. 2026–2027 term to create the class here.');
  assert.equal(catalogUnitsNote('DM 100', header, { lectureUnits: 2, labUnits: 2 }), "This file says Lecture 2 · Laboratory 0; DentiSYS has Lecture 2 · Laboratory 2 for DM 100. Ask the course's creator to change them in Classes & Rosters.");
  assert.equal(catalogUnitsNote('DM 100', header, { lectureUnits: 2, labUnits: 0 }), null);
  assert.equal(catalogUnitsNote('DM 100', header, { lectureUnits: null, labUnits: null }), null);
  assert.equal(catalogUnitsNote('DM 100', header, undefined), null);
  const ok = { code: 'DM 100', title: 'Perspectives', section: 'DMD-1A', lectureUnits: '2', labUnits: '0', termId: '7', rooms: ['CDM 1'], scheduleError: null };
  assert.deepEqual(newClassBlockers(ok), []);
  assert.deepEqual(newClassBlockers({ ...ok, rooms: ['CDM 1', ' '], scheduleError: 'Internal Conflict' }), ['Every meeting needs a room.']);
  assert.deepEqual(newClassBlockers({ ...ok, scheduleError: 'Internal Conflict: x' }), ['Internal Conflict: x']);
  assert.deepEqual(newClassBlockers({ ...ok, ...termForHeader({ ...header, semester: '2ND' }, '2026-2027', terms) }), ['No defined term matches S.Y. 2026\u20132027 2nd Semester. Choose a term from the list or ask the Associate Dean to add it.']);
  assert.deepEqual(newClassBlockers({ ...ok, lectureUnits: '0', labUnits: '0', code: ' ', section: '' }), ['Enter a course code.', 'Enter units between 0.5 and 20.', 'Enter the section or block.']);
});

test('Last, First Middle splits the last given token (with surname particles) into the middle name', () => {
  const split = (name: string) => { const { firstName, middleName, lastName, suffix } = splitFullName(name); return [lastName, firstName, middleName, suffix ?? '']; };
  assert.deepEqual(split('Dechavez, Mickole Romero'), ['Dechavez', 'Mickole', 'Romero', '']);
  assert.deepEqual(split('Peña, José Miguel Reyes'), ['Peña', 'José Miguel', 'Reyes', '']);
  assert.deepEqual(split('Reyes, Bea Isabel Dela Cruz'), ['Reyes', 'Bea Isabel', 'Dela Cruz', '']);
  assert.deepEqual(split('Cruz, Juan De La Cruz'), ['Cruz', 'Juan', 'De La Cruz', '']);
  assert.deepEqual(split('Santos, Ben'), ['Santos', 'Ben', '', '']);
  assert.deepEqual(split('Cruz, Juan Jr.'), ['Cruz', 'Juan', '', 'Jr.']);
  assert.deepEqual(split('Reyes, Ana Maria'), ['Reyes', 'Ana', 'Maria', '']);
  assert.deepEqual(split('Ana Maria Reyes'), ['', 'Ana Maria Reyes', '', '']);
});

test('nameSplitIsAmbiguous flags only splits that could go more than one way', () => {
  for (const plain of ['Reyes, Juan Santos', 'Tan, Mark', 'Reyes, Ana Maria']) assert.equal(nameSplitIsAmbiguous(plain), false, plain);
  for (const risky of ['Lim, Ana Maria Teresa', 'Cruz, Maria Clara Dela Rosa', 'Garcia, Jose Mari Jr.', 'Juan Santos Reyes']) assert.equal(nameSplitIsAmbiguous(risky), true, risky);
});
