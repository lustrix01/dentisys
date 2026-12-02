import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const readSrc = (rel: string) => fs.readFileSync(path.join(here, '..', rel), 'utf8');

test('D1: Dean AuditTrailPage reads currentTerm from audit-logs instead of calling Superadmin academic-terms', () => {
  const src = readSrc('components/AuditTrailPage.tsx');
  assert.match(src, /if \(role === 'admin' && superadmin\)\s*\{\s*getAcademicTermsApi\(\)/);
  assert.match(src, /if \(role === 'admin' && r\.currentTerm !== undefined\) setTerm\(r\.currentTerm\)/);
});

test('D7: FacultyInvitation reissue toast names Faculty, not Dean', () => {
  const src = readSrc('pages/admin/FacultyInvitation.tsx');
  assert.doesNotMatch(src, /The Dean invitation was reissued/);
  assert.match(src, /The Faculty invitation was reissued/);
});

test('D8: Dean Profile strips honorific prefixes before computing avatar initials', () => {
  const src = readSrc('pages/admin/Profile.tsx');
  assert.match(src, /name\.replace\(\/\^\(Dr\\\.|Mr\\\.|Mrs\\\.|Ms\\\.|Miss\)\\s\+\/i,\s*''\)/);
});

test('SC4: Secretary Dashboard formats active session start time in Asia/Manila', () => {
  const src = readSrc('pages/secretary/Dashboard.tsx');
  assert.match(src, /formatManilaWhen\(activeSession\.startedAt\)/);
  assert.doesNotMatch(src, /new Date\(activeSession\.startedAt\)\.toLocaleString/);
});

test('ST1: GoogleLinkCard waits for linked === false before mounting GIS button and avoids stale Profile Settings wording', () => {
  const src = readSrc('components/GoogleLinkCard.tsx');
  assert.match(src, /if \(!enabled \|\| linked !== false \|\| !clientId \|\| !buttonRef\.current\) return;/);
  assert.doesNotMatch(src, /Link Google from Profile Settings/);
});

test('ST5: RealStudentSurfaces formats profile dates with short month and FaceRegistration pins Asia/Manila timezone', () => {
  const profileSrc = readSrc('pages/student/RealStudentSurfaces.tsx');
  assert.match(profileSrc, /formatShortDate\(profile\?\.admissionDate/);
  assert.match(profileSrc, /formatShortDate\(profile\?\.birthdate/);

  const faceSrc = readSrc('pages/student/FaceRegistration.tsx');
  assert.match(faceSrc, /enrolledAt[\s\S]{0,140}timeZone:\s*'Asia\/Manila'/);
  assert.match(faceSrc, /expiresAt[\s\S]{0,140}timeZone:\s*'Asia\/Manila'/);
});
