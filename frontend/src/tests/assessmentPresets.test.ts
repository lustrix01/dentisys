import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ASSESSMENT_PRESET_LIMIT,
  computeAutoNumberedTitle,
  draftToPresetInput,
  eligibleCategoriesForPeriod,
  emptyPresetDraft,
  formatPresetOptionLabel,
  matchPresetCategory,
  normalizeCategoryName,
  presetToDraft,
  validatePresetDraft,
} from '../pages/faculty/assessmentPresets.ts';
import type { AssessmentPreset } from '../services/apiClient.ts';

function makePreset(overrides: Partial<AssessmentPreset> = {}): AssessmentPreset {
  return {
    id: '1',
    name: 'Weekly Quiz',
    titleTemplate: 'Quiz',
    gradingPeriod: 'Midterm',
    categoryComponent: 'Lecture',
    categoryName: 'Quizzes',
    maxScore: 20,
    transmutationEnabled: null,
    instructions: 'Closed notes.',
    updatedAt: '2026-10-01T00:00:00Z',
    ...overrides,
  };
}

test('validatePresetDraft enforces name required, length, and case/whitespace-insensitive uniqueness', () => {
  const existing = [
    { id: '1', name: 'Weekly Quiz' },
    { id: '2', name: 'Lab Practical' },
  ];

  assert.equal(validatePresetDraft({ name: '   ' }, existing).name, 'Enter a preset name.');
  assert.equal(
    validatePresetDraft({ name: 'x'.repeat(81) }, existing).name,
    'Preset name must be 80 characters or fewer.',
  );
  assert.equal(validatePresetDraft({ name: 'x'.repeat(80) }, existing).name, undefined);

  assert.equal(
    validatePresetDraft({ name: '  weekly quiz  ' }, existing).name,
    'A preset with this name already exists. Choose another name.',
  );
  // Editing the same preset ID keeps its own name valid.
  assert.equal(validatePresetDraft({ name: '  weekly quiz  ' }, existing, '1').name, undefined);
  // Editing to collide with another preset ID still fails.
  assert.equal(
    validatePresetDraft({ name: 'lab practical' }, existing, '1').name,
    'A preset with this name already exists. Choose another name.',
  );
});

test('validatePresetDraft enforces paired categoryComponent and categoryName, plus length limits', () => {
  const missingName = validatePresetDraft(
    { name: 'Quiz Preset', categoryComponent: 'Lecture', categoryName: '   ' },
    [],
  );
  assert.equal(missingName.categoryName, 'Enter a category name when a category component is chosen.');
  assert.equal(missingName.categoryComponent, undefined);

  const missingComponent = validatePresetDraft(
    { name: 'Quiz Preset', categoryComponent: '', categoryName: 'Quizzes' },
    [],
  );
  assert.equal(
    missingComponent.categoryComponent,
    'Choose a category component when a category name is entered.',
  );
  assert.equal(missingComponent.categoryName, undefined);

  const longCategory = validatePresetDraft(
    { name: 'Quiz Preset', categoryComponent: 'Lecture', categoryName: 'a'.repeat(101) },
    [],
  );
  assert.equal(longCategory.categoryName, 'Category name must be 100 characters or fewer.');

  const longTitle = validatePresetDraft({ name: 'Quiz Preset', titleTemplate: 't'.repeat(256) }, []);
  assert.equal(longTitle.titleTemplate, 'Default activity title must be 255 characters or fewer.');
  assert.equal(validatePresetDraft({ name: 'Quiz Preset', titleTemplate: 't'.repeat(255) }, []).titleTemplate, undefined);

  const longInstructions = validatePresetDraft(
    { name: 'Quiz Preset', instructions: 'i'.repeat(2001) },
    [],
  );
  assert.equal(longInstructions.instructions, 'Instructions must be 2000 characters or fewer.');
  assert.equal(
    validatePresetDraft({ name: 'Quiz Preset', instructions: 'i'.repeat(2000) }, []).instructions,
    undefined,
  );
});

test('validatePresetDraft enforces maxScore whole number bounds 1..9999 and allows blank/null', () => {
  const expectedMsg = 'Maximum score must be a whole number from 1 to 9,999.';

  for (const valid of [1, 9999, '1', '9999', '', '   ', null, undefined]) {
    assert.equal(
      validatePresetDraft({ name: 'Valid Score', maxScore: valid }, []).maxScore,
      undefined,
      `expected ${String(valid)} to be valid`,
    );
  }

  for (const invalid of [0, 10000, -5, 12.5, '0', '10000', '12.5', 'abc', '-1']) {
    assert.equal(
      validatePresetDraft({ name: 'Invalid Score', maxScore: invalid }, []).maxScore,
      expectedMsg,
      `expected ${String(invalid)} to be invalid`,
    );
  }
});

test('validatePresetDraft enforces the 30-preset limit on create but allows editing at 30', () => {
  const fullList = Array.from({ length: ASSESSMENT_PRESET_LIMIT }, (_, index) => ({
    id: String(index + 1),
    name: `Preset ${index + 1}`,
  }));

  const createErrors = validatePresetDraft({ name: 'Preset 31' }, fullList, null);
  assert.equal(
    createErrors.limit,
    'Maximum of 30 presets reached. Delete one before saving a new preset.',
  );

  const editErrors = validatePresetDraft({ name: 'Preset 1 Renamed' }, fullList, '1');
  assert.equal(editErrors.limit, undefined);
  assert.equal(Object.keys(editErrors).length, 0);
});

test('normalizeCategoryName and matchPresetCategory handle exact, singular/plural, combined/lecture, and strict lab refusal', () => {
  assert.equal(normalizeCategoryName('Quizzes'), 'quiz');
  assert.equal(normalizeCategoryName('Quiz'), 'quiz');
  assert.equal(normalizeCategoryName('Laboratories'), 'laboratory');
  assert.equal(normalizeCategoryName('  Laboratory  '), 'laboratory');

  const combinedCategories = [
    { id: 11, name: 'Quizzes', weight: '25', component: null },
    { id: 12, name: 'Laboratories', weight: '25', component: null },
    { id: 13, name: 'Major Exams', weight: '50', component: 'Lecture' as const },
  ];

  // Exact CI match with null component normalized to 'Lecture' in combined mode.
  const exactCombined = matchPresetCategory(
    { categoryComponent: 'Lecture', categoryName: 'quizzes' },
    combinedCategories,
    'combined',
  );
  assert.equal(exactCombined.matchedCategory?.id, 11);
  assert.equal(exactCombined.mismatchNotice, null);

  // Singular/plural match: 'Quiz' <-> 'Quizzes' and 'Laboratory' <-> 'Laboratories' (under Lecture).
  const pluralQuiz = matchPresetCategory(
    { categoryComponent: 'Lecture', categoryName: 'Quiz' },
    combinedCategories,
    'lecture',
  );
  assert.equal(pluralQuiz.matchedCategory?.id, 11);
  assert.equal(pluralQuiz.mismatchNotice, null);

  const pluralLab = matchPresetCategory(
    { categoryComponent: 'Laboratory', categoryName: 'Laboratory' },
    [{ id: 21, name: 'Laboratories', weight: '40', component: 'Laboratory' as const }],
    'lecture_laboratory',
  );
  assert.equal(pluralLab.matchedCategory?.id, 21);
  assert.equal(pluralLab.mismatchNotice, null);

  // Strict refusal to match Laboratory presets on lecture or combined courses.
  const expectedLabNotice =
    'Category "Laboratory · Practical Exam" is not in this course\'s grade weights. Choose a category below.';
  const labCategoriesEvenIfPresent = [
    { id: 31, name: 'Practical Exam', weight: '40', component: 'Laboratory' as const },
    { id: 32, name: 'Practical Exam', weight: '40', component: null },
  ];

  const onLecture = matchPresetCategory(
    { categoryComponent: 'Laboratory', categoryName: 'Practical Exam' },
    labCategoriesEvenIfPresent,
    'lecture',
  );
  assert.equal(onLecture.matchedCategory, null);
  assert.equal(onLecture.mismatchNotice, expectedLabNotice);

  const onCombined = matchPresetCategory(
    { categoryComponent: 'Laboratory', categoryName: 'Practical Exam' },
    labCategoriesEvenIfPresent,
    'combined',
  );
  assert.equal(onCombined.matchedCategory, null);
  assert.equal(onCombined.mismatchNotice, expectedLabNotice);
});

test('eligibleCategoriesForPeriod filters by gradingPeriod and excludes attendance categories', () => {
  const config = {
    categories: [
      { id: 1, name: 'Quizzes', weight: '30', gradingPeriod: 'Midterm' as const, sourceKind: 'assessment' as const, component: 'Lecture' as const },
      { id: 2, name: 'Attendance', weight: '10', gradingPeriod: 'Midterm' as const, sourceKind: 'attendance' as const, component: 'Lecture' as const },
      { id: 3, name: 'Final Exam', weight: '60', gradingPeriod: 'Final' as const, sourceKind: 'assessment' as const, component: 'Lecture' as const },
      { id: 4, name: 'Shared Project', weight: '20', gradingPeriod: null, sourceKind: 'assessment' as const, component: 'Laboratory' as const },
      { id: 5, name: 'Global Attendance', weight: '10', gradingPeriod: null, sourceKind: 'attendance' as const, component: null },
    ],
  };

  const midterm = eligibleCategoriesForPeriod(config, 'Midterm');
  assert.deepEqual(midterm.map((c) => c.id), [1, 4]);

  const final = eligibleCategoriesForPeriod(config, 'Final');
  assert.deepEqual(final.map((c) => c.id), [3, 4]);

  assert.deepEqual(eligibleCategoriesForPeriod(null, 'Midterm'), []);
});

test('computeAutoNumberedTitle scopes to classId, targetPeriod, non-Archived and handles gaps, exact match, fixed numbers, and regex chars', () => {
  const baseList = [
    // Different class (ignored)
    { classId: '2', gradingPeriod: 'Midterm' as const, status: 'Active', title: 'Quiz 9' },
    // Different period (ignored)
    { classId: '1', gradingPeriod: 'Final' as const, status: 'Active', title: 'Quiz 8' },
    // Archived (ignored)
    { classId: '1', gradingPeriod: 'Midterm' as const, status: 'Archived', title: 'Quiz 7' },
  ];

  // No matching assessments -> "Quiz 1"
  assert.equal(computeAutoNumberedTitle('Quiz', baseList, '1', 'Midterm'), 'Quiz 1');

  // Sequential Quiz 1 and Quiz 2 -> "Quiz 3"
  assert.equal(
    computeAutoNumberedTitle(
      'Quiz',
      [
        ...baseList,
        { classId: '1', gradingPeriod: 'Midterm', status: 'Active', title: 'Quiz 1' },
        { classId: '1', gradingPeriod: 'Midterm', status: 'Closed', title: 'Quiz 2' },
      ],
      '1',
      'Midterm',
    ),
    'Quiz 3',
  );

  // Gap: Quiz 1 and Quiz 4 -> "Quiz 5"
  assert.equal(
    computeAutoNumberedTitle(
      'Quiz',
      [
        ...baseList,
        { classId: '1', gradingPeriod: 'Midterm', status: 'Active', title: 'Quiz 1' },
        { classId: '1', gradingPeriod: 'Midterm', status: 'Active', title: 'Quiz 4' },
      ],
      '1',
      'Midterm',
    ),
    'Quiz 5',
  );

  // Exact "Quiz" counts as 1 -> "Quiz 2"
  assert.equal(
    computeAutoNumberedTitle(
      'Quiz',
      [
        ...baseList,
        { classId: '1', gradingPeriod: 'Midterm', status: 'Active', title: 'Quiz' },
      ],
      '1',
      'Midterm',
    ),
    'Quiz 2',
  );

  // Template already ending in a number is returned unchanged.
  assert.equal(
    computeAutoNumberedTitle(
      'Midterm Quiz 1',
      [{ classId: '1', gradingPeriod: 'Midterm', status: 'Active', title: 'Midterm Quiz 1' }],
      '1',
      'Midterm',
    ),
    'Midterm Quiz 1',
  );

  // Regex metacharacters safely escaped.
  assert.equal(
    computeAutoNumberedTitle(
      'Quiz (A+B)',
      [
        { classId: '1', gradingPeriod: 'Midterm', status: 'Active', title: 'Quiz (A+B) 2' },
        { classId: '1', gradingPeriod: 'Midterm', status: 'Active', title: 'Quiz AAB 9' },
      ],
      '1',
      'Midterm',
    ),
    'Quiz (A+B) 3',
  );
});

test('formatPresetOptionLabel renders category+score, omits score cleanly, supports period-only and name-only', () => {
  assert.equal(
    formatPresetOptionLabel({
      name: 'Weekly Quiz',
      categoryComponent: 'Lecture',
      categoryName: 'Quizzes',
      gradingPeriod: 'Midterm',
      maxScore: 20,
    }),
    'Weekly Quiz — Lecture · Quizzes · 20 pts',
  );

  const withoutScore = formatPresetOptionLabel({
    name: 'Weekly Quiz',
    categoryComponent: 'Lecture',
    categoryName: 'Quizzes',
    gradingPeriod: 'Midterm',
    maxScore: null,
  });
  assert.equal(withoutScore, 'Weekly Quiz — Lecture · Quizzes');
  assert.doesNotMatch(withoutScore, /— pts/);

  assert.equal(
    formatPresetOptionLabel({
      name: 'Final Template',
      categoryComponent: null,
      categoryName: null,
      gradingPeriod: 'Final',
      maxScore: 50,
    }),
    'Final Template — Final · 50 pts',
  );

  assert.equal(
    formatPresetOptionLabel({
      name: 'Minimal Preset',
      categoryComponent: null,
      categoryName: null,
      gradingPeriod: null,
      maxScore: null,
    }),
    'Minimal Preset',
  );
});

test('presetToDraft and draftToPresetInput round-trip all fields including transmutationEnabled tri-state', () => {
  assert.deepEqual(emptyPresetDraft(), {
    name: '',
    titleTemplate: '',
    gradingPeriod: '',
    categoryComponent: '',
    categoryName: '',
    maxScore: '',
    transmutationMode: 'default',
    instructions: '',
  });

  for (const transmutationEnabled of [true, false, null] as const) {
    const preset = makePreset({ transmutationEnabled });
    const draft = presetToDraft(preset);
    assert.equal(
      draft.transmutationMode,
      transmutationEnabled === true ? 'on' : transmutationEnabled === false ? 'off' : 'default',
    );
    const roundTripped = draftToPresetInput(draft);
    assert.deepEqual(roundTripped, {
      name: preset.name,
      titleTemplate: preset.titleTemplate,
      gradingPeriod: preset.gradingPeriod,
      categoryComponent: preset.categoryComponent,
      categoryName: preset.categoryName,
      maxScore: preset.maxScore,
      transmutationEnabled,
      instructions: preset.instructions,
    });
  }

  // Blank optional fields convert to null on draftToPresetInput.
  assert.deepEqual(draftToPresetInput({ ...emptyPresetDraft(), name: '  Bare Preset  ' }), {
    name: 'Bare Preset',
    titleTemplate: null,
    gradingPeriod: null,
    categoryComponent: null,
    categoryName: null,
    maxScore: null,
    transmutationEnabled: null,
    instructions: null,
  });
});
