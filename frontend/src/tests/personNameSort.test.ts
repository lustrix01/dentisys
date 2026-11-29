import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { comparePersonNames, personNameSortParts } from '../utils/sort.ts';

const SCREENSHOT_ROSTER = [
  { name: 'Trisha Pineda Manalo', firstName: 'Trisha', middleName: 'Pineda', lastName: 'Manalo' },
  { name: 'Rafael Gabriel Soriano Pascual', firstName: 'Rafael Gabriel', middleName: 'Soriano', lastName: 'Pascual' },
  { name: 'Patricia Villanueva Santos', firstName: 'Patricia', middleName: 'Villanueva', lastName: 'Santos' },
  { name: 'Miguel Ramos Garcia', firstName: 'Miguel', middleName: 'Ramos', lastName: 'Garcia' },
  { name: 'Maria Angelica Reyes Dela Cruz', firstName: 'Maria Angelica', middleName: 'Reyes', lastName: 'Dela Cruz' },
];

const EXPECTED_ASC = [
  'Maria Angelica Reyes Dela Cruz',
  'Miguel Ramos Garcia',
  'Trisha Pineda Manalo',
  'Rafael Gabriel Soriano Pascual',
  'Patricia Villanueva Santos',
];

const EXPECTED_DESC = [...EXPECTED_ASC].reverse();

test('comparePersonNames sorts structured name records by lastName, then firstName, middleName, and full', () => {
  const people = [
    { name: 'Juan Cruz', firstName: 'Juan', middleName: 'B.', lastName: 'Cruz' },
    { name: 'Ana Cruz', firstName: 'Ana', middleName: 'Z.', lastName: 'Cruz' },
    { name: 'Juan Cruz', firstName: 'Juan', middleName: 'A.', lastName: 'Cruz' },
    { name: 'Zara Abad', firstName: 'Zara', middleName: '', lastName: 'Abad' },
  ];

  const asc = [...people].sort((a, b) => comparePersonNames(a, b, 'asc'));
  assert.deepEqual(
    asc.map((p) => `${p.lastName}, ${p.firstName} ${p.middleName}`.trim()),
    ['Abad, Zara', 'Cruz, Ana Z.', 'Cruz, Juan A.', 'Cruz, Juan B.'],
  );

  const desc = [...people].sort((a, b) => comparePersonNames(a, b, 'desc'));
  assert.deepEqual(
    desc.map((p) => `${p.lastName}, ${p.firstName} ${p.middleName}`.trim()),
    ['Cruz, Juan B.', 'Cruz, Juan A.', 'Cruz, Ana Z.', 'Abad, Zara'],
  );
});

test('comparePersonNames sorts the screenshot roster by last name both with structured fields and display-only strings', () => {
  const ascStructured = [...SCREENSHOT_ROSTER]
    .sort((a, b) => comparePersonNames(a, b, 'asc'))
    .map((p) => p.name);
  assert.deepEqual(ascStructured, EXPECTED_ASC);

  const descStructured = [...SCREENSHOT_ROSTER]
    .sort((a, b) => comparePersonNames(a, b, 'desc'))
    .map((p) => p.name);
  assert.deepEqual(descStructured, EXPECTED_DESC);

  const displayOnly = SCREENSHOT_ROSTER.map((p) => p.name);
  assert.deepEqual(
    [...displayOnly].sort((a, b) => comparePersonNames(a, b, 'asc')),
    EXPECTED_ASC,
  );
  assert.deepEqual(
    [...displayOnly].sort((a, b) => comparePersonNames(a, b, 'desc')),
    EXPECTED_DESC,
  );
});

test('personNameSortParts and comparePersonNames handle compound Filipino/Spanish surnames, suffixes, prefixes, and Last, First format', () => {
  assert.equal(personNameSortParts('Maria De la Cruz').last, 'De la Cruz');
  assert.equal(personNameSortParts('Jose De los Santos').last, 'De los Santos');
  assert.equal(personNameSortParts('Elena San Jose').last, 'San Jose');

  assert.equal(personNameSortParts('Juan Dela Cruz Jr.').last, 'Dela Cruz');
  assert.equal(personNameSortParts('Carlos Reyes III').last, 'Reyes');
  assert.equal(personNameSortParts('Dr. Ana Maria Santos, DMD').last, 'Santos');
  assert.equal(personNameSortParts('Prof. Marco Villanueva, PhD').last, 'Villanueva');

  assert.deepEqual(
    personNameSortParts('Santos, Patricia'),
    { last: 'Santos', first: 'Patricia', middle: '', full: 'Santos, Patricia' },
  );

  const faculty = ['Dr. Ana Zulueta', 'Prof. Zara Abad'];
  assert.deepEqual(
    [...faculty].sort((a, b) => comparePersonNames(a, b, 'asc')),
    ['Prof. Zara Abad', 'Dr. Ana Zulueta'],
  );
  assert.deepEqual(
    [...faculty].sort((a, b) => comparePersonNames(a, b, 'desc')),
    ['Dr. Ana Zulueta', 'Prof. Zara Abad'],
  );
});

test('comparePersonNames always places blank or null names last in both asc and desc', () => {
  const names = [null, 'Patricia Santos', '', 'Maria Dela Cruz', undefined, { name: '   ' }];

  const asc = [...names].sort((a, b) => comparePersonNames(a, b, 'asc'));
  assert.deepEqual(asc.slice(0, 2), ['Maria Dela Cruz', 'Patricia Santos']);

  const desc = [...names].sort((a, b) => comparePersonNames(a, b, 'desc'));
  assert.deepEqual(desc.slice(0, 2), ['Patricia Santos', 'Maria Dela Cruz']);
});

test('all 8 client-side person-name tables import and use comparePersonNames without raw compareValues on person names', () => {
  const pages = [
    'src/pages/faculty/AttendanceMonitoring.tsx',
    'src/pages/secretary/AttendanceList.tsx',
    'src/pages/faculty/ClassesAndRosters.tsx',
    'src/pages/faculty/EmailManagement.tsx',
    'src/pages/faculty/Reports.tsx',
    'src/pages/faculty/RetentionMonitoring.tsx',
    'src/pages/faculty/GradeComputation.tsx',
    'src/pages/admin/FacultyInvitation.tsx',
  ];

  for (const relPath of pages) {
    const src = readFileSync(resolve(import.meta.dirname, '..', '..', relPath), 'utf8');
    assert.match(src, /\bcomparePersonNames\b/, `${relPath} must use comparePersonNames`);
    assert.doesNotMatch(
      src,
      /compareValues\(\s*a\.studentName\b/,
      `${relPath} must not use raw compareValues on studentName`,
    );
    assert.doesNotMatch(
      src,
      /compareValues\(\s*a\.name\b/,
      `${relPath} must not use raw compareValues on a.name`,
    );
  }
});
