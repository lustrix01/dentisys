import type {
  AssessmentPreset,
  AssessmentPresetInput,
  FacultyGradingConfiguration,
  GradingComponentEnum,
  GradingSourceKindEnum,
} from '../../services/apiClient';

export const ASSESSMENT_PRESET_LIMIT = 30;

export interface PresetDraft {
  name: string;
  titleTemplate: string;
  gradingPeriod: '' | 'Midterm' | 'Final';
  categoryComponent: '' | 'Lecture' | 'Laboratory';
  categoryName: string;
  maxScore: string;
  transmutationMode: 'default' | 'on' | 'off';
  instructions: string;
}

export interface PresetValidationDraft {
  name: string;
  titleTemplate?: string | null;
  gradingPeriod?: 'Midterm' | 'Final' | '' | null;
  categoryComponent?: 'Lecture' | 'Laboratory' | '' | null;
  categoryName?: string | null;
  maxScore?: string | number | null;
  transmutationEnabled?: boolean | null;
  instructions?: string | null;
}

export type PresetFieldErrors = Partial<
  Record<
    | 'name'
    | 'titleTemplate'
    | 'gradingPeriod'
    | 'categoryComponent'
    | 'categoryName'
    | 'maxScore'
    | 'transmutationEnabled'
    | 'instructions'
    | 'limit',
    string
  >
>;

export interface EligibleGradingCategory {
  id?: number | null;
  name: string;
  weight: string;
  gradingPeriod?: 'Midterm' | 'Final' | null;
  sourceKind?: GradingSourceKindEnum | null;
  component?: GradingComponentEnum | null;
}

export interface CategoryMatchResult<T extends EligibleGradingCategory = EligibleGradingCategory> {
  matchedCategory: T | null;
  mismatchNotice: string | null;
}

export interface AutoNumberAssessmentRef {
  classId: string | number;
  gradingPeriod: 'Midterm' | 'Final';
  status: string;
  title: string;
}

export function emptyPresetDraft(): PresetDraft {
  return {
    name: '',
    titleTemplate: '',
    gradingPeriod: '',
    categoryComponent: '',
    categoryName: '',
    maxScore: '',
    transmutationMode: 'default',
    instructions: '',
  };
}

export function presetToDraft(preset: AssessmentPreset): PresetDraft {
  return {
    name: preset.name,
    titleTemplate: preset.titleTemplate ?? '',
    gradingPeriod: preset.gradingPeriod ?? '',
    categoryComponent: preset.categoryComponent ?? '',
    categoryName: preset.categoryName ?? '',
    maxScore: preset.maxScore !== null && preset.maxScore !== undefined ? String(preset.maxScore) : '',
    transmutationMode:
      preset.transmutationEnabled === true
        ? 'on'
        : preset.transmutationEnabled === false
          ? 'off'
          : 'default',
    instructions: preset.instructions ?? '',
  };
}

export function draftToPresetInput(draft: PresetDraft): AssessmentPresetInput {
  const trimOrNull = (value: string): string | null => {
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
  };
  const trimmedScore = draft.maxScore.trim();
  const parsedScore = /^\d+$/.test(trimmedScore) ? parseInt(trimmedScore, 10) : null;

  return {
    name: draft.name.trim(),
    titleTemplate: trimOrNull(draft.titleTemplate),
    gradingPeriod: draft.gradingPeriod === 'Midterm' || draft.gradingPeriod === 'Final' ? draft.gradingPeriod : null,
    categoryComponent:
      draft.categoryComponent === 'Lecture' || draft.categoryComponent === 'Laboratory'
        ? draft.categoryComponent
        : null,
    categoryName: trimOrNull(draft.categoryName),
    maxScore: parsedScore,
    transmutationEnabled:
      draft.transmutationMode === 'on' ? true : draft.transmutationMode === 'off' ? false : null,
    instructions: trimOrNull(draft.instructions),
  };
}

export function validatePresetDraft(
  draft: PresetValidationDraft,
  existingPresets: ReadonlyArray<Pick<AssessmentPreset, 'id' | 'name'>>,
  editingId?: string | null,
): PresetFieldErrors {
  const errors: PresetFieldErrors = {};

  if (!editingId && existingPresets.length >= ASSESSMENT_PRESET_LIMIT) {
    errors.limit = 'Maximum of 30 presets reached. Delete one before saving a new preset.';
  }

  const trimmedName = (draft.name ?? '').trim();
  if (trimmedName === '') {
    errors.name = 'Enter a preset name.';
  } else if (trimmedName.length > 80) {
    errors.name = 'Preset name must be 80 characters or fewer.';
  } else {
    const normalized = trimmedName.toLowerCase();
    const duplicate = existingPresets.some(
      (preset) =>
        String(preset.id) !== String(editingId ?? '') &&
        preset.name.trim().toLowerCase() === normalized,
    );
    if (duplicate) {
      errors.name = 'A preset with this name already exists. Choose another name.';
    }
  }

  const trimmedTitle = (draft.titleTemplate ?? '').trim();
  if (trimmedTitle.length > 255) {
    errors.titleTemplate = 'Default activity title must be 255 characters or fewer.';
  }

  const period = draft.gradingPeriod ?? '';
  if (period !== '' && period !== 'Midterm' && period !== 'Final') {
    errors.gradingPeriod = 'Choose Midterm or Final.';
  }

  const component = draft.categoryComponent ?? '';
  const trimmedCategoryName = (draft.categoryName ?? '').trim();
  const hasComponent = component !== '';
  const hasCategoryName = trimmedCategoryName !== '';

  if (hasComponent && component !== 'Lecture' && component !== 'Laboratory') {
    errors.categoryComponent = 'Choose Lecture or Laboratory.';
  } else if (!hasComponent && hasCategoryName) {
    errors.categoryComponent = 'Choose a category component when a category name is entered.';
  }

  if (hasComponent && !hasCategoryName) {
    errors.categoryName = 'Enter a category name when a category component is chosen.';
  } else if (trimmedCategoryName.length > 100) {
    errors.categoryName = 'Category name must be 100 characters or fewer.';
  }

  if (draft.maxScore !== null && draft.maxScore !== undefined) {
    if (typeof draft.maxScore === 'number') {
      if (!Number.isInteger(draft.maxScore) || draft.maxScore < 1 || draft.maxScore > 9999) {
        errors.maxScore = 'Maximum score must be a whole number from 1 to 9,999.';
      }
    } else {
      const trimmedScore = draft.maxScore.trim();
      if (trimmedScore !== '') {
        if (!/^\d+$/.test(trimmedScore)) {
          errors.maxScore = 'Maximum score must be a whole number from 1 to 9,999.';
        } else {
          const parsed = parseInt(trimmedScore, 10);
          if (parsed < 1 || parsed > 9999) {
            errors.maxScore = 'Maximum score must be a whole number from 1 to 9,999.';
          }
        }
      }
    }
  }

  if (draft.instructions !== null && draft.instructions !== undefined && draft.instructions.length > 2000) {
    errors.instructions = 'Instructions must be 2000 characters or fewer.';
  }

  return errors;
}

function singularizeWord(word: string): string {
  if (word.length <= 2) return word;
  if (word.endsWith('quizzes')) return `${word.slice(0, -3)}`;
  if (word.endsWith('ies') && word.length > 3) return `${word.slice(0, -3)}y`;
  if (/(?:ch|sh|x|z|ss)es$/.test(word) && word.length > 3) return word.slice(0, -2);
  if (word.endsWith('s') && !word.endsWith('ss') && !word.endsWith('us') && !word.endsWith('is')) {
    return word.slice(0, -1);
  }
  return word;
}

export function normalizeCategoryName(name: string): string {
  const cleaned = name.trim().toLowerCase().replace(/\s+/g, ' ');
  if (cleaned === '') return '';
  return cleaned
    .split(' ')
    .map(singularizeWord)
    .join(' ');
}

export function eligibleCategoriesForPeriod(
  modalConfig: Pick<FacultyGradingConfiguration, 'categories'> | null | undefined,
  period: 'Midterm' | 'Final',
): EligibleGradingCategory[] {
  if (!modalConfig || !Array.isArray(modalConfig.categories)) return [];
  return modalConfig.categories
    .filter((c) => (c.gradingPeriod === period || !c.gradingPeriod) && c.sourceKind !== 'attendance')
    .map((c) => ({
      id: c.id,
      name: c.name,
      weight: String(c.weight),
      gradingPeriod: c.gradingPeriod,
      sourceKind: c.sourceKind,
      component: c.component,
    }));
}

export function matchPresetCategory<T extends EligibleGradingCategory>(
  preset: Pick<AssessmentPreset, 'categoryComponent' | 'categoryName'>,
  categories: ReadonlyArray<T>,
  componentMode: 'combined' | 'lecture_laboratory' | 'lecture' = 'combined',
): CategoryMatchResult<T> {
  if (!preset.categoryComponent || !preset.categoryName) {
    return { matchedCategory: null, mismatchNotice: null };
  }

  const mismatchNotice = `Category "${preset.categoryComponent} · ${preset.categoryName}" is not in this course's grade weights. Choose a category below.`;

  if (preset.categoryComponent === 'Laboratory' && componentMode !== 'lecture_laboratory') {
    return { matchedCategory: null, mismatchNotice };
  }

  const targetComponent = preset.categoryComponent;
  const targetExact = preset.categoryName.trim().toLowerCase();
  const targetNormalized = normalizeCategoryName(preset.categoryName);

  const componentMatches = (cat: T): boolean => {
    const normalizedComponent = cat.component ?? 'Lecture';
    return normalizedComponent === targetComponent;
  };

  const exactMatch = categories.find(
    (cat) => componentMatches(cat) && cat.name.trim().toLowerCase() === targetExact,
  );
  if (exactMatch) {
    return { matchedCategory: exactMatch, mismatchNotice: null };
  }

  const normalizedMatch = categories.find(
    (cat) => componentMatches(cat) && normalizeCategoryName(cat.name) === targetNormalized,
  );
  if (normalizedMatch) {
    return { matchedCategory: normalizedMatch, mismatchNotice: null };
  }

  return { matchedCategory: null, mismatchNotice };
}

export function computeAutoNumberedTitle(
  titleTemplate: string,
  existingAssessments: ReadonlyArray<AutoNumberAssessmentRef>,
  classId: string | number,
  targetPeriod: 'Midterm' | 'Final',
): string {
  const base = titleTemplate.trim();
  if (base === '') return '';
  if (/\s+\d+$/.test(base)) return base;

  const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const exactRegex = new RegExp(`^${escaped}$`, 'i');
  const numberedRegex = new RegExp(`^${escaped}\\s+(\\d+)$`, 'i');

  let maxNum = 0;
  for (const assessment of existingAssessments) {
    if (String(assessment.classId) !== String(classId)) continue;
    if (assessment.gradingPeriod !== targetPeriod) continue;
    if (assessment.status === 'Archived') continue;

    const title = assessment.title.trim();
    if (exactRegex.test(title)) {
      if (1 > maxNum) maxNum = 1;
      continue;
    }
    const match = numberedRegex.exec(title);
    if (match) {
      const parsed = parseInt(match[1], 10);
      if (!Number.isNaN(parsed) && parsed > maxNum) {
        maxNum = parsed;
      }
    }
  }

  return `${base} ${maxNum + 1}`;
}

export function formatPresetOptionLabel(
  preset: Pick<AssessmentPreset, 'name' | 'categoryComponent' | 'categoryName' | 'gradingPeriod' | 'maxScore'>,
): string {
  let label = preset.name;
  if (preset.categoryComponent && preset.categoryName) {
    label += ` — ${preset.categoryComponent} · ${preset.categoryName}`;
  } else if (preset.gradingPeriod) {
    label += ` — ${preset.gradingPeriod}`;
  }
  if (preset.maxScore !== null && preset.maxScore !== undefined) {
    label += ` · ${preset.maxScore} pts`;
  }
  return label;
}
