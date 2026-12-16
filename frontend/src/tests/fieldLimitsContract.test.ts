import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { apiFieldErrors } from '../utils/apiFieldErrors.ts';

// Backlog 8.1: form limits match the server, and server field errors show under the field.
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');

test('apiFieldErrors reads the list and map error shapes and ignores everything else', () => {
  const apiError = (errors?: unknown) => Object.assign(new Error('x'), { status: 422, errors });
  assert.deepEqual(apiFieldErrors(apiError([{ field: 'reason', message: 'Too long' }])), { reason: 'Too long' });
  assert.deepEqual(apiFieldErrors(apiError({ studentId: 'Too short' })), { studentId: 'Too short' });
  assert.deepEqual(apiFieldErrors(apiError()), {});
  assert.deepEqual(apiFieldErrors(new Error('plain')), {});
});

test('assessment title is limited to 255 characters', () => {
  assert.match(read('pages/faculty/GradeComputation.tsx'), /id="assessment-title"[\s\S]{0,300}?maxLength=\{255\}/);
});

test('Add Student: Student Number 3-50 characters, server errors under the fields', () => {
  const src = read('pages/admin/PeopleAndAccounts.tsx');
  assert.match(src, /minLength=\{3\}\s+maxLength=\{50\}[\s\S]{0,120}?value=\{studentNumberInput\}/);
  assert.match(src, /fieldErrors\.studentNumber/);
  assert.match(src, /setFieldErrors\(/);
  const classes = read('pages/faculty/ClassesAndRosters.tsx');
  assert.doesNotMatch(classes, /createStudentApi|updateFacultyStudentApi/);
});

test('Create Class: Associate Dean Classes stops course code and section/block at 50 characters and Faculty no longer creates classes', () => {
  const adminClasses = read('pages/admin/Classes.tsx');
  assert.match(adminClasses, /createAdminClassApi/);
  assert.ok((adminClasses.match(/maxLength=\{50\}/g) ?? []).length >= 2);
  const facultyClasses = read('pages/faculty/ClassesAndRosters.tsx');
  assert.doesNotMatch(facultyClasses, /createFacultyClassApi|createClassApi/);
});

test('Faculty correction reason: 500 characters, counter and inline server error', () => {
  const src = read('pages/faculty/AttendanceMonitoring.tsx');
  assert.match(src, /value=\{correctionReason\}[\s\S]{0,300}?maxLength=\{500\}/);
  assert.match(src, /\{correctionReason\.length\}\/500/);
  assert.match(src, /apiFieldErrors\(err\)\.reason/);
  assert.match(src, /id="err-correction-reason"/);
});

test('Secretary reason shows the server field error inline; Dean SystemAudit no longer exposes biometric revocation (9.40)', () => {
  const secretary = read('pages/secretary/AttendanceList.tsx');
  assert.match(secretary, /apiFieldErrors\(err\)\.reason/);
  assert.match(secretary, /id="err-override-reason"/);

  const audit = read('pages/admin/SystemAudit.tsx');
  assert.doesNotMatch(audit, /Revoke Biometric Enrollment/);
  assert.doesNotMatch(audit, /revokeStudentBiometricApi/);
  assert.doesNotMatch(audit, /Revoke enrollment/);

  const people = read('pages/admin/PeopleAndAccounts.tsx');
  assert.match(people, /revokeStudentBiometricApi/);
  assert.match(people, /Revoke enrollment/);
  const flags = read('pages/admin/FaceEnrolmentFlags.tsx');
  assert.match(flags, /revokeStudentBiometricApi/);
  assert.match(flags, /Revoke enrollment/);
});

test('Grade change Send and Reject modals label the 8-character minimum, keep submit clickable, and validate inline', () => {
  const banner = read('components/GradeSubmissionBanner.tsx');
  assert.match(banner, /Reason \(at least 8 characters\)/);
  const bannerTextarea = banner.match(/<textarea[\s\S]*?id="grade-change-send-reason"[\s\S]*?\/>/)?.[0] ?? '';
  assert.ok(bannerTextarea && /maxLength=\{500\}/.test(bannerTextarea) && !/\brequired\b/.test(bannerTextarea));
  assert.match(banner, /id="err-grade-change-send-reason" role="alert"/);
  assert.match(banner, /if \(reasonError\) setReasonError\(''\)/);
  assert.match(banner, /disabled=\{busy\}[\s\S]{0,160}?>Send<\/button>/);
  assert.doesNotMatch(banner, /disabled=\{[^}]*reason\.trim\(\)\.length\s*<\s*8/);

  const dean = read('pages/admin/GradeSubmissions.tsx');
  assert.match(dean, /Reason \(at least 8 characters\)/);
  const deanTextarea = dean.match(/<textarea[\s\S]*?id="grade-change-reject-reason"[\s\S]*?\/>/)?.[0] ?? '';
  assert.ok(deanTextarea && /maxLength=\{500\}/.test(deanTextarea) && !/\brequired\b/.test(deanTextarea));
  assert.match(dean, /id="err-grade-change-reject-reason" role="alert"/);
  assert.match(dean, /if \(rejectReasonError\) setRejectReasonError\(''\)/);
  assert.match(dean, /disabled=\{busy\}[\s\S]{0,160}?>Reject<\/button>/);
  assert.doesNotMatch(dean, /disabled=\{[^}]*rejectReason\.trim\(\)\.length\s*<\s*8/);
});

test('Form inputs carry the server limits: auth, faculty invitation, roster import, edit class', () => {
  assert.match(read('pages/auth/ForgotPassword.tsx'), /inputMode="email" maxLength=\{254\}/);
  assert.match(read('pages/auth/SsoLogin.tsx'), /id="login-email" maxLength=\{254\}/);
  assert.match(read('pages/auth/MfaVerify.tsx'), /maxLength=\{mode === 'totp' \? 6 : 39\}/);
  const invitation = read('pages/admin/FacultyInvitation.tsx');
  assert.match(invitation, /id="admin-faculty-create-first" maxLength=\{100\}/);
  assert.match(invitation, /id="admin-faculty-create-middle" maxLength=\{100\}/);
  assert.match(invitation, /id="admin-faculty-create-last" maxLength=\{100\}/);
  assert.match(invitation, /id="admin-faculty-create-suffix" maxLength=\{50\}/);
  assert.match(invitation, /id="admin-faculty-create-email" maxLength=\{254\}/);
  assert.match(invitation, /maxLength=\{100\} value=\{editFirstName\}/);
  assert.match(invitation, /maxLength=\{100\} value=\{editMiddleName\}/);
  assert.match(invitation, /maxLength=\{100\} value=\{editLastName\}/);
  assert.match(invitation, /maxLength=\{50\} value=\{editSuffix\}/);
  assert.match(invitation, /maxLength=\{254\} value=\{editEmail\}/);
  const roster = read('components/RosterImportModal.tsx');
  assert.doesNotMatch(roster, /createStudentApi|createFacultyClassApi|createClassApi/);
  const adminClassImport = read('components/AdminClassImportModal.tsx');
  assert.match(adminClassImport, /createAdminClassApi/);
  assert.match(adminClassImport, /maxLength=\{50\}/);
  assert.match(adminClassImport, /maxLength=\{255\}/);
  assert.match(adminClassImport, /RoomSelector/);
  const adminImport = read('components/AdminStudentImportModal.tsx');
  for (const pattern of [
    /minLength=\{3\}\s+maxLength=\{50\}[\s\S]{0,80}?value=\{st\.studentId\}/,
    /maxLength=\{100\} value=\{st\.firstName\}/,
    /maxLength=\{100\} value=\{st\.lastName\}/,
    /maxLength=\{100\} value=\{st\.middleName/,
    /maxLength=\{50\} value=\{st\.prefix/,
    /maxLength=\{50\} value=\{st\.suffix/,
    /maxLength=\{254\} value=\{st\.email\}/,
  ]) assert.match(adminImport, pattern);
  const adminClasses = read('pages/admin/Classes.tsx');
  assert.match(adminClasses, /maxLength=\{50\} value=\{editCourseCode\}/);
  assert.match(adminClasses, /maxLength=\{255\} value=\{editCourseName\}/);
  assert.match(adminClasses, /maxLength=\{50\} value=\{editBlock\}/);
  const facultyClasses = read('pages/faculty/ClassesAndRosters.tsx');
  assert.doesNotMatch(facultyClasses, /list="course-catalog-codes-edit"/);
  assert.doesNotMatch(facultyClasses, /value=\{editBlock\}/);
});

test('apiClient validationFieldLabel does not override generic global keys with feature-specific labels', () => {
  const src = read('services/apiClient.ts');
  const match = src.match(/function validationFieldLabel[\s\S]*?const known:\s*Record<string,\s*string>\s*=\s*\{([\s\S]*?)\};/);
  assert.ok(match, 'validationFieldLabel known map must exist in apiClient.ts');
  const knownBlock = match[1];
  for (const key of ['name', 'status', 'title', 'id']) {
    assert.doesNotMatch(
      knownBlock,
      new RegExp(`(?:^|[,{\\s])['"]?${key}['"]?\\s*:`),
      `validationFieldLabel must not override generic global field "${key}"`,
    );
  }
});
