import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { importConfirmMessage, type GradeSheetImportPlan } from '../utils/gradeSheetImport.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const page = fs.readFileSync(path.join(here, '../pages/faculty/GradeComputation.tsx'), 'utf8');
const panel = fs.readFileSync(path.join(here, '../components/GradeSheetImportPanel.tsx'), 'utf8');

test('5.2 manual Save asks to remove saved scores only when clears are pending', () => {
  for (const name of ['handleManualSaveScores', 'handleSaveMatrixScores']) {
    const body = new RegExp(String.raw`const ${name} = async \(\) => \{[\s\S]*?\n  \};`).exec(page)?.[0] ?? '';
    assert.ok(body.length > 0, name);
    const ask = body.indexOf('requestConfirmation(');
    assert.ok(ask > 0 && ask < body.indexOf('performSave'), `${name} asks before saving`);
    assert.match(body, /PendingClears\.size > 0/);
    assert.match(body, /'Remove Saved Scores', 'Remove and save'\)\) return;/);
  }
  // Auto-save paths never ask.
  assert.doesNotMatch(/const scheduleSingleAutoSave[\s\S]*?\n  \};/.exec(page)?.[0] ?? '', /requestConfirmation/);
});

test('5.2 import asks once with a summary before writing', () => {
  const body = /const doImport = async \(\) => \{[\s\S]*?\n  \};/.exec(panel)?.[0] ?? '';
  assert.ok(body.indexOf("'Import Grade Sheet', 'Import'") > 0);
  assert.ok(body.indexOf('requestConfirmation(') < body.indexOf('onImport(plan)'));
  const plan: GradeSheetImportPlan = {
    classId: 'c', removeAssessmentIds: [],
    items: [{ action: 'create' }, { action: 'link' }] as GradeSheetImportPlan['items'],
    scores: [{}, {}, {}] as GradeSheetImportPlan['scores'],
  };
  assert.equal(importConfirmMessage(plan), 'Import 3 scores into 2 assessments (1 new)?');
  assert.match(importConfirmMessage({ ...plan, removeAssessmentIds: ['a'] }), /1 assessment and their saved scores will be removed/);
});

test('5.2 no prompt on tab or view switch; leaving the page asks only when unsaved work exists', () => {
  assert.match(page, /onChange=\{setActiveSubTab\}/);
  assert.match(page, /onChange=\{setScoreEntryMode\}/);
  assert.match(page, /unsavedWorkRef\.current = isDirty \|\| hasUnsavedSingleScores\(\)/);
  assert.match(page, /!unsavedWorkRef\.current \|\| link\.target/);
  assert.match(page, /if \(!weightsDirtyRef\.current && !singleDirtyRef\.current/);
});

test('12.12 + 12.13: Midterm advisory is a menu in the class-picker bar (no separate bar) and Submit keeps the retentionImpact preview', () => {
  const banner = fs.readFileSync(path.join(here, '../components/GradeSubmissionBanner.tsx'), 'utf8');

  // Class-picker bar: the Midterm advisory menu sits next to Submit grades (Owner 2026-11-23: no card of its own).
  const pickerCard = page.slice(page.indexOf('aria-label={`Class:'), page.indexOf('<GradeSubmissionBanner'));
  assert.match(pickerCard, /!selectedClass\.isArchived && \(\s*<MidtermAdvisoryButton/);
  assert.match(pickerCard, /<SubmitGradesButton/);

  // GradeSubmissionBanner keeps only the submission states; Midterm states live in MidtermAdvisoryButton.
  const bannerFn = banner.slice(banner.indexOf('export const GradeSubmissionBanner'), banner.indexOf('export const SubmitGradesButton'));
  assert.doesNotMatch(bannerFn, /midterm|Publish Midterm|Update advisory|Unpublish/i);
  const advisory = banner.slice(banner.indexOf('export const MidtermAdvisoryButton'));
  assert.match(advisory, /!midterm\.published && midterm\.readyCount === 0\)\) return null/);
  assert.match(advisory, /header=\{status/);
  assert.match(banner, /schemaMode === 'periods'/);
  assert.match(banner, /Not published · \$\{midterm\.atRisk\.length\} At-Risk ready/);
  assert.match(banner, /Scores changed since published/);
  assert.match(banner, /No Midterm changes since published/);
  assert.match(banner, /Publish Midterm advisory/);
  assert.match(banner, /Update advisory/);
  assert.match(banner, /Unpublish/);
  assert.match(banner, /publishMidtermAdvisoryApi\(csId\)/);
  assert.match(banner, /unpublishMidtermAdvisoryApi\(csId\)/);
  assert.match(banner, /No students are At Risk/);
  assert.match(banner, /Newly added to At Risk/);
  assert.match(banner, /Cleared from At Risk/);
  assert.match(banner, /missing Midterm scores/);

  // Submit grades confirmation lists missing scores AND retentionImpact (Remedial / Irregular reenrollment).
  const submitFn = banner.slice(banner.indexOf('export const SubmitGradesButton'));
  assert.match(submitFn, /const \{ missing, retentionImpact = \[\] \} = await getGradeSubmissionApi\(csId\);/);
  assert.match(submitFn, /outcome === 'irregular_reenrollment' \? 'Irregular reenrollment' : 'Remedial'/);
  assert.match(submitFn, /Submitted grades activate Retention Status and notify Remedial students in-app\./);
});

test('GRD-004 + 9.38 + 9.39: draft/pending Discard is rose, Pull back is primary green, and approved shows submitted + approved dates with Request another grade change', () => {
  const banner = fs.readFileSync(path.join(here, '../components/GradeSubmissionBanner.tsx'), 'utf8');
  assert.match(banner, /const PRIMARY = '[^']*bg-clinical-600/);
  assert.match(banner, /text = 'Grade change draft\. Edit scores, then send for Dean approval\.';/);
  const draft = banner.slice(banner.indexOf("batch?.status === 'draft'"), banner.indexOf("batch?.status === 'pending'"));
  assert.match(draft, /\{discard\('rose'\)\}/);
  const pending = banner.slice(banner.indexOf("batch?.status === 'pending'"), banner.indexOf("batch?.status === 'rejected'"));
  assert.match(pending, /\{discard\('rose'\)\}/);
  assert.match(pending, /className=\{PRIMARY\}[\s\S]*?>Pull back<\/button>/);
  const approved = banner.slice(banner.indexOf("batch?.status === 'approved'"), banner.indexOf("state.status === 'submitted'"));
  assert.match(approved, /Grades submitted on \$\{formatShortDate\(state\.submittedAt\.slice\(0, 10\)\)\}/);
  assert.match(approved, /Grade change approved on \$\{batch\.decidedAt/);
  assert.match(approved, /buttons = requestChange\('emerald', 'Request another grade change'\);/);
});

test('9.37: Dean GradeSubmissions Approve uses accent-600 and Change Requests tab badge uses amber tone when pending > 0', () => {
  const dean = fs.readFileSync(path.join(here, '../pages/admin/GradeSubmissions.tsx'), 'utf8');
  assert.match(dean, /const approveBtn = `\$\{btn\} bg-accent-600\b/);
  assert.doesNotMatch(dean, /const approveBtn = [^;]*bg-emerald-600/);
  assert.match(dean, /id: 'changes',[\s\S]*?count: pendingCount,\s*countTone: pendingCount > 0 \? 'amber' : undefined/);
});
