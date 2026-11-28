import test from 'node:test';
import assert from 'node:assert/strict';
import { formatClassFilterOption, stripCourseCodePrefix } from '../utils/classSectionLabel.ts';

test('stripCourseCodePrefix removes leading course code with separator only', () => {
  assert.equal(stripCourseCodePrefix('DM 102', 'DM 102-DMD-2A'), 'DMD-2A');
  assert.equal(stripCourseCodePrefix('CLIN401', 'CLIN401-A'), 'A');
  assert.equal(stripCourseCodePrefix('dm 102', 'DM 102 - DMD-2A'), 'DMD-2A');
  assert.equal(stripCourseCodePrefix('DM 102', 'DMD-2A'), 'DMD-2A');
  assert.equal(stripCourseCodePrefix('CLIN401', 'CLIN401'), 'CLIN401');
  assert.equal(stripCourseCodePrefix('DM 102', 'DM 1020-A'), 'DM 1020-A');
});

test('formatClassFilterOption avoids repeating course code in section label', () => {
  assert.equal(formatClassFilterOption('DM 102', 'DM 102-DMD-2A', 'Oral Anatomy'), 'DM 102 · DMD-2A · Oral Anatomy');
  assert.equal(formatClassFilterOption('CLIN401', 'CLIN401-A', 'Clinical Dentistry I'), 'CLIN401 · A · Clinical Dentistry I');
  assert.equal(formatClassFilterOption('CLIN401', 'CLIN401', 'Clinical Dentistry I'), 'CLIN401 · Clinical Dentistry I');
  assert.equal(formatClassFilterOption('DM 102', 'DMD-2A', 'Oral Anatomy'), 'DM 102 · DMD-2A · Oral Anatomy');
});
