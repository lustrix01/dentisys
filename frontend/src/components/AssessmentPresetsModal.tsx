import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Bookmark,
  Edit,
  Info,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { Modal } from './Modal';
import { requestConfirmation, showFeedback } from './FeedbackCenter';
import {
  createFacultyAssessmentPreset,
  deleteFacultyAssessmentPreset,
  updateFacultyAssessmentPreset,
  type AssessmentPreset,
} from '../services/apiClient';
import { apiFieldErrors } from '../utils/apiFieldErrors';
import {
  ASSESSMENT_PRESET_LIMIT,
  draftToPresetInput,
  emptyPresetDraft,
  presetToDraft,
  validatePresetDraft,
  type PresetDraft,
  type PresetFieldErrors,
} from '../pages/faculty/assessmentPresets';

export interface AssessmentPresetsModalProps {
  isOpen: boolean;
  onClose: () => void;
  presets: AssessmentPreset[];
  status: 'idle' | 'loading' | 'loaded' | 'error';
  error: string | null;
  onRetry: () => void;
  onPresetsChange: (updater: (prev: AssessmentPreset[]) => AssessmentPreset[]) => void;
  onPresetDeleted?: (presetId: string) => void;
}

const inputBaseCls =
  'w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-clinical-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100';
const inputErrorCls =
  'w-full min-w-0 rounded-xl border border-rose-300 bg-rose-50/60 px-3.5 py-2 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-rose-500 dark:border-rose-700 dark:bg-rose-950/30 dark:text-slate-100';
const labelCls = 'block text-xs font-semibold text-slate-700 dark:text-slate-300';

export const AssessmentPresetsModal: React.FC<AssessmentPresetsModalProps> = ({
  isOpen,
  onClose,
  presets,
  status,
  error,
  onRetry,
  onPresetsChange,
  onPresetDeleted,
}) => {
  const [view, setView] = useState<'list' | 'form'>('list');
  const [editingPreset, setEditingPreset] = useState<AssessmentPreset | null>(null);
  const [draft, setDraft] = useState<PresetDraft>(() => emptyPresetDraft());
  const [fieldErrors, setFieldErrors] = useState<PresetFieldErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const newPresetButtonRef = useRef<HTMLButtonElement>(null);
  const listContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) {
      setView('list');
      setEditingPreset(null);
      setDraft(emptyPresetDraft());
      setFieldErrors({});
      setSubmitError(null);
      setSaving(false);
      setDeletingId(null);
    }
  }, [isOpen]);

  const atLimit = presets.length >= ASSESSMENT_PRESET_LIMIT;

  const openCreateView = () => {
    setEditingPreset(null);
    setDraft(emptyPresetDraft());
    setFieldErrors({});
    setSubmitError(null);
    setView('form');
  };

  const openEditView = (preset: AssessmentPreset) => {
    setEditingPreset(preset);
    setDraft(presetToDraft(preset));
    setFieldErrors({});
    setSubmitError(null);
    setView('form');
  };

  const returnToList = () => {
    setView('list');
    setEditingPreset(null);
    setFieldErrors({});
    setSubmitError(null);
  };

  const updateField = <K extends keyof PresetDraft>(key: K, value: PresetDraft[K]) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
    setFieldErrors((prev) => {
      if (!prev[key as keyof PresetFieldErrors] && key !== 'categoryComponent' && key !== 'categoryName') {
        return prev;
      }
      const next = { ...prev };
      delete next[key as keyof PresetFieldErrors];
      if (key === 'categoryComponent' || key === 'categoryName') {
        delete next.categoryComponent;
        delete next.categoryName;
      }
      return next;
    });
    if (submitError) setSubmitError(null);
  };

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    const validationErrors = validatePresetDraft(
      {
        name: draft.name,
        titleTemplate: draft.titleTemplate,
        gradingPeriod: draft.gradingPeriod,
        categoryComponent: draft.categoryComponent,
        categoryName: draft.categoryName,
        maxScore: draft.maxScore,
        instructions: draft.instructions,
      },
      presets,
      editingPreset?.id ?? null,
    );

    if (Object.keys(validationErrors).length > 0) {
      setFieldErrors(validationErrors);
      if (validationErrors.limit) {
        setSubmitError(validationErrors.limit);
      }
      return;
    }

    setSaving(true);
    setSubmitError(null);
    setFieldErrors({});

    try {
      const payload = draftToPresetInput(draft);
      if (editingPreset) {
        const res = await updateFacultyAssessmentPreset(editingPreset.id, payload);
        onPresetsChange((prev) => [
          res.preset,
          ...prev.filter((item) => item.id !== res.preset.id),
        ]);
        showFeedback(`Updated preset "${res.preset.name}".`, 'success');
      } else {
        const res = await createFacultyAssessmentPreset(payload);
        onPresetsChange((prev) => [
          res.preset,
          ...prev.filter((item) => item.id !== res.preset.id),
        ]);
        showFeedback(`Saved preset "${res.preset.name}".`, 'success');
      }
      returnToList();
    } catch (err) {
      const serverFields = apiFieldErrors(err);
      if (Object.keys(serverFields).length > 0) {
        setFieldErrors(serverFields as PresetFieldErrors);
      }
      setSubmitError(err instanceof Error ? err.message : 'Could not save assessment preset.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (preset: AssessmentPreset) => {
    const confirmed = await requestConfirmation(
      `Delete preset "${preset.name}"? Existing assessments will not be changed.`,
      'Delete assessment preset',
      'Delete preset',
    );
    if (!confirmed) {
      window.requestAnimationFrame(() => {
        newPresetButtonRef.current?.focus();
      });
      return;
    }

    setDeletingId(preset.id);
    try {
      await deleteFacultyAssessmentPreset(preset.id);
      onPresetsChange((prev) => prev.filter((item) => item.id !== preset.id));
      onPresetDeleted?.(preset.id);
      showFeedback(`Deleted preset "${preset.name}".`, 'success');
    } catch (err) {
      showFeedback(
        err instanceof Error ? err.message : 'Could not delete assessment preset.',
        'error',
      );
    } finally {
      setDeletingId(null);
      window.requestAnimationFrame(() => {
        if (newPresetButtonRef.current && !newPresetButtonRef.current.disabled) {
          newPresetButtonRef.current.focus();
        } else {
          listContainerRef.current?.focus();
        }
      });
    }
  };

  const renderFieldError = (key: keyof PresetFieldErrors) => {
    const message = fieldErrors[key];
    if (!message) return null;
    return (
      <p id={`preset-err-${key}`} role="alert" className="mt-1 text-xs font-medium text-rose-600 dark:text-rose-400">
        {message}
      </p>
    );
  };

  const formatTransmutationTag = (value: boolean | null): string => {
    if (value === true) return 'Transmutation on';
    if (value === false) return 'Transmutation off';
    return 'Default transmutation';
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="md" fullScreenOnMobile title="Assessment Presets">
      {view === 'list' ? (
        <div ref={listContainerRef} tabIndex={-1} className="space-y-4 outline-none min-w-0">
          <div className="rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 flex items-start gap-3">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-clinical-600 dark:text-clinical-400" aria-hidden="true" />
            <span>Personal templates saved to your account. Existing assessments are never changed.</span>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400 tabular-nums">
              {presets.length} of {ASSESSMENT_PRESET_LIMIT} presets
            </p>
            <button
              ref={newPresetButtonRef}
              type="button"
              onClick={openCreateView}
              disabled={atLimit || status === 'loading'}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-clinical-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-clinical-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              New preset
            </button>
          </div>

          {atLimit && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
              Maximum of 30 presets reached. Delete one before saving a new preset.
            </div>
          )}

          {status === 'loading' && presets.length === 0 && (
            <div
              role="status"
              className="rounded-2xl border border-slate-200 bg-white p-12 text-center text-sm font-semibold text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400"
            >
              Loading assessment presets...
            </div>
          )}

          {status === 'error' && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200 flex items-start justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" aria-hidden="true" />
                <div className="min-w-0 space-y-0.5">
                  <p className="font-semibold">Could not load assessment presets. Select Retry.</p>
                  {error && <p className="text-rose-700/90 dark:text-rose-300/90 break-words">{error}</p>}
                </div>
              </div>
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Retry
              </button>
            </div>
          )}

          {status === 'loaded' && presets.length === 0 && (
            <div className="rounded-2xl border border-slate-200 bg-white px-6 py-10 text-center dark:border-slate-800 dark:bg-slate-900">
              <Bookmark className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" aria-hidden="true" />
              <h4 className="mt-3 text-sm font-semibold text-slate-800 dark:text-slate-100">
                No assessment presets yet
              </h4>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Save reusable defaults for title, grading period, category, score, and instructions.
              </p>
              <div className="mt-4 flex justify-center">
                <button
                  type="button"
                  onClick={openCreateView}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-clinical-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-clinical-700"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  New preset
                </button>
              </div>
            </div>
          )}

          {presets.length > 0 && (
            <ul className="space-y-2.5" aria-label="Saved assessment presets">
              {presets.map((preset) => (
                <li
                  key={preset.id}
                  className="rounded-2xl border border-slate-200/90 border-l-[3px] border-l-clinical-500/80 bg-white p-3.5 shadow-2xs dark:border-slate-800 dark:border-l-clinical-400/70 dark:bg-slate-900"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <p className="text-sm font-semibold text-slate-800 dark:text-slate-100 break-words">
                        {preset.name}
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300">
                        {preset.titleTemplate && (
                          <span className="inline-flex max-w-full items-center rounded-md bg-slate-100 px-2 py-0.5 font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-200 break-words">
                            Title: {preset.titleTemplate}
                          </span>
                        )}
                        {preset.gradingPeriod && (
                          <span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                            {preset.gradingPeriod}
                          </span>
                        )}
                        {preset.categoryComponent && preset.categoryName && (
                          <span className="inline-flex max-w-full items-center rounded-md bg-clinical-50 px-2 py-0.5 font-medium text-clinical-800 dark:bg-clinical-950/50 dark:text-clinical-300 break-words">
                            {preset.categoryComponent} · {preset.categoryName}
                          </span>
                        )}
                        {preset.maxScore !== null && (
                          <span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 font-medium tabular-nums text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                            {preset.maxScore} pts
                          </span>
                        )}
                        <span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                          {formatTransmutationTag(preset.transmutationEnabled)}
                        </span>
                      </div>
                      {preset.instructions && (
                        <p className="text-xs text-slate-500 dark:text-slate-400 line-clamp-2 break-words">
                          {preset.instructions}
                        </p>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => openEditView(preset)}
                        disabled={deletingId === preset.id}
                        aria-label={`Edit ${preset.name}`}
                        title="Edit preset"
                        className="inline-flex h-9 w-9 sm:h-8 sm:w-8 items-center justify-center rounded-lg border border-slate-200/80 bg-slate-100 text-slate-600 transition-colors hover:border-slate-300 hover:bg-slate-200 dark:border-slate-700/80 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-slate-600 dark:hover:bg-slate-700 disabled:opacity-40"
                      >
                        <Edit className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(preset)}
                        disabled={deletingId === preset.id}
                        aria-label={`Delete ${preset.name}`}
                        title="Delete preset"
                        className="inline-flex h-9 w-9 sm:h-8 sm:w-8 items-center justify-center rounded-lg border border-slate-200/80 bg-slate-100 text-slate-600 transition-colors hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600 dark:border-slate-700/80 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-rose-800 dark:hover:bg-rose-950/40 dark:hover:text-rose-400 disabled:opacity-40"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <form onSubmit={handleSave} noValidate className="space-y-4 min-w-0">
          <div className="flex items-center justify-between gap-2 pb-1">
            <h4 className="text-sm font-semibold text-slate-800 dark:text-slate-100">
              {editingPreset ? 'Edit assessment preset' : 'New assessment preset'}
            </h4>
          </div>

          {submitError && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200 flex items-start gap-2.5"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" aria-hidden="true" />
              <span className="break-words">{submitError}</span>
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor="preset-name" className={labelCls}>
              Preset Name
            </label>
            <input
              id="preset-name"
              type="text"
              maxLength={80}
              value={draft.name}
              onChange={(e) => updateField('name', e.target.value)}
              placeholder="e.g. Weekly lecture quiz"
              aria-invalid={Boolean(fieldErrors.name)}
              aria-describedby={fieldErrors.name ? 'preset-err-name' : undefined}
              className={fieldErrors.name ? inputErrorCls : inputBaseCls}
            />
            {renderFieldError('name')}
          </div>

          <div className="space-y-1.5">
            <label htmlFor="preset-title-template" className={labelCls}>
              Default Activity Title (optional)
            </label>
            <input
              id="preset-title-template"
              type="text"
              maxLength={255}
              value={draft.titleTemplate}
              onChange={(e) => updateField('titleTemplate', e.target.value)}
              placeholder="e.g. Quiz"
              aria-invalid={Boolean(fieldErrors.titleTemplate)}
              aria-describedby={fieldErrors.titleTemplate ? 'preset-err-titleTemplate' : undefined}
              className={fieldErrors.titleTemplate ? inputErrorCls : inputBaseCls}
            />
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Optional. Automatically numbers within the active class and grading period unless it already ends with a number.
            </p>
            {renderFieldError('titleTemplate')}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1.5">
              <label htmlFor="preset-grading-period" className={labelCls}>
                Grading Period
              </label>
              <select
                id="preset-grading-period"
                value={draft.gradingPeriod}
                onChange={(e) => updateField('gradingPeriod', e.target.value as PresetDraft['gradingPeriod'])}
                aria-invalid={Boolean(fieldErrors.gradingPeriod)}
                aria-describedby={fieldErrors.gradingPeriod ? 'preset-err-gradingPeriod' : undefined}
                className={fieldErrors.gradingPeriod ? inputErrorCls : inputBaseCls}
              >
                <option value="">Keep current period</option>
                <option value="Midterm">Midterm</option>
                <option value="Final">Final</option>
              </select>
              {renderFieldError('gradingPeriod')}
            </div>

            <div className="space-y-1.5">
              <label htmlFor="preset-max-score" className={labelCls}>
                Maximum Score (points)
              </label>
              <input
                id="preset-max-score"
                type="number"
                min={1}
                max={9999}
                step={1}
                value={draft.maxScore}
                onChange={(e) => updateField('maxScore', e.target.value)}
                placeholder="e.g. 50"
                aria-invalid={Boolean(fieldErrors.maxScore)}
                aria-describedby={fieldErrors.maxScore ? 'preset-err-maxScore' : undefined}
                className={fieldErrors.maxScore ? inputErrorCls : inputBaseCls}
              />
              {renderFieldError('maxScore')}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1.5">
              <label htmlFor="preset-category-component" className={labelCls}>
                Category Component (optional)
              </label>
              <select
                id="preset-category-component"
                value={draft.categoryComponent}
                onChange={(e) =>
                  updateField('categoryComponent', e.target.value as PresetDraft['categoryComponent'])
                }
                aria-invalid={Boolean(fieldErrors.categoryComponent)}
                aria-describedby={fieldErrors.categoryComponent ? 'preset-err-categoryComponent' : undefined}
                className={fieldErrors.categoryComponent ? inputErrorCls : inputBaseCls}
              >
                <option value="">Not set</option>
                <option value="Lecture">Lecture</option>
                <option value="Laboratory">Laboratory</option>
              </select>
              {renderFieldError('categoryComponent')}
            </div>

            <div className="space-y-1.5">
              <label htmlFor="preset-category-name" className={labelCls}>
                Category Name (optional)
              </label>
              <input
                id="preset-category-name"
                type="text"
                maxLength={100}
                value={draft.categoryName}
                onChange={(e) => updateField('categoryName', e.target.value)}
                placeholder="e.g. Quiz"
                aria-invalid={Boolean(fieldErrors.categoryName)}
                aria-describedby={fieldErrors.categoryName ? 'preset-err-categoryName' : undefined}
                className={fieldErrors.categoryName ? inputErrorCls : inputBaseCls}
              />
              {renderFieldError('categoryName')}
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="preset-transmutation" className={labelCls}>
              Transmutation
            </label>
            <select
              id="preset-transmutation"
              value={draft.transmutationMode}
              onChange={(e) =>
                updateField('transmutationMode', e.target.value as PresetDraft['transmutationMode'])
              }
              className={inputBaseCls}
            >
              <option value="default">Follow category default</option>
              <option value="on">On</option>
              <option value="off">Off</option>
            </select>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="preset-instructions" className={labelCls}>
                Instructions (optional)
              </label>
              <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                {draft.instructions.length}/2000
              </span>
            </div>
            <textarea
              id="preset-instructions"
              rows={3}
              maxLength={2000}
              value={draft.instructions}
              onChange={(e) => updateField('instructions', e.target.value)}
              placeholder="Optional activity instructions"
              aria-invalid={Boolean(fieldErrors.instructions)}
              aria-describedby={fieldErrors.instructions ? 'preset-err-instructions' : undefined}
              className={`${fieldErrors.instructions ? inputErrorCls : inputBaseCls} resize-y`}
            />
            {renderFieldError('instructions')}
          </div>

          <div className="flex items-center justify-end gap-2.5 border-t border-slate-100 pt-4 dark:border-slate-800">
            <button
              type="button"
              onClick={returnToList}
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 disabled:opacity-50"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              Back
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-xl bg-clinical-600 px-4 py-2 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-clinical-700 disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save preset'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
};
