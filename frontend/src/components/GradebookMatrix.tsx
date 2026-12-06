import React, { useEffect, useMemo, useState } from 'react';
import {
  FacultyAssessmentStep,
  FacultyGradeComputeResult,
  FacultyGradingCategoryItem,
  FacultyGradingConfiguration,
  FacultyPeriodBreakdown,
  getFacultyGradingConfigApi,
  previewFacultyGradesApi,
} from '../services/apiClient';
import { Search, X } from 'lucide-react';
import { percentageToGWA } from '../utils/gradeHelper';
import GradeValue from './GradeValue';
import { clearMatrixDraft, matrixDraftKey, matrixDraftRestoreCells, readMatrixDraft } from '../utils/matrixDraft';
import { sheetName } from '../utils/officialGradeSheetExport';
import { NamesToggle, StudentName } from './NamePrivacyToggle';

interface MatrixStudent {
  id: string;
  studentId: string;
  name: string;
  firstName?: string | null;
  middleName?: string | null;
  lastName?: string;
  suffix?: string | null;
}

interface MatrixAssessment {
  id: string;
  title: string;
  maxScore: number;
  gradingCategoryId?: string | number | null;
  gradingPeriod?: 'Midterm' | 'Final' | null;
  dueDate?: string | null;
}

interface GradebookMatrixProps {
  classId: string;
  /** Signed-in user id; the tab draft of unsaved scores is kept per user and class. */
  draftUserId?: string | number;
  offering: { courseId: number; semester: string; schoolYear: string } | null;
  students: MatrixStudent[];
  assessments: MatrixAssessment[];
  scores: Record<string, Record<string, string>>;
  /** Emptied cells (studentId|assessmentId) whose stored score is deleted only by a manual save. */
  pendingClearKeys?: Set<string>;
  onScoreChange: (studentId: string, assessmentId: string, value: string) => void;
  onScoreBlur?: (studentId: string, assessmentId: string) => void;
  isValidScore: (value: string, maxScore: number) => boolean;
  /** Changes after each save so the calculated columns are fetched again. */
  refreshKey: number;
}

type PeriodKey = 'midterm' | 'final';

interface CategoryGroup {
  category: FacultyGradingCategoryItem;
  assessments: MatrixAssessment[];
}

interface ComponentGroup {
  componentKey: 'lecture' | 'laboratory' | 'other' | 'all';
  label: string;
  weight?: number;
  categories: CategoryGroup[];
}

const COMPUTATION_KEY = 'dentisys_matrix_show_computation';

const PERIODS: Array<{ key: PeriodKey; label: string; totalLabel: string; name: 'Midterm' | 'Final' }> = [
  { key: 'midterm', label: 'Midterm', totalLabel: 'Total Midterm', name: 'Midterm' },
  { key: 'final', label: 'Tentative Final Grade', totalLabel: 'Tentative Final', name: 'Final' },
];

const format = (value: number | null | undefined, digits = 2) =>
  typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : '—';

const weightLabel = (weight: number | string) => `${Number(weight)}%`;

/**
 * Class-record grading matrix: Student info, then Midterm and Tentative Final
 * grouped by component (Lecture / Laboratory) and saved Grade Weights categories.
 */
export const GradebookMatrix: React.FC<GradebookMatrixProps> = ({
  classId, draftUserId, offering, students, assessments, scores, pendingClearKeys, onScoreChange, onScoreBlur, isValidScore, refreshKey,
}) => {
  const [config, setConfig] = useState<FacultyGradingConfiguration | null>(null);
  const [configLoaded, setConfigLoaded] = useState(false);
  const [results, setResults] = useState<Record<string, FacultyGradeComputeResult>>({});
  const [computeNotice, setComputeNotice] = useState<string | null>(null);

  // Filters state
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedStudentId, setSelectedStudentId] = useState<string | null>(null);
  const [pinBoth, setPinBoth] = useState(false);
  const [periodFilter, setPeriodFilter] = useState<'all' | 'midterm' | 'final'>('all');
  const [componentFilter, setComponentFilter] = useState<'all' | 'lecture' | 'laboratory'>('all');

  useEffect(() => {
    setSelectedStudentId(null);
  }, [classId]);

  const handleRowClick = (studentId: string, event: React.MouseEvent<HTMLTableRowElement>) => {
    if ((event.target as HTMLElement | null)?.closest('input, button, a, select, textarea')) return;
    setSelectedStudentId(current => (current === studentId ? null : studentId));
  };
  // GRA-03: computation columns at every width, remembered per browser.
  const [showComputation, setShowComputation] = useState(() => {
    try { return localStorage.getItem(COMPUTATION_KEY) === '1'; } catch { return false; }
  });
  const flow = showComputation;
  const toggleComputation = () => {
    const next = !showComputation;
    setShowComputation(next);
    try { localStorage.setItem(COMPUTATION_KEY, next ? '1' : '0'); } catch { /* storage unavailable */ }
  };

  // Unsaved scores kept in this tab from an earlier session. The draft is read once when the matrix
  // opens (before new typing); the offer is recomputed as scores arrive, so late-loading scores count.
  const draftKey = draftUserId !== undefined && classId ? matrixDraftKey(draftUserId, classId) : null;
  const [draftSnapshot, setDraftSnapshot] = useState<Record<string, string>>({});
  useEffect(() => { setDraftSnapshot(draftKey ? readMatrixDraft(draftKey) : {}); }, [draftKey]);
  const draftOffer = useMemo(
    () => (Object.keys(draftSnapshot).length === 0 || !students.some(student => scores[student.id])
      ? []
      : matrixDraftRestoreCells(draftSnapshot, scores, assessments.map(a => a.id))),
    [draftSnapshot, students, assessments, scores],
  );
  const restoreDraft = () => {
    draftOffer.forEach(cell => onScoreChange(cell.studentId, cell.assessmentId, cell.value));
    setDraftSnapshot({});
  };
  const discardDraft = () => {
    if (draftKey) clearMatrixDraft(draftKey);
    setDraftSnapshot({});
  };

  const offeringKey = offering ? `${offering.courseId}|${offering.semester}|${offering.schoolYear}` : '';
  useEffect(() => {
    let active = true;
    if (!config) {
      setConfigLoaded(false);
    }
    if (!offering) {
      setConfig(null);
      setConfigLoaded(true);
      return () => { active = false; };
    }
    getFacultyGradingConfigApi({ courseId: offering.courseId, semester: offering.semester, schoolYear: offering.schoolYear })
      .then(response => { if (active) setConfig(response.configuration ?? null); })
      .catch(() => { if (active) setConfig(null); })
      .finally(() => { if (active) setConfigLoaded(true); });
    return () => { active = false; };
  }, [offeringKey]);

  useEffect(() => {
    let active = true;
    if (!classId) return () => { active = false; };
    setComputeNotice(null);
    previewFacultyGradesApi(classId)
      .then(response => {
        if (!active) return;
        const byStudent: Record<string, FacultyGradeComputeResult> = {};
        for (const result of response.results ?? []) byStudent[String(result.studentId)] = result;
        setResults(byStudent);
      })
      .catch(error => {
        if (!active) return;
        setResults({});
        setComputeNotice(error instanceof Error ? error.message : 'Calculated columns are unavailable.');
      });
    return () => { active = false; };
  }, [classId, refreshKey]);

  const periodMode = config?.schemaMode === 'periods'
    && (config.midtermCategories?.length ?? 0) + (config.finalCategories?.length ?? 0) > 0;

  const periodData = useMemo(() => {
    const byPeriod: Record<PeriodKey, ComponentGroup[]> = { midterm: [], final: [] };
    if (!periodMode || !config) return byPeriod;

    const lectureWeight = config.componentWeights?.lecture ?? 60;
    const labWeight = config.componentWeights?.laboratory ?? 40;

    for (const period of PERIODS) {
      const allCategories = [...(period.key === 'midterm' ? config.midtermCategories ?? [] : config.finalCategories ?? [])]
        .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));

      const toGroup = (cat: FacultyGradingCategoryItem): CategoryGroup => ({
        category: cat,
        assessments: cat.sourceKind === 'attendance'
          ? []
          : assessments
            .filter(a => String(a.gradingCategoryId ?? '') === String(cat.id ?? '') && (a.gradingPeriod ?? 'Midterm') === period.name)
            .sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? '') || a.title.localeCompare(b.title)),
      });

      // Single-list configs have no Lecture/Laboratory split: leave every group empty so they fall into 'all'.
      const split = config.componentMode === 'lecture_laboratory';
      const lectureOnly = config.componentMode === 'lecture';
      const lectureCats = lectureOnly ? allCategories : !split ? [] : allCategories.filter(c => (c.component ?? 'Lecture').toLowerCase() === 'lecture');
      const labCats = !split ? [] : allCategories.filter(c => {
        const comp = (c.component ?? '').toLowerCase();
        return comp === 'laboratory' || comp === 'lab';
      });
      const otherCats = !split ? [] : allCategories.filter(c => {
        const comp = (c.component ?? '').toLowerCase();
        return comp !== 'lecture' && comp !== 'laboratory' && comp !== 'lab' && comp !== '';
      });

      const comps: ComponentGroup[] = [];
      if (lectureCats.length > 0) {
        comps.push({
          componentKey: 'lecture',
          label: 'Lecture',
          weight: lectureOnly ? undefined : lectureWeight,
          categories: lectureCats.map(toGroup),
        });
      }
      if (labCats.length > 0) {
        comps.push({
          componentKey: 'laboratory',
          label: 'Laboratory',
          weight: labWeight,
          categories: labCats.map(toGroup),
        });
      }
      if (otherCats.length > 0) {
        comps.push({
          componentKey: 'other',
          label: 'Other',
          weight: undefined,
          categories: otherCats.map(toGroup),
        });
      }
      if (comps.length === 0 && allCategories.length > 0) {
        comps.push({
          componentKey: 'all',
          label: 'Assessments',
          weight: undefined,
          categories: allCategories.map(toGroup),
        });
      }

      byPeriod[period.key] = comps;
    }
    return byPeriod;
  }, [assessments, config, periodMode]);

  const groupedIds = useMemo(() => {
    return new Set(
      PERIODS.flatMap(p =>
        (periodData[p.key] ?? []).flatMap(comp =>
          comp.categories.flatMap(g => g.assessments.map(a => a.id))
        )
      )
    );
  }, [periodData]);

  const ungrouped = useMemo(() => {
    return assessments.filter(a => !groupedIds.has(a.id));
  }, [assessments, groupedIds]);

  const getStudentLastName = (student: MatrixStudent): string => {
    if (student.lastName && student.lastName.trim()) return student.lastName.trim();
    const parts = student.name.trim().split(/\s+/);
    return parts.length > 0 ? parts[parts.length - 1] : student.name;
  };

  const formatStudentName = (student: MatrixStudent): string =>
    sheetName({
      name: student.name,
      firstName: student.firstName ?? undefined,
      middleName: student.middleName ?? undefined,
      lastName: student.lastName,
      suffix: student.suffix,
    });

  const filteredStudents = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    const list = !q
      ? students
      : students.filter(s =>
          s.name.toLowerCase().includes(q) ||
          formatStudentName(s).toLowerCase().includes(q) ||
          s.studentId.toLowerCase().includes(q)
        );
    return [...list].sort((a, b) => {
      const lastA = getStudentLastName(a).toLowerCase();
      const lastB = getStudentLastName(b).toLowerCase();
      const cmp = lastA.localeCompare(lastB);
      if (cmp !== 0) return cmp;
      return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    });
  }, [students, searchTerm]);

  const categoryColSpan = (group: CategoryGroup) => group.assessments.length * (flow ? 3 : 1) + 2;
  const componentColSpan = (comp: ComponentGroup) =>
    comp.categories.reduce((sum, g) => sum + categoryColSpan(g), 0) + (comp.componentKey !== 'all' ? 1 : 0);

  const componentPercentage = (studentId: string, key: PeriodKey, comp: ComponentGroup): string => {
    const pb = periodBreakdown(studentId, key);
    if (!pb) return '—';

    const compKey = comp.componentKey as 'lecture' | 'laboratory';
    if (pb.components && pb.components[compKey]) {
      const compEval = pb.components[compKey];
      // Server marked this component incomplete: show no value instead of summing partial contributions.
      return typeof compEval?.percentage === 'number' ? format(compEval.percentage, 2) : '—';
    }

    const categoryIds = new Set(comp.categories.map(c => String(c.category.id ?? '')));
    const relevantDetails = (pb.categories ?? []).filter(c => categoryIds.has(String(c.categoryId ?? '')));

    if (relevantDetails.length > 0) {
      const hasAnyContribution = relevantDetails.some(d => d.contribution !== undefined && d.contribution !== null);
      if (hasAnyContribution) {
        const totalPercent = relevantDetails.reduce((sum, d) => sum + (d.contribution ?? 0), 0);
        return format(totalPercent, 2);
      }
    }

    return '—';
  };

  const getVisibleComponents = (periodKey: PeriodKey) => {
    const comps = periodData[periodKey] ?? [];
    if (componentFilter === 'all' || config?.componentMode !== 'lecture_laboratory') return comps;
    return comps.filter(c => c.componentKey === componentFilter);
  };

  const periodColumnCount = (periodKey: PeriodKey) => {
    const comps = getVisibleComponents(periodKey);
    return comps.reduce((sum, c) => sum + componentColSpan(c), 0) + 2;
  };

  const periodEquivalentGrade = (percentage: number | null | undefined, period: 'Midterm' | 'Final' = 'Final'): string => {
    if (percentage === null || percentage === undefined || !Number.isFinite(percentage)) return '—';
    return format(percentageToGWA(percentage, period), 1);
  };

  const visiblePeriods = PERIODS.filter(p => periodFilter === 'all' || p.key === periodFilter);
  const showFinalGrade = periodMode && (periodFilter === 'all' || periodFilter === 'final');

  const periodBreakdown = (studentId: string, key: PeriodKey): FacultyPeriodBreakdown | null => {
    const result = results[studentId] as { periods?: Record<PeriodKey, FacultyPeriodBreakdown> } | undefined;
    return result?.periods?.[key] ?? null;
  };

  const lectureHover = (studentId: string) => {
    const mid = periodBreakdown(studentId, 'midterm')?.percentage;
    const fin = periodBreakdown(studentId, 'final')?.percentage;
    if (config?.componentMode !== 'lecture' || !config.termRatio || typeof mid !== 'number' || typeof fin !== 'number') return null;
    return { midterm: mid, final: fin, midtermShare: Number(config.termRatio.midterm), finalShare: Number(config.termRatio.final) };
  };

  const categoryCells = (studentId: string, key: PeriodKey, categoryId: number | null | undefined) => {
    const detail = periodBreakdown(studentId, key)?.categories.find(c => c.categoryId === categoryId);
    return detail
      ? { total: format(detail.earnedPoints, 2), weighted: format(detail.contribution, 2), title: `${detail.earnedPoints} of ${detail.possiblePoints}` }
      : { total: '—', weighted: '—', title: 'Not complete yet' };
  };

  const stepCells = (studentId: string, key: PeriodKey, assessment: MatrixAssessment) => {
    const step: FacultyAssessmentStep | undefined = periodBreakdown(studentId, key)?.assessmentSteps
      ?.find(s => String(s.assessmentId) === String(assessment.id));
    const raw = step?.rawPercentage;
    const effective = step?.effectivePercentage;
    let transmuted: React.ReactNode = '—';
    let title = step ? 'No score yet' : 'Not available yet';
    let extra = '';
    if (typeof raw === 'number') {
      if (step?.transmuted && step.attendanceStatus === 'absent') {
        transmuted = 'Absent (0)';
        title = 'Absent from the linked session → 0%';
        extra = ' text-rose-600 dark:text-rose-400 font-bold';
      } else if (typeof effective === 'number') {
        transmuted = format(effective, 2);
        title = step?.transmuted ? 'Transmuted percentage: % × 0.5 + 50' : 'Transmutation is off: same as the %';
      } else {
        title = 'Waiting for attendance';
      }
    }
    return (
      <React.Fragment key={`${assessment.id}-flow`}>
        <td className={`${computedCell} ${flowTint}`} title={typeof raw === 'number' ? 'Score ÷ maximum × 100' : title}>{format(raw, 2)}</td>
        <td className={`${computedCell} ${flowTint}${extra}`} title={title}>{transmuted}</td>
      </React.Fragment>
    );
  };

  const scoreInput = (student: MatrixStudent, assessment: MatrixAssessment, studentIndex: number) => {
    const value = scores[student.id]?.[assessment.id] ?? '';
    const valid = isValidScore(value, assessment.maxScore);
    const inputId = `matrix-score-${studentIndex}-${assessment.id}`;

    const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Enter' || e.key === 'ArrowDown') {
        e.preventDefault();
        const nextInput = document.getElementById(`matrix-score-${studentIndex + 1}-${assessment.id}`) as HTMLInputElement | null;
        if (nextInput) {
          nextInput.focus();
          nextInput.select();
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const prevInput = document.getElementById(`matrix-score-${studentIndex - 1}-${assessment.id}`) as HTMLInputElement | null;
        if (prevInput) {
          prevInput.focus();
          prevInput.select();
        }
      }
    };

    return (
      <td key={assessment.id} className="px-1.5 py-2 text-center">
        <input
          id={inputId}
          data-score-key={`${student.id}|${assessment.id}`}
          aria-invalid={!valid ? true : undefined}
          type="number"
          min="0"
          max={assessment.maxScore}
          placeholder={`0-${assessment.maxScore}`}
          aria-label={`${assessment.title} score for ${formatStudentName(student)}`}
          value={value}
          onChange={event => onScoreChange(student.id, assessment.id, event.target.value)}
          onBlur={() => onScoreBlur?.(student.id, assessment.id)}
          onKeyDown={handleKeyDown}
          title={pendingClearKeys?.has(`${student.id}|${assessment.id}`) ? 'Cleared — click Save to apply' : undefined}
          className={`w-16 px-1.5 py-1 rounded-lg border text-xs text-center font-bold focus:outline-none ${!valid
            ? 'border-rose-500 bg-rose-50/50 dark:border-rose-400 dark:bg-rose-950/30'
            : pendingClearKeys?.has(`${student.id}|${assessment.id}`)
              ? 'border-amber-400 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-600'
              : value === ''
              ? 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950'
              : 'border-clinical-500/30 bg-clinical-50/20'}`}
        />
      </td>
    );
  };

  const th = 'px-2 py-2 text-center border border-slate-200 dark:border-slate-800';
  // The student columns stay pinned at the left edge at every width (desktop: fixed 120/220 px columns).
  // Phones (below sm) pin only a narrower, wrapping name column so more assessment columns fit.
  const pinId = `max-xl:w-[104px] max-xl:min-w-[104px] max-xl:max-w-[104px] xl:w-[120px] xl:min-w-[120px] xl:max-w-[120px] ${pinBoth ? 'sm:sticky sm:left-0' : ''}`;
  const pinName = `max-xl:w-[140px] max-xl:min-w-[140px] max-xl:max-w-[140px] xl:w-[220px] xl:min-w-[220px] xl:max-w-[220px] max-sm:w-[112px] max-sm:min-w-[112px] max-sm:max-w-[112px] max-sm:px-2 break-words sticky ${pinBoth ? 'max-sm:left-0 sm:max-xl:left-[104px] xl:left-[120px]' : 'left-0'} shadow-[1px_0_0_#cbd5e1] dark:shadow-[1px_0_0_#334155]`;
  const pinHead = 'z-20 bg-slate-50 dark:bg-slate-900';
  const pinBody = 'z-[5] bg-white dark:bg-slate-900';
  const computedCell = 'px-2 py-2 text-center font-mono text-slate-600 dark:text-slate-300 bg-slate-50/70 dark:bg-slate-900/40';
  const flowTint = 'bg-amber-50/60 dark:bg-amber-950/20';
  const flowHead = 'bg-amber-50/70 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200';
  const totalCell = 'px-2 py-2 text-center font-mono font-bold text-slate-800 dark:text-slate-100 bg-slate-100 dark:bg-slate-800/60';

  if (!configLoaded) {
    return <div role="status" className="p-12 text-center text-sm font-semibold text-slate-500 dark:text-slate-400">Loading the grading matrix…</div>;
  }

  return (
    <div className="space-y-3">
      {/* Interactive Filters Bar */}
      <div className="space-y-2.5 px-5 py-3 bg-white dark:bg-slate-900 border-b dark:border-slate-800 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          {/* Student Search */}
          <div className="relative w-full sm:w-[280px] sm:shrink-0">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
            <input
              type="text"
              placeholder="Search student or Student No..."
              aria-label="Search students by name or Student Number"
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              className="w-full pl-8 pr-7 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-950 text-xs text-slate-800 dark:text-slate-200 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-clinical-500/20 focus:border-clinical-500"
            />
            {searchTerm && (
              <button
                type="button"
                onClick={() => setSearchTerm('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 dark:text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                title="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-x-3 gap-y-2 rounded-2xl bg-slate-50/70 p-2 dark:bg-slate-950/50">
          <div className="flex items-center gap-1.5 max-sm:hidden">
            <span className="text-[10px] font-bold tracking-wider text-slate-500 dark:text-slate-400">Keep visible while scrolling:</span>
            <div role="group" aria-label="Keep visible while scrolling" className="flex items-center gap-0.5 bg-slate-100 dark:bg-slate-800 p-0.5 rounded-xl border border-slate-200/60 dark:border-slate-700">
              {([['Name', false], ['Student No. and name', true]] as const).map(([label, both]) => (
                <button
                  key={label}
                  type="button"
                  aria-pressed={pinBoth === both}
                  onClick={() => setPinBoth(both)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all ${
                    pinBoth === both
                      ? 'bg-white dark:bg-slate-900 text-clinical-600 dark:text-clinical-400 shadow-2xs'
                      : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-300'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {periodMode && (
            <>
              {/* Period Filter */}
              <div className="flex items-center gap-1.5">
                <span className="text-[10px] font-bold tracking-wider text-slate-500 dark:text-slate-400">Period:</span>
                <div className="flex items-center gap-0.5 bg-slate-100 dark:bg-slate-800 p-0.5 rounded-xl border border-slate-200/60 dark:border-slate-700">
                  <button
                    type="button"
                    onClick={() => setPeriodFilter('all')}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all ${
                      periodFilter === 'all'
                        ? 'bg-white dark:bg-slate-900 text-clinical-600 dark:text-clinical-400 shadow-2xs'
                        : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-300'
                    }`}
                  >
                    All
                  </button>
                  <button
                    type="button"
                    onClick={() => setPeriodFilter('midterm')}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all ${
                      periodFilter === 'midterm'
                        ? 'bg-white dark:bg-slate-900 text-clinical-600 dark:text-clinical-400 shadow-2xs'
                        : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-300'
                    }`}
                  >
                    Midterm
                  </button>
                  <button
                    type="button"
                    onClick={() => setPeriodFilter('final')}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all ${
                      periodFilter === 'final'
                        ? 'bg-white dark:bg-slate-900 text-clinical-600 dark:text-clinical-400 shadow-2xs'
                        : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-300'
                    }`}
                  >
                    Finals
                  </button>
                </div>
              </div>

              {/* Component Filter */}
              {config?.componentMode === 'lecture_laboratory' && (
              <div className="flex items-center gap-1.5">
                <span className="text-[10px] font-bold tracking-wider text-slate-500 dark:text-slate-400">Component:</span>
                <div className="flex items-center gap-0.5 bg-slate-100 dark:bg-slate-800 p-0.5 rounded-xl border border-slate-200/60 dark:border-slate-700">
                  <button
                    type="button"
                    onClick={() => setComponentFilter('all')}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all ${
                      componentFilter === 'all'
                        ? 'bg-white dark:bg-slate-900 text-clinical-600 dark:text-clinical-400 shadow-2xs'
                        : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-300'
                    }`}
                  >
                    All
                  </button>
                  <button
                    type="button"
                    onClick={() => setComponentFilter('lecture')}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all ${
                      componentFilter === 'lecture'
                        ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-2xs'
                        : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-300'
                    }`}
                  >
                    Lecture
                  </button>
                  <button
                    type="button"
                    onClick={() => setComponentFilter('laboratory')}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all ${
                      componentFilter === 'laboratory'
                        ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-2xs'
                        : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-300'
                    }`}
                  >
                    Laboratory
                  </button>
                </div>
              </div>
              )}
            </>
          )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-2 dark:border-slate-800">
          <button
            type="button"
            role="switch"
            aria-checked={showComputation}
            onClick={toggleComputation}
            className="inline-flex items-center gap-2 whitespace-nowrap text-[11px] font-bold text-slate-600 dark:text-slate-300"
          >
            <span className={`relative inline-block h-4 w-7 rounded-full transition-colors ${showComputation ? 'bg-clinical-600' : 'bg-slate-300 dark:bg-slate-700'}`}>
              <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white transition-all ${showComputation ? 'left-3.5' : 'left-0.5'}`} />
            </span>
            Show computation
          </button>
          <div className="whitespace-nowrap rounded-lg bg-slate-50 px-2.5 py-1 text-[11px] text-slate-500 dark:bg-slate-800/70 dark:text-slate-400">
            Showing <span className="font-bold text-slate-700 dark:text-slate-200">{filteredStudents.length}</span> of {students.length} students
          </div>
        </div>
      </div>

      {!periodMode && (
        <p className="px-5 pt-1 text-[11px] text-amber-700 dark:text-amber-400">
          This course has no saved period grade weights, so the matrix shows score inputs only. Set up the weights in the grade weights editor to see the category and period totals.
        </p>
      )}
      {computeNotice && <p className="px-5 pt-1 text-[11px] text-slate-500">Calculated columns: {computeNotice}</p>}
      <p className="px-5 text-[10px] text-slate-500 dark:text-slate-400">Calculated columns use the server's grade computation of the saved scores; they update after “Save all matrix scores”.</p>

      {draftOffer.length > 0 && (
        <div className="px-5">
          <div role="status" className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
            <span>{draftOffer.length} unsaved {draftOffer.length === 1 ? 'score' : 'scores'} from your last session {draftOffer.length === 1 ? 'was' : 'were'} kept in this tab.</span>
            <button type="button" onClick={restoreDraft} className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-amber-800 hover:bg-amber-100 dark:text-amber-300 dark:hover:bg-amber-900/40 border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/40">Restore</button>
            <button type="button" onClick={discardDraft} className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-amber-800 hover:bg-amber-100 dark:text-amber-300 dark:hover:bg-amber-900/40 border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/40">Discard</button>
          </div>
        </div>
      )}

      <div className="overflow-x-auto max-h-[600px] max-xl:max-h-[max(600px,calc(100dvh-6rem))] overflow-y-auto">
        <table className="min-w-full border-collapse text-xs">
          <thead className="sticky top-0 z-10 bg-slate-50 dark:bg-slate-900 text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {/* ROW 1: Period Headers */}
            <tr>
              <th className={th} colSpan={2}><span className="inline-flex items-center gap-2">Student Details<NamesToggle /></span></th>
              {periodMode && visiblePeriods.map(period => (
                <th key={period.key} className={th} colSpan={periodColumnCount(period.key)}>{period.label}</th>
              ))}
              {showFinalGrade && <th className={th} colSpan={2}>Final Grade</th>}
              {ungrouped.length > 0 && <th className={th} colSpan={ungrouped.length}>{periodMode ? 'Not in a Category' : 'Assessments'}</th>}
            </tr>

            {/* ROW 2: Component Separation (Lecture vs Laboratory) */}
            <tr>
              <th className={`${th} ${pinId} ${pinBoth ? pinHead : ''}`} rowSpan={periodMode ? 3 : 1}>Student No.</th>
              <th className={`${th} ${pinName} ${pinHead} min-w-[200px] text-left`} rowSpan={periodMode ? 3 : 1}>Full Name</th>
              {periodMode && visiblePeriods.map(period => (
                <React.Fragment key={`${period.key}-comps`}>
                  {getVisibleComponents(period.key).map(comp => (
                    <th
                      key={`${period.key}-${comp.componentKey}`}
                      className={`${th} ${
                        comp.componentKey === 'laboratory'
                          ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 font-extrabold'
                          : comp.componentKey === 'lecture'
                            ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 font-extrabold'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-extrabold'
                      }`}
                      colSpan={componentColSpan(comp)}
                    >
                      {comp.label} {comp.weight !== undefined ? `(${comp.weight}%)` : ''}
                    </th>
                  ))}
                  <th
                    className={`${th} font-extrabold min-w-[85px] ${
                      period.key === 'midterm'
                        ? 'bg-amber-100 dark:bg-amber-950/70 text-amber-900 dark:text-amber-200 border-amber-300 dark:border-amber-800'
                        : 'bg-indigo-100 dark:bg-indigo-950/70 text-indigo-900 dark:text-indigo-200 border-indigo-300 dark:border-indigo-800'
                    }`}
                    rowSpan={3}
                  >
                    {period.totalLabel}
                    <div className="font-normal normal-case">(100%)</div>
                  </th>
                  <th
                    className={`${th} font-extrabold min-w-[85px] ${
                      period.key === 'midterm'
                        ? 'bg-amber-100 dark:bg-amber-950/70 text-amber-900 dark:text-amber-200 border-amber-300 dark:border-amber-800'
                        : 'bg-indigo-100 dark:bg-indigo-950/70 text-indigo-900 dark:text-indigo-200 border-indigo-300 dark:border-indigo-800'
                    }`}
                    rowSpan={3}
                  >
                    {period.key === 'midterm' ? 'Final Midterm Grade' : 'Final Grade'}
                    <div className="font-normal normal-case">(1.00–5.00)</div>
                  </th>
                </React.Fragment>
              ))}
              {showFinalGrade && (
                <>
                  <th className={`${th} bg-emerald-100 dark:bg-emerald-950/70 text-emerald-900 dark:text-emerald-200 border-emerald-300 dark:border-emerald-800 font-extrabold min-w-[85px]`} rowSpan={3}>
                    Final Grade<div className="font-normal normal-case">(100%)</div>
                  </th>
                  <th className={`${th} bg-emerald-100 dark:bg-emerald-950/70 text-emerald-900 dark:text-emerald-200 border-emerald-300 dark:border-emerald-800 font-extrabold min-w-[85px]`} rowSpan={3}>
                    Final Grade<div className="font-normal normal-case">(1.00–5.00)</div>
                  </th>
                </>
              )}
              {ungrouped.map(assessment => (
                <th key={assessment.id} className={th} rowSpan={periodMode ? 3 : 1}>
                  {assessment.title}<div className="font-normal normal-case">({assessment.maxScore})</div>
                </th>
              ))}
            </tr>

            {/* ROW 3: Categories Under Components */}
            {periodMode && (
              <tr>
                {visiblePeriods.map(period => (
                  <React.Fragment key={`${period.key}-cats`}>
                    {getVisibleComponents(period.key).map(comp => (
                      <React.Fragment key={`${period.key}-${comp.componentKey}-cats-group`}>
                        {comp.categories.map(group => (
                          <th key={`${period.key}-${group.category.id}`} className={th} colSpan={categoryColSpan(group)}>
                            {group.category.name} ({weightLabel(group.category.weight)})
                          </th>
                        ))}
                        {comp.componentKey !== 'all' && (
                          <th
                            key={`${period.key}-${comp.componentKey}-total-header`}
                            className={`${th} ${
                              comp.componentKey === 'laboratory'
                                ? 'bg-emerald-100/70 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-200 font-extrabold'
                                : comp.componentKey === 'lecture'
                                  ? 'bg-blue-100/70 dark:bg-blue-950/70 text-blue-800 dark:text-blue-200 font-extrabold'
                                  : 'bg-slate-200 dark:bg-slate-700 text-slate-800 dark:text-slate-200 font-extrabold'
                            }`}
                            rowSpan={2}
                          >
                            {comp.label} %
                            <div className="font-normal normal-case">(100%)</div>
                          </th>
                        )}
                      </React.Fragment>
                    ))}
                  </React.Fragment>
                ))}
              </tr>
            )}

            {/* ROW 4: Assessment Columns, Category Total & Weighted */}
            {periodMode && (
              <tr>
                {visiblePeriods.map(period => (
                  <React.Fragment key={`${period.key}-subcols`}>
                    {getVisibleComponents(period.key).map(comp => comp.categories.map(group => (
                      <React.Fragment key={`${period.key}-${group.category.id}-cols`}>
                        {group.assessments.map(assessment => (
                          <React.Fragment key={assessment.id}>
                            <th className={`${th} min-w-[84px]`}>
                              <span className="normal-case">{assessment.title}</span>
                              <div className="font-normal">({assessment.maxScore})</div>
                            </th>
                            {flow && <th className={`${th} ${flowHead}`}>%</th>}
                            {flow && <th className={`${th} ${flowHead}`}>Transmuted</th>}
                          </React.Fragment>
                        ))}
                        <th className={th}>Average %</th>
                        <th className={th}>Weighted<div className="font-normal">({weightLabel(group.category.weight)})</div></th>
                      </React.Fragment>
                    )))}
                  </React.Fragment>
                ))}
              </tr>
            )}
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800/40">
            {filteredStudents.length === 0 ? (
              <tr><td colSpan={99} className="px-6 py-14 text-center"><Search className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" /><h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">No matching student records found.</h3></td></tr>
            ) : filteredStudents.map((student, studentIndex) => {
              const result = results[student.id] as { status?: string; percentage?: number; gwa?: number } | undefined;
              const computed = result?.status === 'computed';
              return (
                <tr
                  key={student.id}
                  data-selected={selectedStudentId === student.id ? 'true' : undefined}
                  aria-selected={selectedStudentId === student.id}
                  onClick={event => handleRowClick(student.id, event)}
                  className="matrix-selectable-row cursor-pointer hover:bg-slate-50/40 dark:hover:bg-slate-900/20"
                >
                  <td className={`px-3 py-2 font-mono text-[11px] text-slate-500 whitespace-nowrap ${pinId} ${pinBoth ? pinBody : ''}`}>{student.studentId}</td>
                  <td className={`px-3 py-2 font-bold text-slate-800 dark:text-slate-200 ${pinName} ${pinBody}`}><StudentName name={formatStudentName(student)} /></td>
                  {periodMode && visiblePeriods.map(period => (
                    <React.Fragment key={period.key}>
                      {getVisibleComponents(period.key).map(comp => (
                        <React.Fragment key={`${period.key}-${comp.componentKey}`}>
                          {comp.categories.map(group => {
                            const cells = categoryCells(student.id, period.key, group.category.id);
                            return (
                              <React.Fragment key={`${period.key}-${group.category.id}`}>
                                {group.assessments.map(assessment => (
                                  <React.Fragment key={assessment.id}>
                                    {scoreInput(student, assessment, studentIndex)}
                                    {flow && stepCells(student.id, period.key, assessment)}
                                  </React.Fragment>
                                ))}
                                <td className={computedCell} title={cells.title}>{cells.total}</td>
                                <td className={computedCell}>{cells.weighted}</td>
                              </React.Fragment>
                            );
                          })}
                          {comp.componentKey !== 'all' && (
                            <td
                              className={`${totalCell} font-extrabold ${
                                comp.componentKey === 'laboratory'
                                  ? 'bg-emerald-50/60 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300'
                                  : comp.componentKey === 'lecture'
                                    ? 'bg-blue-50/60 dark:bg-blue-950/30 text-blue-800 dark:text-blue-300'
                                    : ''
                              }`}
                              title={componentPercentage(student.id, period.key, comp) === '—' ? `${comp.label}: not complete yet` : `${comp.label} earned percentage: ${componentPercentage(student.id, period.key, comp)}%`}
                            >
                              {componentPercentage(student.id, period.key, comp)}
                            </td>
                          )}
                        </React.Fragment>
                      ))}
                      {(() => {
                        const isMidterm = period.key === 'midterm';
                        const pct = periodBreakdown(student.id, period.key)?.percentage;
                        const cellBg = isMidterm
                          ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-950 dark:text-amber-100 border-amber-200/70 dark:border-amber-800/60'
                          : 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-950 dark:text-indigo-100 border-indigo-200/70 dark:border-indigo-800/60';

                        return (
                          <>
                            <td className={`${totalCell} ${cellBg} font-extrabold`} title={`${period.totalLabel}: ${format(pct)}%`}>
                              {format(pct)}
                            </td>
                            <td className={`${totalCell} ${cellBg} font-extrabold`} title={`${isMidterm ? 'Final Midterm grade' : 'Final grade'} (1.0–5.0): ${periodEquivalentGrade(pct, isMidterm ? 'Midterm' : 'Final')}`}>
                              <GradeValue percentage={pct} raw={periodBreakdown(student.id, period.key)?.rawPercentage} period={isMidterm ? 'Midterm' : 'Final'}>{periodEquivalentGrade(pct, isMidterm ? 'Midterm' : 'Final')}</GradeValue>
                            </td>
                          </>
                        );
                      })()}
                    </React.Fragment>
                  ))}
                  {showFinalGrade && (
                    <>
                      <td className={`${totalCell} bg-emerald-50 dark:bg-emerald-950/40 text-emerald-950 dark:text-emerald-100 font-extrabold`}>
                        {computed ? format(result?.percentage) : '—'}
                      </td>
                      <td className={`${totalCell} bg-emerald-50 dark:bg-emerald-950/40 text-emerald-950 dark:text-emerald-100 font-extrabold`}>
                        {computed ? <GradeValue percentage={result?.percentage} lecture={lectureHover(student.id)}>{format(result?.gwa)}</GradeValue> : '—'}
                      </td>
                    </>
                  )}
                  {ungrouped.map(assessment => scoreInput(student, assessment, studentIndex))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
