import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useIsPhone } from '../../hooks/useIsPhone';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Calculator,
  User,
  BookOpen,
  Settings,
  Save,
  AlertTriangle,
  CheckCircle,
  Plus,
  Search,
  X,
  Edit,
  Trash2,
  Archive,
  Printer,
  Check,
  FileText,
  FileSpreadsheet,
  ClipboardCheck,
  ChevronUp,
  ChevronDown,
  RefreshCw,
  AlertCircle,
  List,
  Grid,
  Zap,
  RotateCcw,
  CalendarDays,
  Filter,
  Inbox,
  Info,
  Lock,
  Bookmark,
  Upload
} from 'lucide-react';
import { flushSync } from 'react-dom';
import { PrintStyle, PrintHeader, PrintCaption, PrintLegend, PrintSignatures, formatPrintedAt, printCellClass } from '../../components/PrintSheet';
import { useApp } from '../../context/AppContext';
import { useAuth } from '../../context/AuthContext';
import { pickSharedClass, readSharedFilters, sharedYearForPage, writeSharedClass, writeSharedSchoolYear } from '../../utils/sharedFilters';
import { SortableHeader, ariaSort, comparePersonNames, type SortState } from '../../components/SortableHeader';
import { formatShortDate } from '../../utils/sessionDate';
import { formatSchoolYear } from '../../utils/schoolYear';
import { formatClassFilterOption } from '../../utils/classSectionLabel';
import { matrixDraftCellKey, matrixDraftKey, pruneSavedMatrixDraft, setMatrixDraftCell, sameMatrixScore } from '../../utils/matrixDraft';
import { Student, EnrolledSubject, GradeComponents, Assessment, AssessmentScore } from '../../types';
import { Card, CardHeader, CardTitle, CardContent } from '../../components/Card';
import { GradebookMatrix } from '../../components/GradebookMatrix';
import { Modal } from '../../components/Modal';
import { AssessmentPresetsModal } from '../../components/AssessmentPresetsModal';
import { GradeSubmissionBanner, MidtermAdvisoryButton, SubmitGradesButton } from '../../components/GradeSubmissionBanner';
import { GradeSheetImportPanel } from '../../components/GradeSheetImportPanel';
import Tabs from '../../components/Tabs';
import { requestConfirmation, showFeedback } from '../../components/FeedbackCenter';
import { recordAudit } from '../../services/auditService';

import {
  computeFacultyGradesApi,
  getFacultyAssessmentScoresApi,
  getFacultyAttendanceSessionsApi,
  deleteFacultyAssessmentApi,
  getFacultyAssessmentPresets,
  createFacultyAssessmentPreset,
  type AssessmentPreset,
  getFacultyClassesApi,
  saveFacultyAssessmentScoresApi,
  saveFacultyScoreBatchesApi,
  type FacultyAttendanceSessionOption,
  type FacultyScoreEntry,
  saveFacultyAssessmentsApi,
  importGradeSheet,
  getFacultyGradingConfigApi,
  saveFacultyGradingConfigApi,
  parseWeightUnits,
  formatWeightUnitsToPercent,
  TOTAL_WEIGHT_UNITS,
  ApiError
} from '../../services/apiClient';
import type {
  FacultyClassItem,
  FacultyCourseStructure,
  FacultyGradingConfiguration,
  FacultyGradingCategoryAssignmentRequiredItem,
  FacultyGradingCategoryPeriodMappingRequiredItem,
  FacultyGradingConfigSavePayload,
  FacultyGradeComputeResult,
  GradingSourceKindEnum,
  GradingComponentEnum,
  FacultyGradingComponentMappingRequiredItem
} from '../../services/apiClient';
import {
  buildDefaultPeriodDraft,
  buildDefaultLectureLaboratoryCategories,
  buildRowCompositeKey,
  validateDateRanges,
  normalizeDateRangesForPayload,
  formatPeriodIncompleteReason,
  extractPeriodEvaluation,
  isPeriodComputeResult
} from '../../utils/periodGradingHelper';
import { formatGrade, percentageToGWAExact, matchesActivityFilters, saveStatusBadge, defaultTransmutationEnabled } from '../../utils/gradeHelper';
import { exportGradeWorkbook, prepareGradeWorkbook } from '../../utils/gradeSheetExportFlow';
import { buildGradeSheetPdfPeriods, sheetName } from '../../utils/officialGradeSheetExport';
import { ensureStudentNamesShown, NamesToggle, StudentName } from '../../components/NamePrivacyToggle';
import type {
  PeriodDraftState,
  PeriodCategoryDraftRow,
  PeriodComponentEvaluation
} from '../../utils/periodGradingHelper';
import GradeValue from '../../components/GradeValue';
import { isViewOnlyClass, isArchivedCurrentYear, orderCurrentYearClasses } from '../../utils/classArchiving';
import { invalidScoresNotice, focusInvalidScore, type InvalidScoreEntry } from './gradeScoreErrors';
import {
  computeAutoNumberedTitle,
  eligibleCategoriesForPeriod,
  formatPresetOptionLabel,
  matchPresetCategory,
  validatePresetDraft,
} from './assessmentPresets';
import type { XlsxSheet } from '../../utils/xlsxDownload';

// The invalid-score toast names Students, so each name is the inline hidden-name bar until Show names (15.2).
const invalidScoresMessage = (entries: InvalidScoreEntry[]) => invalidScoresNotice(entries, name => <StudentName name={name} inline />);

export interface EditorCategoryRow {
  tempId: string;
  id?: number;
  name: string;
  weight: string;
  sortOrder: number;
  inUse: boolean;
}

interface CategoryWeightSummary {
  sumUnits: number;
  allValid: boolean;
  isExact100: boolean;
  displayPercent: string;
}

type GradeSheetPrintSnapshot = {
  sheets: XlsxSheet[];
  courseLabel: string;
  term: string;
  faculty: string;
  generated: string;
};

type PrintableGradeCell = {
  key: string;
  text: string;
  columnSpan: number;
  rowSpan: number;
  align?: string;
  bold?: boolean;
  textColor?: string;
  backgroundColor?: string;
};

const printableGradeCell = (raw: unknown, key: string): PrintableGradeCell => {
  const cell = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const value = raw && typeof raw === 'object' && 'value' in cell ? cell.value : raw;
  const format = typeof cell.format === 'string' ? cell.format : '';
  let text = '';
  if (typeof value === 'number' && Number.isFinite(value)) {
    const decimalFormat = format.match(/^0\.(0+)(#*)$/);
    if (decimalFormat) {
      const minimum = decimalFormat[1].length;
      const maximum = minimum + decimalFormat[2].length;
      text = value.toFixed(maximum).replace(/0+$/, '').replace(/\.$/, '');
      if (maximum > minimum) {
        const decimals = text.split('.')[1]?.length ?? 0;
        if (decimals < minimum) text = value.toFixed(minimum);
      }
    } else if (format === '0') text = String(Math.round(value));
    else text = String(value);
  } else if (value !== null && value !== undefined) text = String(value);
  return {
    key,
    text,
    columnSpan: typeof cell.columnSpan === 'number' ? Math.max(1, cell.columnSpan) : 1,
    rowSpan: typeof cell.rowSpan === 'number' ? Math.max(1, cell.rowSpan) : 1,
    align: typeof cell.align === 'string' ? cell.align : undefined,
    bold: cell.fontWeight === 'bold',
    textColor: typeof cell.textColor === 'string' ? cell.textColor : undefined,
    backgroundColor: typeof cell.backgroundColor === 'string' ? cell.backgroundColor : undefined,
  };
};

const printableGradeRows = (sheet: XlsxSheet): PrintableGradeCell[][] => {
  const rows = (sheet.data ?? []) as unknown[][];
  const columnCount = Math.max(sheet.columns?.length ?? 0, ...rows.map(row => row.length));
  const coveredUntil = Array.from({ length: columnCount }, () => -1);
  return rows.map((row, rowIndex) => {
    const result: PrintableGradeCell[] = [];
    for (let columnIndex = 0; columnIndex < columnCount;) {
      if (coveredUntil[columnIndex] >= rowIndex) {
        columnIndex++;
        continue;
      }
      const cell = printableGradeCell(row[columnIndex], `${rowIndex}-${columnIndex}`);
      cell.columnSpan = Math.min(cell.columnSpan, columnCount - columnIndex);
      for (let spanIndex = 0; spanIndex < cell.columnSpan; spanIndex++) {
        coveredUntil[columnIndex + spanIndex] = Math.max(coveredUntil[columnIndex + spanIndex], rowIndex + cell.rowSpan - 1);
      }
      result.push(cell);
      columnIndex += cell.columnSpan;
    }
    return result;
  });
};

const gradePrintSheetTitle = (sheet: string | undefined) => ({
  'Grade Sheet': 'Comprehensive Grade Sheet',
  'Midterm Grade Sheet': 'Midterm Grading Matrix',
  'Finals Grade Sheet': 'Finals Grading Matrix',
}[sheet ?? ''] ?? sheet ?? 'Grade Summary');

const ComprehensiveGradeSheetPrint: React.FC<{ snapshot: GradeSheetPrintSnapshot }> = ({ snapshot }) => (
  <div className="print-only hidden bg-white text-slate-900 font-sans ps grade-sheet-print">
    <PrintStyle title="Comprehensive Grade Sheet" running={`Comprehensive Grade Sheet · ${snapshot.courseLabel}`} generated={snapshot.generated} />
    <style>{`@media print { .grade-sheet-page + .grade-sheet-page { break-before: page; } .grade-sheet-print .grade-sheet-table { width: 100%; table-layout: fixed; font-size: 9px; } .grade-sheet-print .grade-sheet-table th, .grade-sheet-print .grade-sheet-table td { padding: 5px 6px; font-size: 9px; line-height: 1.25; } .grade-sheet-print .grade-title-row th { border: 0; background: #fff; color: #1E2939; text-transform: none; font-size: 9px; } .grade-sheet-print .grade-main-title th { color: #0E436C; font-weight: 800; } .grade-sheet-print .grade-section-row th { background: #fff; color: #1E2939; text-align: left; border-color: #fff; text-transform: none; } }`}</style>
    <PrintHeader
      title="Comprehensive Grade Sheet"
      sub={snapshot.courseLabel}
      rows={[
        ['Term', snapshot.term],
        ['Faculty', snapshot.faculty],
        ['Sheets', snapshot.sheets.map(sheet => sheet.sheet).join(', ')],
        ['Generated', snapshot.generated],
      ]}
    />
    {snapshot.sheets.map(sheet => {
      const rows = printableGradeRows(sheet);
      const headerCount = sheet.sheet === 'Midterm Grade Sheet' || sheet.sheet === 'Finals Grade Sheet' ? 5 : sheet.sheet === 'Grade Sheet' ? 10 : sheet.sheet === 'LEC' || sheet.sheet === 'LAB' ? 9 : sheet.sheet === 'Grade Summary' ? 9 : 1;
      const widths = sheet.columns?.map(column => column.width ?? 1) ?? [];
      const widthTotal = widths.reduce((sum, width) => sum + width, 0) || widths.length || 1;
      return (
        <section key={sheet.sheet} className="grade-sheet-page">
          <PrintCaption>{gradePrintSheetTitle(sheet.sheet)}</PrintCaption>
          <p className="mb-1 text-[8px] text-slate-600">Score = points earned (maximum shown in the assessment heading); Average % = category average; Weighted = category contribution.</p>
          <table className="grade-sheet-table">
            {widths.length > 0 && <colgroup>{widths.map((width, index) => <col key={index} style={{ width: `${width / widthTotal * 100}%` }} />)}</colgroup>}
            <thead>
              {rows.slice(0, headerCount).map((row, rowIndex) => {
                const componentTitle = (sheet.sheet === 'LEC' || sheet.sheet === 'LAB') && rowIndex < 5;
                const sectionLine = (sheet.sheet === 'LEC' || sheet.sheet === 'LAB') && rowIndex === 5;
                const gradeSummaryTitle = sheet.sheet === 'Grade Summary' && rowIndex < 7;
                return <tr key={rowIndex} className={componentTitle || gradeSummaryTitle ? 'grade-title-row' : sectionLine ? 'grade-section-row' : ''}>
                  {row.map(cell => <th key={cell.key} colSpan={cell.columnSpan} rowSpan={cell.rowSpan} className={cell.align === 'left' ? 'l' : ''} style={{ fontWeight: cell.bold ? 800 : undefined, color: cell.textColor, backgroundColor: cell.backgroundColor }}>{cell.text}</th>)}
                </tr>;
              })}
            </thead>
            <tbody>
              {rows.slice(headerCount).map((row, rowIndex) => <tr key={rowIndex}>
                {row.map(cell => <td key={cell.key} colSpan={cell.columnSpan} rowSpan={cell.rowSpan} className={cell.align === 'left' ? 'l' : ''} style={{ fontWeight: cell.bold ? 700 : undefined, color: cell.textColor, backgroundColor: cell.backgroundColor }}>{cell.text}</td>)}
              </tr>)}
            </tbody>
          </table>
        </section>
      );
    })}
  </div>
);

const categoryOptionKey = (category: {
  id?: number | string | null;
  name: string;
  gradingPeriod?: 'Midterm' | 'Final' | null;
  component?: GradingComponentEnum | null;
}, fallbackPeriod: 'Midterm' | 'Final') => category.id
    ? String(category.id)
    : `${category.gradingPeriod ?? fallbackPeriod}:${category.component ?? 'unassigned'}:${category.name}`;

const calculateCategoryWeightSummary = (rows: PeriodCategoryDraftRow[]): CategoryWeightSummary => {
  let sumUnits = 0;
  let allValid = true;
  for (const row of rows) {
    const units = parseWeightUnits(row.weight.trim());
    if (units === null) {
      allValid = false;
    } else {
      sumUnits += units;
    }
  }
  return {
    sumUnits,
    allValid,
    isExact100: allValid && sumUnits === TOTAL_WEIGHT_UNITS,
    displayPercent: formatWeightUnitsToPercent(sumUnits),
  };
};

// Auto-save waits this long without typing (audit contract 5.4).
const AUTO_SAVE_IDLE_MS = 10_000;

const formatComponentResultCell = (
  component: PeriodComponentEvaluation | undefined,
  periodStatus: 'computed' | 'incomplete' | 'unconfigured' | 'pending'
) => {
  if (component?.percentage !== null && component?.percentage !== undefined) return `${component.percentage.toFixed(2)}%`;
  if (component?.status === 'pending' || periodStatus === 'pending') return 'Pending';
  if (component?.reasons.length) return 'Incomplete';
  if (periodStatus === 'computed') return 'Unavailable (recompute required)';
  return periodStatus === 'incomplete' ? 'Incomplete' : '—';
};

// "Lecture · Quiz, Outputs; Laboratory · Recitation" — groups names by component.
const groupNamesByComponent = (cats: Array<{ name: string; component?: string | null }>) => {
  const groups = new Map<string, string[]>();
  cats.forEach(c => groups.set(c.component ?? '', [...(groups.get(c.component ?? '') ?? []), c.name]));
  return Array.from(groups, ([comp, names]) => `${comp ? `${comp} · ` : ''}${names.join(', ')}`).join('; ');
};

export const GradeComputation: React.FC = () => {
  const { user } = useAuth();
  const isPhone = useIsPhone();
  const {
    students,
    attendanceRecords,
    settings,
    assessments,
    assessmentScores,
    refreshAssessments,
    saveAssessmentScores,
  } = useApp();

  const location = useLocation();

  const sharedUserId = user?.user_id;
  const [currentSchoolYear, setCurrentSchoolYear] = useState<string>('');
  const [selectedSchoolYear, setSelectedSchoolYear] = useState<string>('');
  const [selectedSubjectCode, setSelectedSubjectCode] = useState<string>('');
  const [facultyClasses, setFacultyClasses] = useState<FacultyClassItem[]>([]);
  const [selectedClassId, setSelectedClassId] = useState('');
  const [submissionRefreshKey, setSubmissionRefreshKey] = useState(0);

  const [loading, setLoading] = useState(true);

  const isClassCurrentSchoolYear = useCallback((c: FacultyClassItem) => {
    if (c.isCurrentSchoolYear === true) return true;
    if (c.isHistorical === true) return false;
    if (currentSchoolYear && c.schoolYear) {
      return c.schoolYear.trim().toLowerCase() === currentSchoolYear.trim().toLowerCase();
    }
    return !c.isHistorical;
  }, [currentSchoolYear]);

  const currentYearActiveClasses = useMemo(() => {
    return facultyClasses.filter(c => {
      const isActive = (c.status || '').trim().toLowerCase() === 'active';
      return isActive && isClassCurrentSchoolYear(c) && !isViewOnlyClass(c);
    });
  }, [facultyClasses, isClassCurrentSchoolYear]);

  // A2: active classes first, then classes archived as Finished (view-only).
  const currentYearListedClasses = useMemo(
    () => orderCurrentYearClasses(facultyClasses.filter(c => isClassCurrentSchoolYear(c) && (c.status || '').trim().toLowerCase() === 'active')),
    [facultyClasses, isClassCurrentSchoolYear],
  );

  const availableSchoolYears = useMemo(() => Array.from(new Set([
    currentSchoolYear,
    ...facultyClasses.map(classItem => classItem.schoolYear || ''),
  ].filter(Boolean))).sort((a, b) => b.localeCompare(a)), [currentSchoolYear, facultyClasses]);

  const selectedYearClasses = useMemo(() => {
    if (!selectedSchoolYear) return currentYearListedClasses;
    const isCurrentYear = currentSchoolYear
      ? selectedSchoolYear.trim().toLowerCase() === currentSchoolYear.trim().toLowerCase()
      : true;
    if (isCurrentYear) return currentYearListedClasses;
    return facultyClasses.filter(classItem =>
      (classItem.schoolYear || '').trim().toLowerCase() === selectedSchoolYear.trim().toLowerCase()
      && (classItem.isHistorical === true || classItem.isCurrentSchoolYear === false)
      && classItem.archiveReason !== 'cancelled'
      && classItem.archiveReason !== 'mistake'
    );
  }, [currentSchoolYear, currentYearListedClasses, facultyClasses, selectedSchoolYear]);

  // GRD-004: a submitted class (no open grade change draft) is view-only like an archived one.
  const isLockedBySubmission = useCallback(
    (c: FacultyClassItem) => isClassCurrentSchoolYear(c) && Boolean(c.gradesSubmitted) && c.gradeChangeStatus !== 'draft',
    [isClassCurrentSchoolYear],
  );

  const selectedClass = useMemo(
    () => facultyClasses.find(item => item.id === selectedClassId) ?? null,
    [facultyClasses, selectedClassId],
  );

  const selectedClassIsHistorical = useMemo(() => {
    const classItem = selectedClass;
    return Boolean(classItem && (!isClassCurrentSchoolYear(classItem) || isViewOnlyClass(classItem) || isLockedBySubmission(classItem)));
  }, [selectedClass, isClassCurrentSchoolYear, isLockedBySubmission]);

  // Current-year, not archived: the grade submission banner and Submit button apply.
  const selectedClassIsCurrentActive = Boolean(selectedClass && isClassCurrentSchoolYear(selectedClass) && !isViewOnlyClass(selectedClass));
  const selectedClassOnlyLocked = Boolean(selectedClass && selectedClassIsCurrentActive && isLockedBySubmission(selectedClass));

  const selectedClassIsArchived = useMemo(
    () => isArchivedCurrentYear(facultyClasses.find(item => item.id === selectedClassId)),
    [facultyClasses, selectedClassId],
  );

  const activeCourses = useMemo(() => {
    const map = new Map<string, { code: string; name: string }>();
    for (const c of selectedYearClasses) {
      if (c.courseCode && !map.has(c.courseCode)) {
        map.set(c.courseCode, {
          code: c.courseCode,
          name: c.courseName || c.courseCode || 'Course',
        });
      }
    }
    return Array.from(map.values());
  }, [selectedYearClasses]);

  const availableClasses = useMemo(
    () => selectedYearClasses.filter(classItem =>
      classItem.courseCode === selectedSubjectCode
    ),
    [selectedYearClasses, selectedSubjectCode],
  );

  // The first load also picks the school year; a reload (after submit, withdraw, grade change) keeps the selection.
  const loadClasses = useCallback((initial: boolean) => {
    // Settings only provide transmutation defaults; a settings failure must not hide the classes.
    return Promise.allSettled([getFacultyClassesApi()])
      .then(([classesResult]) => {
        if (classesResult.status === 'fulfilled') {
          const classesResponse = classesResult.value;
          const loadedClasses = Array.isArray(classesResponse.classes) ? classesResponse.classes : [];
          if (initial) {
            const current = classesResponse.currentSchoolYear || '';
            setCurrentSchoolYear(current);
            // 14.10: start on the school year and class chosen on another page, when this page has them.
            const shared = readSharedFilters(sharedUserId);
            const year = sharedYearForPage(shared, {
              years: loadedClasses.map(classItem => classItem.schoolYear || '').filter(Boolean),
              currentYear: current,
              allowAll: false,
            }) ?? current;
            setSelectedSchoolYear(year);
            const sharedClass = pickSharedClass(
              loadedClasses.map(classItem => ({ id: classItem.id, courseCode: classItem.courseCode, schoolYear: classItem.schoolYear })),
              shared,
              { schoolYear: year },
            );
            if (sharedClass) {
              setSelectedSubjectCode(sharedClass.courseCode);
              setSelectedClassId(sharedClass.id);
            }
          }
          setFacultyClasses(loadedClasses);
        }
        if (initial) setLoading(false);
      });
  }, [sharedUserId]);
  const reloadClasses = useCallback(() => { void loadClasses(false); }, [loadClasses]);

  useEffect(() => {
    void loadClasses(true);
  }, [loadClasses]);

  useEffect(() => {
    if (activeCourses.length > 0 && !activeCourses.some(c => c.code === selectedSubjectCode)) {
      setSelectedSubjectCode(activeCourses[0].code);
    }
  }, [activeCourses, selectedSubjectCode]);

  useEffect(() => {
    if (availableClasses.length > 0 && !availableClasses.some(c => c.id === selectedClassId)) {
      setSelectedClassId(availableClasses[0].id);
    }
  }, [availableClasses, selectedClassId]);

  // ----------------------------------------------------
  // SHARED OFFERINGS DERIVATION (courseId + semester + schoolYear)
  // ----------------------------------------------------
  interface FacultyOffering {
    key: string;
    courseId: number;
    courseCode: string;
    courseName: string;
    canonicalSemester: string;
    canonicalSchoolYear: string;
    sectionNames: string[];
    sections: FacultyClassItem[];
  }

  const facultyOfferings = useMemo<FacultyOffering[]>(() => {
    const map = new Map<string, FacultyOffering>();
    for (const c of currentYearActiveClasses) {
      const normSem = (c.semester || '').trim().toUpperCase();
      const normSY = (c.schoolYear || '').trim().toUpperCase();
      const courseIdKey = c.courseId !== undefined && c.courseId !== null ? String(c.courseId) : (c.courseCode || String(c.id || ''));
      const key = `${courseIdKey}:${normSem}:${normSY}`;
      if (!map.has(key)) {
        map.set(key, {
          key,
          courseId: c.courseId !== undefined && c.courseId !== null ? Number(c.courseId) : (Number(c.id) || 0),
          courseCode: c.courseCode || 'Course',
          courseName: c.courseName || c.courseCode || 'Course',
          canonicalSemester: c.semester || '',
          canonicalSchoolYear: c.schoolYear || '',
          sectionNames: [c.csName || String(c.csId || c.id || '')],
          sections: [c],
        });
      } else {
        const existing = map.get(key)!;
        const secName = c.csName || String(c.csId || c.id || '');
        if (secName && !existing.sectionNames.includes(secName)) {
          existing.sectionNames.push(secName);
        }
        if (!existing.sections.some(s => s.id === c.id)) {
          existing.sections.push(c);
        }
      }
    }
    return Array.from(map.values());
  }, [currentYearActiveClasses]);

  const getOfferingForClass = (classItem: FacultyClassItem): FacultyOffering | undefined => {
    return facultyOfferings.find(o => o.sections.some(s => s.id === classItem.id));
  };

  // Parse active tab from URL query params
  const getInitialTab = () => {
    const params = new URLSearchParams(location.search);
    const tab = params.get('tab');
    if (tab === 'summary' || tab === 'summaries') {
      return 'summaries';
    }
    if (tab === 'assessments' || tab === 'scores' || tab === 'components' || tab === 'import') {
      return tab;
    }
    return 'scores';
  };

  const [activeSubTab, setActiveSubTab] = useState(getInitialTab());
  const prevSubTabRef = useRef(activeSubTab);

  useEffect(() => {
    if (prevSubTabRef.current !== activeSubTab) {
      prevSubTabRef.current = activeSubTab;
      if (window.scrollY > 0) {
        window.scrollTo({ top: 0, behavior: 'auto' });
      }
    }
  }, [activeSubTab]);

  useEffect(() => {
    setActiveSubTab(getInitialTab());
  }, [location]);

  useEffect(() => {
    if (selectedClassIsHistorical && activeSubTab !== 'summaries') {
      setActiveSubTab('summaries');
    }
  }, [activeSubTab, selectedClassIsHistorical]);

  // General Filter Selectors
  useEffect(() => {
    if (!availableClasses.some(classItem => classItem.id === selectedClassId)) {
      setSelectedClassId(availableClasses[0]?.id ?? '');
    }
  }, [availableClasses, selectedClassId]);

  const sortStudentsByLastName = <T extends { firstName?: string | null; middleName?: string | null; lastName?: string | null; name: string }>(list: T[]): T[] => (
    [...list].sort((a, b) => comparePersonNames(a, b, 'asc'))
  );

  // Filter students under active subject/class scope (default sorted alphabetically by last name)
  const activeStudents = useMemo(() => {
    const list = students.filter(s =>
      s.enrolledSubjects.some(sub => sub.classId === selectedClassId && sub.code === selectedSubjectCode)
    );
    return sortStudentsByLastName(list);
  }, [students, selectedSubjectCode, selectedClassId]);

  // Find active subject details
  const activeSubjectName = useMemo(() => {
    const fromActiveCourse = activeCourses.find(c => c.code === selectedSubjectCode);
    if (fromActiveCourse) return fromActiveCourse.name;
    const rawStud = students.find(s => s.enrolledSubjects.some(sub => sub.code === selectedSubjectCode));
    const sub = rawStud?.enrolledSubjects.find(x => x.code === selectedSubjectCode);
    return sub ? sub.name : 'Dental Course';
  }, [activeCourses, selectedSubjectCode, students]);

  // ----------------------------------------------------
  // GRADE WEIGHTS EDITOR STATE (AUTHORITATIVE BACKEND)
  // ----------------------------------------------------
  const [selectedOfferingKey, setSelectedOfferingKey] = useState<string>('');
  const [loadedConfig, setLoadedConfig] = useState<FacultyGradingConfiguration | null>(null);
  const [schemaMode, setSchemaMode] = useState<'overall' | 'periods'>('periods');
  const [componentMode, setComponentMode] = useState<'combined' | 'lecture_laboratory' | 'lecture'>('lecture_laboratory');
  const [savedComponentMode, setSavedComponentMode] = useState<'combined' | 'lecture_laboratory' | 'lecture'>('lecture_laboratory');
  const [courseStructure, setCourseStructure] = useState<FacultyCourseStructure | null>(null);
  const [courseUnits, setCourseUnits] = useState<{ lecture: number | null; laboratory: number | null } | null>(null);
  const [structureNotice, setStructureNotice] = useState<'now-lecture' | 'now-laboratory' | null>(null);
  const [componentWeights, setComponentWeights] = useState<{ lecture: string; laboratory: string }>({ lecture: '60', laboratory: '40' });
  const [savedComponentWeights, setSavedComponentWeights] = useState<{ lecture: string; laboratory: string }>({ lecture: '60', laboratory: '40' });
  const [activeComponentEditorTab, setActiveComponentEditorTab] = useState<GradingComponentEnum>('Lecture');
  const [isPresetDraft, setIsPresetDraft] = useState<boolean>(false);
  const [activePeriodEditorTab, setActivePeriodEditorTab] = useState<'Midterm' | 'Final'>('Midterm');

  // Overall Mode State (Preserved Legacy Single-List)
  const [categoryRows, setCategoryRows] = useState<EditorCategoryRow[]>([]);
  const [savedCategoryRows, setSavedCategoryRows] = useState<EditorCategoryRow[]>([]);

  // Period Mode State (Midterm & Finals)
  const [termRatio, setTermRatio] = useState<{ midterm: string; final: string }>({ midterm: '50', final: '50' });
  const [savedTermRatio, setSavedTermRatio] = useState<{ midterm: string; final: string }>({ midterm: '50', final: '50' });
  const [isCustomizingWeights, setIsCustomizingWeights] = useState<boolean>(false);

  const [midtermCategories, setMidtermCategories] = useState<PeriodCategoryDraftRow[]>([]);
  const [savedMidtermCategories, setSavedMidtermCategories] = useState<PeriodCategoryDraftRow[]>([]);

  const [finalCategories, setFinalCategories] = useState<PeriodCategoryDraftRow[]>([]);
  const [savedFinalCategories, setSavedFinalCategories] = useState<PeriodCategoryDraftRow[]>([]);

  const [attendanceDateRanges, setAttendanceDateRanges] = useState<{
    midterm: { startDate: string; endDate: string };
    final: { startDate: string; endDate: string };
  }>({
    midterm: { startDate: '', endDate: '' },
    final: { startDate: '', endDate: '' },
  });
  const [savedAttendanceDateRanges, setSavedAttendanceDateRanges] = useState<{
    midterm: { startDate: string; endDate: string };
    final: { startDate: string; endDate: string };
  }>({
    midterm: { startDate: '', endDate: '' },
    final: { startDate: '', endDate: '' },
  });

  // ----------------------------------------------------
  // 1. ASSESSMENT MANAGER TAB STATE
  // ----------------------------------------------------
  type OfferingConfigStatus = 'loading' | 'configured' | 'unconfigured' | 'error';

  const [selectedAssessmentOfferingKey, setSelectedAssessmentOfferingKey] = useState<string>('');
  const currentAssessmentOffering = useMemo(() => {
    return facultyOfferings.find(o => o.key === selectedAssessmentOfferingKey) || null;
  }, [facultyOfferings, selectedAssessmentOfferingKey]);

  // Sync selectedAssessmentOfferingKey with selectedClassId / facultyOfferings
  useEffect(() => {
    if (facultyOfferings.length === 0) return;
    if (!selectedAssessmentOfferingKey || !facultyOfferings.some(o => o.key === selectedAssessmentOfferingKey)) {
      const matchByClass = facultyOfferings.find(o => o.sections.some(s => s.id === selectedClassId));
      const matchBySubject = facultyOfferings.find(o => o.courseCode === selectedSubjectCode);
      const initial = matchByClass || matchBySubject || facultyOfferings[0];
      setSelectedAssessmentOfferingKey(initial.key);
      if (initial.courseCode !== selectedSubjectCode) {
        setSelectedSubjectCode(initial.courseCode);
      }
      if (initial.sections.length > 0 && !initial.sections.some(s => s.id === selectedClassId)) {
        setSelectedClassId(initial.sections[0].id);
      }
    }
  }, [facultyOfferings, selectedClassId, selectedSubjectCode, selectedAssessmentOfferingKey]);

  // When switching to assessments tab, sync offering with selectedClassId if valid
  useEffect(() => {
    if (activeSubTab === 'assessments' && facultyOfferings.length > 0) {
      const matchByClass = facultyOfferings.find(o => o.sections.some(s => s.id === selectedClassId));
      if (matchByClass && matchByClass.key !== selectedAssessmentOfferingKey) {
        setSelectedAssessmentOfferingKey(matchByClass.key);
      }
    }
  }, [activeSubTab, selectedClassId, facultyOfferings, selectedAssessmentOfferingKey]);

  // Assessment Manager Table Grading Config State
  const [assessmentConfigStatus, setAssessmentConfigStatus] = useState<OfferingConfigStatus>('loading');
  const [assessmentConfig, setAssessmentConfig] = useState<FacultyGradingConfiguration | null>(null);
  const [assessmentConfigError, setAssessmentConfigError] = useState<string | null>(null);

  const loadAssessmentOfferingConfig = async (offering: FacultyOffering) => {
    setAssessmentConfigStatus('loading');
    setAssessmentConfigError(null);
    try {
      const res = await getFacultyGradingConfigApi({
        courseId: offering.courseId,
        semester: offering.canonicalSemester,
        schoolYear: offering.canonicalSchoolYear,
      });
      if (res.configuration && Array.isArray(res.configuration.categories) && res.configuration.categories.length > 0) {
        setAssessmentConfig(res.configuration);
        setAssessmentConfigStatus('configured');
      } else if (res.configuration === null) {
        setAssessmentConfig(null);
        setAssessmentConfigStatus('unconfigured');
      } else {
        setAssessmentConfig(null);
        setAssessmentConfigStatus('unconfigured');
      }
    } catch (err) {
      setAssessmentConfig(null);
      setAssessmentConfigStatus('error');
      setAssessmentConfigError(err instanceof Error ? err.message : 'Failed to load grading configuration.');
    }
  };

  // Re-fetch config when assessment tab is active or selected offering changes
  useEffect(() => {
    if (activeSubTab === 'assessments' && currentAssessmentOffering) {
      loadAssessmentOfferingConfig(currentAssessmentOffering);
    }
  }, [activeSubTab, currentAssessmentOffering?.key]);

  // Modal Grading Config State
  const [isAssessmentModalOpen, setIsAssessmentModalOpen] = useState(false);
  const [editingAssessment, setEditingAssessment] = useState<Assessment | null>(null);
  const [modalConfigStatus, setModalConfigStatus] = useState<OfferingConfigStatus>('loading');
  const [modalConfig, setModalConfig] = useState<FacultyGradingConfiguration | null>(null);
  const [modalConfigError, setModalConfigError] = useState<string | null>(null);
  const [assGradingCategoryId, setAssGradingCategoryId] = useState<string>('');
  const [modalCategoryWarning, setModalCategoryWarning] = useState<boolean>(false);
  // Set when Faculty try to add an assessment to a course that has no saved grade weights yet.
  const [weightsRequiredOffering, setWeightsRequiredOffering] = useState<{ key: string; courseCode: string; courseName: string } | null>(null);

  // Assessment Form State
  const [assTitle, setAssTitle] = useState('');
  const [assClassId, setAssClassId] = useState('CLINIC-A');
  const [assType, setAssType] = useState<string>('Quiz');
  const [assPeriod, setAssPeriod] = useState<'Midterm' | 'Final'>('Midterm');
  const [assMaxScore, setAssMaxScore] = useState<number | ''>('');
  const [assDueDate, setAssDueDate] = useState('');
  const [assInstructions, setAssInstructions] = useState('');
  const [assRemarks, setAssRemarks] = useState('');
  const [assStatus, setAssStatus] = useState<'Active' | 'Closed'>('Active');
  const [assTransmutationEnabled, setAssTransmutationEnabled] = useState(true);
  const [assAttendanceDate, setAssAttendanceDate] = useState('');
  const [assAttendanceCode, setAssAttendanceCode] = useState('');
  const [isTransmutationSectionOpen, setIsTransmutationSectionOpen] = useState(false);
  const [assessmentAttempted, setAssessmentAttempted] = useState(false);

  // Personal Assessment Presets State (GRD-005 / 12.16)
  const [assessmentPresets, setAssessmentPresets] = useState<AssessmentPreset[]>([]);
  const [presetsStatus, setPresetsStatus] = useState<'idle' | 'loading' | 'loaded' | 'error'>('idle');
  const [presetsError, setPresetsError] = useState<string | null>(null);
  const [isPresetsModalOpen, setIsPresetsModalOpen] = useState(false);
  const [selectedPresetId, setSelectedPresetId] = useState<string>('');
  const [titleSource, setTitleSource] = useState<'empty' | 'preset' | 'user'>('empty');
  const [presetNotice, setPresetNotice] = useState<string | null>(null);
  const [presetCategoryMismatch, setPresetCategoryMismatch] = useState<string | null>(null);
  const [transmutationLockedByPreset, setTransmutationLockedByPreset] = useState(false);
  const [isSavePresetOpen, setIsSavePresetOpen] = useState(false);
  const [savePresetName, setSavePresetName] = useState('');
  const [savePresetError, setSavePresetError] = useState<string | null>(null);
  const [savingCurrentAsPreset, setSavingCurrentAsPreset] = useState(false);

  const reloadPresets = useCallback(async () => {
    if (user?.role !== 'faculty') return;
    setPresetsStatus('loading');
    setPresetsError(null);
    try {
      const res = await getFacultyAssessmentPresets();
      setAssessmentPresets(Array.isArray(res.presets) ? res.presets : []);
      setPresetsStatus('loaded');
    } catch (err) {
      setPresetsStatus('error');
      setPresetsError(err instanceof Error ? err.message : 'Failed to load assessment presets.');
    }
  }, [user?.role]);

  useEffect(() => {
    if (user?.role === 'faculty') {
      void reloadPresets();
    }
  }, [user?.role, reloadPresets]);

  const loadModalConfigForOffering = async (offering: FacultyOffering): Promise<FacultyGradingConfiguration | null> => {
    setModalConfigStatus('loading');
    setModalConfigError(null);
    try {
      const res = await getFacultyGradingConfigApi({
        courseId: offering.courseId,
        semester: offering.canonicalSemester,
        schoolYear: offering.canonicalSchoolYear,
      });
      if (res.configuration && Array.isArray(res.configuration.categories) && res.configuration.categories.length > 0) {
        setModalConfig(res.configuration);
        setModalConfigStatus('configured');
        return res.configuration;
      } else {
        // Keep an unconfigured offering unconfigured. Defaults are draft choices only;
        // the assessment save guard requires an actual server configuration.
        setModalConfig(null);
        setModalConfigStatus('unconfigured');
        return null;
      }
    } catch (err) {
      setModalConfig(null);
      setModalConfigStatus('error');
      setModalConfigError(err instanceof Error ? err.message : 'Failed to load grading configuration.');
      return null;
    }
  };

  const modalEligibleCategories = useMemo<Array<{
    id?: number | null;
    name: string;
    weight: string;
    gradingPeriod?: 'Midterm' | 'Final' | null;
    sourceKind?: GradingSourceKindEnum | null;
    component?: GradingComponentEnum | null;
  }>>(() => {
    const targetClass = facultyClasses.find(c => c.id === assClassId);
    const targetOffering = targetClass ? getOfferingForClass(targetClass) : currentAssessmentOffering;

    // 0. A saved configuration is authoritative: only its (saved, stable-ID) categories can be chosen.
    if (modalConfigStatus === 'configured' && modalConfig && Array.isArray(modalConfig.categories)) {
      return modalConfig.categories
        .filter(c => (c.gradingPeriod === assPeriod || !c.gradingPeriod) && c.sourceKind !== 'attendance')
        .map(c => ({
          id: c.id,
          name: c.name,
          weight: String(c.weight),
          gradingPeriod: c.gradingPeriod,
          sourceKind: c.sourceKind,
          component: c.component,
        }));
    }

    // 1. If currently editing this offering in the Grade Weights Editor, use active in-memory categories
    if (targetOffering && selectedOfferingKey === targetOffering.key) {
      if (schemaMode === 'periods') {
        const rows = assPeriod === 'Final' ? finalCategories : midtermCategories;
        const validRows = rows.filter(c => c.sourceKind !== 'attendance' && c.name.trim() !== '');
        if (validRows.length > 0) {
          return validRows.map((r) => ({
            id: r.id ?? undefined,
            name: r.name,
            weight: String(r.weight),
            gradingPeriod: assPeriod,
            sourceKind: r.sourceKind,
            component: r.component,
          }));
        }
      } else {
        const validRows = categoryRows.filter(c => c.name.toLowerCase() !== 'attendance' && c.name.trim() !== '');
        if (validRows.length > 0) {
          return validRows.map((r) => ({
            id: r.id ?? undefined,
            name: r.name,
            weight: String(r.weight),
            gradingPeriod: undefined,
            sourceKind: 'assessment' as const,
          }));
        }
      }
    }

    // 2. If modalConfig is configured, use its categories
    if (modalConfig && Array.isArray(modalConfig.categories) && modalConfig.categories.length > 0) {
      const filtered = modalConfig.categories.filter(c =>
        (c.gradingPeriod === assPeriod || !c.gradingPeriod) &&
        c.sourceKind !== 'attendance'
      );
      if (filtered.length > 0) {
        return filtered.map(c => ({
          id: c.id,
          name: c.name,
          weight: String(c.weight),
          gradingPeriod: c.gradingPeriod,
          sourceKind: c.sourceKind,
          component: c.component,
        }));
      }
    }

    // 3. If assessmentConfig is loaded, use its categories
    if (assessmentConfig && Array.isArray(assessmentConfig.categories) && assessmentConfig.categories.length > 0) {
      const filtered = assessmentConfig.categories.filter(c =>
        (c.gradingPeriod === assPeriod || !c.gradingPeriod) &&
        c.sourceKind !== 'attendance'
      );
      if (filtered.length > 0) {
        return filtered.map(c => ({
          id: c.id,
          name: c.name,
          weight: String(c.weight),
          gradingPeriod: c.gradingPeriod,
          sourceKind: c.sourceKind,
          component: c.component,
        }));
      }
    }

    // 4. In-memory categories from active Grade Weight Editor
    if (schemaMode === 'periods') {
      const rows = assPeriod === 'Final' ? finalCategories : midtermCategories;
      const validRows = rows.filter(c => c.sourceKind !== 'attendance' && c.name.trim() !== '');
      if (validRows.length > 0) {
        return validRows.map((r) => ({
          id: r.id ?? undefined,
          name: r.name,
          weight: String(r.weight),
          gradingPeriod: assPeriod,
          sourceKind: r.sourceKind,
          component: r.component,
        }));
      }
    } else if (categoryRows.length > 0) {
      const validRows = categoryRows.filter(c => c.name.toLowerCase() !== 'attendance' && c.name.trim() !== '');
      if (validRows.length > 0) {
        return validRows.map((r) => ({
          id: r.id ?? undefined,
          name: r.name,
          weight: String(r.weight),
          gradingPeriod: undefined,
          sourceKind: 'assessment' as const,
        }));
      }
    }

    // 5. Fallback to default period draft
    const fallback = buildDefaultPeriodDraft();
    const rows = assPeriod === 'Final' ? fallback.finalCategories : fallback.midtermCategories;
    return rows.filter(c => c.sourceKind !== 'attendance').map((r) => ({
      id: undefined,
      name: r.name,
      weight: String(r.weight),
      gradingPeriod: assPeriod,
      sourceKind: r.sourceKind,
      component: r.component,
    }));
  }, [
    modalConfig,
    modalConfigStatus,
    assessmentConfig,
    assPeriod,
    assClassId,
    facultyClasses,
    currentAssessmentOffering,
    selectedOfferingKey,
    schemaMode,
    midtermCategories,
    finalCategories,
    categoryRows,
  ]);

  const handlePeriodChange = (newPeriod: 'Midterm' | 'Final') => {
    setAssPeriod(newPeriod);
    const targetClass = facultyClasses.find(c => c.id === assClassId);
    const targetOffering = targetClass ? getOfferingForClass(targetClass) : currentAssessmentOffering;

    let nextEligible: Array<{ id?: number | string | null; name: string; weight: string | number; component?: GradingComponentEnum | null }> = [];
    if (modalConfigStatus === 'configured' && modalConfig?.schemaMode === 'periods' && Array.isArray(modalConfig.categories)) {
      // Period changes in this modal must use the same saved categories shown by its picker.
      // The editor may contain unsaved component reassignment drafts for this offering.
      nextEligible = modalConfig.categories.filter(
        c => (c.gradingPeriod === newPeriod || !c.gradingPeriod) && c.sourceKind !== 'attendance'
      );
    } else if (targetOffering && selectedOfferingKey === targetOffering.key && schemaMode === 'periods') {
      const rows = newPeriod === 'Final' ? finalCategories : midtermCategories;
      nextEligible = rows.filter(c => c.sourceKind !== 'attendance' && c.name.trim() !== '');
    } else if (modalConfig && modalConfig.schemaMode === 'periods') {
      nextEligible = modalConfig.categories.filter(
        c => (c.gradingPeriod === newPeriod || !c.gradingPeriod) && c.sourceKind !== 'attendance'
      );
    } else {
      const fallback = buildDefaultPeriodDraft();
      const rows = newPeriod === 'Final' ? fallback.finalCategories : fallback.midtermCategories;
      nextEligible = rows.filter(c => c.sourceKind !== 'attendance');
    }

    const selectedCurrentCategory = modalEligibleCategories.find(c =>
      assGradingCategoryId && (String(c.id) === assGradingCategoryId || categoryOptionKey(c, assPeriod) === assGradingCategoryId)
    );
    const usesGroupedCategories = modalConfigStatus === 'configured' && modalConfig
      ? modalConfig.componentMode === 'lecture_laboratory'
      : Boolean(targetOffering && selectedOfferingKey === targetOffering.key && schemaMode === 'periods' && componentMode === 'lecture_laboratory');
    const preferredComponent = usesGroupedCategories ? selectedCurrentCategory?.component : undefined;
    const currentMatches = preferredComponent
      ? nextEligible.find(c => c.name === assType && c.component === preferredComponent)
      ?? nextEligible.find(c => assGradingCategoryId && (String(c.id) === assGradingCategoryId || categoryOptionKey(c, newPeriod) === assGradingCategoryId) && c.component === preferredComponent)
      : nextEligible.find(
        c => (assGradingCategoryId && String(c.id) === String(assGradingCategoryId)) || c.name === assType
      );
    if (currentMatches) {
      setAssGradingCategoryId(currentMatches.id ? String(currentMatches.id) : '');
      setAssType(currentMatches.name);
      setModalCategoryWarning(false);
    } else if (nextEligible.length > 0) {
      const fallbackCategory = preferredComponent
        ? nextEligible.find(c => c.component === preferredComponent)
        : nextEligible[0];
      if (fallbackCategory) {
        setAssGradingCategoryId(fallbackCategory.id ? String(fallbackCategory.id) : '');
        setAssType(fallbackCategory.name);
        setModalCategoryWarning(false);
      } else {
        setAssGradingCategoryId('');
        setAssType('');
        setModalCategoryWarning(true);
      }
    } else {
      setAssGradingCategoryId('');
      setAssType('');
      setModalCategoryWarning(true);
    }
  };

  const [liveAttendanceSessions, setLiveAttendanceSessions] = useState<FacultyAttendanceSessionOption[]>([]);
  const attendanceSessionsReqRef = useRef(0);

  useEffect(() => {
    if (!isAssessmentModalOpen || !assClassId) {
      setLiveAttendanceSessions([]);
      return;
    }
    const seq = ++attendanceSessionsReqRef.current;
    setLiveAttendanceSessions([]);
    getFacultyAttendanceSessionsApi(assClassId)
      .then(res => {
        if (seq !== attendanceSessionsReqRef.current) return;
        setLiveAttendanceSessions(Array.isArray(res?.sessions) ? res.sessions : []);
      })
      .catch(() => {
        if (seq !== attendanceSessionsReqRef.current) return;
        setLiveAttendanceSessions([]);
      });
  }, [isAssessmentModalOpen, assClassId]);

  const attendanceSessionOptions = useMemo(() => {
    const grouped = new Map<string, Set<string>>();
    const addCode = (date: string | null | undefined, code: string | null | undefined) => {
      if (!date || !code) return;
      const codes = grouped.get(date) ?? new Set<string>();
      codes.add(code);
      grouped.set(date, codes);
    };
    liveAttendanceSessions
      .filter(session => (!session.classId || String(session.classId) === String(assClassId)) && session.status !== 'revoked')
      .forEach(session => addCode(session.date, session.sessionCode));
    attendanceRecords
      .filter(record => String(record.classId) === String(assClassId) && !!record.sessionCode)
      .forEach(record => addCode(record.date, record.sessionCode));
    if (editingAssessment && String(editingAssessment.classId) === String(assClassId)) {
      addCode(editingAssessment.attendanceSessionDate, editingAssessment.attendanceSessionCode);
    }
    return Array.from(grouped.entries())
      .sort(([left], [right]) => right.localeCompare(left))
      .map(([date, codes]) => ({ date, codes: Array.from(codes).sort() }));
  }, [liveAttendanceSessions, attendanceRecords, assClassId, editingAssessment]);

  const attendanceCodesForDate = useMemo(
    () => attendanceSessionOptions.find(option => option.date === assAttendanceDate)?.codes ?? [],
    [attendanceSessionOptions, assAttendanceDate],
  );

  const activeAssessments = useMemo(() => {
    if (activeSubTab === 'assessments') {
      const offeringSectionIds = currentAssessmentOffering?.sections.map(s => String(s.id)) ?? [];
      return assessments.filter(a =>
        offeringSectionIds.includes(String(a.classId)) &&
        a.status !== 'Archived'
      );
    }
    return assessments.filter(a =>
      a.subjectCode === selectedSubjectCode &&
      a.classId === selectedClassId &&
      a.status !== 'Archived'
    );
  }, [assessments, activeSubTab, currentAssessmentOffering, selectedSubjectCode, selectedClassId]);

  // Assessments Manager Filters State
  const [assessmentSearch, setAssessmentSearch] = useState('');
  const [assessmentPeriodFilter, setAssessmentPeriodFilter] = useState<'all' | 'Midterm' | 'Final'>('all');
  const [assessmentCategoryFilter, setAssessmentCategoryFilter] = useState<string>('all');
  const [assessmentStatusFilter, setAssessmentStatusFilter] = useState<string>('all');

  const filteredAssessments = useMemo(() => {
    return activeAssessments.filter(ass => {
      // 1. Search query filter
      if (assessmentSearch.trim()) {
        const query = assessmentSearch.toLowerCase().trim();
        const matchesTitle = ass.title.toLowerCase().includes(query);
        const matchesInstructions = (ass.instructions || '').toLowerCase().includes(query);
        const matchedCat = assessmentConfig?.categories.find(c => String(c.id) === String(ass.gradingCategoryId));
        const matchesCategory = matchedCat?.name.toLowerCase().includes(query) || false;
        if (!matchesTitle && !matchesInstructions && !matchesCategory) return false;
      }

      // 2. Grading Period filter
      if (assessmentPeriodFilter !== 'all') {
        if (ass.gradingPeriod !== assessmentPeriodFilter) return false;
      }

      // 3. Status filter
      if (assessmentStatusFilter !== 'all') {
        if (ass.status !== assessmentStatusFilter) return false;
      }

      // 4. Category filter
      if (assessmentCategoryFilter !== 'all') {
        if (String(ass.gradingCategoryId ?? '') !== String(assessmentCategoryFilter)) return false;
      }

      return true;
    });
  }, [
    activeAssessments,
    assessmentSearch,
    assessmentPeriodFilter,
    assessmentStatusFilter,
    assessmentCategoryFilter,
    assessmentConfig,
  ]);

  const openNewAssessmentModal = async () => {
    const modalAvailableSections = availableClasses.length > 0
      ? availableClasses
      : (currentAssessmentOffering?.sections ?? []);
    const initialClassId = modalAvailableSections.some(classItem => classItem.id === selectedClassId)
      ? selectedClassId
      : (modalAvailableSections[0]?.id ?? '');

    // New assessments must link to a saved grading category, so the course needs saved weights first.
    const precheckClass = facultyClasses.find(c => c.id === initialClassId);
    const precheckOffering = precheckClass ? getOfferingForClass(precheckClass) : currentAssessmentOffering;
    if (precheckOffering) {
      let hasSavedWeights = false;
      let lookupFailed = false;
      try {
        const res = await getFacultyGradingConfigApi({
          courseId: precheckOffering.courseId,
          semester: precheckOffering.canonicalSemester,
          schoolYear: precheckOffering.canonicalSchoolYear,
        });
        hasSavedWeights = Boolean(res.configuration && Array.isArray(res.configuration.categories) && res.configuration.categories.length > 0);
      } catch {
        lookupFailed = true; // the form shows its own retry state below
      }
      if (!hasSavedWeights && !lookupFailed) {
        setWeightsRequiredOffering(precheckOffering);
        return;
      }
    }

    setEditingAssessment(null);
    setAssessmentAttempted(false);
    setAssTitle('');
    setTitleSource('empty');
    setSelectedPresetId('');
    setPresetNotice(null);
    setPresetCategoryMismatch(null);
    setTransmutationLockedByPreset(false);
    setIsSavePresetOpen(false);
    setSavePresetName('');
    setSavePresetError(null);
    setAssClassId(initialClassId);
    setAssGradingCategoryId('');
    setAssType('');
    setModalCategoryWarning(false);
    setAssPeriod('Midterm');
    setAssMaxScore('');
    setAssDueDate('');
    setAssInstructions('');
    setAssRemarks('');
    setAssStatus('Active');
    setAssTransmutationEnabled(true);
    setAssAttendanceDate('');
    setAssAttendanceCode('');
    setIsTransmutationSectionOpen(false);
    setIsAssessmentModalOpen(true);

    const initialClass = facultyClasses.find(c => c.id === initialClassId);
    const offering = initialClass ? getOfferingForClass(initialClass) : currentAssessmentOffering;

    // Faculty must pick the grading category explicitly; nothing is preselected.
    if (offering) {
      await loadModalConfigForOffering(offering);
    } else {
      setModalConfigStatus('configured');
    }
  };

  const openEditAssessmentModal = async (ass: Assessment) => {
    setEditingAssessment(ass);
    setAssessmentAttempted(false);
    setAssTitle(ass.title);
    setTitleSource('user');
    setSelectedPresetId('');
    setPresetNotice(null);
    setPresetCategoryMismatch(null);
    setTransmutationLockedByPreset(false);
    setIsSavePresetOpen(false);
    setSavePresetName('');
    setSavePresetError(null);
    const targetClassId = ass.classId;
    setAssClassId(targetClassId);
    setAssPeriod(ass.gradingPeriod);
    setAssMaxScore(ass.maxScore);
    setAssDueDate(ass.dueDate ?? '');
    setAssInstructions(ass.instructions || '');
    setAssRemarks(ass.remarks || '');
    setAssStatus(ass.status === 'Archived' ? 'Active' : ass.status);
    setAssTransmutationEnabled(ass.transmutationEnabled ?? false);
    setAssAttendanceDate(ass.attendanceSessionDate || '');
    setAssAttendanceCode(ass.attendanceSessionCode || '');
    setAssGradingCategoryId(ass.gradingCategoryId ? String(ass.gradingCategoryId) : '');
    setAssType(ass.type || '');
    setModalCategoryWarning(false);
    setIsTransmutationSectionOpen(Boolean(ass.transmutationEnabled));
    setIsAssessmentModalOpen(true);

    const assClass = facultyClasses.find(c => c.id === ass.classId);
    const offering = assClass ? getOfferingForClass(assClass) : currentAssessmentOffering;
    if (offering) {
      const cfg = await loadModalConfigForOffering(offering);
      if (cfg && Array.isArray(cfg.categories) && cfg.categories.length > 0) {
        const matchedCat = cfg.categories.find(c =>
          String(c.id) === String(ass.gradingCategoryId) &&
          (cfg.schemaMode !== 'periods' || c.gradingPeriod === ass.gradingPeriod) &&
          c.sourceKind !== 'attendance'
        );
        if (matchedCat) {
          setAssGradingCategoryId(String(matchedCat.id));
          setAssType(matchedCat.name);
          setModalCategoryWarning(false);
        } else {
          setAssGradingCategoryId('');
          setAssType('');
          setModalCategoryWarning(true);
        }
      } else {
        setAssGradingCategoryId('');
        setAssType(ass.type || 'Quiz');
        setModalCategoryWarning(false);
      }
    } else {
      setModalConfigStatus('unconfigured');
      setAssGradingCategoryId('');
      setAssType(ass.type || 'Quiz');
      setModalCategoryWarning(false);
    }
  };

  const handleApplyPreset = (presetId: string) => {
    setSelectedPresetId(presetId);
    if (!presetId) {
      setPresetNotice(null);
      setPresetCategoryMismatch(null);
      setTransmutationLockedByPreset(false);
      return;
    }
    const preset = assessmentPresets.find((p) => p.id === presetId);
    if (!preset) return;

    const targetPeriod: 'Midterm' | 'Final' = preset.gradingPeriod ?? assPeriod;
    const targetCategories =
      modalConfigStatus === 'configured' && modalConfig
        ? eligibleCategoriesForPeriod(modalConfig, targetPeriod)
        : modalEligibleCategories;

    setAssPeriod(targetPeriod);
    setModalCategoryWarning(false);

    let matchedCatName: string | null = null;
    if (preset.categoryComponent && preset.categoryName) {
      const activeComponentMode = modalConfig?.componentMode ?? 'combined';
      const { matchedCategory, mismatchNotice } = matchPresetCategory(
        preset,
        targetCategories,
        activeComponentMode,
      );
      if (matchedCategory) {
        setAssGradingCategoryId(categoryOptionKey(matchedCategory, targetPeriod));
        setAssType(matchedCategory.name);
        setPresetCategoryMismatch(null);
        matchedCatName = matchedCategory.name;
      } else {
        setAssGradingCategoryId('');
        setAssType('');
        setPresetCategoryMismatch(mismatchNotice);
      }
    } else {
      setPresetCategoryMismatch(null);
      if (targetPeriod !== assPeriod && assGradingCategoryId) {
        const stillValid = targetCategories.find(
          (c) => String(c.id) === assGradingCategoryId || categoryOptionKey(c, targetPeriod) === assGradingCategoryId,
        );
        if (!stillValid) {
          setAssGradingCategoryId('');
          setAssType('');
        } else {
          matchedCatName = stillValid.name;
        }
      } else {
        matchedCatName = assType || null;
      }
    }

    if (titleSource !== 'user' && preset.titleTemplate) {
      const nextTitle = computeAutoNumberedTitle(
        preset.titleTemplate,
        assessments,
        assClassId,
        targetPeriod,
      );
      setAssTitle(nextTitle);
      setTitleSource('preset');
    }

    if (preset.maxScore !== null && preset.maxScore !== undefined) {
      setAssMaxScore(preset.maxScore);
    }

    if (preset.instructions !== null && preset.instructions !== undefined) {
      setAssInstructions(preset.instructions);
    }

    if (preset.transmutationEnabled !== null && preset.transmutationEnabled !== undefined) {
      setAssTransmutationEnabled(preset.transmutationEnabled);
      setTransmutationLockedByPreset(true);
    } else {
      setTransmutationLockedByPreset(false);
      setAssTransmutationEnabled(defaultTransmutationEnabled(matchedCatName ?? (assType || null)));
    }

    setPresetNotice(`Applied preset "${preset.name}". Every field remains editable.`);
  };

  const handleSaveCurrentAsPreset = async () => {
    const selectedCategory = modalEligibleCategories.find(
      (c) =>
        assGradingCategoryId !== '' &&
        (String(c.id) === assGradingCategoryId || categoryOptionKey(c, assPeriod) === assGradingCategoryId),
    );
    const rawMaxScore = assMaxScore === '' ? null : assMaxScore;

    const validationErrors = validatePresetDraft(
      {
        name: savePresetName.trim(),
        titleTemplate: assTitle.trim() || null,
        gradingPeriod: assPeriod,
        categoryComponent: selectedCategory ? ((selectedCategory.component ?? 'Lecture') as 'Lecture' | 'Laboratory') : null,
        categoryName: selectedCategory ? selectedCategory.name.trim() : null,
        maxScore: rawMaxScore,
        transmutationEnabled: assTransmutationEnabled,
        instructions: assInstructions.trim() || null,
      },
      assessmentPresets,
      null,
    );
    const firstError =
      validationErrors.limit ??
      validationErrors.name ??
      validationErrors.titleTemplate ??
      validationErrors.categoryComponent ??
      validationErrors.categoryName ??
      validationErrors.maxScore ??
      validationErrors.instructions ??
      null;
    if (firstError) {
      setSavePresetError(firstError);
      return;
    }

    const payload = {
      name: savePresetName.trim(),
      titleTemplate: assTitle.trim() || null,
      gradingPeriod: assPeriod,
      categoryComponent: selectedCategory ? ((selectedCategory.component ?? 'Lecture') as 'Lecture' | 'Laboratory') : null,
      categoryName: selectedCategory ? selectedCategory.name.trim() : null,
      maxScore: typeof rawMaxScore === 'number' ? rawMaxScore : null,
      transmutationEnabled: assTransmutationEnabled,
      instructions: assInstructions.trim() || null,
    };

    setSavingCurrentAsPreset(true);
    setSavePresetError(null);
    try {
      const res = await createFacultyAssessmentPreset(payload);
      setAssessmentPresets((prev) => [res.preset, ...prev.filter((item) => item.id !== res.preset.id)]);
      setPresetsStatus('loaded');
      setSelectedPresetId(res.preset.id);
      setIsSavePresetOpen(false);
      setSavePresetName('');
      setSavePresetError(null);
      setPresetNotice('Preset saved to your account.');
    } catch (err) {
      setSavePresetError(err instanceof Error ? err.message : 'Could not save assessment preset.');
    } finally {
      setSavingCurrentAsPreset(false);
    }
  };

  const [maxScoreToConfirm, setMaxScoreToConfirm] = useState<number | null>(null);

  // Field problems for the assessment form (shown inline once Confirm was pressed).
  const assessmentProblems = useMemo(() => {
    const out: { key: string; label: string; message: string }[] = [];
    const add = (key: string, label: string, message: string) => out.push({ key, label, message });
    if (!assTitle.trim()) add('title', 'Assessment Title', 'Enter an assessment title.');
    const parsedMaxScore = typeof assMaxScore === 'number' ? assMaxScore : parseInt(String(assMaxScore), 10);
    if (isNaN(parsedMaxScore) || parsedMaxScore <= 0) add('max-score', 'Maximum Score', 'Enter a maximum score greater than 0.');
    if (modalConfigStatus === 'configured' && !assGradingCategoryId) add('category', 'Category Type', 'Choose a grading category.');
    return out;
  }, [assTitle, assMaxScore, modalConfigStatus, assGradingCategoryId]);
  const shownAssessmentProblems = assessmentAttempted ? assessmentProblems : [];
  const assessmentProblemMsg = (key: string) => shownAssessmentProblems.find(p => p.key === key)?.message;
  const assessmentInvalidCls = 'border-rose-300 dark:border-rose-700 bg-rose-50/60 dark:bg-rose-950/30';
  const assessmentFieldCls = (key: string, base: string) => (assessmentProblemMsg(key) ? assessmentInvalidCls : base);
  const assessmentFieldErr = (key: string) => {
    const msg = assessmentProblemMsg(key);
    return msg ? <p id={`assessment-err-${key}`} className="mt-1 text-[10px] font-semibold text-rose-600 dark:text-rose-400">{msg}</p> : null;
  };
  const assessmentFieldAria = (key: string) => (assessmentProblemMsg(key) ? { 'aria-invalid': true as const, 'aria-describedby': `assessment-err-${key}` } : {});
  const focusAssessmentField = (key: string) => {
    const el = document.getElementById(`assessment-${key}`);
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el?.focus({ preventScroll: true });
  };

  const handleAssessmentSubmit = async (e: React.FormEvent | null, maxScoreConfirmed = false) => {
    e?.preventDefault();
    if (assessmentProblems.length > 0) {
      setAssessmentAttempted(true);
      focusAssessmentField(assessmentProblems[0].key);
      return;
    }
    if (!availableClasses.some(classItem => classItem.id === assClassId)) {
      showFeedback('Select an active class or section for the selected course.', 'error');
      return;
    }
    if (modalConfigStatus === 'loading') {
      showFeedback('Wait for the grading configuration to load.', 'error');
      return;
    }
    if (modalConfigStatus === 'error') {
      showFeedback('Cannot save assessment while grading configuration is in an error state. Reload the page to load the configuration again.', 'error');
      return;
    }
    if (!assGradingCategoryId && !assType) {
      showFeedback('Select a category from the active configuration.', 'error');
      return;
    }
    if (!editingAssessment && modalConfigStatus === 'unconfigured') {
      showFeedback('Set up and save grade weights for this course before adding assessments.', 'error');
      return;
    }

    if (assTransmutationEnabled && ((assAttendanceDate && !assAttendanceCode) || (!assAttendanceDate && assAttendanceCode))) {
      showFeedback('The attendance link is incomplete. Select both a session date and a session code, or leave both blank for no attendance link.', 'error');
      return;
    }

    const targetClass = facultyClasses.find(c => c.id === assClassId);
    const targetSubjectCode = targetClass?.courseCode || selectedSubjectCode;

    const numericCategoryId = modalConfigStatus === 'configured' && assGradingCategoryId && !isNaN(Number(assGradingCategoryId)) && Number(assGradingCategoryId) > 0
      ? Number(assGradingCategoryId)
      : null;

    const parsedMaxScore = typeof assMaxScore === 'number' ? assMaxScore : parseInt(String(assMaxScore), 10);
    if (!maxScoreConfirmed && parsedMaxScore > 500 && parsedMaxScore !== editingAssessment?.maxScore) {
      setMaxScoreToConfirm(parsedMaxScore);
      return;
    }

    const candidate: any = editingAssessment
      ? {
        ...editingAssessment,
        title: assTitle.trim(),
        type: assType,
        classId: assClassId,
        gradingPeriod: assPeriod,
        maxScore: parsedMaxScore,
        dueDate: assDueDate || null,
        instructions: assInstructions,
        remarks: assRemarks,
        status: assStatus as 'Active' | 'Closed' | 'Archived',
        transmutationEnabled: assTransmutationEnabled,
        attendanceSessionDate: assAttendanceDate || null,
        attendanceSessionCode: assAttendanceCode || null,
        ...(numericCategoryId ? { gradingCategoryId: numericCategoryId } : {}),
      }
      : {
        title: assTitle.trim(),
        type: assType,
        subjectCode: targetSubjectCode,
        classId: assClassId,
        gradingPeriod: assPeriod,
        maxScore: parsedMaxScore,
        dueDate: assDueDate || null,
        instructions: assInstructions,
        remarks: assRemarks,
        status: assStatus as 'Active' | 'Closed' | 'Archived',
        transmutationEnabled: assTransmutationEnabled,
        attendanceSessionDate: assAttendanceDate || null,
        attendanceSessionCode: assAttendanceCode || null,
        ...(numericCategoryId ? { gradingCategoryId: numericCategoryId } : {}),
      };

    if (!numericCategoryId) {
      delete candidate.gradingCategoryId;
    }

    try {
      const response = await saveFacultyAssessmentsApi([candidate]);
      const persistedAssessment = response.assessments?.[0];
      if (response.assessments?.length !== 1
        || !persistedAssessment?.id
        || persistedAssessment.classId !== assClassId
        || persistedAssessment.title !== assTitle.trim()) {
        throw new Error('The server did not confirm this assessment for the selected class. Try saving again.');
      }
      await refreshAssessments();
      setSelectedClassId(assClassId);
      setSubmissionRefreshKey(k => k + 1);
      showFeedback(response.message || 'Assessment saved successfully.', 'success');
      setIsAssessmentModalOpen(false);
    } catch (requestError) {
      showFeedback(requestError instanceof Error ? requestError.message : 'Could not save the assessment.', 'error');
    }
  };

  // ----------------------------------------------------
  // 2. STUDENT SCORES TAB STATE
  // ----------------------------------------------------
  const [selectedAssessmentId, setSelectedAssessmentId] = useState('');
  const [activityFilterPeriod, setActivityFilterPeriod] = useState<'all' | 'Midterm' | 'Final'>('all');
  const [activityFilterType, setActivityFilterType] = useState<string>('all');
  const [activityFilterSearch, setActivityFilterSearch] = useState<string>('');
  const [scoreSearch, setScoreSearch] = useState('');
  const [scoresInputState, setScoresInputState] = useState<Record<string, { score: string; remarks: string }>>({});
  const [isScoresSavedAlert, setIsScoresSavedAlert] = useState(false);
  const [scoresSavedThisVisit, setScoresSavedThisVisit] = useState(false);
  const [autoSaveEnabled, setAutoSaveEnabled] = useState(() => {
    try {
      return localStorage.getItem('dentisys_grading_autosave') !== 'false';
    } catch {
      return true;
    }
  });

  // Auto-save status states
  const [singleSaveStatus, setSingleSaveStatus] = useState<'saved' | 'saving' | 'error' | 'idle'>('saved');
  const singleDirtyRef = useRef(false);
  // Last server values loaded for one assessment: a typed value that differs from it is an unsaved edit.
  const singleBaselineRef = useRef<{ assessmentId: string; inputs: Record<string, { score: string; remarks: string }> }>({ assessmentId: '', inputs: {} });
  const singleScoresRef = useRef<Record<string, { score: string; remarks: string }>>({});
  // Cleared stored scores not yet sent: only a manual save deletes them; they stay empty meanwhile.
  const singlePendingClearRef = useRef<{ assessmentId: string; ids: Set<string> }>({ assessmentId: '', ids: new Set() });
  const matrixPendingClearRef = useRef<Set<string>>(new Set());
  // Save in flight (a ref, not state, so a click right after a blur save is queued instead of lost).
  const singleSavingRef = useRef(false);
  const singleQueuedRef = useRef<{ manual: boolean } | null>(null);
  const saveSingleRef = useRef<(isManual?: boolean) => Promise<void>>(async () => {});
  // Auto-save waits for AUTO_SAVE_IDLE_MS without typing; a pending timer means unsent edits.
  const singleDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const matrixDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const selectedAssessmentIdRef = useRef('');
  selectedAssessmentIdRef.current = selectedAssessmentId;
  const matrixSavingRef = useRef(false);
  const matrixQueuedRef = useRef<{ manual: boolean } | null>(null);
  const saveMatrixRef = useRef<(isManual?: boolean) => Promise<void>>(async () => {});

  const [matrixSaveStatus, setMatrixSaveStatus] = useState<'saved' | 'saving' | 'error' | 'idle'>('saved');
  const matrixDirtyRef = useRef(false);

  const weightsDirtyRef = useRef(false);
  // Unsaved single-view scores or grade weights: lost when the page is left (matrix edits survive in the tab draft).
  const unsavedWorkRef = useRef(false);
  const navigate = useNavigate();
  // Unsaved scores or grade weights (e.g. Auto-save off): let the browser ask before closing or reloading.
  useEffect(() => {
    const warnUnsaved = (event: BeforeUnloadEvent) => {
      if (!weightsDirtyRef.current && !singleDirtyRef.current && !matrixDirtyRef.current
        && !singleDebounceTimerRef.current && !matrixDebounceTimerRef.current) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warnUnsaved);
    return () => window.removeEventListener('beforeunload', warnUnsaved);
  }, []);
  const matrixScoresRef = useRef<Record<string, Record<string, string>>>({});
  const matrixBaselineRef = useRef<Record<string, Record<string, string>>>({});

  const availableActivityTypes = useMemo(() => {
    const types = new Set<string>();
    activeAssessments.forEach(a => {
      if (a.type && a.type.trim()) {
        types.add(a.type.trim());
      }
    });
    return Array.from(types).sort();
  }, [activeAssessments]);

  const activityMidtermCount = useMemo(() => {
    return activeAssessments.filter(a => (a.gradingPeriod ?? 'Midterm') === 'Midterm').length;
  }, [activeAssessments]);

  const activityFinalCount = useMemo(() => {
    return activeAssessments.filter(a => a.gradingPeriod === 'Final').length;
  }, [activeAssessments]);

  const singleActivityFilteredAssessments = useMemo(() => {
    return activeAssessments.filter(a => matchesActivityFilters(a, activityFilterPeriod, activityFilterType, activityFilterSearch));
  }, [activeAssessments, activityFilterPeriod, activityFilterType, activityFilterSearch]);

  // Set default assessment when subject/class or filter changes
  useEffect(() => {
    // Never switch away from a sheet with unsaved scores (e.g. while typing in the search box).
    if (hasUnsavedSingleScores()) return;
    if (singleActivityFilteredAssessments.length > 0) {
      if (!singleActivityFilteredAssessments.some(a => a.id === selectedAssessmentId)) {
        setSelectedAssessmentId(singleActivityFilteredAssessments[0].id);
      }
    }
  }, [singleActivityFilteredAssessments, selectedAssessmentId]);

  const activeAssessment = useMemo(() => {
    return assessments.find(a => a.id === selectedAssessmentId);
  }, [assessments, selectedAssessmentId]);

  // Load existing student scores
  useEffect(() => {
    if (!selectedAssessmentId) return;
    const initialInputs: Record<string, { score: string; remarks: string }> = {};
    activeStudents.forEach(student => {
      const match = assessmentScores.find(
        s => s.assessmentId === selectedAssessmentId && s.studentId === student.id
      );
      initialInputs[student.id] = {
        score: match ? match.score.toString() : '',
        remarks: match?.remarks || ''
      };
    });
    const pending = singlePendingClearRef.current;
    const baseline = singleBaselineRef.current;
    const server = initialInputs;
    singleBaselineRef.current = { assessmentId: selectedAssessmentId, inputs: server };
    // Same sheet with a pending clear: keep the current inputs so in-progress typing is not lost.
    // Likewise while an invalid score is still typed (held back by auto-save).
    if (pending.assessmentId === selectedAssessmentId
      && (pending.ids.size > 0 || hasInvalidSingleScore())
      && activeStudents.every(student => student.id in singleScoresRef.current)) {
      setScoresInputState({ ...singleScoresRef.current });
      singleDirtyRef.current = true;
      return;
    }
    const keep = pending.assessmentId === selectedAssessmentId
      ? [...pending.ids].filter(id => server[id] && singleScoresRef.current[id]?.score === '')
      : [];
    // Same sheet refreshed (e.g. a save finished): keep fields typed since the last server load.
    let dirty = keep.length > 0;
    const merged: Record<string, { score: string; remarks: string }> = {};
    Object.entries(server).forEach(([id, srv]) => {
      const local = singleScoresRef.current[id];
      const base = baseline.inputs[id];
      merged[id] = { ...srv };
      if (baseline.assessmentId !== selectedAssessmentId || !local || !base) return;
      if (local.score !== base.score) {
        merged[id].score = local.score;
        // "5.0" saved as 5 is not an unsaved change.
        if (local.score !== srv.score && !(local.score !== '' && srv.score !== '' && Number(local.score) === Number(srv.score))) dirty = true;
      }
      if (local.remarks !== base.remarks) {
        merged[id].remarks = local.remarks;
        if (local.remarks !== srv.remarks) dirty = true;
      }
    });
    keep.forEach(id => { merged[id] = { ...merged[id], score: '' }; });
    singlePendingClearRef.current = { assessmentId: selectedAssessmentId, ids: new Set(keep) };
    setScoresInputState(merged);
    singleScoresRef.current = merged;
    singleDirtyRef.current = dirty;
    setSingleSaveStatus(singleSavingRef.current ? 'saving' : 'saved');
    setIsScoresSavedAlert(false);
  }, [selectedAssessmentId, activeStudents, assessmentScores]);

  // Validates a single score input
  const validateSingleScore = (scoreStr: string, maxScore: number): boolean => {
    if (!scoreStr) return true; // empty is allowed, means ungraded
    const num = parseFloat(scoreStr);
    return !isNaN(num) && num >= 0 && num <= maxScore;
  };

  // The save endpoint recomputes the class's grades itself and returns the results.
  const showRecomputeNotice = (response?: { results?: FacultyGradeComputeResult[]; recomputeFailed?: boolean }): void => {
    setSubmissionRefreshKey(k => k + 1);
    if (response?.recomputeFailed) {
      showFeedback('Scores saved, but persisted grade recomputation could not complete.', 'info');
    } else if (response?.results?.some(result => result.status === 'incomplete_attendance')) {
      showFeedback('Scores saved. Some grades remain incomplete until linked attendance is available.', 'info');
    }
  };

  const hasStoredScore = (assessmentId: string, studentId: string): boolean =>
    assessmentScores.some(score => score.assessmentId === assessmentId && score.studentId === studentId);

  // Single Assessment Saving Logic (Auto & Manual)
  const performSaveSingleScores = async (isManual = false) => {
    if (!selectedAssessmentId || !activeAssessment) return;
    if (singleSavingRef.current) {
      singleQueuedRef.current = { manual: isManual || !!singleQueuedRef.current?.manual };
      return;
    }

    let invalidCount = 0;
    const invalidEntries: InvalidScoreEntry[] = [];
    const saveList: FacultyScoreEntry[] = [];
    const cleared = new Set<string>();
    const currentScores = singleScoresRef.current;

    Object.entries(currentScores).forEach(([studentId, val]) => {
      if (val.score === '') {
        if (hasStoredScore(selectedAssessmentId, studentId)) {
          if (isManual) saveList.push({ studentId, score: null, remarks: val.remarks });
          else cleared.add(studentId);
        }
        return;
      }

      const num = parseFloat(val.score);
      if (isNaN(num) || num < 0 || num > activeAssessment.maxScore) {
        invalidCount++;
        invalidEntries.push({ key: studentId, name: activeStudents.find(s => s.id === studentId)?.name ?? studentId, value: val.score, max: activeAssessment.maxScore });
      } else {
        saveList.push({
          studentId,
          score: num,
          remarks: val.remarks
        });
      }
    });

    // Auto-save skips invalid scores (kept as typed, dirty stays true); manual save refuses outright.
    if (invalidCount > 0 && isManual) {
      const rowOrder = (key: string) => activeStudents.findIndex(s => s.id === key);
      invalidEntries.sort((a, b) => rowOrder(a.key) - rowOrder(b.key));
      showFeedback(invalidScoresMessage(invalidEntries), 'error');
      focusInvalidScore(invalidEntries[0].key);
      return;
    }

    if (saveList.length === 0) {
      singlePendingClearRef.current = { assessmentId: selectedAssessmentId, ids: cleared };
      singleDirtyRef.current = cleared.size > 0 || invalidCount > 0;
      return;
    }

    setSingleSaveStatus('saving');
    singleSavingRef.current = true;
    const finish = () => {
      singleSavingRef.current = false;
      const queued = singleQueuedRef.current;
      singleQueuedRef.current = null;
      if (queued) setTimeout(() => saveSingleRef.current(queued.manual), 0);
    };
    const savedAssessmentId = selectedAssessmentId;
    try {
      const response = await saveFacultyAssessmentScoresApi(savedAssessmentId, saveList);
      saveAssessmentScores(savedAssessmentId, saveList);
      showRecomputeNotice(response);
      // The sheet was switched while saving (the save ran on leaving it): nothing more to do here.
      if (selectedAssessmentIdRef.current !== savedAssessmentId) {
        finish();
        return;
      }
      singlePendingClearRef.current = { assessmentId: savedAssessmentId, ids: cleared };
      // Scores typed while this request ran are still unsent.
      const unsent = Object.entries(singleScoresRef.current).some(([studentId, val]) => {
        if (val.score === '' || !validateSingleScore(val.score, activeAssessment.maxScore)) return false;
        const sent = saveList.find(e => e.studentId === studentId);
        return !sent || sent.score !== parseFloat(val.score) || (sent.remarks || '') !== val.remarks;
      });
      singleDirtyRef.current = cleared.size > 0 || invalidCount > 0 || unsent;
      setSingleSaveStatus('saved');
      setIsScoresSavedAlert(invalidCount === 0 && !unsent);
      setScoresSavedThisVisit(true);
      if (isManual) {
        showFeedback(`Saved ${saveList.filter(e => e.score !== null).length} scores successfully!`, 'success');
      }
      setTimeout(() => setIsScoresSavedAlert(false), 2500);
    } catch (requestError) {
      setSingleSaveStatus('error');
      if (isManual) {
        showFeedback(requestError instanceof Error ? requestError.message : 'Could not save the assessment scores.', 'error');
      }
    }
    finish();
  };
  saveSingleRef.current = performSaveSingleScores;

  // Auto-save: 10 s after the last edit (each edit restarts the wait), or at once when the sheet is left.
  const scheduleSingleAutoSave = () => {
    if (singleDebounceTimerRef.current) clearTimeout(singleDebounceTimerRef.current);
    singleDebounceTimerRef.current = autoSaveEnabled
      ? setTimeout(() => { singleDebounceTimerRef.current = null; saveSingleRef.current(false); }, AUTO_SAVE_IDLE_MS)
      : null;
  };
  const flushSingleAutoSave = () => {
    if (!singleDebounceTimerRef.current) return;
    clearTimeout(singleDebounceTimerRef.current);
    singleDebounceTimerRef.current = null;
    saveSingleRef.current(false);
  };

  const handleScoreChange = (studentId: string, val: string, field: 'score' | 'remarks') => {
    singleDirtyRef.current = true;
    scheduleSingleAutoSave();
    setScoresInputState(prev => {
      const next = {
        ...prev,
        [studentId]: {
          ...prev[studentId],
          [field]: val
        }
      };
      singleScoresRef.current = next;
      return next;
    });
    setIsScoresSavedAlert(false);
  };

  // Cleared saved scores wait for manual Save, so they count as unsaved even with Auto-save on.
  function hasInvalidSingleScore(): boolean {
    if (!activeAssessment) return false;
    return Object.values(singleScoresRef.current).some(v => !validateSingleScore(v.score, activeAssessment.maxScore));
  }

  function hasUnsavedSingleScores(): boolean {
    return (!autoSaveEnabled && singleDirtyRef.current) || singlePendingClearRef.current.ids.size > 0 || hasInvalidSingleScore();
  }

  const confirmDiscardUnsavedScores = async (): Promise<boolean> => {
    if (!hasUnsavedSingleScores()) return true;
    return requestConfirmation('You have unsaved scores for this assessment. Switching will discard them. Continue?', 'Discard unsaved scores?');
  };

  // Period/category change: ask only when the current assessment would drop out of the list.
  const changeActivityFilter = async (period: 'all' | 'Midterm' | 'Final', type: string) => {
    if (activeAssessment && !matchesActivityFilters(activeAssessment, period, type, activityFilterSearch)) {
      if (!await confirmDiscardUnsavedScores()) return;
      // Discarded: drop the unsaved state so the auto-select effect may switch assessments.
      flushSingleAutoSave();
      singleDirtyRef.current = false;
      singlePendingClearRef.current = { assessmentId: '', ids: new Set() };
    }
    setActivityFilterPeriod(period);
    setActivityFilterType(type);
  };

  const handleManualSaveScores = async () => {
    if (singleDebounceTimerRef.current) clearTimeout(singleDebounceTimerRef.current);
    singleDebounceTimerRef.current = null;
    if (singlePendingClears.size > 0 && !hasInvalidSingleScore()
      && !await requestConfirmation(`Remove ${singlePendingClears.size} saved score${singlePendingClears.size === 1 ? '' : 's'}? This deletes ${singlePendingClears.size === 1 ? 'it' : 'them'} from this assessment.`, 'Remove Saved Scores', 'Remove and save')) return;
    performSaveSingleScores(true);
  };

  // View Mode: 'single' (Activity view) vs 'matrix' (Full gradebook grid view)
  const [scoreEntryMode, setScoreEntryMode] = useState<'single' | 'matrix'>('single');
  const [matrixScoresState, setMatrixScoresState] = useState<Record<string, Record<string, string>>>({});
  const [isMatrixSavedAlert, setIsMatrixSavedAlert] = useState(false);
  const [matrixRefreshKey, setMatrixRefreshKey] = useState(0);
  // Tab-only copy of unsaved matrix cells (kept if the session is ended by force).
  const matrixDraftStoreKey = user && selectedClassId ? matrixDraftKey(user.user_id, selectedClassId) : null;

  // Initialize Matrix Scores State whenever activeAssessments, activeStudents, or assessmentScores change
  useEffect(() => {
    const server: Record<string, Record<string, string>> = {};
    const matrix: Record<string, Record<string, string>> = {};
    const keep = new Set<string>();
    let dirty = false;
    activeStudents.forEach(student => {
      server[student.id] = {};
      matrix[student.id] = {};
      activeAssessments.forEach(ass => {
        const match = assessmentScores.find(s => s.assessmentId === ass.id && s.studentId === student.id);
        const serverValue = match ? match.score.toString() : '';
        server[student.id][ass.id] = serverValue;
        matrix[student.id][ass.id] = serverValue;
        // A local value that differs from the last server baseline is an unsaved edit: keep it.
        const local = matrixScoresRef.current[student.id]?.[ass.id];
        const base = matrixBaselineRef.current[student.id]?.[ass.id];
        if (local !== undefined && base !== undefined && local !== base) {
          matrix[student.id][ass.id] = local;
          // "5.0" saved as 5 is not an unsaved change.
          if (local !== serverValue && !(local !== '' && serverValue !== '' && Number(local) === Number(serverValue))) dirty = true;
          if (local === '' && serverValue !== '') keep.add(`${student.id}|${ass.id}`);
        }
      });
    });
    matrixBaselineRef.current = server;
    // Prune only once scores have loaded; an empty list would wrongly confirm drafts that clear a score.
    if (matrixDraftStoreKey && assessmentScores.length > 0) {
      const saved: Record<string, string> = {};
      Object.entries(server).forEach(([studentId, row]) => Object.entries(row).forEach(([assessmentId, value]) => { saved[matrixDraftCellKey(assessmentId, studentId)] = value; }));
      pruneSavedMatrixDraft(matrixDraftStoreKey, saved);
    }
    matrixPendingClearRef.current = keep;
    setMatrixScoresState(matrix);
    matrixScoresRef.current = matrix;
    matrixDirtyRef.current = dirty;
    setMatrixSaveStatus(matrixSavingRef.current ? 'saving' : 'saved');
  }, [activeStudents, activeAssessments, assessmentScores]);

  // Emptied fields that still have a stored score; only a manual save deletes them.
  const singlePendingClears = useMemo(() => {
    const ids = new Set<string>();
    Object.entries(scoresInputState).forEach(([studentId, val]) => {
      if (val.score === '' && selectedAssessmentId && hasStoredScore(selectedAssessmentId, studentId)) ids.add(studentId);
    });
    return ids;
  }, [scoresInputState, assessmentScores, selectedAssessmentId]);
  const matrixPendingClears = useMemo(() => {
    const keys = new Set<string>();
    assessmentScores.forEach(stored => {
      if (matrixScoresState[stored.studentId]?.[stored.assessmentId] === '') keys.add(`${stored.studentId}|${stored.assessmentId}`);
    });
    return keys;
  }, [matrixScoresState, assessmentScores]);

  // Matrix Assessment Saving Logic (Auto & Manual)
  const performSaveMatrixScores = async (isManual = false) => {
    if (matrixSavingRef.current) {
      matrixQueuedRef.current = { manual: isManual || !!matrixQueuedRef.current?.manual };
      return;
    }

    let invalidCount = 0;
    const invalidEntries: InvalidScoreEntry[] = [];
    let saveCount = 0;
    let clearedCount = 0;
    const cleared = new Set<string>();
    const batches: Array<{ assessmentId: string; scores: FacultyScoreEntry[] }> = [];
    const currentScores = matrixScoresRef.current;

    for (const ass of activeAssessments) {
      const scores: FacultyScoreEntry[] = [];
      activeStudents.forEach(student => {
        const valStr = currentScores[student.id]?.[ass.id] ?? '';
        const existingMatch = assessmentScores.find(s => s.assessmentId === ass.id && s.studentId === student.id);
        if (valStr === '') {
          if (existingMatch) {
            if (isManual) {
              scores.push({ studentId: student.id, score: null, remarks: existingMatch.remarks || '' });
              clearedCount++;
            } else {
              cleared.add(`${student.id}|${ass.id}`);
            }
          }
          return;
        }
        const num = parseFloat(valStr);
        if (isNaN(num) || num < 0 || num > ass.maxScore) {
          invalidCount++;
          invalidEntries.push({ key: `${student.id}|${ass.id}`, name: student.name, value: valStr, max: ass.maxScore });
        } else {
          scores.push({ studentId: student.id, score: num, remarks: existingMatch?.remarks || '' });
          saveCount++;
        }
      });
      if (scores.length > 0) batches.push({ assessmentId: ass.id, scores });
    }

    // Auto-save skips invalid cells (kept as typed, dirty stays true); manual save refuses outright.
    if (invalidCount > 0 && isManual) {
      showFeedback(invalidScoresMessage(invalidEntries), 'error');
      focusInvalidScore(invalidEntries[0].key);
      return;
    }
    if (batches.length === 0) {
      if (isManual) {
        showFeedback('There are no scores to save.', 'info');
      }
      matrixPendingClearRef.current = cleared;
      matrixDirtyRef.current = cleared.size > 0 || invalidCount > 0;
      return;
    }

    setMatrixSaveStatus('saving');
    matrixSavingRef.current = true;
    const finish = () => {
      matrixSavingRef.current = false;
      const queued = matrixQueuedRef.current;
      matrixQueuedRef.current = null;
      if (queued) setTimeout(() => saveMatrixRef.current(queued.manual), 0);
    };
    try {
      const response = await saveFacultyScoreBatchesApi(batches);
      matrixPendingClearRef.current = cleared;
      batches.forEach(batch => saveAssessmentScores(batch.assessmentId, batch.scores));
      showRecomputeNotice(response);
      setMatrixRefreshKey(key => key + 1);
      // Cells typed while this request ran are still unsent.
      const unsent = activeAssessments.some(ass => activeStudents.some(student => {
        const val = matrixScoresRef.current[student.id]?.[ass.id] ?? '';
        const num = parseFloat(val);
        if (val === '' || isNaN(num) || num < 0 || num > ass.maxScore) return false;
        const sent = batches.find(b => b.assessmentId === ass.id)?.scores.find(e => e.studentId === student.id);
        return !sent || sent.score !== num;
      }));
      matrixDirtyRef.current = cleared.size > 0 || invalidCount > 0 || unsent;
      setMatrixSaveStatus('saved');
      setIsMatrixSavedAlert(invalidCount === 0 && !unsent);
      if (isManual) {
        showFeedback(`Saved ${saveCount} grades across matrix successfully!`, 'success');
      }
      setTimeout(() => setIsMatrixSavedAlert(false), 2500);
    } catch (requestError) {
      setMatrixSaveStatus('error');
      if (isManual) {
        showFeedback(requestError instanceof Error ? requestError.message : 'Could not save the score matrix.', 'error');
      }
    }
    finish();
  };
  saveMatrixRef.current = performSaveMatrixScores;

  // Same rule as the single sheet; the matrix always auto-saves.
  const scheduleMatrixAutoSave = () => {
    if (matrixDebounceTimerRef.current) clearTimeout(matrixDebounceTimerRef.current);
    matrixDebounceTimerRef.current = setTimeout(() => { matrixDebounceTimerRef.current = null; saveMatrixRef.current(false); }, AUTO_SAVE_IDLE_MS);
  };
  const flushMatrixAutoSave = () => {
    if (!matrixDebounceTimerRef.current) return;
    clearTimeout(matrixDebounceTimerRef.current);
    matrixDebounceTimerRef.current = null;
    saveMatrixRef.current(false);
  };

  const handleMatrixScoreChange = (studentId: string, assessmentId: string, value: string) => {
    matrixDirtyRef.current = true;
    if (matrixDraftStoreKey) {
      const savedValue = matrixBaselineRef.current[studentId]?.[assessmentId] ?? '';
      setMatrixDraftCell(matrixDraftStoreKey, matrixDraftCellKey(assessmentId, studentId), sameMatrixScore(value, savedValue) ? null : value);
    }
    scheduleMatrixAutoSave();
    setMatrixScoresState(prev => {
      const next = {
        ...prev,
        [studentId]: {
          ...(prev[studentId] || {}),
          [assessmentId]: value,
        }
      };
      matrixScoresRef.current = next;
      return next;
    });
    setIsMatrixSavedAlert(false);
  };

  const handleSaveMatrixScores = async () => {
    if (matrixDebounceTimerRef.current) clearTimeout(matrixDebounceTimerRef.current);
    matrixDebounceTimerRef.current = null;
    if (matrixPendingClears.size > 0
      && !await requestConfirmation(`Remove ${matrixPendingClears.size} saved score${matrixPendingClears.size === 1 ? '' : 's'}? This deletes ${matrixPendingClears.size === 1 ? 'it' : 'them'} from the matrix.`, 'Remove Saved Scores', 'Remove and save')) return;
    performSaveMatrixScores(true);
  };

  // Helper stats for Single Assessment Mode
  const activeAssessmentStats = useMemo(() => {
    const defaultRes = { graded: 0, total: activeStudents.length, avg: 'N/A', max: 'N/A', min: 'N/A' };
    if (!activeAssessment) return defaultRes;
    const validScores: number[] = [];
    activeStudents.forEach(student => {
      const val = scoresInputState[student.id]?.score;
      if (val && val !== '') {
        const num = parseFloat(val);
        if (!isNaN(num) && num >= 0 && num <= activeAssessment.maxScore) {
          validScores.push(num);
        }
      }
    });
    const total = activeStudents.length;
    const graded = validScores.length;
    const avg = graded > 0 ? (validScores.reduce((a, b) => a + b, 0) / graded).toFixed(1) : 'N/A';
    const max = graded > 0 ? Math.max(...validScores).toString() : 'N/A';
    const min = graded > 0 ? Math.min(...validScores).toString() : 'N/A';
    return { graded, total, avg, max, min };
  }, [activeAssessment, activeStudents, scoresInputState]);

  // Quick fill helper
  const handleQuickFillEmpty = (fillValue: number) => {
    if (!activeAssessment) return;
    setScoresInputState(prev => {
      const updated = { ...prev };
      activeStudents.forEach(student => {
        if (!updated[student.id]?.score || updated[student.id].score === '') {
          updated[student.id] = {
            ...updated[student.id],
            score: Math.min(fillValue, activeAssessment.maxScore).toString(),
          };
        }
      });
      return updated;
    });
    setIsScoresSavedAlert(false);
  };

  const handleResetScoresInput = () => {
    if (!selectedAssessmentId) return;
    const initialInputs: Record<string, { score: string; remarks: string }> = {};
    activeStudents.forEach(student => {
      const match = assessmentScores.find(
        s => s.assessmentId === selectedAssessmentId && s.studentId === student.id
      );
      initialInputs[student.id] = {
        score: match ? match.score.toString() : '',
        remarks: match?.remarks || ''
      };
    });
    setScoresInputState(initialInputs);
    setIsScoresSavedAlert(false);
  };

  const flushAllAutoSave = () => {
    flushSingleAutoSave();
    flushMatrixAutoSave();
  };
  // Switching view or tab, or leaving the page inside the app, saves a pending wait at once.
  useEffect(() => { flushAllAutoSave(); }, [scoreEntryMode, activeSubTab]);
  useEffect(() => () => flushAllAutoSave(), []);

  // Filter roster for scores entry (default sorted alphabetically by last name)
  const filteredScoreStudents = useMemo(() => {
    const list = activeStudents.filter(s =>
      s.name.toLowerCase().includes(scoreSearch.toLowerCase()) ||
      sheetName(s).toLowerCase().includes(scoreSearch.toLowerCase()) ||
      s.studentId.toLowerCase().includes(scoreSearch.toLowerCase())
    );
    return sortStudentsByLastName(list);
  }, [activeStudents, scoreSearch]);

  // ----------------------------------------------------
  // 3. GRADE WEIGHTS EDITOR STATE (AUTHORITATIVE BACKEND)
  // ----------------------------------------------------
  const [configLoading, setConfigLoading] = useState(false);
  const [configSaving, setConfigSaving] = useState(false);
  const [configError, setConfigError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [firstSaveAssignmentError, setFirstSaveAssignmentError] = useState<FacultyGradingCategoryAssignmentRequiredItem[] | null>(null);
  // Categories Faculty pick by hand for existing assessments that could not be linked by name.
  const [assessmentAssignments, setAssessmentAssignments] = useState<Record<number, string>>({});
  const [conversionMappingError, setConversionMappingError] = useState<FacultyGradingCategoryPeriodMappingRequiredItem[] | null>(null);
  const [componentMappingError, setComponentMappingError] = useState<FacultyGradingComponentMappingRequiredItem[] | null>(null);
  const [isConversionModalOpen, setIsConversionModalOpen] = useState(false);
  const [isRecomputeConfirmOpen, setIsRecomputeConfirmOpen] = useState(false);

  const handleOpenConversionModal = () => {
    setConversionMappingError(null);
    if (categoryRows.length > 0) {
      const mRows: PeriodCategoryDraftRow[] = categoryRows.map((cat, idx) => ({
        compositeKey: buildRowCompositeKey('Midterm', cat.id, `m-${idx + 1}`),
        tempId: `m-${cat.id ?? idx + 1}`,
        id: cat.id ?? undefined,
        name: cat.name,
        weight: cat.weight,
        sortOrder: cat.sortOrder ?? (idx + 1),
        gradingPeriod: 'Midterm',
        sourceKind: (cat.name.toLowerCase() === 'attendance' ? 'attendance' : 'assessment') as GradingSourceKindEnum,
        inUse: Boolean(cat.inUse),
      }));
      const fRows: PeriodCategoryDraftRow[] = categoryRows.map((cat, idx) => ({
        compositeKey: buildRowCompositeKey('Final', cat.id, `f-${idx + 1}`),
        tempId: `f-${cat.id ?? idx + 1}`,
        id: cat.id ?? undefined,
        name: cat.name,
        weight: cat.weight,
        sortOrder: cat.sortOrder ?? (idx + 1),
        gradingPeriod: 'Final',
        sourceKind: (cat.name.toLowerCase() === 'attendance' ? 'attendance' : 'assessment') as GradingSourceKindEnum,
        inUse: Boolean(cat.inUse),
      }));
      setMidtermCategories(mRows);
      setFinalCategories(fRows);
    }
    setIsConversionModalOpen(true);
  };

  const handlePrepareOverallPeriodConversion = () => {
    setSchemaMode('periods');
    setComponentMode(courseStructure === 'lecture' ? 'lecture' : 'lecture_laboratory');
    setSavedComponentMode(courseStructure === 'lecture' ? 'lecture' : 'lecture_laboratory');
    setComponentWeights({ lecture: '60', laboratory: '40' });
    setSavedComponentWeights({ lecture: '60', laboratory: '40' });
    setActiveComponentEditorTab('Lecture');
    setActivePeriodEditorTab('Midterm');
    setIsPresetDraft(false);
    setIsConversionModalOpen(false);
  };

  const handleApplyBuGradingSystem = () => {
    const lectureOnly = courseStructure === 'lecture';
    setSchemaMode('periods');
    setComponentMode(lectureOnly ? 'lecture' : 'lecture_laboratory');
    setComponentWeights({ lecture: '60', laboratory: '40' });
    setTermRatio({ midterm: '50', final: '50' });
    setMidtermCategories(buildDefaultLectureLaboratoryCategories('Midterm').filter(row => !lectureOnly || row.component === 'Lecture'));
    setFinalCategories(buildDefaultLectureLaboratoryCategories('Final').filter(row => !lectureOnly || row.component === 'Lecture'));
    showFeedback(lectureOnly
      ? 'Applied BU grading system standard (Lecture only | Midterm 50%, Finals 50%). Click Save to apply.'
      : 'Applied BU grading system standard (Lecture 60%, Lab 40% | Midterm 50%, Finals 50%). Click Save to apply.', 'success');
  };

  // Keep selected offering key synchronized with the active course filter
  useEffect(() => {
    if (facultyOfferings.length === 0) return;
    const match = facultyOfferings.find(o => o.courseCode === selectedSubjectCode);
    if (match) {
      if (selectedOfferingKey !== match.key) {
        setSelectedOfferingKey(match.key);
      }
    } else if (!selectedOfferingKey || !facultyOfferings.some(o => o.key === selectedOfferingKey)) {
      setSelectedOfferingKey(facultyOfferings[0].key);
    }
  }, [facultyOfferings, selectedSubjectCode, selectedOfferingKey]);

  const currentOffering = useMemo(() => {
    return facultyOfferings.find(o => o.key === selectedOfferingKey) || null;
  }, [facultyOfferings, selectedOfferingKey]);

  // GRD-004 rule 4: weights lock while any section of the offering is submitted.
  const submittedSection = currentOffering?.sections.find(section => section.gradesSubmitted) ?? null;
  const weightsLocked = submittedSection !== null;

  const loadGradingConfig = async (offering: FacultyOffering) => {
    setConfigLoading(true);
    setConfigError(null);
    setSaveError(null);
    setConflictError(false);
    setFirstSaveAssignmentError(null);
    setConversionMappingError(null);
    setComponentMappingError(null);
    try {
      const res = await getFacultyGradingConfigApi({
        courseId: offering.courseId,
        semester: offering.canonicalSemester,
        schoolYear: offering.canonicalSchoolYear,
      });
      setLoadedConfig(res.configuration);
      setStructureNotice(null);
      const loadedStructure = res.courseStructure ?? (res.configuration ?? res.defaults)?.courseStructure ?? null;
      setCourseStructure(loadedStructure);
      setCourseUnits(res.courseUnits ?? (res.configuration ?? res.defaults)?.courseUnits ?? null);
      if (res.configuration === null) {
        // Unconfigured offering: populate editable unsaved starting preset
        setSchemaMode('periods');
        setIsCustomizingWeights(true);
        const defaults = res.defaults;
        const fallback = buildDefaultPeriodDraft();
        setComponentMode(defaults?.componentMode ?? 'lecture_laboratory');
        setSavedComponentMode(defaults?.componentMode ?? 'lecture_laboratory');
        const initialComponentWeights = defaults?.componentWeights
          ? { lecture: String(defaults.componentWeights.lecture), laboratory: String(defaults.componentWeights.laboratory) }
          : fallback.componentWeights;
        setComponentWeights(initialComponentWeights);
        setSavedComponentWeights(initialComponentWeights);
        setActiveComponentEditorTab('Lecture');
        setIsPresetDraft(true);

        const initialRatio = defaults?.termRatio
          ? { midterm: String(defaults.termRatio.midterm), final: String(defaults.termRatio.final) }
          : fallback.termRatio;
        setTermRatio(initialRatio);
        setSavedTermRatio(initialRatio);

        const initialMidterm: PeriodCategoryDraftRow[] = defaults?.midtermCategories
          ? defaults.midtermCategories.map((c, idx) => ({
            compositeKey: buildRowCompositeKey('Midterm', undefined, `preset-m-${idx + 1}`),
            tempId: `preset-m-${idx + 1}`,
            id: undefined,
            name: c.name,
            weight: String(c.weight),
            sortOrder: c.sortOrder ?? (idx + 1),
            gradingPeriod: 'Midterm' as const,
            sourceKind: c.sourceKind ?? 'assessment',
            component: c.component,
            inUse: false,
          }))
          : fallback.midtermCategories;
        setMidtermCategories(initialMidterm);
        setSavedMidtermCategories(initialMidterm);

        const initialFinal: PeriodCategoryDraftRow[] = defaults?.finalCategories
          ? defaults.finalCategories.map((c, idx) => ({
            compositeKey: buildRowCompositeKey('Final', undefined, `preset-f-${idx + 1}`),
            tempId: `preset-f-${idx + 1}`,
            id: undefined,
            name: c.name,
            weight: String(c.weight),
            sortOrder: c.sortOrder ?? (idx + 1),
            gradingPeriod: 'Final' as const,
            sourceKind: c.sourceKind ?? 'assessment',
            component: c.component,
            inUse: false,
          }))
          : fallback.finalCategories;
        setFinalCategories(initialFinal);
        setSavedFinalCategories(initialFinal);

        setAttendanceDateRanges(fallback.attendanceDateRanges);
        setSavedAttendanceDateRanges(fallback.attendanceDateRanges);

        setCategoryRows([]);
        setSavedCategoryRows([]);
      } else {
        setIsPresetDraft(false);
        setIsCustomizingWeights(false);
        const mode = res.configuration.schemaMode ?? 'overall';
        setSchemaMode(mode);
        const loadedComponentMode = res.configuration.componentMode ?? 'combined';
        setComponentMode(loadedComponentMode);
        setSavedComponentMode(loadedComponentMode);
        const loadedComponentWeights = {
          lecture: String(res.configuration.componentWeights?.lecture ?? 60),
          laboratory: String(res.configuration.componentWeights?.laboratory ?? 40),
        };
        setComponentWeights(loadedComponentWeights);
        setSavedComponentWeights(loadedComponentWeights);
        setActiveComponentEditorTab('Lecture');

        if (mode === 'overall') {
          if (Array.isArray(res.configuration.categories) && res.configuration.categories.length > 0) {
            const rows: EditorCategoryRow[] = res.configuration.categories.map((cat, idx) => ({
              tempId: String(cat.id ?? `cat-${idx}`),
              id: cat.id ?? undefined,
              name: cat.name,
              weight: String(cat.weight),
              sortOrder: cat.sortOrder ?? (idx + 1),
              inUse: Boolean(cat.inUse),
            }));
            setCategoryRows(rows);
            setSavedCategoryRows(rows);
          } else {
            setCategoryRows([]);
            setSavedCategoryRows([]);
          }
          // Populate period draft preserving existing categories in case user converts
          const existingCats = Array.isArray(res.configuration.categories) && res.configuration.categories.length > 0
            ? res.configuration.categories
            : [];
          if (existingCats.length > 0) {
            const mRows: PeriodCategoryDraftRow[] = existingCats.map((cat, idx) => ({
              compositeKey: buildRowCompositeKey('Midterm', cat.id, `m-${idx + 1}`),
              tempId: `m-${cat.id ?? idx + 1}`,
              id: cat.id ?? undefined,
              name: cat.name,
              weight: String(cat.weight),
              sortOrder: cat.sortOrder ?? (idx + 1),
              gradingPeriod: 'Midterm' as const,
              sourceKind: (cat.sourceKind ?? (cat.name.toLowerCase() === 'attendance' ? 'attendance' : 'assessment')) as GradingSourceKindEnum,
              inUse: Boolean(cat.inUse),
            }));
            const fRows: PeriodCategoryDraftRow[] = existingCats.map((cat, idx) => ({
              compositeKey: buildRowCompositeKey('Final', cat.id, `f-${idx + 1}`),
              tempId: `f-${cat.id ?? idx + 1}`,
              id: cat.id ?? undefined,
              name: cat.name,
              weight: String(cat.weight),
              sortOrder: cat.sortOrder ?? (idx + 1),
              gradingPeriod: 'Final' as const,
              sourceKind: (cat.sourceKind ?? (cat.name.toLowerCase() === 'attendance' ? 'attendance' : 'assessment')) as GradingSourceKindEnum,
              inUse: Boolean(cat.inUse),
            }));
            const defaultDraft = buildDefaultPeriodDraft();
            setTermRatio(defaultDraft.termRatio);
            setSavedTermRatio(defaultDraft.termRatio);
            setMidtermCategories(mRows);
            setSavedMidtermCategories(mRows);
            setFinalCategories(fRows);
            setSavedFinalCategories(fRows);
            setAttendanceDateRanges(defaultDraft.attendanceDateRanges);
            setSavedAttendanceDateRanges(defaultDraft.attendanceDateRanges);
          } else {
            const draft = buildDefaultPeriodDraft();
            setTermRatio(draft.termRatio);
            setSavedTermRatio(draft.termRatio);
            setMidtermCategories(draft.midtermCategories);
            setSavedMidtermCategories(draft.midtermCategories);
            setFinalCategories(draft.finalCategories);
            setSavedFinalCategories(draft.finalCategories);
            setAttendanceDateRanges(draft.attendanceDateRanges);
            setSavedAttendanceDateRanges(draft.attendanceDateRanges);
          }
        } else {
          // Period Mode
          const tr = {
            midterm: String(res.configuration.termRatio?.midterm ?? 30),
            final: String(res.configuration.termRatio?.final ?? 70),
          };
          setTermRatio(tr);
          setSavedTermRatio(tr);

          const dr = {
            midterm: {
              startDate: res.configuration.attendanceDateRanges?.midterm?.startDate ?? '',
              endDate: res.configuration.attendanceDateRanges?.midterm?.endDate ?? '',
            },
            final: {
              startDate: res.configuration.attendanceDateRanges?.final?.startDate ?? '',
              endDate: res.configuration.attendanceDateRanges?.final?.endDate ?? '',
            },
          };
          setAttendanceDateRanges(dr);
          setSavedAttendanceDateRanges(dr);

          const mSource = res.configuration.midtermCategories
            ?? res.configuration.categories?.filter(c => c.gradingPeriod === 'Midterm')
            ?? [];
          const mRows: PeriodCategoryDraftRow[] = mSource.map((c, idx) => ({
            compositeKey: buildRowCompositeKey('Midterm', c.id, `m-${idx + 1}`),
            tempId: `m-${c.id ?? idx + 1}`,
            id: c.id,
            name: c.name,
            weight: String(c.weight),
            defaultMax: (c.name.toLowerCase().includes('exam') || c.name.toLowerCase().includes('attendance') || c.name.toLowerCase().includes('lab')) ? '100' : '50',
            sortOrder: c.sortOrder ?? (idx + 1),
            gradingPeriod: 'Midterm' as const,
            sourceKind: c.sourceKind ?? (c.name.toLowerCase() === 'attendance' ? 'attendance' : 'assessment'),
            component: c.component ?? undefined,
            inUse: Boolean(c.inUse),
          }));
          setSavedMidtermCategories(mRows);

          const fSource = res.configuration.finalCategories
            ?? res.configuration.categories?.filter(c => c.gradingPeriod === 'Final')
            ?? [];
          const fRows: PeriodCategoryDraftRow[] = fSource.map((c, idx) => ({
            compositeKey: buildRowCompositeKey('Final', c.id, `f-${idx + 1}`),
            tempId: `f-${c.id ?? idx + 1}`,
            id: c.id,
            name: c.name,
            weight: String(c.weight),
            defaultMax: (c.name.toLowerCase().includes('exam') || c.name.toLowerCase().includes('attendance') || c.name.toLowerCase().includes('lab')) ? '100' : '50',
            sortOrder: c.sortOrder ?? (idx + 1),
            gradingPeriod: 'Final' as const,
            sourceKind: c.sourceKind ?? (c.name.toLowerCase() === 'attendance' ? 'attendance' : 'assessment'),
            component: c.component ?? undefined,
            inUse: Boolean(c.inUse),
          }));
          setSavedFinalCategories(fRows);

          // Open a draft for the course's structure; nothing changes until Save.
          let draftMode = loadedComponentMode;
          let mDraft = mRows;
          let fDraft = fRows;
          if (loadedComponentMode === 'lecture_laboratory' && loadedStructure === 'lecture') {
            draftMode = 'lecture';
            mDraft = mRows.filter(r => r.component === 'Lecture');
            fDraft = fRows.filter(r => r.component === 'Lecture');
            setStructureNotice('now-lecture');
          } else if (loadedComponentMode === 'combined' && loadedStructure === 'lecture') {
            const lectureDefaults = (period: 'Midterm' | 'Final', existingRows: PeriodCategoryDraftRow[]): PeriodCategoryDraftRow[] =>
              buildDefaultLectureLaboratoryCategories(period)
                .filter(row => row.component === 'Lecture')
                .map((row, index) => {
                  const defaultKey = row.name.toLowerCase().replace(/^(term|midterm|final)\s+/, '').trim();
                  const existing = existingRows.find(candidate =>
                    candidate.name.toLowerCase().replace(/^(term|midterm|final)\s+/, '').trim() === defaultKey
                    && candidate.sourceKind !== 'attendance'
                  );
                  const tempId = `lecture-default-${period.toLowerCase()}-${index + 1}`;
                  return {
                    ...row,
                    compositeKey: buildRowCompositeKey(period, existing?.id, tempId),
                    tempId,
                    id: existing?.id,
                    gradingPeriod: period,
                    sortOrder: index + 1,
                    sourceKind: 'assessment' as const,
                    inUse: existing?.inUse ?? false,
                    component: 'Lecture' as const,
                  };
                });
            draftMode = 'lecture';
            mDraft = lectureDefaults('Midterm', mRows);
            fDraft = lectureDefaults('Final', fRows);
            setTermRatio({ midterm: '50', final: '50' });
            setSavedTermRatio({ midterm: '50', final: '50' });
            setComponentWeights({ lecture: '60', laboratory: '40' });
            setSavedComponentWeights({ lecture: '60', laboratory: '40' });
          } else if (loadedComponentMode === 'lecture' && loadedStructure === 'lecture_laboratory') {
            draftMode = 'lecture_laboratory';
            const labRows = (period: 'Midterm' | 'Final') => buildDefaultLectureLaboratoryCategories(period).filter(r => r.component === 'Laboratory');
            mDraft = [...mRows, ...labRows('Midterm')];
            fDraft = [...fRows, ...labRows('Final')];
            setComponentWeights({ lecture: '60', laboratory: '40' });
            setSavedComponentWeights({ lecture: '60', laboratory: '40' });
            setStructureNotice('now-laboratory');
          }
          // Baseline the loaded draft so opening a structure-adjusted course is not treated as an unsaved user edit.
          setComponentMode(draftMode);
          setSavedComponentMode(draftMode);
          setMidtermCategories(mDraft);
          setSavedMidtermCategories(mDraft);
          setFinalCategories(fDraft);
          setSavedFinalCategories(fDraft);

          setCategoryRows([]);
          setSavedCategoryRows([]);
        }
      }
    } catch (err) {
      setConfigError(err instanceof Error ? err.message : 'Failed to load grade configuration.');
    } finally {
      setConfigLoading(false);
    }
  };

  useEffect(() => {
    if (!currentOffering) return;
    loadGradingConfig(currentOffering);
  }, [currentOffering?.key]);

  // Setup steps for a new class: shown until weights, an assessment and a saved score all exist.
  const setupSteps = useMemo(() => {
    if (!selectedClassId || selectedClassIsHistorical || !currentOffering || configLoading || configError) return null;
    const classAssessmentIds = new Set(assessments.filter(a => a.classId === selectedClassId && a.status !== 'Archived').map(a => a.id));
    const done = [loadedConfig !== null, classAssessmentIds.size > 0, assessmentScores.some(score => classAssessmentIds.has(score.assessmentId))];
    if (done.every(Boolean)) return null;
    const next = done.indexOf(false);
    const tabs = ['components', 'assessments', 'scores'] as const;
    return ['Grade weights', 'Assessments', 'Scores'].map((label, index) => ({ label, tab: tabs[index], done: done[index], next: index === next }));
  }, [selectedClassId, selectedClassIsHistorical, currentOffering, configLoading, configError, assessments, assessmentScores, loadedConfig]);

  // Dirty state checking
  const isOverallDirty = useMemo(() => {
    if (categoryRows.length !== savedCategoryRows.length) return true;
    for (let i = 0; i < categoryRows.length; i++) {
      const curr = categoryRows[i];
      const saved = savedCategoryRows[i];
      if (
        curr.id !== saved.id ||
        curr.name !== saved.name ||
        curr.weight !== saved.weight ||
        curr.sortOrder !== saved.sortOrder
      ) {
        return true;
      }
    }
    return false;
  }, [categoryRows, savedCategoryRows]);

  const isPeriodDirty = useMemo(() => {
    if (componentMode !== savedComponentMode) return true;
    if (componentMode === 'lecture_laboratory' && (componentWeights.lecture !== savedComponentWeights.lecture || componentWeights.laboratory !== savedComponentWeights.laboratory)) return true;
    if (termRatio.midterm !== savedTermRatio.midterm || termRatio.final !== savedTermRatio.final) return true;
    if (
      attendanceDateRanges.midterm.startDate !== savedAttendanceDateRanges.midterm.startDate ||
      attendanceDateRanges.midterm.endDate !== savedAttendanceDateRanges.midterm.endDate ||
      attendanceDateRanges.final.startDate !== savedAttendanceDateRanges.final.startDate ||
      attendanceDateRanges.final.endDate !== savedAttendanceDateRanges.final.endDate
    ) {
      return true;
    }
    if (midtermCategories.length !== savedMidtermCategories.length) return true;
    for (let i = 0; i < midtermCategories.length; i++) {
      const c = midtermCategories[i];
      const s = savedMidtermCategories[i];
      if (c.name !== s.name || c.weight !== s.weight || c.sortOrder !== s.sortOrder || c.id !== s.id || c.sourceKind !== s.sourceKind || (componentMode === 'lecture_laboratory' && c.component !== s.component)) {
        return true;
      }
    }
    if (finalCategories.length !== savedFinalCategories.length) return true;
    for (let i = 0; i < finalCategories.length; i++) {
      const c = finalCategories[i];
      const s = savedFinalCategories[i];
      if (c.name !== s.name || c.weight !== s.weight || c.sortOrder !== s.sortOrder || c.id !== s.id || c.sourceKind !== s.sourceKind || (componentMode === 'lecture_laboratory' && c.component !== s.component)) {
        return true;
      }
    }
    return false;
  }, [componentMode, savedComponentMode, componentWeights, savedComponentWeights, termRatio, savedTermRatio, attendanceDateRanges, savedAttendanceDateRanges, midtermCategories, savedMidtermCategories, finalCategories, savedFinalCategories]);

  const isDirty = schemaMode === 'overall' ? isOverallDirty : isPeriodDirty;
  weightsDirtyRef.current = isDirty;
  unsavedWorkRef.current = isDirty || hasUnsavedSingleScores();
  // The app uses BrowserRouter (no useBlocker): ask before an in-app link leaves the page with unsaved work.
  // shortcut: browser Back/Forward is not intercepted, switch to a data router if that matters.
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!link || !unsavedWorkRef.current || link.target === '_blank' || link.origin !== window.location.origin || link.pathname === window.location.pathname) return;
      event.preventDefault();
      event.stopPropagation();
      void requestConfirmation('You have unsaved changes on this page. Leaving will discard them. Continue?', 'Discard unsaved changes?').then(ok => {
        if (!ok) return;
        unsavedWorkRef.current = false;
        navigate(link.pathname + link.search + link.hash);
      });
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [navigate]);
  const isLegacyCombinedPeriodConfig = loadedConfig?.schemaMode === 'periods'
    && loadedConfig.componentMode !== 'lecture_laboratory'
    && componentMode === 'combined';
  const isCombinedLectureOnlyDraft = loadedConfig?.schemaMode === 'periods'
    && (loadedConfig.componentMode ?? 'combined') === 'combined'
    && courseStructure === 'lecture'
    && componentMode === 'lecture';
  const isOverallPeriodConversionDraft = loadedConfig?.schemaMode === 'overall' && schemaMode === 'periods';

  const handleSelectOffering = async (newKey: string): Promise<boolean> => {
    if (newKey === selectedOfferingKey) return true;
    if (isDirty) {
      const confirmed = await requestConfirmation(
        'You have unsaved changes to grade weights. Switching courses will discard them. Continue?',
        'Discard unsaved changes?'
      );
      if (!confirmed) return false;
    }
    // Clear all period state before loading new offering so one offering's preset cannot leak into another
    setLoadedConfig(null);
    setCategoryRows([]);
    setSavedCategoryRows([]);
    setMidtermCategories([]);
    setSavedMidtermCategories([]);
    setFinalCategories([]);
    setSavedFinalCategories([]);
    setComponentMode('lecture_laboratory');
    setSavedComponentMode('lecture_laboratory');
    setCourseStructure(null);
    setCourseUnits(null);
    setStructureNotice(null);
    setComponentWeights({ lecture: '60', laboratory: '40' });
    setSavedComponentWeights({ lecture: '60', laboratory: '40' });
    setTermRatio({ midterm: '50', final: '50' });
    setSavedTermRatio({ midterm: '50', final: '50' });
    setActiveComponentEditorTab('Lecture');
    setAttendanceDateRanges({ midterm: { startDate: '', endDate: '' }, final: { startDate: '', endDate: '' } });
    setSavedAttendanceDateRanges({ midterm: { startDate: '', endDate: '' }, final: { startDate: '', endDate: '' } });
    setFirstSaveAssignmentError(null);
    setConversionMappingError(null);
    setComponentMappingError(null);
    setConflictError(false);
    setSelectedOfferingKey(newKey);
    return true;
  };

  const handleReload = async () => {
    if (isDirty) {
      const confirmed = await requestConfirmation(
        'You have unsaved changes. Reloading will discard them and fetch the latest saved configuration from the server. Continue?',
        'Discard unsaved changes?'
      );
      if (!confirmed) return;
    }
    if (currentOffering) {
      await loadGradingConfig(currentOffering);
    }
  };

  // Legacy Overall Category Handlers
  const handleAddCategory = () => {
    const newRow: EditorCategoryRow = {
      tempId: `new-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: '',
      weight: '',
      sortOrder: categoryRows.length + 1,
      inUse: false,
    };
    setCategoryRows(prev => [...prev, newRow]);
  };

  const handleUpdateCategory = (tempId: string, field: 'name' | 'weight', val: string) => {
    setCategoryRows(prev =>
      prev.map(r => (r.tempId === tempId ? { ...r, [field]: val } : r))
    );
  };

  const handleMoveCategory = (index: number, direction: 'up' | 'down') => {
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= categoryRows.length) return;
    setCategoryRows(prev => {
      const next = [...prev];
      const item = next[index];
      next[index] = next[targetIndex];
      next[targetIndex] = item;
      return next.map((row, idx) => ({ ...row, sortOrder: idx + 1 }));
    });
  };

  const handleRemoveCategory = async (tempId: string) => {
    const target = categoryRows.find(r => r.tempId === tempId);
    if (!target) return;
    if (target.inUse) {
      showFeedback('Cannot remove category that has associated assessments.', 'error');
      return;
    }
    if (!await requestConfirmation(`Remove the "${target.name || 'unnamed'}" category? It is removed when you save the grade weights.`, 'Remove category')) return;
    setCategoryRows(prev => {
      const filtered = prev.filter(r => r.tempId !== tempId);
      return filtered.map((row, idx) => ({ ...row, sortOrder: idx + 1 }));
    });
  };

  const weightCalculation = useMemo(() => {
    let sumUnits = 0;
    let allValid = true;
    for (const row of categoryRows) {
      const trimmed = row.weight.trim();
      if (trimmed === '') {
        allValid = false;
        continue;
      }
      const units = parseWeightUnits(trimmed);
      if (units === null) {
        allValid = false;
      } else {
        sumUnits += units;
      }
    }
    const isExact100 = allValid && sumUnits === TOTAL_WEIGHT_UNITS;
    const displayPercent = formatWeightUnitsToPercent(sumUnits);
    return {
      sumUnits,
      allValid,
      isExact100,
      displayPercent,
    };
  }, [categoryRows]);

  const validationError = useMemo(() => {
    if (categoryRows.length === 0) {
      return 'At least one grading category is required.';
    }
    const trimmedNames = categoryRows.map(r => r.name.trim());
    if (trimmedNames.some(n => !n)) {
      return 'All category names must be filled out.';
    }
    const lowerNames = trimmedNames.map(n => n.toLowerCase());
    if (new Set(lowerNames).size !== lowerNames.length) {
      return 'Category names must be unique.';
    }
    for (const row of categoryRows) {
      const trimmed = row.weight.trim();
      if (!trimmed) {
        return 'All category weights must be filled out.';
      }
      const units = parseWeightUnits(trimmed);
      if (units === null) {
        return `Invalid weight "${row.weight}". Enter a number between 0 and 100 with up to 4 decimal places.`;
      }
    }
    if (!weightCalculation.isExact100) {
      return `Total weights must equal exactly 100%. Current total: ${weightCalculation.displayPercent}.`;
    }
    return null;
  }, [categoryRows, weightCalculation]);

  // Period Mode Category & Ratio Handlers
  const handleUpdateTermRatio = (field: 'midterm' | 'final', val: string) => {
    if (field === 'midterm') {
      const num = parseFloat(val);
      if (!isNaN(num) && num >= 0 && num <= 100) {
        const comp = Math.round((100 - num) * 10000) / 10000;
        setTermRatio({ midterm: val, final: String(comp) });
      } else {
        setTermRatio(prev => ({ ...prev, midterm: val }));
      }
    } else {
      const num = parseFloat(val);
      if (!isNaN(num) && num >= 0 && num <= 100) {
        const comp = Math.round((100 - num) * 10000) / 10000;
        setTermRatio({ midterm: String(comp), final: val });
      } else {
        setTermRatio(prev => ({ ...prev, final: val }));
      }
    }
  };

  const handleUpdateComponentWeight = (field: 'lecture' | 'laboratory', val: string) => {
    const num = Number(val);
    if (val.trim() !== '' && Number.isFinite(num) && num >= 0 && num <= 100) {
      const other = Math.round((100 - num) * 10000) / 10000;
      setComponentWeights(field === 'lecture'
        ? { lecture: val, laboratory: String(other) }
        : { lecture: String(other), laboratory: val });
    } else {
      setComponentWeights(prev => ({ ...prev, [field]: val }));
    }
  };

  const handleUpdateDateRange = (period: 'midterm' | 'final', field: 'startDate' | 'endDate', val: string) => {
    setAttendanceDateRanges(prev => ({
      ...prev,
      [period]: {
        ...prev[period],
        [field]: val,
      },
    }));
  };

  const handleAddPeriodCategory = (period: 'Midterm' | 'Final') => {
    const periodRows = period === 'Midterm' ? midtermCategories : finalCategories;
    const sameComponentRows = componentMode === 'lecture_laboratory'
      ? periodRows.filter(row => row.component === activeComponentEditorTab)
      : periodRows;
    const tempId = `new-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const newRow: PeriodCategoryDraftRow = {
      compositeKey: buildRowCompositeKey(period, null, tempId),
      tempId,
      name: '',
      weight: '',
      defaultMax: '50',
      sortOrder: sameComponentRows.length + 1,
      gradingPeriod: period,
      sourceKind: 'assessment',
      ...(componentMode === 'lecture_laboratory' ? { component: activeComponentEditorTab } : {}),
      inUse: false,
    };
    if (period === 'Midterm') {
      setMidtermCategories(prev => [...prev, newRow]);
    } else {
      setFinalCategories(prev => [...prev, newRow]);
    }
  };

  const handleUpdatePeriodCategoryField = (
    period: 'Midterm' | 'Final',
    compositeKey: string,
    field: 'name' | 'weight' | 'defaultMax',
    val: string
  ) => {
    const updateList = (list: PeriodCategoryDraftRow[]) =>
      list.map(r => {
        if (r.compositeKey !== compositeKey) return r;
        return { ...r, [field]: val };
      });

    if (period === 'Midterm') {
      setMidtermCategories(updateList);
    } else {
      setFinalCategories(updateList);
    }
  };

  const handleUpdatePeriodCategoryComponent = (period: 'Midterm' | 'Final', compositeKey: string, component: GradingComponentEnum | '') => {
    const updateList = (list: PeriodCategoryDraftRow[]) => list.map(row => {
      if (row.compositeKey !== compositeKey) return row;
      return { ...row, component: component || undefined };
    });
    if (period === 'Midterm') setMidtermCategories(updateList);
    else setFinalCategories(updateList);
  };

  const handleStartLectureLaboratoryConversion = () => {
    if (!isLegacyCombinedPeriodConfig) return;
    setComponentMode('lecture_laboratory');
    setActiveComponentEditorTab('Lecture');
    // Existing category records keep their names, IDs, and weights; component mapping is explicit.
    setMidtermCategories(rows => rows.map(row => ({ ...row, component: undefined })));
    setFinalCategories(rows => rows.map(row => ({ ...row, component: undefined })));
    setComponentMappingError(null);
    setAssessmentAssignments({});
  };

  const handleUpdatePeriodCategorySourceKind = (period: 'Midterm' | 'Final', compositeKey: string, sourceKind: GradingSourceKindEnum) => {
    const updateList = (list: PeriodCategoryDraftRow[]) => list.map(row => {
      if (row.compositeKey !== compositeKey) return row;
      return { ...row, sourceKind };
    });
    if (period === 'Midterm') setMidtermCategories(updateList);
    else setFinalCategories(updateList);
  };

  const handleMovePeriodCategory = (period: 'Midterm' | 'Final', index: number, direction: 'up' | 'down') => {
    const list = period === 'Midterm' ? midtermCategories : finalCategories;
    const reorderable = componentMode === 'lecture_laboratory'
      ? list.filter(row => row.component === activeComponentEditorTab)
      : list;
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= reorderable.length) return;
    const firstKey = reorderable[index].compositeKey;
    const secondKey = reorderable[targetIndex].compositeKey;
    const next = [...reorderable];
    [next[index], next[targetIndex]] = [next[targetIndex], next[index]];
    const newSortOrder = new Map(next.map((row, idx) => [row.compositeKey, idx + 1]));
    let reordered: PeriodCategoryDraftRow[];
    if (componentMode === 'lecture_laboratory') {
      let componentIndex = 0;
      reordered = list.map(row => {
        if (row.component !== activeComponentEditorTab) return row;
        const reorderedRow = next[componentIndex++];
        return { ...reorderedRow, sortOrder: newSortOrder.get(reorderedRow.compositeKey)! };
      });
    } else {
      reordered = next.map((row, idx) => ({ ...row, sortOrder: idx + 1 }));
    }
    // Keep unassigned rows and the other component's ordering unchanged.
    if (firstKey === secondKey) return;
    if (period === 'Midterm') {
      setMidtermCategories(reordered);
    } else {
      setFinalCategories(reordered);
    }
  };

  const handleRemovePeriodCategory = async (period: 'Midterm' | 'Final', compositeKey: string) => {
    const list = period === 'Midterm' ? midtermCategories : finalCategories;
    const target = list.find(r => r.compositeKey === compositeKey);
    if (!target) return;
    if (target.inUse) {
      showFeedback('Cannot remove category that has associated assessments.', 'error');
      return;
    }
    if (!await requestConfirmation(`Remove the "${target.name || 'unnamed'}" ${period} category? It is removed when you save the grade weights.`, 'Remove category')) return;
    const filtered = list.filter(r => r.compositeKey !== compositeKey);
    if (period === 'Midterm') {
      setMidtermCategories(filtered);
    } else {
      setFinalCategories(filtered);
    }
  };

  const midtermCalc = useMemo(() => {
    if (componentMode !== 'lecture_laboratory') return calculateCategoryWeightSummary(midtermCategories);
    const lecture = calculateCategoryWeightSummary(midtermCategories.filter(row => row.component === 'Lecture'));
    const laboratory = calculateCategoryWeightSummary(midtermCategories.filter(row => row.component === 'Laboratory'));
    const hasUnassigned = midtermCategories.some(row => !row.component);
    return {
      sumUnits: lecture.sumUnits + laboratory.sumUnits,
      allValid: lecture.allValid && laboratory.allValid && !hasUnassigned,
      isExact100: lecture.isExact100 && laboratory.isExact100 && !hasUnassigned,
      displayPercent: `Lecture ${lecture.displayPercent} / Laboratory ${laboratory.displayPercent}`,
    };
  }, [componentMode, midtermCategories]);

  const finalCalc = useMemo(() => {
    if (componentMode !== 'lecture_laboratory') return calculateCategoryWeightSummary(finalCategories);
    const lecture = calculateCategoryWeightSummary(finalCategories.filter(row => row.component === 'Lecture'));
    const laboratory = calculateCategoryWeightSummary(finalCategories.filter(row => row.component === 'Laboratory'));
    const hasUnassigned = finalCategories.some(row => !row.component);
    return {
      sumUnits: lecture.sumUnits + laboratory.sumUnits,
      allValid: lecture.allValid && laboratory.allValid && !hasUnassigned,
      isExact100: lecture.isExact100 && laboratory.isExact100 && !hasUnassigned,
      displayPercent: `Lecture ${lecture.displayPercent} / Laboratory ${laboratory.displayPercent}`,
    };
  }, [componentMode, finalCategories]);

  const termRatioCalc = useMemo(() => {
    const midUnits = parseWeightUnits(termRatio.midterm.trim());
    const finUnits = parseWeightUnits(termRatio.final.trim());
    const allValid = midUnits !== null && finUnits !== null;
    const sumUnits = (midUnits ?? 0) + (finUnits ?? 0);
    const isExact100 = allValid && sumUnits === TOTAL_WEIGHT_UNITS;
    const displayPercent = formatWeightUnitsToPercent(sumUnits);
    return { allValid, isExact100, displayPercent };
  }, [termRatio]);

  const periodValidationError = useMemo(() => {
    if (!termRatioCalc.isExact100) {
      return `Term ratio weights must equal 100% (current: ${termRatioCalc.displayPercent}).`;
    }

    if (componentMode === 'lecture_laboratory') {
      const lectureUnits = parseWeightUnits(componentWeights.lecture.trim());
      const laboratoryUnits = parseWeightUnits(componentWeights.laboratory.trim());
      if (lectureUnits === null || laboratoryUnits === null || lectureUnits + laboratoryUnits !== TOTAL_WEIGHT_UNITS) {
        return 'Lecture and Laboratory contribution weights must be positive and total exactly 100%.';
      }
    }

    const validateCategories = (
      label: 'Midterm' | 'Finals',
      rows: PeriodCategoryDraftRow[],
      calculation: CategoryWeightSummary
    ): string | null => {
      if (rows.length === 0) return `At least one ${label} category is required.`;
      if (rows.some(row => !row.name.trim())) return `All ${label} category names must be filled out.`;
      if (rows.filter(row => row.sourceKind === 'attendance').length > 1) {
        return 'Each period may contain only one authoritative attendance category.';
      }

      const groups: Array<{ label: string; rows: PeriodCategoryDraftRow[]; calculation: CategoryWeightSummary }> = componentMode === 'lecture_laboratory'
        ? (['Lecture', 'Laboratory'] as const).map(component => {
          const componentRows = rows.filter(row => row.component === component);
          return {
            label: `${label} ${component}`,
            rows: componentRows,
            calculation: calculateCategoryWeightSummary(componentRows),
          };
        })
        : [{ label, rows, calculation }];

      if (componentMode === 'lecture_laboratory' && rows.some(row => !row.component)) {
        return `Assign every existing ${label} category to Lecture or Laboratory before saving.`;
      }

      for (const group of groups) {
        if (group.rows.length === 0) return `At least one ${group.label} category is required.`;
        const names = group.rows.map(row => row.name.trim().toLowerCase());
        if (new Set(names).size !== names.length) {
          return `${group.label} category names must be unique within this component and period.`;
        }
        for (const row of group.rows) {
          if (parseWeightUnits(row.weight.trim()) === null) {
            return `Invalid ${group.label} weight "${row.weight}". Enter a positive number between 0 and 100 with up to 4 decimal places.`;
          }
        }
        if (!group.calculation.isExact100) {
          return `${group.label} category weights must equal 100% (current: ${group.calculation.displayPercent}).`;
        }
      }
      return null;
    };

    const midtermError = validateCategories('Midterm', midtermCategories, midtermCalc);
    if (midtermError) return midtermError;
    const finalError = validateCategories('Finals', finalCategories, finalCalc);
    if (finalError) return finalError;

    const dateVal = validateDateRanges(attendanceDateRanges);
    if (!dateVal.valid) {
      return dateVal.error || 'Attendance date ranges are invalid.';
    }

    return null;
  }, [termRatioCalc, componentMode, componentWeights, midtermCategories, finalCategories, midtermCalc, finalCalc, attendanceDateRanges]);

  const categoriesForPeriod = (period: 'Midterm' | 'Final') => period === 'Midterm' ? midtermCategories : finalCategories;

  const assignmentSelectionForItem = (item: { assessmentId: number; gradingPeriod?: 'Midterm' | 'Final' | null; categoryId?: number | null; component?: GradingComponentEnum | null }) => {
    const chosen = assessmentAssignments[item.assessmentId];
    if (chosen) return chosen;
    if (!item.gradingPeriod) return '';
    if (componentMode === 'lecture_laboratory' && item.categoryId && item.component) {
      return categoriesForPeriod(item.gradingPeriod === 'Final' ? 'Final' : 'Midterm')
        .find(row => row.id === item.categoryId && row.component === item.component)?.compositeKey ?? '';
    }
    return '';
  };

  const assignmentOptionsForItem = (item: { gradingPeriod?: 'Midterm' | 'Final' | null }) => {
    if (schemaMode === 'overall') {
      return categoryRows.filter(row => row.name.trim()).map(row => ({ value: row.name.trim(), label: row.name.trim() }));
    }
    const periods: Array<'Midterm' | 'Final'> = item.gradingPeriod
      ? [item.gradingPeriod]
      : ['Midterm', 'Final'];
    const categories = periods.flatMap(period => categoriesForPeriod(period)
      .filter(row => row.name.trim() && row.sourceKind !== 'attendance')
      .map(row => ({ row, period })));
    if (componentMode === 'lecture_laboratory') {
      return categories.filter(({ row }) => row.component).map(({ row, period }) => ({
        value: item.gradingPeriod ? row.compositeKey : `period:${period}:${row.compositeKey}`,
        label: `${item.gradingPeriod ? '' : `${period} · `}${row.component} · ${row.name.trim()}`,
      }));
    }
    return categories.map(({ row, period }) => ({
      value: item.gradingPeriod ? row.name.trim() : `period:${period}:${row.compositeKey}`,
      label: item.gradingPeriod ? row.name.trim() : `${period} · ${row.name.trim()}`,
    }));
  };

  const getPendingAssessmentAssignments = (): NonNullable<FacultyGradingConfigSavePayload['assessmentAssignments']> => {
    const itemsById = new Map<number, FacultyGradingCategoryAssignmentRequiredItem | FacultyGradingComponentMappingRequiredItem>();
    for (const item of [...(firstSaveAssignmentError ?? []), ...(componentMappingError ?? [])]) itemsById.set(item.assessmentId, item);
    const assignments: NonNullable<FacultyGradingConfigSavePayload['assessmentAssignments']> = [];
    for (const item of itemsById.values()) {
      const selection = assignmentSelectionForItem(item);
      if (!selection) continue;
      if (componentMode !== 'lecture_laboratory') {
        if (!item.gradingPeriod) {
          const parsed = selection.match(/^period:(Midterm|Final):(.*)$/);
          if (!parsed) continue;
          const period = parsed[1] as 'Midterm' | 'Final';
          const target = categoriesForPeriod(period).find(row => row.compositeKey === parsed[2]);
          if (!target) continue;
          assignments.push({ assessmentId: item.assessmentId, categoryName: target.name.trim(), gradingPeriod: period });
        } else {
          assignments.push({ assessmentId: item.assessmentId, categoryName: selection });
        }
        continue;
      }
      let period: 'Midterm' | 'Final' = item.gradingPeriod === 'Final' ? 'Final' : 'Midterm';
      let targetSelection = selection;
      if (!item.gradingPeriod) {
        const parsed = selection.match(/^period:(Midterm|Final):(.*)$/);
        if (!parsed) continue;
        period = parsed[1] as 'Midterm' | 'Final';
        targetSelection = parsed[2];
      }
      const target = categoriesForPeriod(period).find(row => row.compositeKey === targetSelection);
      if (!target?.component) continue;
      assignments.push({
        assessmentId: item.assessmentId,
        ...(target.id ? { categoryId: target.id } : { categoryName: target.name.trim() }),
        gradingPeriod: period,
        component: target.component,
      });
    }
    return assignments;
  };

  const assessmentMappingItems = [
    ...(firstSaveAssignmentError ?? []),
    ...(componentMappingError ?? []),
  ];

  const handleSaveGradingConfig = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!currentOffering) return;
    if (configSaving) return;
    if (isLegacyCombinedPeriodConfig) {
      showFeedback('Choose Convert to Lecture/Laboratory before changing this saved period configuration.', 'error');
      return;
    }

    if (schemaMode === 'overall') {
      if (validationError) {
        showFeedback(validationError, 'error');
        return;
      }
    } else {
      if (periodValidationError) {
        showFeedback(periodValidationError, 'error');
        return;
      }
    }

    const isForwardGroupedConversion = loadedConfig?.schemaMode === 'periods'
      && loadedConfig.componentMode !== 'lecture_laboratory'
      && loadedConfig.componentMode !== 'lecture'
      && componentMode === 'lecture_laboratory';
    const isOverallConversion = isOverallPeriodConversionDraft;
    const confirmed = await requestConfirmation(
      isForwardGroupedConversion
        ? 'Convert this saved combined period configuration to Lecture/Laboratory grading? Existing category IDs, assessment links, scores, history, and saved grades will be preserved. Assign every category to a component, set both component lists to 100%, and resolve any assessment mappings. This conversion cannot be reversed.'
        : isOverallConversion
          ? 'Convert this saved overall configuration to Lecture/Laboratory period grading? Existing category IDs, scores, history, and saved grades will be preserved. Assign every category to a component and set both component lists to 100% before saving.'
          : "Save these grade weights? Every student's grade in this class is recalculated with them.",
      isForwardGroupedConversion || isOverallConversion ? 'Confirm forward grading conversion' : 'Save grade weights'
    );
    if (!confirmed) return;

    setConfigSaving(true);
    setConfigError(null);
    setSaveError(null);
    setConflictError(false);
    const pendingAssignments = getPendingAssessmentAssignments();
    setFirstSaveAssignmentError(null);
    setConversionMappingError(null);
    setComponentMappingError(null);

    let payload: FacultyGradingConfigSavePayload;

    if (schemaMode === 'overall') {
      payload = {
        courseId: currentOffering.courseId,
        semester: currentOffering.canonicalSemester,
        schoolYear: currentOffering.canonicalSchoolYear,
        schemaMode: 'overall',
        categories: categoryRows.map((row, idx) => ({
          ...(row.id ? { id: row.id } : {}),
          name: row.name.trim(),
          weight: row.weight.trim(),
          sortOrder: idx + 1,
        })),
      };
      if (loadedConfig?.version !== undefined && loadedConfig.version !== null) {
        payload.version = loadedConfig.version;
      }
    } else {
      payload = {
        courseId: currentOffering.courseId,
        semester: currentOffering.canonicalSemester,
        schoolYear: currentOffering.canonicalSchoolYear,
        schemaMode: 'periods',
        termRatio: {
          midterm: Number(termRatio.midterm),
          final: Number(termRatio.final),
        },
        midtermCategories: midtermCategories.map((c, idx) => ({
          ...(c.id ? { id: c.id } : {}),
          name: c.name.trim(),
          weight: c.weight.trim(),
          sortOrder: componentMode === 'lecture_laboratory'
            ? midtermCategories.filter(row => row.component === c.component).findIndex(row => row.compositeKey === c.compositeKey) + 1
            : idx + 1,
          gradingPeriod: 'Midterm',
          sourceKind: c.sourceKind,
          ...(componentMode === 'lecture_laboratory' && c.component ? { component: c.component } : {}),
          ...(componentMode === 'lecture' ? { component: 'Lecture' as const } : {}),
        })),
        finalCategories: finalCategories.map((c, idx) => ({
          ...(c.id ? { id: c.id } : {}),
          name: c.name.trim(),
          weight: c.weight.trim(),
          sortOrder: componentMode === 'lecture_laboratory'
            ? finalCategories.filter(row => row.component === c.component).findIndex(row => row.compositeKey === c.compositeKey) + 1
            : idx + 1,
          gradingPeriod: 'Final',
          sourceKind: c.sourceKind,
          ...(componentMode === 'lecture_laboratory' && c.component ? { component: c.component } : {}),
          ...(componentMode === 'lecture' ? { component: 'Lecture' as const } : {}),
        })),
        attendanceDateRanges: normalizeDateRangesForPayload(attendanceDateRanges),
        ...(componentMode === 'lecture_laboratory' ? {
          componentMode,
          componentWeights: {
            lecture: Number(componentWeights.lecture),
            laboratory: Number(componentWeights.laboratory),
          },
        } : componentMode === 'lecture' ? { componentMode } : {}),
      };
      if (loadedConfig?.version !== undefined && loadedConfig.version !== null) {
        payload.version = loadedConfig.version;
      }
      if (isOverallConversion) {
        payload.convertFromOverall = true;
      }
      if (componentMode === 'lecture_laboratory' && (
        loadedConfig?.schemaMode === 'overall'
        || (loadedConfig?.schemaMode === 'periods' && loadedConfig.componentMode !== 'lecture_laboratory' && loadedConfig.componentMode !== 'lecture')
      )) {
        payload.convertToLectureLaboratory = true;
      }
    }
    if (pendingAssignments.length > 0) {
      payload.assessmentAssignments = pendingAssignments;
    }

    try {
      const res = await saveFacultyGradingConfigApi(payload);
      setLoadedConfig(res.configuration);
      setIsPresetDraft(false);
      setSchemaMode(res.configuration.schemaMode ?? 'periods');
      const persistedComponentMode = res.configuration.schemaMode === 'periods'
        ? (res.configuration.componentMode === 'lecture' ? 'lecture' : 'lecture_laboratory')
        : 'combined';
      setStructureNotice(null);
      if (res.configuration.courseStructure) setCourseStructure(res.configuration.courseStructure);
      if (res.configuration.courseUnits) setCourseUnits(res.configuration.courseUnits);
      setComponentMode(persistedComponentMode);
      setSavedComponentMode(persistedComponentMode);
      const persistedComponentWeights = {
        lecture: String(res.configuration.componentWeights?.lecture ?? 60),
        laboratory: String(res.configuration.componentWeights?.laboratory ?? 40),
      };
      setComponentWeights(persistedComponentWeights);
      setSavedComponentWeights(persistedComponentWeights);

      if (res.configuration.schemaMode === 'overall') {
        const updatedRows: EditorCategoryRow[] = res.configuration.categories.map((cat, idx) => ({
          tempId: String(cat.id ?? `cat-${idx}`),
          id: cat.id ?? undefined,
          name: cat.name,
          weight: String(cat.weight),
          sortOrder: cat.sortOrder ?? (idx + 1),
          inUse: Boolean(cat.inUse),
        }));
        setCategoryRows(updatedRows);
        setSavedCategoryRows(updatedRows);
      } else {
        const tr = {
          midterm: String(res.configuration.termRatio?.midterm ?? 40),
          final: String(res.configuration.termRatio?.final ?? 60),
        };
        setTermRatio(tr);
        setSavedTermRatio(tr);

        const dr = {
          midterm: {
            startDate: res.configuration.attendanceDateRanges?.midterm?.startDate ?? '',
            endDate: res.configuration.attendanceDateRanges?.midterm?.endDate ?? '',
          },
          final: {
            startDate: res.configuration.attendanceDateRanges?.final?.startDate ?? '',
            endDate: res.configuration.attendanceDateRanges?.final?.endDate ?? '',
          },
        };
        setAttendanceDateRanges(dr);
        setSavedAttendanceDateRanges(dr);

        const mSource = res.configuration.midtermCategories
          ?? res.configuration.categories?.filter(c => c.gradingPeriod === 'Midterm')
          ?? [];
        const mRows: PeriodCategoryDraftRow[] = mSource.map((c, idx) => ({
          compositeKey: buildRowCompositeKey('Midterm', c.id, `m-${idx + 1}`),
          tempId: `m-${c.id ?? idx + 1}`,
          id: c.id,
          name: c.name,
          weight: String(c.weight),
          sortOrder: c.sortOrder ?? (idx + 1),
          gradingPeriod: 'Midterm',
          sourceKind: c.sourceKind ?? (c.name.toLowerCase() === 'attendance' ? 'attendance' : 'assessment'),
          component: c.component ?? undefined,
          inUse: Boolean(c.inUse),
        }));
        setMidtermCategories(mRows);
        setSavedMidtermCategories(mRows);

        const fSource = res.configuration.finalCategories
          ?? res.configuration.categories?.filter(c => c.gradingPeriod === 'Final')
          ?? [];
        const fRows: PeriodCategoryDraftRow[] = fSource.map((c, idx) => ({
          compositeKey: buildRowCompositeKey('Final', c.id, `f-${idx + 1}`),
          tempId: `f-${c.id ?? idx + 1}`,
          id: c.id,
          name: c.name,
          weight: String(c.weight),
          sortOrder: c.sortOrder ?? (idx + 1),
          gradingPeriod: 'Final',
          sourceKind: c.sourceKind ?? (c.name.toLowerCase() === 'attendance' ? 'attendance' : 'assessment'),
          component: c.component ?? undefined,
          inUse: Boolean(c.inUse),
        }));
        setFinalCategories(fRows);
        setSavedFinalCategories(fRows);

        if (isOverallConversion) {
          setIsConversionModalOpen(false);
        }
      }
      setAssessmentAssignments({});
      setComponentMappingError(null);
      setSubmissionRefreshKey(k => k + 1);
      showFeedback('Grade weights saved successfully.', 'success');
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 409) {
          if (err.code === 'GRADING_CONFIGURATION_VERSION_CONFLICT') {
            setConflictError(true);
            showFeedback('Version conflict: another session updated these grade weights. Reload the page to load the latest configuration.', 'error');
          } else if (err.code === 'GRADING_PERIOD_CONVERSION_REQUIRED') {
            const msg = err.message || 'Converting from overall grading requires explicit confirmation.';
            setSaveError(msg);
            showFeedback(msg, 'error');
          } else if (err.code === 'GRADING_SCHEMA_MODE_CONFLICT') {
            const msg = err.message || 'An existing period configuration cannot be changed back to overall categories.';
            setSaveError(msg);
            showFeedback(msg, 'error');
          } else if (err.code === 'GRADING_CATEGORY_IN_USE') {
            const msg = err.message || 'A grading category referenced by an assessment cannot be deleted.';
            setSaveError(msg);
            showFeedback(msg, 'error');
          } else {
            setSaveError(err.message);
            showFeedback(err.message, 'error');
          }
        } else if (err.status === 422 && err.code === 'GRADING_CATEGORY_ASSIGNMENT_REQUIRED') {
          const assessments = (Array.isArray(err.details?.assessments) ? err.details.assessments : []) as FacultyGradingCategoryAssignmentRequiredItem[];
          setFirstSaveAssignmentError(assessments);
          showFeedback(err.message || 'Existing assessments require matching category assignments.', 'error');
        } else if (err.status === 422 && err.code === 'GRADING_COMPONENT_MAPPING_REQUIRED') {
          const assessments = (Array.isArray(err.details?.assessments) ? err.details.assessments : []) as FacultyGradingComponentMappingRequiredItem[];
          setComponentMappingError(assessments);
          showFeedback(err.message || 'Existing assessments require Lecture/Laboratory category mappings.', 'error');
        } else if (err.status === 422 && err.code === 'GRADING_CATEGORY_PERIOD_MAPPING_REQUIRED') {
          const refs = (Array.isArray(err.details?.assessmentReferences) ? err.details.assessmentReferences : []) as FacultyGradingCategoryPeriodMappingRequiredItem[];
          setConversionMappingError(refs);
          showFeedback(err.message || 'Existing assessments require matching period category assignments.', 'error');
        } else {
          setSaveError(err.message);
          showFeedback(err.message, 'error');
        }
      } else {
        const msg = err instanceof Error ? err.message : 'Failed to save grade configuration.';
        setSaveError(msg);
        showFeedback(msg, 'error');
      }
    } finally {
      setConfigSaving(false);
    }
  };

  // ----------------------------------------------------
  // 4. GRADE SUMMARIES TAB STATE
  // ----------------------------------------------------
  const [summarySearch, setSummarySearch] = useState('');
  const [summarySort, setSummarySort] = useState<SortState<'name' | 'overall'>>({ key: 'name', dir: 'asc' });
  const sortAsc = summarySort.dir === 'asc';

  // Recomputation State
  const [computeResultsByEnrollment, setComputeResultsByEnrollment] = useState<Map<string, FacultyGradeComputeResult>>(new Map());
  const [isRecomputing, setIsRecomputing] = useState(false);
  const [recomputeAlert, setRecomputeAlert] = useState<{
    status: 'success' | 'incomplete';
    message: string;
    details?: string[];
  } | null>(null);

  const isPeriodMode = useMemo(() => {
    if (loadedConfig?.schemaMode === 'periods') return true;
    if (assessmentConfig?.schemaMode === 'periods') return true;
    const hasStudentPeriod = activeStudents.some(s => {
      const subj = s.enrolledSubjects.find(sub => sub.code === selectedSubjectCode);
      return subj?.components && typeof subj.components === 'object' && (subj.components as any).calculationMode === 'authoritative_periods';
    });
    if (hasStudentPeriod) return true;
    for (const res of computeResultsByEnrollment.values()) {
      if (isPeriodComputeResult(res)) return true;
    }
    return false;
  }, [loadedConfig, assessmentConfig, activeStudents, selectedSubjectCode, computeResultsByEnrollment]);

  const isLectureLaboratoryMode = useMemo(() => {
    if (loadedConfig?.componentMode === 'lecture_laboratory' || assessmentConfig?.componentMode === 'lecture_laboratory') return true;
    for (const result of computeResultsByEnrollment.values()) {
      if (isPeriodComputeResult(result) && (result.periods.midterm.components || result.periods.final.components)) return true;
    }
    return activeStudents.some(student => {
      const subject = student.enrolledSubjects.find(item => item.code === selectedSubjectCode);
      const periods = (subject?.components as Record<string, unknown> | undefined)?.periods as Record<string, unknown> | undefined;
      const midterm = periods?.midterm as Record<string, unknown> | undefined;
      const final = periods?.final as Record<string, unknown> | undefined;
      return Boolean(midterm?.components || final?.components);
    });
  }, [loadedConfig, assessmentConfig, computeResultsByEnrollment, activeStudents, selectedSubjectCode]);

  // Lecture-only courses show the single-rounding formula in the course-grade hover (rule L5).
  const lectureOnlyTermRatio = (loadedConfig ?? assessmentConfig)?.componentMode === 'lecture'
    ? (loadedConfig ?? assessmentConfig)?.termRatio ?? null
    : null;
  const lectureHoverFor = (midterm: number | null, final: number | null) => (
    lectureOnlyTermRatio && midterm !== null && final !== null
      ? { midterm, final, midtermShare: Number(lectureOnlyTermRatio.midterm), finalShare: Number(lectureOnlyTermRatio.final) }
      : null
  );

  const sortedSummaryStudents = useMemo(() => {
    const filtered = activeStudents.filter(s =>
      s.name.toLowerCase().includes(summarySearch.toLowerCase()) ||
      sheetName(s).toLowerCase().includes(summarySearch.toLowerCase()) ||
      s.studentId.toLowerCase().includes(summarySearch.toLowerCase())
    );

    return filtered.sort((a, b) => {
      if (summarySort.key === 'name') {
        return comparePersonNames(a, b, summarySort.dir);
      } else {
        const subjA = a.enrolledSubjects.find(sub => sub.code === selectedSubjectCode);
        const subjB = b.enrolledSubjects.find(sub => sub.code === selectedSubjectCode);
        const resA = subjA?.enrollmentId ? computeResultsByEnrollment.get(String(subjA.enrollmentId)) : null;
        const resB = subjB?.enrollmentId ? computeResultsByEnrollment.get(String(subjB.enrollmentId)) : null;
        const evalA = extractPeriodEvaluation(subjA, resA, isPeriodMode);
        const evalB = extractPeriodEvaluation(subjB, resB, isPeriodMode);
        const gradeA = evalA.overallGwa ?? 5.0;
        const gradeB = evalB.overallGwa ?? 5.0;
        // In GWA, smaller values are better (e.g. 1.0 is better than 5.0)
        return sortAsc ? gradeA - gradeB : gradeB - gradeA;
      }
    });
  }, [activeStudents, summarySearch, summarySort, sortAsc, selectedSubjectCode, computeResultsByEnrollment, isPeriodMode]);

  // "Lecture · " for the Scores Entry picker, only when the saved weights use both components.
  const scoreComponentPrefix = (a: Assessment) => {
    const cats = (assessmentConfig ?? loadedConfig)?.categories ?? [];
    if (!cats.some(c => c.component === 'Lecture') || !cats.some(c => c.component === 'Laboratory')) return '';
    const comp = cats.find(c => String(c.id) === String(a.gradingCategoryId))?.component;
    return comp ? `${comp} · ` : '';
  };

  const selectedClassName = facultyClasses.find(c => c.id === selectedClassId)?.csName || 'Section';

  // What keeps a period incomplete, from the saved grade-weight categories and the class assessments.
  const describePeriodGaps = (period: 'Midterm' | 'Final') => {
    const cats = ((loadedConfig ?? assessmentConfig)?.categories ?? []).filter(c =>
      (c.gradingPeriod === period || !c.gradingPeriod) && c.sourceKind !== 'attendance');
    const noAssessments: typeof cats = [];
    const missingScores: typeof cats = [];
    cats.forEach(cat => {
      const catAssessments = assessments.filter(a => a.classId === selectedClassId
        && a.gradingPeriod === period && a.status !== 'Archived'
        && String(a.gradingCategoryId) === String(cat.id));
      if (catAssessments.length === 0) noAssessments.push(cat);
      else if (catAssessments.some(a => activeStudents.some(st =>
        !assessmentScores.some(sc => sc.assessmentId === a.id && sc.studentId === st.id)))) missingScores.push(cat);
    });
    const parts = [
      noAssessments.length ? `no assessments yet in ${groupNamesByComponent(noAssessments)}` : '',
      missingScores.length ? `missing scores in ${groupNamesByComponent(missingScores)}` : '',
    ].filter(Boolean);
    return parts.length ? `${period}: ${parts.join('. ')}.` : '';
  };

  const handleRecomputeGrades = async () => {
    if (!selectedClassId || selectedClassIsHistorical) return;
    setIsRecomputing(true);
    setRecomputeAlert(null);
    try {
      const response = await computeFacultyGradesApi(selectedClassId);
      const newMap = new Map<string, FacultyGradeComputeResult>();
      let computedCount = 0;
      let incompleteCount = 0;
      const incompleteReasons = new Set<string>();

      (response.results || []).forEach(res => {
        if (res.enrollmentId) {
          newMap.set(String(res.enrollmentId), res);
        }
        if (res.status === 'computed') {
          computedCount++;
        } else {
          incompleteCount++;
          if (res.status === 'incomplete_period' && res.periods) {
            const m = res.periods.midterm;
            const f = res.periods.final;
            if (Array.isArray(m?.incomplete) && m.incomplete.length > 0) {
              incompleteReasons.add(describePeriodGaps('Midterm') || `Midterm: ${formatPeriodIncompleteReason(m.incomplete[0].reason)}`);
            }
            if (Array.isArray(f?.incomplete) && f.incomplete.length > 0) {
              incompleteReasons.add(describePeriodGaps('Final') || `Final: ${formatPeriodIncompleteReason(f.incomplete[0].reason)}`);
            }
          } else if (res.status === 'incomplete_attendance') {
            incompleteReasons.add('Attendance data missing or unresolved');
          } else if (res.status === 'weights_required') {
            incompleteReasons.add('Grade weights have not been set up for this course — set them up in the Grade Weights Editor, then recompute');
          }
        }
      });

      setComputeResultsByEnrollment(newMap);

      if (incompleteCount > 0) {
        setRecomputeAlert({
          status: 'incomplete',
          message: `Recomputation complete: ${computedCount} computed, ${incompleteCount} incomplete. Prior recorded results were preserved.`,
          details: Array.from(incompleteReasons),
        });
        showFeedback(`Recomputation complete: ${incompleteCount} student(s) remain incomplete. Prior grades preserved.`, 'info');
      } else {
        setRecomputeAlert({
          status: 'success',
          message: `All ${computedCount} student grade(s) recomputed and persisted successfully.`,
        });
        showFeedback('Class grades recomputed successfully.', 'success');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Recomputation failed.';
      setRecomputeAlert({
        status: 'incomplete',
        message: `Grade recomputation failed: ${msg}. Prior persisted grades remain in place.`,
      });
      showFeedback(msg, 'error');
    } finally {
      setIsRecomputing(false);
    }
  };

  // Official grade sheet workbook (contract official-exports.md); classes without the official Grade Weights get the plain summary.
  const [isExportingExcel, setIsExportingExcel] = useState(false);
  const [isPreparingGradePdf, setIsPreparingGradePdf] = useState(false);
  const [gradeSheetPrint, setGradeSheetPrint] = useState<GradeSheetPrintSnapshot | null>(null);
  const handleExportExcel = async () => {
    if (!(await ensureStudentNamesShown())) return;
    const cls = facultyClasses.find(c => c.id === selectedClassId);
    if (!cls) {
      showFeedback('Your classes are still loading. Try Export Excel again in a moment.', 'info');
      return;
    }
    setIsExportingExcel(true);
    try {
      await exportGradeWorkbook({ cls, students: activeStudents, assessments, scores: assessmentScores, attendanceRecords, by: user?.display_name ?? '' });
      recordAudit({
        action: 'Exported grade sheet',
        module: 'Grade Computation',
        description: `Exported grade sheet for ${selectedSubjectCode}.`,
        status: 'Success',
      });
    } catch (err) {
      showFeedback(err instanceof Error ? err.message : 'Could not export the grade sheet.', 'error');
    } finally {
      setIsExportingExcel(false);
    }
  };

  const [printedAt, setPrintedAt] = useState<Date | null>(null);
  const handleExportPDF = async () => {
    if (!(await ensureStudentNamesShown())) return;
    const cls = facultyClasses.find(c => c.id === selectedClassId);
    if (!cls) {
      showFeedback('Your classes are still loading. Try Export PDF again in a moment.', 'info');
      return;
    }
    setIsPreparingGradePdf(true);
    try {
      const prepared = await prepareGradeWorkbook({ cls, students: activeStudents, assessments, scores: assessmentScores, attendanceRecords, by: user?.display_name ?? '' });
      const generatedAt = new Date();
      const restorePrint = () => setGradeSheetPrint(null);
      window.addEventListener('afterprint', restorePrint, { once: true });
      flushSync(() => setGradeSheetPrint({
        sheets: buildGradeSheetPdfPeriods(prepared.sheets),
        courseLabel: `${cls.courseCode} · ${cls.courseName} · ${cls.csName}`,
        term: cls.semester && cls.schoolYear ? `${cls.semester}, S.Y. ${cls.schoolYear}` : `S.Y. ${cls.schoolYear || currentSchoolYear}`,
        faculty: user?.display_name ?? '',
        generated: formatPrintedAt(generatedAt),
      }));
      recordAudit({
        action: 'Exported grade PDF',
        module: 'Grade Computation',
        description: `Exported comprehensive grade sheet PDF for ${selectedSubjectCode}.`,
        status: 'Success',
      });
      window.print();
    } catch (err) {
      showFeedback(err instanceof Error ? err.message : 'Could not prepare the comprehensive grade sheet.', 'error');
      setGradeSheetPrint(null);
    } finally {
      setIsPreparingGradePdf(false);
    }
  };

  // Helper styles
  const getBadgeColor = (status: string) => {
    if (status === 'remedial') return 'bg-accent-50 text-accent-600 dark:bg-accent-950/20';
    return 'bg-emerald-50 text-emerald-600 dark:bg-emerald-950/20';
  };

  const activePeriodCategories = activePeriodEditorTab === 'Midterm' ? midtermCategories : finalCategories;
  const activePeriodVisibleCategories = componentMode === 'lecture_laboratory'
    ? activePeriodCategories.filter(row => row.component === activeComponentEditorTab)
    : activePeriodCategories;
  const activePeriodUnassignedCategories = componentMode === 'lecture_laboratory'
    ? activePeriodCategories.filter(row => !row.component)
    : [];
  const activeComponentCategoryCalc = calculateCategoryWeightSummary(activePeriodVisibleCategories);

  // Save result shown directly above each Save Grade Weights button.
  const saveResultBanner = (
    <>
      {conflictError && (
        <div className="rounded-xl border p-3 text-xs border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
            <div>
              <div className="font-bold">Version Conflict Detected</div>
              <div className="text-[11px] mt-0.5">
                Another session or user modified this grading configuration. Your local changes cannot overwrite the newer version.
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={handleReload}
            className="shrink-0 px-3.5 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs shadow-sm flex items-center gap-1.5"
          >
            <RefreshCw className="w-3 h-3" />
            Reload latest
          </button>
        </div>
      )}
      {saveError && !conflictError && (
        <div role="alert" className="rounded-xl border p-3 text-left text-xs border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200 flex items-start gap-3">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{saveError}</span>
        </div>
      )}
    </>
  );

  return (
    <div className="space-y-6 animate-fade-in max-w-7xl mx-auto">


      {/* Unified Class and Course Selector Bar for All Tabs */}
      <Card className="no-print p-4 flex flex-col xl:flex-row gap-4 xl:items-center">
        <div className="w-full xl:w-56 rounded-xl border dark:border-slate-800 bg-white dark:bg-slate-900 px-3.5 py-2.5 flex items-center gap-2 focus-within:ring-2 focus-within:ring-clinical-500">
          <CalendarDays className="w-4 h-4 shrink-0 text-clinical-600 dark:text-clinical-400" aria-hidden="true" />
          <select
            value={selectedSchoolYear}
            onChange={async event => {
              const nextSchoolYear = event.target.value;
              if (!await confirmDiscardUnsavedScores()) return;
              flushAllAutoSave();
              const isCurrentYear = nextSchoolYear.trim().toLowerCase() === currentSchoolYear.trim().toLowerCase();
              const nextClasses = isCurrentYear
                ? currentYearListedClasses
                : facultyClasses.filter(classItem =>
                  (classItem.schoolYear || '').trim().toLowerCase() === nextSchoolYear.trim().toLowerCase()
                  && (classItem.isHistorical === true || classItem.isCurrentSchoolYear === false)
                  && classItem.archiveReason !== 'cancelled'
                  && classItem.archiveReason !== 'mistake'
                );
              const nextClass = nextClasses.find(classItem => classItem.courseCode === selectedSubjectCode) || nextClasses[0];
              const nextOffering = nextClass && isCurrentYear
                ? facultyOfferings.find(offering => offering.sections.some(section => section.id === nextClass.id))
                : undefined;
              if (nextOffering && nextOffering.key !== selectedOfferingKey) {
                const switched = await handleSelectOffering(nextOffering.key);
                if (!switched) return;
              }
              setSelectedSchoolYear(nextSchoolYear);
              writeSharedSchoolYear(sharedUserId, nextSchoolYear);
              setSelectedSubjectCode(nextClass?.courseCode || '');
              setSelectedClassId(nextClass?.id || '');
              if (nextOffering) {
                setSelectedOfferingKey(nextOffering.key);
                setSelectedAssessmentOfferingKey(nextOffering.key);
              }
            }}
            aria-label="School year"
            className="min-w-0 flex-1 pr-6 bg-transparent text-xs font-semibold text-slate-800 dark:text-slate-100 focus:outline-none cursor-pointer"
          >
            {availableSchoolYears.length === 0
              ? <option value="">No school years available</option>
              : availableSchoolYears.map(year => <option key={year} value={year}>{formatSchoolYear(year)}</option>)}
          </select>
        </div>

        <div className="w-full xl:flex-1 xl:min-w-0 rounded-xl border dark:border-slate-800 bg-white dark:bg-slate-900 px-3.5 py-2.5 flex items-center gap-2 focus-within:ring-2 focus-within:ring-clinical-500">
          <Filter className="w-4 h-4 shrink-0 text-clinical-600 dark:text-clinical-400" aria-hidden="true" />
          <select
            value={selectedClassId}
            onChange={async (e) => {
              const classItem = selectedYearClasses.find(c => c.id === e.target.value);
              if (!classItem) return;
              if (!await confirmDiscardUnsavedScores()) return;
              flushAllAutoSave();
              const matchOffering = facultyOfferings.find(o => o.sections.some(section => section.id === classItem.id));
              if (matchOffering && matchOffering.key !== selectedOfferingKey) {
                // Asks before discarding unsaved grade weights and clears the previous course's draft.
                const switched = await handleSelectOffering(matchOffering.key);
                if (!switched) return;
              }
              setSelectedSubjectCode(classItem.courseCode || '');
              setSelectedClassId(classItem.id);
              writeSharedClass(sharedUserId, { id: classItem.id, courseCode: classItem.courseCode || '', schoolYear: classItem.schoolYear });
              if (matchOffering) {
                setSelectedOfferingKey(matchOffering.key);
                setSelectedAssessmentOfferingKey(matchOffering.key);
              }
              if (isViewOnlyClass(classItem) || isLockedBySubmission(classItem)) {
                setActiveSubTab('summaries');
              }
            }}
            aria-label={`Class: course code, section, and course title${selectedClassIsHistorical ? ', view only' : ''}`}
            className="min-w-0 flex-1 pr-6 bg-transparent text-xs font-semibold text-slate-800 dark:text-slate-100 focus:outline-none cursor-pointer"
          >
            {selectedYearClasses.length === 0 ? (
              <option value="">{selectedSchoolYear && selectedSchoolYear !== currentSchoolYear ? 'No completed classes available' : 'No active classes available'}</option>
            ) : (
              selectedYearClasses.map(classItem => (
                <option key={classItem.id} value={classItem.id}>
                  {formatClassFilterOption(classItem.courseCode || 'Course', classItem.csName || 'Section', classItem.courseTitle || classItem.courseName || classItem.courseCode || 'Course')}{isArchivedCurrentYear(classItem) ? ' (Archived · view only)' : ''}
                </option>
              ))
            )}
          </select>
        </div>
        {selectedClass && selectedClassIsCurrentActive && !selectedClass.gradesSubmitted && (
          <div className="flex flex-wrap gap-2 [&>*]:flex-1 xl:[&>*]:flex-none">
            {!selectedClass.isArchived && (
              <MidtermAdvisoryButton
                key={selectedClass.csId}
                classItem={selectedClass}
                onChanged={reloadClasses}
                refreshToken={`${selectedClass.midtermPublished}-${selectedClass.midtermAdvisoryDirty}-${submissionRefreshKey}`}
              />
            )}
            <SubmitGradesButton classItem={selectedClass} onChanged={reloadClasses} />
          </div>
        )}
      </Card>

      {selectedClass && selectedClassIsCurrentActive && (
        <GradeSubmissionBanner
          key={selectedClass.csId}
          classItem={selectedClass}
          onChanged={reloadClasses}
          refreshToken={`${selectedClass.gradesSubmitted}-${selectedClass.gradeChangeStatus}-${selectedClass.midtermPublished}-${selectedClass.midtermAdvisoryDirty}-${submissionRefreshKey}`}
        />
      )}

      {selectedClassIsHistorical && !selectedClassOnlyLocked && (
        <div role="status" className="no-print rounded-xl border p-3 text-xs border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          {selectedClassIsArchived ? 'Archived classes are view-only.' : 'Past school-year classes are view-only.'} Saved grade summaries can be viewed and exported, but grades and grading settings cannot be changed.
        </div>
      )}

      {setupSteps && (
        <div role="status" className="no-print rounded-2xl border border-emerald-100 bg-gradient-to-r from-emerald-50/80 via-white to-white p-4 shadow-sm dark:border-emerald-950 dark:from-emerald-950/30 dark:via-slate-900 dark:to-slate-900">
          <div className="mb-3 text-sm font-bold text-slate-800 dark:text-slate-100">Set up this class</div>
          <div className="grid gap-2 sm:grid-cols-3">
            {setupSteps.map((step, index) => (
              step.done ? (
                <div key={step.label} className="flex min-h-11 items-center gap-2 rounded-xl border border-emerald-200 bg-white/90 px-3 py-2 text-xs font-semibold text-emerald-800 dark:border-emerald-900 dark:bg-slate-900/80 dark:text-emerald-300">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-emerald-100 dark:bg-emerald-950"><Check className="h-3.5 w-3.5" aria-hidden="true" /></span>
                  <span className="min-w-0">{index + 1}. {step.label}</span>
                </div>
              ) : (
                // Incomplete steps remain warning-colored and open their tab.
                <button
                  key={step.label}
                  type="button"
                  onClick={() => setActiveSubTab(step.tab)}
                  className={`flex min-h-11 items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs font-semibold transition-colors hover:bg-amber-100 dark:text-amber-300 dark:hover:bg-amber-900/40 ${step.next ? 'border-amber-300 bg-amber-50 text-amber-900 shadow-sm dark:border-amber-800 dark:bg-amber-950/40' : 'border-dashed border-amber-200 bg-white/70 text-amber-800 dark:border-amber-900/60 dark:bg-slate-900/60'}`}
                >
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-amber-100 dark:bg-amber-950"><AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" /></span>
                  <span className="min-w-0">{index + 1}. {step.label}<span className="mt-0.5 block font-normal opacity-80">{step.tab === 'components' ? 'Not set' : 'None yet'}</span></span>
                </button>
              )
            ))}
          </div>
        </div>
      )}

      {/* Navigation Sub-Tabs */}
      {!selectedClassIsHistorical && (
        <Tabs
          variant="section"
          color="clinical"
          label="Grade sections"
          value={activeSubTab}
          onChange={setActiveSubTab}
          className="no-print"
          tabs={[
            { id: 'scores' as const, label: 'Student Scores Entry', shortLabel: 'Scores', icon: <ClipboardCheck className="w-4 h-4" /> },
            { id: 'assessments' as const, label: 'Assessments Manager', shortLabel: 'Assessments', icon: <FileText className="w-4 h-4" /> },
            { id: 'components' as const, label: 'Grade Weights Editor', shortLabel: 'Weights', icon: <Settings className="w-4 h-4" /> },
            { id: 'summaries' as const, label: 'Grade Sheet', shortLabel: 'Grade Sheet', icon: <Printer className="w-4 h-4" /> },
            { id: 'import' as const, label: 'Import Grade Sheet', shortLabel: 'Import', icon: <Upload className="w-4 h-4" /> },
          ]}
        />
      )}

      {/* ----------------------------------------------------
          TAB 1: STUDENT SCORES ENTRY
      ---------------------------------------------------- */}
      {activeSubTab === 'scores' && (
        <div className="space-y-4">
          {/* View Mode Switcher Header */}
          <div className="flex justify-end items-center bg-white dark:bg-slate-900 p-2.5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm">
            <Tabs
              variant="switch"
              color="clinical"
              label="Score entry views"
              value={scoreEntryMode}
              onChange={setScoreEntryMode}
              tabs={[
                { id: 'single', label: 'Single Activity View', icon: <List className="w-3.5 h-3.5" /> },
                { id: 'matrix', label: 'Full Matrix View', icon: <Grid className="w-3.5 h-3.5" /> },
              ]}
            />
          </div>

          {scoreEntryMode === 'matrix' ? (
            /* FULL GRADEBOOK MATRIX VIEW */
            <Card className="p-0 overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800/80 bg-slate-50/20 dark:bg-slate-900/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="font-bold text-sm text-slate-800 dark:text-slate-200 flex items-center gap-2">
                    <Grid className="w-4 h-4" />
                    Full Gradebook Matrix View
                  </h3>
                  <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">Edit all course assessments side-by-side in a spreadsheet grid.</p>
                </div>

                <div className="flex items-center gap-2.5">
                  <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xs">
                    {(() => {
                      const badge = saveStatusBadge(matrixSaveStatus, matrixDirtyRef.current || matrixPendingClearRef.current.size > 0);
                      if (badge.kind === 'saving') return (<><RefreshCw className="w-3.5 h-3.5 animate-spin text-clinical-600" /><span className="text-clinical-600 dark:text-clinical-400">{badge.label}</span></>);
                      if (badge.kind === 'error') return (<><AlertCircle className="w-3.5 h-3.5 text-rose-600" /><span className="text-rose-700 dark:text-rose-400">{badge.label}</span></>);
                      if (badge.kind === 'unsaved') return (<><AlertTriangle className="w-3.5 h-3.5 text-amber-600" /><span className="text-amber-700 dark:text-amber-400">{badge.label}</span></>);
                      return (<><Check className="w-3.5 h-3.5 text-emerald-600" /><span className="text-emerald-700 dark:text-emerald-400">{badge.label}</span></>);
                    })()}
                  </div>
                  <button
                    onClick={handleSaveMatrixScores}
                    className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-clinical-500 to-accent-500 hover:from-clinical-600 hover:to-accent-600 text-white font-bold text-xs shadow-md transition-all active:scale-97 disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{isMatrixSavedAlert && matrixPendingClears.size === 0 ? 'Saved!' : `Save all matrix scores${matrixPendingClears.size > 0 ? ` (${matrixPendingClears.size} to clear)` : ''}`}</span>
                  </button>
                </div>
              </div>

              {(() => {
                const matrixClass = facultyClasses.find(c => c.id === selectedClassId);
                const matrixOffering = matrixClass && matrixClass.courseId !== undefined && matrixClass.courseId !== null
                  ? { courseId: Number(matrixClass.courseId), semester: matrixClass.semester || '', schoolYear: matrixClass.schoolYear || '' }
                  : null;
                return (
                  <GradebookMatrix
                    classId={selectedClassId}
                    draftUserId={user?.user_id}
                    offering={matrixOffering}
                    students={filteredScoreStudents.map(student => ({ id: student.id, studentId: String(student.studentId ?? ''), name: student.name, firstName: student.firstName, middleName: student.middleName, lastName: student.lastName, suffix: student.suffix }))}
                    assessments={activeAssessments}
                    scores={matrixScoresState}
                    pendingClearKeys={matrixPendingClears}
                    onScoreChange={handleMatrixScoreChange}
                    isValidScore={validateSingleScore}
                    refreshKey={matrixRefreshKey}
                  />
                );
              })()}
            </Card>
          ) : (
            /* ENHANCED SINGLE ACTIVITY VIEW */
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              <div className="lg:col-span-4 space-y-4">
                <Card className="h-full flex flex-col justify-between">
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2 text-sm">
                      <Calculator className="w-4.5 h-4.5" />
                      Select Assessment Activity
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4 flex-1">
                    <div className="space-y-3">
                      {/* Filter Controls Bar */}
                      <div className="p-2.5 bg-slate-50 dark:bg-slate-900/60 rounded-xl border dark:border-slate-800 space-y-2">
                        {/* Period Segmented Pills */}
                        <div className="flex flex-wrap items-center gap-1 bg-slate-200/60 dark:bg-slate-800 p-0.5 rounded-lg">
                          <button
                            type="button"
                            onClick={() => changeActivityFilter('all', activityFilterType)}
                            className={`flex-1 min-w-fit whitespace-nowrap py-1 text-center rounded-md text-[11px] font-bold transition-all ${
                              activityFilterPeriod === 'all'
                                ? 'bg-white dark:bg-slate-900 text-clinical-600 dark:text-clinical-400 shadow-2xs'
                                : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-300'
                            }`}
                          >
                            All ({activeAssessments.length})
                          </button>
                          <button
                            type="button"
                            onClick={() => changeActivityFilter('Midterm', activityFilterType)}
                            className={`flex-1 min-w-fit whitespace-nowrap py-1 text-center rounded-md text-[11px] font-bold transition-all ${
                              activityFilterPeriod === 'Midterm'
                                ? 'bg-white dark:bg-slate-900 text-clinical-600 dark:text-clinical-400 shadow-2xs'
                                : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-300'
                            }`}
                          >
                            Midterm ({activityMidtermCount})
                          </button>
                          <button
                            type="button"
                            onClick={() => changeActivityFilter('Final', activityFilterType)}
                            className={`flex-1 min-w-fit whitespace-nowrap py-1 text-center rounded-md text-[11px] font-bold transition-all ${
                              activityFilterPeriod === 'Final'
                                ? 'bg-white dark:bg-slate-900 text-clinical-600 dark:text-clinical-400 shadow-2xs'
                                : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-300'
                            }`}
                          >
                            Final ({activityFinalCount})
                          </button>
                        </div>

                        {/* Search & Category Row */}
                        <div className="grid grid-cols-1 gap-2">
                          <div className="relative">
                            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400" />
                            <input
                              type="text"
                              placeholder="Search..."
                              value={activityFilterSearch}
                              onChange={(e) => setActivityFilterSearch(e.target.value)}
                              className="w-full pl-8 pr-6 py-1.5 rounded-lg border dark:border-slate-800 bg-white dark:bg-slate-900 text-xs focus:outline-none focus:ring-1 focus:ring-clinical-500"
                            />
                            {activityFilterSearch && (
                              <button
                                type="button"
                                onClick={() => setActivityFilterSearch('')}
                                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 dark:text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            )}
                          </div>

                          <select
                            value={activityFilterType}
                            onChange={(e) => changeActivityFilter(activityFilterPeriod, e.target.value)}
                            className="w-full pl-2 pr-7 py-1.5 rounded-lg border dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 text-xs font-medium focus:outline-none focus:ring-1 focus:ring-clinical-500"
                          >
                            <option value="all">All categories</option>
                            {availableActivityTypes.map((t) => (
                              <option key={t} value={t}>{t}</option>
                            ))}
                          </select>
                        </div>
                      </div>

                      {/* Choose Assessment */}
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <label className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider block">Choose Assessment</label>
                          <span className="text-[10px] dark:text-slate-500 font-semibold">
                            {singleActivityFilteredAssessments.length === activeAssessments.length
                              ? `${activeAssessments.length} total`
                              : `${singleActivityFilteredAssessments.length} of ${activeAssessments.length}`}
                          </span>
                        </div>

                        {activeAssessments.length === 0 ? (
                          <div className="px-6 py-14 text-center"><Inbox className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" /><h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">No active assessments. Create one under "Assessments Manager" first.</h3></div>
                        ) : singleActivityFilteredAssessments.length === 0 ? (
                          <div className="px-6 py-14 text-center"><Search className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" /><h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">No assessments match the active filters.</h3>
                            <button
                              type="button"
                              onClick={() => {
                                setActivityFilterPeriod('all');
                                setActivityFilterType('all');
                                setActivityFilterSearch('');
                              }}
                              className="mt-3 inline-flex min-h-10 items-center gap-1.5 rounded-lg px-3 text-xs font-bold text-clinical-700 hover:bg-clinical-50 dark:text-clinical-300 dark:hover:bg-clinical-950/40"
                            >
                              <X className="h-3.5 w-3.5" />Clear filters
                            </button>
                          </div>
                        ) : (
                          <select
                            value={selectedAssessmentId}
                            onChange={async (e) => {
                              const next = e.target.value;
                              if (!await confirmDiscardUnsavedScores()) return;
                              flushSingleAutoSave();
                              setSelectedAssessmentId(next);
                            }}
                            className="w-full pl-4 pr-10 truncate py-2.5 rounded-xl border dark:border-slate-800 bg-white dark:bg-slate-900 dark:text-slate-100 text-xs focus:outline-none focus:ring-1 focus:ring-clinical-500"
                          >
                            {activeAssessment && !singleActivityFilteredAssessments.some(a => a.id === activeAssessment.id) && (
                              <option value={activeAssessment.id}>
                                Current: {activityFilterPeriod === 'all' && activeAssessment.gradingPeriod ? `[${activeAssessment.gradingPeriod}] ` : ''}
                                {activeAssessment.title} ({scoreComponentPrefix(activeAssessment)}{activeAssessment.type || 'Assessment'} • Max: {activeAssessment.maxScore})
                              </option>
                            )}
                            {singleActivityFilteredAssessments.map((ass) => (
                              <option key={ass.id} value={ass.id}>
                                {activityFilterPeriod === 'all' && ass.gradingPeriod ? `[${ass.gradingPeriod}] ` : ''}
                                {ass.title} ({scoreComponentPrefix(ass)}{ass.type || 'Assessment'} • Max: {ass.maxScore})
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                    </div>

                    {activeAssessment && (
                      <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-900/60 border dark:border-slate-800 text-xs space-y-2">
                        <h4 className="font-bold text-slate-800 dark:text-slate-200">Assessment Spec:</h4>
                        <div><span className="text-slate-500 dark:text-slate-400 font-semibold">Type:</span> {activeAssessment.type}</div>
                        <div><span className="text-slate-500 dark:text-slate-400 font-semibold">Grading Period:</span> {activeAssessment.gradingPeriod}</div>
                        <div><span className="text-slate-500 dark:text-slate-400 font-semibold">Max Score:</span> {activeAssessment.maxScore} points</div>
                        <div><span className="text-slate-500 dark:text-slate-400 font-semibold">Due Date:</span> {activeAssessment.dueDate || 'No deadline'}</div>
                        {activeAssessment.instructions && (
                          <div>
                            <span className="text-slate-500 dark:text-slate-400 font-semibold">Instructions:</span>
                            <p className="dark:text-slate-400 italic mt-0.5">{activeAssessment.instructions}</p>
                          </div>
                        )}
                      </div>
                    )}

                    {/* LIVE CLASS STATS SUMMARY */}
                    {activeAssessment && (
                      <div className="p-3.5 rounded-2xl bg-clinical-50/40 dark:bg-clinical-950/20 border border-clinical-100 dark:border-clinical-900/30 text-xs space-y-2">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-clinical-600 dark:text-clinical-400 block">Class Stats Summary</span>
                        <div className="grid grid-cols-2 gap-2 text-center">
                          <div className="bg-white dark:bg-slate-900 p-2 rounded-xl border dark:border-slate-800">
                            <div className="text-[10px] text-slate-500 dark:text-slate-400 font-semibold">Graded</div>
                            <div className="font-extrabold text-slate-800 dark:text-slate-200 text-xs">
                              {activeAssessmentStats.graded} / {activeAssessmentStats.total}
                            </div>
                          </div>
                          <div className="bg-white dark:bg-slate-900 p-2 rounded-xl border dark:border-slate-800">
                            <div className="text-[10px] text-slate-500 dark:text-slate-400 font-semibold">Class Avg</div>
                            <div className="font-extrabold text-clinical-600 dark:text-clinical-400 text-xs">
                              {activeAssessmentStats.avg} pts
                            </div>
                          </div>
                          <div className="bg-white dark:bg-slate-900 p-2 rounded-xl border dark:border-slate-800">
                            <div className="text-[10px] text-slate-500 dark:text-slate-400 font-semibold">Highest Score</div>
                            <div className="font-bold text-slate-700 dark:text-slate-300 text-xs">
                              {activeAssessmentStats.max}
                            </div>
                          </div>
                          <div className="bg-white dark:bg-slate-900 p-2 rounded-xl border dark:border-slate-800">
                            <div className="text-[10px] text-slate-500 dark:text-slate-400 font-semibold">Lowest Score</div>
                            <div className="font-bold text-slate-700 dark:text-slate-300 text-xs">
                              {activeAssessmentStats.min}
                            </div>
                          </div>
                        </div>
                      </div>
                    )}

                    <div className="flex items-center space-x-2 pt-2 border-t dark:border-slate-800">
                      <input
                        type="checkbox"
                        id="autosave"
                        checked={autoSaveEnabled}
                        onChange={(e) => {
                          setAutoSaveEnabled(e.target.checked);
                          if (!e.target.checked && singleDebounceTimerRef.current) {
                            clearTimeout(singleDebounceTimerRef.current);
                            singleDebounceTimerRef.current = null;
                          }
                          try {
                            localStorage.setItem('dentisys_grading_autosave', String(e.target.checked));
                          } catch {}
                        }}
                        className="rounded border-slate-300 text-clinical-600 focus:ring-clinical-500"
                      />
                      <label htmlFor="autosave" className="text-xs font-semibold">
                        Enable auto-save (saves 10 seconds after you stop typing)
                      </label>
                    </div>
                  </CardContent>
                </Card>
              </div>

              <div className="lg:col-span-8 space-y-3">
                <Card className="p-0 overflow-hidden">
                  <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800/80 bg-slate-50/20 dark:bg-slate-900/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-x-2"><h3 className="font-bold text-sm text-slate-800 dark:text-slate-200">Roster Score Entries</h3><NamesToggle /></div>
                      <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">Use Enter / Down / Up arrow keys to quickly navigate between student score boxes.</p>
                    </div>

                    <div className="relative w-full sm:w-56 sm:shrink-0 xl:shrink">
                      <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 w-3.5 h-3.5 text-slate-400" />
                      <input
                        type="text"
                        placeholder="Search student..."
                        value={scoreSearch}
                        onChange={(e) => setScoreSearch(e.target.value)}
                        className="w-full pl-9 pr-3 py-1.5 rounded-xl border dark:border-slate-800 bg-white dark:bg-slate-900 text-xs focus:outline-none focus:ring-1 focus:ring-clinical-500"
                      />
                    </div>
                  </div>

                  <div className="divide-y divide-slate-100 dark:divide-slate-800/60">
                    {!selectedAssessmentId ? (
                      <div className="px-6 py-14 text-center"><Inbox className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" /><h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">Select or create an assessment activity on the left pane.</h3></div>
                    ) : filteredScoreStudents.length === 0 ? (
                      <div className="px-6 py-14 text-center"><Search className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" /><h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">No matching student records found.</h3></div>
                    ) : (
                      filteredScoreStudents.map((student, idx) => {
                        const row = scoresInputState[student.id] || { score: '', remarks: '' };
                        const isValid = validateSingleScore(row.score, activeAssessment?.maxScore || 100);

                        return (
                          <div key={student.id} className="px-5 py-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3 hover:bg-slate-50/30 dark:hover:bg-slate-900/10">
                            <div className="min-w-0">
                              <h4 className="font-bold text-xs text-slate-800 dark:text-slate-200"><StudentName name={sheetName(student)} studentKey={String(student.id)} /></h4>
                              <span className="text-[10px] text-slate-500 dark:text-slate-400 font-mono">{student.studentId}</span>
                            </div>

                            <div className="flex items-center space-x-2 self-start md:self-auto">
                              {/* Score Input with Arrow/Enter Keyboard Navigation */}
                              <div className="relative">
                                <input
                                  id={`score-input-${idx}`}
                                  data-score-key={student.id}
                                  aria-invalid={!isValid ? true : undefined}
                                  type="number"
                                  min="0"
                                  max={activeAssessment?.maxScore || 100}
                                  placeholder={`0 - ${activeAssessment?.maxScore || 100}`}
                                  value={row.score}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' || e.key === 'ArrowDown') {
                                      e.preventDefault();
                                      const next = document.getElementById(`score-input-${idx + 1}`) as HTMLInputElement | null;
                                      if (next) {
                                        next.focus();
                                        next.select();
                                      }
                                    } else if (e.key === 'ArrowUp') {
                                      e.preventDefault();
                                      const prev = document.getElementById(`score-input-${idx - 1}`) as HTMLInputElement | null;
                                      if (prev) {
                                        prev.focus();
                                        prev.select();
                                      }
                                    }
                                  }}
                                  onChange={(e) => handleScoreChange(student.id, e.target.value, 'score')}
                                  title={singlePendingClears.has(student.id) ? 'Cleared — click Save to apply' : undefined}
                                  className={`w-28 px-3 py-1.5 rounded-xl border text-xs text-center font-bold focus:outline-none ${!isValid
                                    ? 'border-rose-500 focus:ring-rose-500 bg-rose-50/50 dark:border-rose-400 dark:bg-rose-950/30'
                                    : singlePendingClears.has(student.id)
                                    ? 'border-amber-400 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-600'
                                    : row.score === ''
                                      ? 'border-slate-200 dark:border-slate-800 dark:bg-slate-950'
                                      : 'bg-clinical-50/20'
                                    }`}
                                />
                                {!isValid && (
                                  <span className="absolute bottom-[-14px] left-0 text-[8px] font-bold text-rose-500">Exceeds max</span>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>

                  {selectedAssessmentId && filteredScoreStudents.length > 0 && (
                    <div className="px-5 py-4 border-t border-slate-100 dark:border-slate-800/80 flex flex-wrap justify-end items-center gap-2.5">
                      {scoresSavedThisVisit && (
                        <span className="text-xs text-slate-600 dark:text-slate-300 mr-auto">
                          Grades update when you recompute them in Summaries &amp; Export.{' '}
                          <button type="button" onClick={() => setActiveSubTab('summaries')} className="font-bold text-clinical-600 dark:text-clinical-400 hover:underline">Go to summaries</button>
                        </span>
                      )}
                      <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xs">
                        {(() => {
                          const badge = saveStatusBadge(singleSaveStatus, singleDirtyRef.current || singlePendingClearRef.current.ids.size > 0);
                          if (badge.kind === 'saving') return (<><RefreshCw className="w-3.5 h-3.5 animate-spin text-clinical-600" /><span className="text-clinical-600 dark:text-clinical-400">{badge.label}</span></>);
                          if (badge.kind === 'error') return (<><AlertCircle className="w-3.5 h-3.5 text-rose-600" /><span className="text-rose-700 dark:text-rose-400">{badge.label}</span></>);
                          if (badge.kind === 'unsaved') return (<><AlertTriangle className="w-3.5 h-3.5 text-amber-600" /><span className="text-amber-700 dark:text-amber-400">{badge.label}</span></>);
                          return (<><Check className="w-3.5 h-3.5 text-emerald-600" /><span className="text-emerald-700 dark:text-emerald-400">{badge.label}</span></>);
                        })()}
                      </div>
                      <button
                        onClick={handleManualSaveScores}
                        className="flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-gradient-to-r from-clinical-500 to-accent-500 hover:from-clinical-600 hover:to-accent-600 text-white font-semibold text-xs shadow-md transition-all active:scale-97 disabled:opacity-50"
                      >
                        <Save className="w-3.5 h-3.5" />
                        <span>{isScoresSavedAlert && singlePendingClears.size === 0 ? 'Scores saved successfully!' : `Save scores sheet${singlePendingClears.size > 0 ? ` (${singlePendingClears.size} to clear)` : ''}`}</span>
                      </button>
                    </div>
                  )}
                </Card>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ----------------------------------------------------
          TAB 2: ASSESSMENTS MANAGER
      ---------------------------------------------------- */}
      {activeSubTab === 'assessments' && (
        <Card className="p-0 overflow-hidden">
          <div className="px-5 py-4 border-b dark:border-slate-800/80 bg-slate-50/20 dark:bg-slate-900/10 flex max-sm:flex-wrap max-sm:gap-2 justify-between items-center">
            <div>
              <h3 className="font-bold text-sm text-slate-800 dark:text-slate-200">Active Course Assessments</h3>
              <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
                {currentAssessmentOffering
                  ? `${currentAssessmentOffering.courseCode} · ${currentAssessmentOffering.courseName}`
                  : 'Manage assignments, quizzes, laboratories, and exams'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {assessmentConfigStatus === 'error' && (
                <button
                  type="button"
                  onClick={() => currentAssessmentOffering && loadAssessmentOfferingConfig(currentAssessmentOffering)}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 text-xs font-semibold hover:bg-rose-50 dark:hover:bg-rose-950/30"
                  title="Retry loading configuration"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Retry config
                </button>
              )}
              <button
                type="button"
                onClick={() => setIsPresetsModalOpen(true)}
                className="inline-flex items-center gap-1.5 whitespace-nowrap px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 font-semibold text-xs hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
              >
                <Bookmark className="w-3.5 h-3.5" aria-hidden="true" />
                Presets
              </button>
              <button
                onClick={openNewAssessmentModal}
                disabled={availableClasses.length === 0 && (!currentAssessmentOffering || currentAssessmentOffering.sections.length === 0)}
                className="flex items-center gap-1 whitespace-nowrap px-3 py-2 rounded-xl bg-clinical-600 hover:bg-clinical-700 text-white font-bold text-xs transition-colors shadow-sm disabled:opacity-50"
              >
                <Plus className="w-3.5 h-3.5" />
                Add assessment
              </button>
            </div>
          </div>

          {/* ASSESSMENTS FILTERS TOOLBAR (one row on desktop; wraps on phones instead of scrolling sideways) */}
          <div className="px-5 py-3 border-b border-slate-100 dark:border-slate-800/80 bg-slate-50/50 dark:bg-slate-900/30 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              {/* Search Box */}
              <div className="relative w-48 sm:w-56">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400" />
                <input
                  type="text"
                  placeholder="Search assessment..."
                  value={assessmentSearch}
                  onChange={(e) => setAssessmentSearch(e.target.value)}
                  className="w-full pl-9 pr-7 py-1.5 rounded-xl border dark:border-slate-800 bg-white dark:bg-slate-900 text-xs focus:outline-none focus:ring-1 focus:ring-clinical-500"
                />
                {assessmentSearch && (
                  <button
                    onClick={() => setAssessmentSearch('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 dark:text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {/* Grading Period Dropdown */}
              <select
                value={assessmentPeriodFilter}
                onChange={(e) => {
                  const newPeriod = e.target.value as 'all' | 'Midterm' | 'Final';
                  setAssessmentPeriodFilter(newPeriod);
                  if (assessmentCategoryFilter !== 'all' && assessmentConfig?.categories) {
                    const match = assessmentConfig.categories.find(c => String(c.id) === String(assessmentCategoryFilter));
                    if (match && newPeriod !== 'all' && match.gradingPeriod && match.gradingPeriod !== newPeriod) {
                      setAssessmentCategoryFilter('all');
                    }
                  }
                }}
                className="pl-3 pr-8 py-1.5 rounded-xl border dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 text-xs font-semibold focus:outline-none focus:ring-1 focus:ring-clinical-500"
              >
                <option value="all">All periods</option>
                <option value="Midterm">Midterm</option>
                <option value="Final">Final</option>
              </select>

              {/* Category Dropdown (dynamically filtered by selected period) */}
              {assessmentConfig?.categories && assessmentConfig.categories.length > 0 && (
                <select
                  value={assessmentCategoryFilter}
                  onChange={(e) => setAssessmentCategoryFilter(e.target.value)}
                  className="pl-3 pr-8 py-1.5 rounded-xl border dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 text-xs font-semibold focus:outline-none focus:ring-1 focus:ring-clinical-500 max-w-[200px] truncate"
                >
                  <option value="all">All categories</option>
                  {assessmentConfig.categories
                    .filter(c => {
                      if (c.sourceKind === 'attendance') return false;
                      if (assessmentPeriodFilter !== 'all' && c.gradingPeriod && c.gradingPeriod !== assessmentPeriodFilter) {
                        return false;
                      }
                      return true;
                    })
                    .map(cat => (
                      <option key={cat.id} value={String(cat.id)}>
                        {assessmentPeriodFilter === 'all' && cat.gradingPeriod ? `${cat.gradingPeriod}: ` : ''}
                        {cat.component ? `${cat.component} · ` : ''}{cat.name}
                      </option>
                    ))}
                </select>
              )}

              {/* Status Dropdown */}
              <select
                value={assessmentStatusFilter}
                onChange={(e) => setAssessmentStatusFilter(e.target.value)}
                className="pl-3 pr-8 py-1.5 rounded-xl border dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 text-xs font-semibold focus:outline-none focus:ring-1 focus:ring-clinical-500"
              >
                <option value="all">All statuses</option>
                <option value="Active">Active</option>
                <option value="Closed">Closed</option>
              </select>

              {/* Clear Filters Button */}
              {(assessmentSearch || assessmentPeriodFilter !== 'all' || assessmentCategoryFilter !== 'all' || assessmentStatusFilter !== 'all') && (
                <button
                  type="button"
                  onClick={() => {
                    setAssessmentSearch('');
                    setAssessmentPeriodFilter('all');
                    setAssessmentCategoryFilter('all');
                    setAssessmentStatusFilter('all');
                  }}
                  className="text-[11px] font-bold text-clinical-600 dark:text-clinical-400 hover:underline px-1.5 py-1 whitespace-nowrap"
                >
                  Clear filters
                </button>
              )}
            </div>

            <div className="text-[11px] text-slate-500 dark:text-slate-400 font-medium whitespace-nowrap shrink-0">
              Showing <span className="font-bold text-slate-700 dark:text-slate-200">{filteredAssessments.length}</span> of {activeAssessments.length}
            </div>
          </div>

          <div className="p-3 sm:p-4">
            {activeAssessments.length === 0 ? (
              <div className="rounded-2xl border border-slate-200 bg-white px-6 py-14 text-center dark:border-slate-800 dark:bg-slate-900">
                <Inbox className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" />
                <h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">No active assessments created for this course. Click "Add assessment" to create one.</h3>
              </div>
            ) : filteredAssessments.length === 0 ? (
              <div className="rounded-2xl border border-slate-200 bg-white px-6 py-14 text-center dark:border-slate-800 dark:bg-slate-900">
                <Search className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" />
                <h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">No assessments match the selected filters.</h3>
                <button type="button" onClick={() => { setAssessmentSearch(''); setAssessmentPeriodFilter('all'); setAssessmentCategoryFilter('all'); setAssessmentStatusFilter('all'); }} className="mt-3 inline-flex min-h-10 items-center gap-1.5 rounded-lg px-3 text-xs font-bold text-clinical-700 hover:bg-clinical-50 dark:text-clinical-300 dark:hover:bg-clinical-950/40"><X className="h-3.5 w-3.5" />Clear filters</button>
              </div>
            ) : (() => {
              const renderCategoryBadge = (ass: Assessment) => {
                if (assessmentConfigStatus === 'loading') {
                  return (
                    <span role="status" className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                      Loading...
                    </span>
                  );
                }
                if (assessmentConfigStatus === 'configured' && assessmentConfig) {
                  const matchedCategory = assessmentConfig.categories.find(
                    c => String(c.id) === String(ass.gradingCategoryId) &&
                      (assessmentConfig.schemaMode !== 'periods' || !ass.gradingPeriod || !c.gradingPeriod || c.gradingPeriod === ass.gradingPeriod)
                  );
                  if (matchedCategory) {
                    return (
                      <span className="px-2 py-0.5 rounded-md font-semibold bg-clinical-50 text-clinical-600 dark:bg-clinical-950/40 dark:text-clinical-400 uppercase text-[9px] tracking-wide">
                        {matchedCategory.component ? `${matchedCategory.component} · ${matchedCategory.name}` : matchedCategory.name}
                      </span>
                    );
                  }
                  return (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-bold bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300 uppercase text-[9px] tracking-wide">
                      <AlertTriangle className="w-3 h-3" />
                      Unassigned category
                    </span>
                  );
                }
                return (
                  <span className="px-2 py-0.5 rounded-md font-semibold bg-clinical-50 text-clinical-600 dark:bg-clinical-950/40 dark:text-clinical-400 uppercase text-[9px] tracking-wide">
                    {ass.type}
                  </span>
                );
              };

              const renderAssessmentActions = (ass: Assessment, phone = false) => {
                const iconBtnClass = phone
                  ? 'inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200/80 bg-slate-100 text-slate-600 transition-colors hover:border-slate-300 hover:bg-slate-200 dark:border-slate-700/80 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-slate-600 dark:hover:bg-slate-700 disabled:opacity-40'
                  : 'inline-flex h-9 w-9 sm:h-8 sm:w-8 items-center justify-center rounded-lg border border-slate-200/80 bg-slate-100 text-slate-600 transition-colors hover:border-slate-300 hover:bg-slate-200 dark:border-slate-700/80 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-slate-600 dark:hover:bg-slate-700 disabled:opacity-40';
                return (
                  <>
                    {availableClasses.some(c => c.id === ass.classId) && (
                      <button
                        type="button"
                        onClick={() => openEditAssessmentModal(ass)}
                        className={iconBtnClass}
                        title="Edit"
                      >
                        <Edit className="h-4 w-4" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={async () => {
                        if (await requestConfirmation(`Archive ${ass.title}?`, 'Archive assessment')) {
                          try {
                            await saveFacultyAssessmentsApi([{ ...ass, status: 'Archived' }]);
                            await refreshAssessments();
                            setSubmissionRefreshKey(k => k + 1);
                            showFeedback('Assessment archived.', 'success');
                          } catch (requestError) {
                            showFeedback(requestError instanceof Error ? requestError.message : 'Could not archive the assessment.', 'error');
                          }
                        }
                      }}
                      className={`${iconBtnClass} hover:bg-amber-50 hover:text-amber-700 dark:hover:bg-amber-950/40 dark:hover:text-amber-300`}
                      title="Archive"
                    >
                      <Archive className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        if (await requestConfirmation(`Permanently delete ${ass.title}? This will delete all student scores for this assessment.`, 'Delete assessment')) {
                          try {
                            const response = await deleteFacultyAssessmentApi(ass.id);
                            await refreshAssessments();
                            setSubmissionRefreshKey(k => k + 1);
                            showFeedback(response.message || 'Assessment deleted.', 'success');
                          } catch (requestError) {
                            showFeedback(requestError instanceof Error ? requestError.message : 'Could not delete the assessment.', 'error');
                          }
                        }
                      }}
                      className={`${iconBtnClass} hover:bg-rose-50 hover:text-rose-700 dark:hover:bg-rose-950/40 dark:hover:text-rose-300`}
                      title="Delete"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </>
                );
              };

              return (
                <>
                  {!isPhone ? (
                  <div className="table-pin table-pin-first data-table-ruled data-table-ruled-clinical hidden sm:block">
                    <table className="w-full min-w-[580px] text-left text-xs">
                      <thead className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        <tr>
                          <th scope="col" className="pl-3.5 pr-2 py-2.5 xl:pl-5 xl:pr-4">Assessment Title</th>
                          <th scope="col" className="px-2 py-2.5 xl:px-4">Category</th>
                          <th scope="col" className="px-2 py-2.5 leading-tight xl:whitespace-nowrap xl:px-4">Grading Period</th>
                          <th scope="col" className="border-l border-slate-200/70 px-2 py-2.5 text-right leading-tight dark:border-slate-800 xl:whitespace-nowrap xl:px-4">Max Score</th>
                          <th scope="col" className="whitespace-nowrap px-2 py-2.5 xl:px-4">Due Date</th>
                          <th scope="col" className="whitespace-nowrap px-2 py-2.5 text-center xl:px-4">Status</th>
                          <th scope="col" className="whitespace-nowrap border-l border-slate-200/70 pl-2 pr-3.5 py-2.5 text-right dark:border-slate-800 xl:pl-4 xl:pr-5">Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredAssessments.map(ass => (
                          <tr key={ass.id}>
                            <td className="pl-3.5 pr-2 py-3 xl:pl-5 xl:pr-4">
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                <span className="font-bold text-slate-800 dark:text-slate-200">{ass.title}</span>
                                {currentAssessmentOffering && currentAssessmentOffering.sections.length > 1 && (
                                  <span className="whitespace-nowrap shrink-0 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 text-[10px] font-mono">
                                    {facultyClasses.find(c => c.id === ass.classId)?.csName || ass.classId}
                                  </span>
                                )}
                              </div>
                              {ass.transmutationEnabled && (
                                <div className="mt-1 flex items-center gap-1.5 flex-wrap">
                                  <span className="inline-flex items-center gap-1 text-[9px] px-1.5 py-0.5 rounded font-bold bg-clinical-50 dark:bg-clinical-950/40 dark:text-clinical-400 border border-clinical-200 dark:border-clinical-800">
                                    Transmuted (50%–100%)
                                  </span>
                                  {ass.attendanceSessionDate ? (
                                    <span className="text-[9px] text-slate-500 dark:text-slate-400 font-mono">
                                      Linked: {formatShortDate(ass.attendanceSessionDate)}
                                    </span>
                                  ) : (
                                    <span className="text-[9px] text-slate-500 dark:text-slate-400">
                                      (No attendance link)
                                    </span>
                                  )}
                                </div>
                              )}
                              {ass.instructions && <span className="text-[10px] text-slate-500 dark:text-slate-400 line-clamp-1">{ass.instructions}</span>}
                            </td>
                            <td className="px-2 py-3 xl:px-4">{renderCategoryBadge(ass)}</td>
                            <td className="whitespace-nowrap px-2 py-3 font-semibold text-slate-700 dark:text-slate-300 xl:px-4">{ass.gradingPeriod}</td>
                            <td className="whitespace-nowrap border-l border-slate-100 px-2 py-3 text-right font-bold tabular-nums text-slate-800 dark:border-slate-800/80 dark:text-slate-100 xl:px-4">{ass.maxScore} pts</td>
                            <td className="whitespace-nowrap px-2 py-3 tabular-nums text-slate-600 dark:text-slate-400 xl:px-4">{ass.dueDate || 'No deadline'}</td>
                            <td className="whitespace-nowrap px-2 py-3 text-center xl:px-4">
                              <span className={`px-2 py-0.5 rounded-full font-bold text-[9px] uppercase ${ass.status === 'Active' ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                                }`}>
                                {ass.status}
                              </span>
                            </td>
                            <td className="whitespace-nowrap border-l border-slate-100 pl-2 pr-3.5 py-2 dark:border-slate-800/80 xl:pl-4 xl:pr-5">
                              <div className="flex justify-end gap-1 xl:gap-1.5">{renderAssessmentActions(ass)}</div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  ) : (
                  <div className="space-y-2.5 sm:hidden">
                    {filteredAssessments.map(ass => {
                      const sectionCode = currentAssessmentOffering && currentAssessmentOffering.sections.length > 1
                        ? (facultyClasses.find(c => c.id === ass.classId)?.csName || ass.classId)
                        : null;
                      return (
                        <article key={ass.id} className="rounded-2xl border border-slate-200/90 border-l-[3px] border-l-clinical-500/80 bg-white p-3 shadow-2xs dark:border-slate-800 dark:border-l-clinical-400/70 dark:bg-slate-900">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              {sectionCode && (
                                <p className="whitespace-nowrap text-[11px] font-extrabold tracking-wide text-clinical-700 dark:text-clinical-300">{sectionCode}</p>
                              )}
                              <h3 className="mt-0.5 text-[13px] font-bold leading-snug text-slate-800 dark:text-slate-100">{ass.title}</h3>
                              {ass.transmutationEnabled && (
                                <div className="mt-1 flex items-center gap-1.5 flex-wrap">
                                  <span className="inline-flex items-center gap-1 text-[9px] px-1.5 py-0.5 rounded font-bold bg-clinical-50 dark:bg-clinical-950/40 dark:text-clinical-400 border border-clinical-200 dark:border-clinical-800">
                                    Transmuted (50%–100%)
                                  </span>
                                  {ass.attendanceSessionDate ? (
                                    <span className="text-[9px] text-slate-500 dark:text-slate-400 font-mono">
                                      Linked: {formatShortDate(ass.attendanceSessionDate)}
                                    </span>
                                  ) : (
                                    <span className="text-[9px] text-slate-500 dark:text-slate-400">
                                      (No attendance link)
                                    </span>
                                  )}
                                </div>
                              )}
                              {ass.instructions && <p className="mt-1 text-[10px] text-slate-500 dark:text-slate-400 line-clamp-1">{ass.instructions}</p>}
                            </div>
                            <span className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-bold ${ass.status === 'Active' ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'}`}>{ass.status}</span>
                          </div>
                          <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-xl bg-slate-50/90 px-2.5 py-2 dark:bg-slate-800/50">
                            <div className="col-span-2 min-w-0">
                              <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">Category</dt>
                              <dd className="mt-0.5 text-xs font-medium text-slate-700 dark:text-slate-200">{renderCategoryBadge(ass)}</dd>
                            </div>
                            <div className="min-w-0">
                              <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">Grading Period</dt>
                              <dd className="mt-0.5 whitespace-nowrap text-xs font-medium text-slate-700 dark:text-slate-200">{ass.gradingPeriod}</dd>
                            </div>
                            <div className="min-w-0">
                              <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">Max Score</dt>
                              <dd className="mt-0.5 whitespace-nowrap text-xs font-bold tabular-nums text-slate-800 dark:text-slate-100">{ass.maxScore} pts</dd>
                            </div>
                            <div className="min-w-0">
                              <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">Due Date</dt>
                              <dd className="mt-0.5 whitespace-nowrap text-xs font-medium tabular-nums text-slate-700 dark:text-slate-200">{ass.dueDate || 'No deadline'}</dd>
                            </div>
                          </dl>
                          <div className="mt-2 flex justify-end gap-1.5">{renderAssessmentActions(ass, true)}</div>
                        </article>
                      );
                    })}
                  </div>
                  )}
                </>
              );
            })()}
          </div>
        </Card>
      )}

      {/* ----------------------------------------------------
          TAB 3: GRADE WEIGHTS EDITOR
      ---------------------------------------------------- */}
      {activeSubTab === 'components' && (
        <Card className="max-w-4xl mx-auto shadow-sm border border-slate-200/90 dark:border-slate-800 rounded-3xl overflow-hidden bg-white dark:bg-slate-900">
          <CardHeader className="flex-col items-stretch mb-0 border-b border-slate-100 dark:border-slate-800/80 max-[359px]:p-4 p-6 sm:p-7">
            <div className="space-y-1.5">
              <div className="flex max-[359px]:flex-wrap items-start justify-between gap-3">
                <CardTitle className="min-w-0 text-lg sm:text-xl font-extrabold text-slate-800 dark:text-slate-100 flex items-start sm:items-center gap-2.5">
                  <Settings className="w-5 h-5 shrink-0 mt-0.5 sm:mt-0 text-clinical-600 dark:text-clinical-400" />
                  <span>Configure Grading Weights & Schema</span>
                </CardTitle>
                {currentOffering && (
                  <button
                    type="button"
                    onClick={handleReload}
                    disabled={configLoading || configSaving}
                    className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-800 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 bg-white dark:bg-slate-900 shadow-2xs disabled:opacity-50 cursor-pointer transition-colors"
                    title="Reload latest configuration from server"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${configLoading ? 'animate-spin' : ''}`} />
                    <span>Reload</span>
                  </button>
                )}
              </div>
              {currentOffering && (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Editing schema for: <span className="font-bold text-clinical-600 dark:text-clinical-400">{currentOffering.courseCode} — {currentOffering.courseName}</span>
                </p>
              )}
              {currentOffering && (
                <p className="text-[11px] text-slate-500 dark:text-slate-500" data-testid="weights-sections-note">
                  These weights apply to all {currentOffering.sections.length === 1 ? 'sections' : `${currentOffering.sections.length} sections`} of this course ({currentOffering.sectionNames.join(', ')}). The section selector above does not change them.
                </p>
              )}
              {currentOffering && !configLoading && (
                <div className="pt-1 flex flex-wrap items-center gap-1.5 text-[10px] font-bold">
                  <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                    {schemaMode === 'overall' ? 'Overall Grading (legacy)' : 'Period Grading'}
                  </span>
                  {loadedConfig ? (
                    <span className="px-2 py-0.5 rounded-md bg-emerald-100 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300">
                      Version {loadedConfig.version}
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-md bg-amber-100 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300">
                      Suggested starting preset — unsaved
                    </span>
                  )}
                  {isDirty && loadedConfig && (
                    <span className="px-2 py-0.5 rounded-md bg-amber-100 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300">
                      Unsaved changes
                    </span>
                  )}
                </div>
              )}
            </div>
          </CardHeader>
          <CardContent className="p-6 sm:p-7 space-y-6">

            {submittedSection && currentOffering && (
              <div role="status" className="rounded-xl border p-3 text-xs border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200 flex items-start gap-3">
                <Lock className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                <span>Grades for {currentOffering.courseCode} ({submittedSection.csName}) are submitted; weights are locked.</span>
              </div>
            )}

            {/* First-Save Unmapped Assessment Alert (422) */}
            {assessmentMappingItems.length > 0 && (
              <div className="rounded-xl border p-3 text-xs border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200 space-y-3">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                  <div>
                    <div className="font-bold">Existing assessments require category mappings</div>
                    <div className="text-[11px] mt-0.5">
                      {componentMode === 'lecture_laboratory'
                        ? 'Choose the exact Lecture or Laboratory category for each assessment. Existing category IDs and scores remain attached to their current records.'
                        : 'Existing assessments were linked to your new categories by name where possible. Choose a category for each unmatched assessment, then save again.'}
                    </div>
                  </div>
                </div>
                <div className="table-pin table-pin-first rounded-xl border border-amber-500/20 bg-white/60 dark:bg-slate-900/60">
                  <table className="min-w-full divide-y divide-amber-500/20 text-xs">
                    <thead>
                      <tr className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider text-left">
                        <th className="px-3 py-2">Assessment ID</th>
                        <th className="px-3 py-2">Title</th>
                        <th className="px-3 py-2">Required Legacy Type</th>
                        {componentMode === 'lecture_laboratory' && <th className="px-3 py-2">Period</th>}
                        <th className="px-3 py-2">Assign To Category</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-amber-500/20">
                      {assessmentMappingItems.map(item => (
                        <tr key={item.assessmentId}>
                          <td className="px-3 py-1.5 font-mono text-[11px]">{item.assessmentId}</td>
                          <td className="px-3 py-1.5 font-semibold text-slate-800 dark:text-slate-100">{item.title}</td>
                          <td className="px-3 py-1.5">
                            <span className="px-2 py-0.5 rounded bg-amber-200/60 dark:bg-amber-900/40 text-amber-900 dark:text-amber-200 font-bold text-[10px]">
                              {item.legacyType}
                            </span>
                          </td>
                          {componentMode === 'lecture_laboratory' && (
                            <td className="px-3 py-1.5 font-semibold text-slate-800 dark:text-slate-100">{item.gradingPeriod ?? 'Choose period'}</td>
                          )}
                          <td className="px-3 py-1.5">
                            <select
                              aria-label={`Category for ${item.title}`}
                              value={assignmentSelectionForItem(item)}
                              onChange={(e) => setAssessmentAssignments(prev => ({ ...prev, [item.assessmentId]: e.target.value }))}
                              className="px-2 py-1 rounded-lg border border-amber-300 dark:border-amber-800 bg-white dark:bg-slate-900 text-xs font-semibold"
                            >
                              <option value="">Choose category…</option>
                              {assignmentOptionsForItem(item).map(option => (
                                <option key={option.value} value={option.value}>{option.label}</option>
                              ))}
                            </select>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Conversion Mapping Error Alert (422) */}
            {conversionMappingError && conversionMappingError.length > 0 && (
              <div className="rounded-xl border p-3 text-xs border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200 space-y-3">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                  <div>
                    <div className="font-bold">Existing assessments require period category mappings</div>
                    <div className="text-[11px] mt-0.5">
                      Every existing assessment must have a category mapping for its grading period during conversion. Review the missing mappings below:
                    </div>
                  </div>
                </div>
                <div className="table-pin table-pin-first rounded-xl border border-amber-500/20 bg-white/60 dark:bg-slate-900/60">
                  <table className="min-w-full divide-y divide-amber-500/20 text-xs">
                    <thead>
                      <tr className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider text-left">
                        <th className="px-3 py-2">Assessment ID</th>
                        <th className="px-3 py-2">Category ID</th>
                        <th className="px-3 py-2">Grading Period</th>
                        <th className="px-3 py-2">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-amber-500/20">
                      {conversionMappingError.map(item => (
                        <tr key={item.assessmentId}>
                          <td className="px-3 py-1.5 font-mono text-[11px]">{item.assessmentId}</td>
                          <td className="px-3 py-1.5 font-mono text-[11px]">{item.categoryId ?? 'Unassigned'}</td>
                          <td className="px-3 py-1.5 font-semibold text-slate-800 dark:text-slate-100">{item.gradingPeriod}</td>
                          <td className="px-3 py-1.5">
                            <span className="px-2 py-0.5 rounded bg-amber-200/60 dark:bg-amber-900/40 text-amber-900 dark:text-amber-200 font-bold text-[10px]">
                              {item.status || 'Active'}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* General Error Alert */}
            {configError && !conflictError && (
              <div className="rounded-xl border p-3 text-xs border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200 flex items-start gap-3">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{configError}</span>
              </div>
            )}

            {/* Loading State */}
            {configLoading ? (
              <div role="status" className="p-12 text-center text-sm font-semibold text-slate-500 dark:text-slate-400">Loading course grade configuration…</div>
            ) : schemaMode === 'overall' ? (
              /* LEGACY OVERALL GRADING VIEW */
              <div className="space-y-5">
                <div className="rounded-xl border p-3 text-xs border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <div className="font-bold flex items-center gap-1.5">
                      <BookOpen className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                      Legacy overall grading active
                    </div>
                    <p className="text-[11px] dark:text-slate-300 mt-0.5">
                      This course offering uses single-list overall grading categories. You can continue editing or convert to period grading.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleOpenConversionModal}
                    className="shrink-0 px-3.5 py-1.5 rounded-xl bg-clinical-600 hover:bg-clinical-700 text-white font-bold text-xs shadow-sm flex items-center gap-1.5"
                  >
                    <Zap className="w-3.5 h-3.5" />
                    Convert to period grading
                  </button>
                </div>

                <form onSubmit={handleSaveGradingConfig} className="space-y-5">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between px-1">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        Grading Categories ({categoryRows.length})
                      </span>
                      <button
                        type="button"
                        onClick={handleAddCategory}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-clinical-50 dark:bg-clinical-950/40 text-clinical-600 dark:text-clinical-400 hover:bg-clinical-100 font-bold text-xs transition-colors"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Add category
                      </button>
                    </div>

                    {categoryRows.length === 0 ? (
                      <div className="px-6 py-14 text-center"><Inbox className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" /><h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">No categories added yet.</h3></div>
                    ) : (
                      <div className="divide-y dark:divide-slate-800 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden bg-white dark:bg-slate-950">
                        {categoryRows.map((row, index) => (
                          <div key={row.tempId} className="p-3.5 flex items-center justify-between gap-3 hover:bg-slate-50/50 dark:hover:bg-slate-900/30">
                            <div className="flex flex-col gap-0.5">
                              <button
                                type="button"
                                aria-label="Move category up"
                                onClick={() => handleMoveCategory(index, 'up')}
                                disabled={index === 0}
                                className="p-1 rounded text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 disabled:opacity-20"
                              >
                                <ChevronUp className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                aria-label="Move category down"
                                onClick={() => handleMoveCategory(index, 'down')}
                                disabled={index === categoryRows.length - 1}
                                className="p-1 rounded text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 disabled:opacity-20"
                              >
                                <ChevronDown className="w-3.5 h-3.5" />
                              </button>
                            </div>

                            <div className="flex-1">
                              <input
                                type="text"
                                value={row.name}
                                placeholder="Category name (e.g. Quizzes, Final Exam)"
                                onChange={(e) => handleUpdateCategory(row.tempId, 'name', e.target.value)}
                                className="w-full px-3 py-2 rounded-xl border dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-clinical-500"
                              />
                            </div>

                            <div className="flex items-center gap-1.5 w-28">
                              <input
                                type="text"
                                value={row.weight}
                                placeholder="0"
                                onChange={(e) => handleUpdateCategory(row.tempId, 'weight', e.target.value)}
                                className="w-20 px-2.5 py-2 rounded-xl border dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 text-xs font-bold text-right focus:outline-none focus:ring-2 focus:ring-clinical-500"
                              />
                              <span className="text-xs font-bold text-slate-500 dark:text-slate-400">%</span>
                            </div>

                            <div>
                              <button
                                type="button"
                                aria-label={`Delete category ${row.name || 'unnamed'}`}
                                onClick={() => handleRemoveCategory(row.tempId)}
                                disabled={row.inUse}
                                title={row.inUse ? 'Cannot delete category with associated assessments' : 'Delete category'}
                                className="p-2 rounded-xl text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-25 disabled:cursor-not-allowed transition-colors"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {saveResultBanner}
                  <div className="pt-4 border-t dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="flex items-center gap-3">
                      <div className="text-xs">
                        <span className="text-slate-500 dark:text-slate-400">Total Weight: </span>
                        <span className={`font-extrabold text-sm ${weightCalculation.isExact100 ? 'text-emerald-500' : 'text-rose-500'}`}>
                          {weightCalculation.displayPercent}
                        </span>
                        <span className="text-slate-500 dark:text-slate-400 text-xs"> / 100%</span>
                      </div>
                      {weightCalculation.isExact100 ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-100 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold">
                          <CheckCircle className="w-3 h-3" />
                          Valid 100%
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-100 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 text-[10px] font-bold">
                          <AlertTriangle className="w-3 h-3" />
                          Must equal 100%
                        </span>
                      )}
                      {isDirty && (
                        <span className="px-2 py-0.5 rounded-md bg-amber-100 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 text-[10px] font-bold">
                          Unsaved changes
                        </span>
                      )}
                    </div>

                    <button
                      type="submit"
                      disabled={configSaving || !weightCalculation.isExact100 || categoryRows.length === 0 || weightsLocked}
                      className="flex items-center gap-1.5 whitespace-nowrap px-5 py-2.5 rounded-2xl bg-clinical-600 hover:bg-clinical-700 disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold text-xs shadow-md transition-all"
                    >
                      <Save className="w-4 h-4" />
                      <span>{configSaving ? 'Saving...' : 'Save grade weights'}</span>
                    </button>
                  </div>
                </form>
              </div>
            ) : (
              /* PERIOD GRADING VIEW (MIDTERM & FINALS) */
              <div className="space-y-6">
                <form onSubmit={handleSaveGradingConfig} className="space-y-6">
                  {/* STATUS / UNSAVED BANNER */}
                  {isDirty ? (
                    <div className="rounded-xl border p-3 text-xs border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex items-center gap-2 text-amber-900 dark:text-amber-200 font-semibold">
                        <Edit className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                        <span>You have unsaved changes. Adjust weights or categories directly below, then click Save grade weights.</span>
                      </div>
                      {loadedConfig && (
                        <button
                          type="button"
                          onClick={handleReload}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 text-amber-800 dark:text-amber-200 font-bold text-xs hover:bg-amber-100/50 transition-colors cursor-pointer shrink-0"
                        >
                          <span>Reset changes</span>
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="p-3 sm:p-3.5 rounded-2xl bg-clinical-50/70 dark:bg-clinical-950/30 border border-clinical-200/80 dark:border-clinical-800/50 flex flex-wrap items-center justify-between gap-3 text-xs">
                      <div className="flex-1 basis-48 min-w-0 flex items-center gap-2 text-clinical-800 dark:text-clinical-200 font-semibold">
                        <CheckCircle className="w-4 h-4 text-clinical-600 dark:text-clinical-400 shrink-0" />
                        <span>BU Dental Medicine {isCombinedLectureOnlyDraft ? 'Lecture-only draft' : loadedConfig ? 'Schema active' : 'Default grade weights'}: {componentMode === 'lecture' ? 'Lecture only' : `Lecture ${componentWeights.lecture}% / Lab ${componentWeights.laboratory}%`} • Midterm {termRatio.midterm}% / Final {termRatio.final}%</span>
                      </div>
                      <span className="text-[11px] font-bold text-clinical-600 dark:text-clinical-400 shrink-0 whitespace-nowrap">
                        Directly editable
                      </span>
                    </div>
                  )}

                  {/* COURSE STRUCTURE CHANGED SINCE LAST SAVE */}
                  {structureNotice && (
                    <div className="rounded-xl border p-3 text-xs border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                      <h3 className="font-bold text-amber-900 dark:text-amber-200">
                        {structureNotice === 'now-lecture'
                          ? 'This course is now Lecture only. Save to remove the Laboratory part.'
                          : 'This course now has Laboratory units. Save to add the Laboratory part.'}
                      </h3>
                    </div>
                  )}

                  {courseStructure === 'unrecorded' && (
                    <p role="note" className="flex items-start gap-3 rounded-xl border p-3 text-xs border-slate-200 bg-white text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
                      <Info className="mt-0.5 h-4 w-4 shrink-0 text-clinical-600 dark:text-clinical-400" />
                      <span>Set this course's Lecture and Laboratory units in Classes &amp; Rosters to use a Lecture-only grade structure.</span>
                    </p>
                  )}

                  {/* LEGACY COMBINED NOTIFICATION (IF APPLICABLE) */}
                  {isLegacyCombinedPeriodConfig && (
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border p-3 text-xs border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                      <div className="space-y-0.5">
                        <h3 className="font-bold text-amber-900 dark:text-amber-200">Saved Combined Period Grading</h3>
                        <p className="text-[11px] text-amber-800/80 dark:text-amber-300/80">
                          This setup remains active until converted. Assign categories to Lecture or Laboratory to apply standard split.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={handleStartLectureLaboratoryConversion}
                        disabled={configSaving}
                        className="shrink-0 inline-flex items-center gap-1.5 whitespace-nowrap max-[419px]:whitespace-normal px-3.5 py-2 rounded-xl bg-amber-700 hover:bg-amber-800 disabled:opacity-50 text-white font-bold text-xs cursor-pointer shadow-xs"
                      >
                        <Zap className="w-3.5 h-3.5 shrink-0" />
                        <span>Convert to Lecture/<wbr />Laboratory</span>
                      </button>
                    </div>
                  )}

                  {isCombinedLectureOnlyDraft && (
                    <p role="note" className="rounded-lg border border-clinical-200 bg-clinical-50 px-3 py-2 text-xs text-clinical-800 dark:border-clinical-900 dark:bg-clinical-950/30 dark:text-clinical-200">
                      Lecture-only defaults are ready: Term Exam 50%, Quiz 20%, Outputs 20%, Participation 10%, with Midterm and Final at 50% each. Attendance is not graded. Save to apply these defaults; reassign assessments from removed categories before saving.
                    </p>
                  )}

                  {/* LEVEL 1: TOPMOST PERIOD TABS (MIDTERM & FINAL WITH INLINE RATIO EDITING) */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between px-1">
                      <span className="text-[11px] font-bold text-slate-500 dark:text-slate-500 uppercase tracking-wider">
                        1. Select Period & Term Split
                      </span>
                      <span className={`text-[11px] font-bold ${termRatioCalc.isExact100 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-500'}`}>
                        Term Split Total: {termRatioCalc.displayPercent}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {/* Midterm Tab */}
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => setActivePeriodEditorTab('Midterm')}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setActivePeriodEditorTab('Midterm'); }}
                        className={`p-3.5 sm:p-4 rounded-2xl border text-left transition-all cursor-pointer flex flex-wrap items-center justify-between gap-3 ${
                          activePeriodEditorTab === 'Midterm'
                            ? 'border-clinical-600 bg-clinical-50/60 dark:bg-clinical-950/40 shadow-sm ring-2 ring-clinical-500/20'
                            : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 hover:border-slate-300 dark:hover:border-slate-700'
                        }`}
                      >
                        <div className="flex items-center gap-3 max-[359px]:gap-2">
                          <span className={`w-3 h-3 rounded-full shrink-0 ${activePeriodEditorTab === 'Midterm' ? 'bg-clinical-600 ring-4 ring-clinical-200 dark:ring-clinical-900' : 'bg-slate-300 dark:bg-slate-700'}`} />
                          <div>
                            <div className="font-extrabold text-sm sm:text-base text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                              <span>Midterm</span>
                              <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400">Categories</span>
                            </div>
                            <p className="text-[11px] text-slate-500 dark:text-slate-500">
                              Midterm Period Weight
                            </p>
                          </div>
                        </div>

                        {/* Inline editable percentage */}
                        <div className="flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                          <div className="relative">
                            <input
                              id="midterm-ratio-input"
                              type="number"
                              min="0"
                              max="100"
                              value={termRatio.midterm}
                              disabled={isLegacyCombinedPeriodConfig}
                              onChange={(e) => {
                                setIsCustomizingWeights(true);
                                handleUpdateTermRatio('midterm', e.target.value);
                              }}
                              className="w-20 pl-2.5 pr-6 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-extrabold text-xs sm:text-sm text-right focus:outline-none focus:ring-2 focus:ring-clinical-500 shadow-2xs"
                            />
                            <span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-500 dark:text-slate-400 pointer-events-none">%</span>
                          </div>
                        </div>
                      </div>

                      {/* Finals Tab */}
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => setActivePeriodEditorTab('Final')}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setActivePeriodEditorTab('Final'); }}
                        className={`p-3.5 sm:p-4 rounded-2xl border text-left transition-all cursor-pointer flex flex-wrap items-center justify-between gap-3 ${
                          activePeriodEditorTab === 'Final'
                            ? 'border-clinical-600 bg-clinical-50/60 dark:bg-clinical-950/40 shadow-sm ring-2 ring-clinical-500/20'
                            : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 hover:border-slate-300 dark:hover:border-slate-700'
                        }`}
                      >
                        <div className="flex items-center gap-3 max-[359px]:gap-2">
                          <span className={`w-3 h-3 rounded-full shrink-0 ${activePeriodEditorTab === 'Final' ? 'bg-clinical-600 ring-4 ring-clinical-200 dark:ring-clinical-900' : 'bg-slate-300 dark:bg-slate-700'}`} />
                          <div>
                            <div className="font-extrabold text-sm sm:text-base text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                              <span>Finals</span>
                              <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400">Categories</span>
                            </div>
                            <p className="text-[11px] text-slate-500 dark:text-slate-500">
                              Finals Period Weight
                            </p>
                          </div>
                        </div>

                        {/* Inline editable percentage */}
                        <div className="flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                          <div className="relative">
                            <input
                              id="final-ratio-input"
                              type="number"
                              min="0"
                              max="100"
                              value={termRatio.final}
                              disabled={isLegacyCombinedPeriodConfig}
                              onChange={(e) => {
                                setIsCustomizingWeights(true);
                                handleUpdateTermRatio('final', e.target.value);
                              }}
                              className="w-20 pl-2.5 pr-6 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-extrabold text-xs sm:text-sm text-right focus:outline-none focus:ring-2 focus:ring-clinical-500 shadow-2xs"
                            />
                            <span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-500 dark:text-slate-400 pointer-events-none">%</span>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* LEVEL 2 (LECTURE ONLY): ONE NON-INTERACTIVE LINE */}
                  {componentMode === 'lecture' && (
                    <div className="space-y-2">
                      <div className="px-1">
                        <span className="text-[11px] font-bold text-slate-500 dark:text-slate-500 uppercase tracking-wider">
                          2. {activePeriodEditorTab === 'Midterm' ? 'Midterm' : 'Finals'} Components
                        </span>
                      </div>
                      <div className="p-3 sm:p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 flex items-center gap-2.5">
                        <span className="w-2.5 h-2.5 rounded-full shrink-0 bg-emerald-500 ring-3 ring-emerald-200 dark:ring-emerald-900" />
                        <p className="text-xs sm:text-sm font-bold text-slate-800 dark:text-slate-100">
                          Lecture only, from this course's units (Lecture {courseUnits?.lecture ?? '—'} · Laboratory 0). No Laboratory part.
                        </p>
                      </div>
                    </div>
                  )}

                  {/* LEVEL 2: COMPONENT SUB-TABS (LECTURE & LABORATORY WITH INLINE CONTRIBUTION EDITING) */}
                  {componentMode === 'lecture_laboratory' && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between px-1">
                        <span className="text-[11px] font-bold text-slate-500 dark:text-slate-500 uppercase tracking-wider">
                          2. {activePeriodEditorTab === 'Midterm' ? 'Midterm' : 'Finals'} Component Contribution
                        </span>
                        <span className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400">
                          Lecture {componentWeights.lecture}% + Lab {componentWeights.laboratory}% = 100%
                        </span>
                      </div>

                      <div
                        role="tablist"
                        aria-label="Grading component categories"
                        className="grid grid-cols-1 sm:grid-cols-2 gap-3"
                      >
                        {/* Lecture Sub-Tab */}
                        <div
                          role="tab"
                          aria-label="Lecture Categories"
                          aria-selected={activeComponentEditorTab === 'Lecture'}
                          tabIndex={0}
                          onClick={() => setActiveComponentEditorTab('Lecture')}
                          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setActiveComponentEditorTab('Lecture'); }}
                          className={`p-3 sm:p-3.5 rounded-2xl border transition-all cursor-pointer flex flex-wrap items-center justify-between gap-2.5 sm:gap-3 ${
                            activeComponentEditorTab === 'Lecture'
                              ? 'border-emerald-500 bg-emerald-50/60 dark:bg-emerald-950/30 ring-2 ring-emerald-500/20 shadow-xs'
                              : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 hover:border-slate-300 dark:hover:border-slate-700'
                          }`}
                        >
                          <div className="flex items-center gap-2.5">
                            <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${activeComponentEditorTab === 'Lecture' ? 'bg-emerald-500 ring-3 ring-emerald-200 dark:ring-emerald-900' : 'bg-slate-300 dark:bg-slate-700'}`} />
                            <div>
                              <div className="font-bold text-xs sm:text-sm text-slate-800 dark:text-slate-100 flex items-center gap-1">
                                <span>Lecture</span>
                                <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">Categories</span>
                              </div>
                              <p className="text-[10px] text-slate-500 dark:text-slate-500">Component Contribution</p>
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                            <div className="relative">
                              <input
                                id="lecture-component-weight"
                                type="text"
                                value={componentWeights.lecture}
                                onChange={(e) => {
                                  setIsCustomizingWeights(true);
                                  handleUpdateComponentWeight('lecture', e.target.value);
                                }}
                                className="w-16 pl-2 pr-5 py-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-extrabold text-xs text-right focus:outline-none focus:ring-2 focus:ring-emerald-500 shadow-2xs"
                              />
                              <span className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[11px] font-bold text-slate-500 dark:text-slate-400 pointer-events-none">%</span>
                            </div>
                          </div>
                        </div>

                        {/* Laboratory Sub-Tab */}
                        <div
                          role="tab"
                          aria-label="Laboratory Categories"
                          aria-selected={activeComponentEditorTab === 'Laboratory'}
                          tabIndex={0}
                          onClick={() => setActiveComponentEditorTab('Laboratory')}
                          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setActiveComponentEditorTab('Laboratory'); }}
                          className={`p-3 sm:p-3.5 rounded-2xl border transition-all cursor-pointer flex flex-wrap items-center justify-between gap-2.5 sm:gap-3 ${
                            activeComponentEditorTab === 'Laboratory'
                              ? 'border-emerald-500 bg-emerald-50/60 dark:bg-emerald-950/30 ring-2 ring-emerald-500/20 shadow-xs'
                              : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 hover:border-slate-300 dark:hover:border-slate-700'
                          }`}
                        >
                          <div className="flex items-center gap-2.5">
                            <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${activeComponentEditorTab === 'Laboratory' ? 'bg-emerald-500 ring-3 ring-emerald-200 dark:ring-emerald-900' : 'bg-slate-300 dark:bg-slate-700'}`} />
                            <div>
                              <div className="font-bold text-xs sm:text-sm text-slate-800 dark:text-slate-100 flex items-center gap-1">
                                <span>Laboratory</span>
                                <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">Categories</span>
                              </div>
                              <p className="text-[10px] text-slate-500 dark:text-slate-500">Component Contribution</p>
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                            <div className="relative">
                              <input
                                id="laboratory-component-weight"
                                type="text"
                                value={componentWeights.laboratory}
                                onChange={(e) => {
                                  setIsCustomizingWeights(true);
                                  handleUpdateComponentWeight('laboratory', e.target.value);
                                }}
                                className="w-16 pl-2 pr-5 py-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-extrabold text-xs text-right focus:outline-none focus:ring-2 focus:ring-emerald-500 shadow-2xs"
                              />
                              <span className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[11px] font-bold text-slate-500 dark:text-slate-400 pointer-events-none">%</span>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Period Validation Error */}
                  {periodValidationError && (
                    <div className="rounded-xl border p-3 text-xs border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200 flex items-start gap-3">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>{periodValidationError}</span>
                    </div>
                  )}

                  {/* UNASSIGNED CATEGORIES NOTICE (FOR CONVERSION SCENARIOS) */}
                  {componentMode === 'lecture_laboratory' && activePeriodUnassignedCategories.length > 0 && (
                    <div className="rounded-xl border p-3 text-xs border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200 space-y-3" data-testid="unassigned-component-categories">
                      <div>
                        <h4 className="text-xs font-extrabold text-amber-900 dark:text-amber-200">Assign Existing Categories to a Component</h4>
                        <p className="text-[11px] text-amber-800/80 dark:text-amber-300/80 mt-0.5">Category IDs and linked assessment history are retained when you choose Lecture or Laboratory.</p>
                      </div>
                      {activePeriodUnassignedCategories.map(row => (
                        <div key={row.compositeKey} className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-xl border border-amber-300/50 dark:border-amber-900/50 bg-white/70 dark:bg-slate-900/60 p-2.5">
                          <span className="flex-1 text-xs font-bold text-slate-800 dark:text-slate-100">{row.name || 'Unnamed category'}{row.id ? ` (#${row.id})` : ''}</span>
                          <select
                            aria-label={`Component for ${row.name || 'unnamed category'}`}
                            value=""
                            onChange={event => handleUpdatePeriodCategoryComponent(activePeriodEditorTab, row.compositeKey, event.target.value as GradingComponentEnum | '')}
                            className="px-3 py-2 rounded-lg border border-amber-300 dark:border-amber-800 bg-white dark:bg-slate-900 text-xs font-semibold"
                          >
                            <option value="">Choose component…</option>
                            <option value="Lecture">Lecture</option>
                            <option value="Laboratory">Laboratory</option>
                          </select>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* LEVEL 3: CATEGORIES LIST FOR ACTIVE PERIOD & COMPONENT */}
                  <div className="rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden shadow-2xs">
                    {/* Header Toolbar */}
                    <div className="p-3.5 sm:p-4 bg-slate-50/70 dark:bg-slate-800/60 border-b border-slate-200/80 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex items-center gap-2 max-[359px]:flex-wrap">
                        <span className="text-xs font-extrabold text-slate-800 dark:text-slate-200 uppercase tracking-wide">
                          3. {activePeriodEditorTab === 'Midterm' ? 'Midterm' : 'Finals'} • {activeComponentEditorTab} Categories ({activePeriodVisibleCategories.length})
                        </span>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400">• Must total 100%</span>
                      </div>

                      <div className="flex items-center gap-2.5 max-[359px]:flex-wrap">
                        {/* Status badge */}
                        <span className={`whitespace-nowrap px-2.5 py-1 rounded-full text-xs font-extrabold border ${
                          activeComponentCategoryCalc.isExact100
                            ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                            : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800'
                        }`}>
                          {activeComponentCategoryCalc.displayPercent} / 100%
                        </span>

                        {/* Simple "+ Add Category" button */}
                        <button
                          type="button"
                          onClick={() => handleAddPeriodCategory(activePeriodEditorTab)}
                          disabled={isLegacyCombinedPeriodConfig}
                          className="inline-flex items-center gap-1.5 whitespace-nowrap px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-900 dark:bg-slate-700 dark:hover:bg-slate-600 text-white font-bold text-xs transition-colors cursor-pointer shadow-2xs"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>Add category</span>
                        </button>
                      </div>
                    </div>

                    {/* Categories rows list */}
                    {activePeriodVisibleCategories.length === 0 ? (
                      <div className="px-6 py-14 text-center">
                        <Inbox className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" />
                        <h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">No {activeComponentEditorTab} categories defined for {activePeriodEditorTab}.</h3>
                        <button
                          type="button"
                          onClick={() => handleAddPeriodCategory(activePeriodEditorTab)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-bold text-clinical-600 hover:text-clinical-700 cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>Add first category</span>
                        </button>
                      </div>
                    ) : (
                      <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
                        {activePeriodVisibleCategories.map((row, index, list) => (
                          <div
                            key={row.compositeKey}
                            className="p-3 sm:p-3.5 flex flex-col sm:flex-row sm:items-center gap-3 transition-colors hover:bg-slate-50/50 dark:hover:bg-slate-800/30"
                          >
                            {/* Reorder Buttons */}
                            <div className="flex sm:flex-col gap-0.5 shrink-0">
                              <button
                                type="button"
                                aria-label={`Move category ${row.name || 'unnamed'} up`}
                                onClick={() => handleMovePeriodCategory(activePeriodEditorTab, index, 'up')}
                                disabled={isLegacyCombinedPeriodConfig || index === 0}
                                className="p-1 rounded text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 disabled:opacity-20 cursor-pointer disabled:cursor-not-allowed"
                              >
                                <ChevronUp className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                aria-label={`Move category ${row.name || 'unnamed'} down`}
                                onClick={() => handleMovePeriodCategory(activePeriodEditorTab, index, 'down')}
                                disabled={isLegacyCombinedPeriodConfig || index === list.length - 1}
                                className="p-1 rounded text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 disabled:opacity-20 cursor-pointer disabled:cursor-not-allowed"
                              >
                                <ChevronDown className="w-3.5 h-3.5" />
                              </button>
                            </div>

                            {/* Category Name */}
                            <div className="flex-1 min-w-0">
                              <label className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider block mb-1">
                                Category Name
                              </label>
                              <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                                <input
                                  type="text"
                                  value={row.name}
                                  placeholder="Category name (e.g. Quizzes, Practical Exam)"
                                  disabled={isLegacyCombinedPeriodConfig}
                                  onChange={(e) => handleUpdatePeriodCategoryField(activePeriodEditorTab, row.compositeKey, 'name', e.target.value)}
                                  className="min-w-[140px] flex-1 w-full px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-bold focus:outline-none focus:ring-2 focus:ring-clinical-500 shadow-2xs"
                                />
                                {row.sourceKind === 'attendance' && (
                                  <span className="shrink-0 px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold border border-emerald-200 dark:border-emerald-800" title="Authoritative attendance data from recorded sessions">
                                    Attendance
                                  </span>
                                )}
                              </div>
                            </div>

                            {/* Weight (%) */}
                            <div className="w-full sm:w-28 shrink-0">
                              <label className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider block mb-1">
                                Weight (%)
                              </label>
                              <div className="relative">
                                <input
                                  type="text"
                                  value={row.weight}
                                  placeholder="0"
                                  disabled={isLegacyCombinedPeriodConfig}
                                  onChange={(e) => handleUpdatePeriodCategoryField(activePeriodEditorTab, row.compositeKey, 'weight', e.target.value)}
                                  className="w-full pl-2 pr-6 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-bold text-right focus:outline-none focus:ring-2 focus:ring-clinical-500 shadow-2xs"
                                />
                                <span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-500 dark:text-slate-400 pointer-events-none">%</span>
                              </div>
                            </div>

                            {/* Delete Action */}
                            <div className="sm:pt-5 shrink-0 flex justify-end">
                              <button
                                type="button"
                                aria-label={`Delete category ${row.name || 'unnamed'}`}
                                onClick={() => handleRemovePeriodCategory(activePeriodEditorTab, row.compositeKey)}
                                disabled={isLegacyCombinedPeriodConfig || row.inUse}
                                title={row.inUse ? 'Cannot delete category with associated assessments' : 'Delete category'}
                                className="p-1.5 rounded-xl text-slate-500 dark:text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 disabled:opacity-20 disabled:cursor-not-allowed transition-colors cursor-pointer"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Attendance Calendar Date Ranges (Collapsible) */}
                  <details className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-900/30 overflow-hidden group">
                    <summary className="p-3.5 sm:p-4 cursor-pointer text-xs font-bold text-slate-600 dark:text-slate-300 flex items-center justify-between select-none hover:bg-slate-100/50 dark:hover:bg-slate-800/40 transition-colors">
                      <div className="flex items-center gap-2">
                        <Settings className="w-3.5 h-3.5 shrink-0 text-slate-400" />
                        <span>Faculty-Defined Attendance Date Ranges (Optional Calendar Settings)</span>
                      </div>
                      <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 group-open:rotate-180 transition-transform">▼</span>
                    </summary>
                    <div className="p-4 pt-1 border-t border-slate-200/60 dark:border-slate-800/60 space-y-3">
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Inclusive calendar dates for each period's attendance. Midterm attendance must end before Finals attendance starts.
                      </p>

                      {!validateDateRanges(attendanceDateRanges).valid && periodValidationError !== validateDateRanges(attendanceDateRanges).error && (
                        <div className="rounded-xl border p-3 text-xs border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200 flex items-start gap-3">
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                          <span>{validateDateRanges(attendanceDateRanges).error}</span>
                        </div>
                      )}

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div className="p-3 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2">
                          <div className="text-xs font-bold text-slate-700 dark:text-slate-300">Midterm Attendance Range</div>
                          <div className="grid grid-cols-2 gap-2">
                            <div>
                              <label htmlFor="midterm-start-date" className="text-[10px] text-slate-500 dark:text-slate-400 block font-semibold mb-0.5">Start Date</label>
                              <input
                                id="midterm-start-date"
                                type="date"
                                value={attendanceDateRanges.midterm.startDate}
                                disabled={isLegacyCombinedPeriodConfig}
                                onChange={(e) => handleUpdateDateRange('midterm', 'startDate', e.target.value)}
                                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200 text-xs focus:outline-none focus:ring-1 focus:ring-emerald-500"
                              />
                            </div>
                            <div>
                              <label htmlFor="midterm-end-date" className="text-[10px] text-slate-500 dark:text-slate-400 block font-semibold mb-0.5">End Date</label>
                              <input
                                id="midterm-end-date"
                                type="date"
                                value={attendanceDateRanges.midterm.endDate}
                                disabled={isLegacyCombinedPeriodConfig}
                                onChange={(e) => handleUpdateDateRange('midterm', 'endDate', e.target.value)}
                                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200 text-xs focus:outline-none focus:ring-1 focus:ring-emerald-500"
                              />
                            </div>
                          </div>
                        </div>

                        <div className="p-3 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2">
                          <div className="text-xs font-bold text-slate-700 dark:text-slate-300">Finals Attendance Range</div>
                          <div className="grid grid-cols-2 gap-2">
                            <div>
                              <label htmlFor="final-start-date" className="text-[10px] text-slate-500 dark:text-slate-400 block font-semibold mb-0.5">Start Date</label>
                              <input
                                id="final-start-date"
                                type="date"
                                value={attendanceDateRanges.final.startDate}
                                disabled={isLegacyCombinedPeriodConfig}
                                onChange={(e) => handleUpdateDateRange('final', 'startDate', e.target.value)}
                                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200 text-xs focus:outline-none focus:ring-1 focus:ring-emerald-500"
                              />
                            </div>
                            <div>
                              <label htmlFor="final-end-date" className="text-[10px] text-slate-500 dark:text-slate-400 block font-semibold mb-0.5">End Date</label>
                              <input
                                id="final-end-date"
                                type="date"
                                value={attendanceDateRanges.final.endDate}
                                disabled={isLegacyCombinedPeriodConfig}
                                onChange={(e) => handleUpdateDateRange('final', 'endDate', e.target.value)}
                                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200 text-xs focus:outline-none focus:ring-1 focus:ring-emerald-500"
                              />
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  </details>

                  {saveResultBanner}
                  {/* Bottom Summary & Save Bar */}
                  <div className="pt-5 border-t border-slate-200/90 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-slate-500 dark:text-slate-400">
                      <span className="px-2.5 py-1 rounded-xl bg-slate-100 dark:bg-slate-800">
                        Term Split: <strong className={termRatioCalc.isExact100 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-500'}>{termRatio.midterm}% / {termRatio.final}%</strong>
                      </span>
                      {componentMode !== 'lecture' && (
                        <span className="px-2.5 py-1 rounded-xl bg-slate-100 dark:bg-slate-800">
                          Components: <strong className="text-slate-700 dark:text-slate-300">{componentWeights.lecture}% / {componentWeights.laboratory}%</strong>
                        </span>
                      )}
                      <span className={`px-2.5 py-1 rounded-xl ${activeComponentCategoryCalc.isExact100 ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300' : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300'}`}>
                        {activeComponentEditorTab} Total: <strong>{activeComponentCategoryCalc.displayPercent}</strong>
                      </span>
                    </div>

                    <div>
                      <button
                        type="submit"
                        disabled={configSaving || periodValidationError !== null || isLegacyCombinedPeriodConfig || weightsLocked}
                        className="inline-flex items-center gap-2 whitespace-nowrap px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white font-extrabold text-xs shadow-md shadow-emerald-600/20 transition-all cursor-pointer"
                      >
                        <Save className="w-4 h-4" />
                        <span>{configSaving ? 'Saving...' : loadedConfig ? 'Save grade weights' : 'Save initial schema'}</span>
                      </button>
                    </div>
                  </div>
                </form>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Grade weights must be saved before assessments can be added */}
      {weightsRequiredOffering && (
        <Modal
          isOpen={Boolean(weightsRequiredOffering)}
          onClose={() => setWeightsRequiredOffering(null)}
          title="Set up grade weights first"
        >
          <div className="space-y-4 text-xs">
            <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
              <strong>{weightsRequiredOffering.courseCode} — {weightsRequiredOffering.courseName}</strong> has no saved grade weights yet.
              Every assessment must belong to one of the course's grading categories, so set up and save the grade weights for this course before adding assessments.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setWeightsRequiredOffering(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  const target = weightsRequiredOffering;
                  setWeightsRequiredOffering(null);
                  const switched = await handleSelectOffering(target.key);
                  if (!switched) return;
                  setSelectedSubjectCode(target.courseCode);
                  setActiveSubTab('components');
                }}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer"
              >
                Go to grade weights
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* ----------------------------------------------------
          CONVERSION REVIEW MODAL (LEGACY TO PERIOD GRADING)
      ---------------------------------------------------- */}
      {isConversionModalOpen && (
        <Modal
          isOpen={isConversionModalOpen}
          onClose={() => setIsConversionModalOpen(false)}
          title="Convert to Period Grading"
        >
          <div className="space-y-4">
            <div className="rounded-xl border p-3 text-xs border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200 space-y-2">
              <div className="font-bold flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                Convert Course Offering to Period Grading
              </div>
              <p className="text-[11px] leading-relaxed">
                This starts a draft for mandatory <strong>Lecture</strong> and <strong>Laboratory</strong> grading. Existing categories retain their IDs and weights; assign each category to a component and rebalance both component lists before saving. Existing scores and saved grades remain as recorded until an authorized recomputation.
              </p>
            </div>

            {conversionMappingError && conversionMappingError.length > 0 && (
              <div className="rounded-xl border p-3 text-xs border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200 space-y-2">
                <div className="font-bold">Missing Period Category Mappings</div>
                <p className="text-[11px]">The following assessments need valid period category assignments before conversion:</p>
                <div className="max-h-32 overflow-y-auto">
                  {conversionMappingError.map(item => (
                    <div key={item.assessmentId} className="text-[10px] font-mono">
                      Assessment #{item.assessmentId} (Period: {item.gradingPeriod})
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-2 text-xs">
              <h4 className="font-bold text-slate-800 dark:text-slate-200">Proposed Term Ratio:</h4>
              <div className="flex items-center gap-4 dark:text-slate-300">
                <span>Midterm: <strong>{termRatio.midterm}%</strong></span>
                <span>Finals: <strong>{termRatio.final}%</strong></span>
              </div>
            </div>

            <div className="space-y-3 text-xs">
              <h4 className="font-bold text-slate-800 dark:text-slate-200">Proposed Period Category Mapping:</h4>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 max-h-56 overflow-y-auto">
                {/* Midterm Mapping */}
                <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/40 space-y-2">
                  <div className="font-bold text-slate-700 dark:text-slate-300 text-[11px] flex items-center justify-between">
                    <span>Midterm Categories</span>
                    <span className="font-mono text-[10px] text-clinical-600 font-bold">{midtermCategories.reduce((acc, c) => acc + (parseFloat(c.weight) || 0), 0)}%</span>
                  </div>
                  <div className="space-y-1">
                    {midtermCategories.map(c => (
                      <div key={c.compositeKey} className="flex items-center justify-between text-[11px] py-1 border-b border-slate-100 dark:border-slate-800 last:border-none">
                        <div className="flex items-center gap-1.5 truncate">
                          <span className="font-medium text-slate-800 dark:text-slate-200 truncate">{c.name}</span>
                          <span className="text-[9px] font-mono text-slate-500 dark:text-slate-400">
                            {c.id ? `(#${c.id})` : '(New)'}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-[9px] px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400 capitalize">
                            {c.sourceKind}
                          </span>
                          <span className="font-mono font-bold text-slate-700 dark:text-slate-300">{c.weight}%</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Finals Mapping */}
                <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/40 space-y-2">
                  <div className="font-bold text-slate-700 dark:text-slate-300 text-[11px] flex items-center justify-between">
                    <span>Finals Categories</span>
                    <span className="font-mono text-[10px] text-clinical-600 font-bold">{finalCategories.reduce((acc, c) => acc + (parseFloat(c.weight) || 0), 0)}%</span>
                  </div>
                  <div className="space-y-1">
                    {finalCategories.map(c => (
                      <div key={c.compositeKey} className="flex items-center justify-between text-[11px] py-1 border-b border-slate-100 dark:border-slate-800 last:border-none">
                        <div className="flex items-center gap-1.5 truncate">
                          <span className="font-medium text-slate-800 dark:text-slate-200 truncate">{c.name}</span>
                          <span className="text-[9px] font-mono text-slate-500 dark:text-slate-400">
                            {c.id ? `(#${c.id})` : '(New)'}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-[9px] px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400 capitalize">
                            {c.sourceKind}
                          </span>
                          <span className="font-mono font-bold text-slate-700 dark:text-slate-300">{c.weight}%</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t dark:border-slate-800">
              <button
                type="button"
                onClick={() => setIsConversionModalOpen(false)}
                className="px-4 py-2 rounded-xl border dark:border-slate-800 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-900"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={configSaving}
                onClick={handlePrepareOverallPeriodConversion}
                className="px-5 py-2 rounded-xl bg-clinical-600 hover:bg-clinical-700 disabled:opacity-50 text-white font-bold text-xs shadow-md"
              >
                Continue to Lecture/Laboratory mapping
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* ----------------------------------------------------
          RECOMPUTE CONFIRMATION MODAL
      ---------------------------------------------------- */}
      {isRecomputeConfirmOpen && (
        <Modal
          isOpen={isRecomputeConfirmOpen}
          onClose={() => setIsRecomputeConfirmOpen(false)}
          title="Recompute Class Grades"
        >
          <div className="space-y-4 text-xs">
            <div className="rounded-xl border p-3 text-xs border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200 space-y-2">
              <div className="font-bold flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                Confirm Grade Recomputation
              </div>
              <p className="text-[11px] leading-relaxed">
                This will recalculate student period evaluations and final grades for all enrolled students in class <strong>{selectedClassName}</strong> using the saved grade weights.
              </p>
            </div>
            <div className="flex justify-end gap-2 pt-3 border-t dark:border-slate-800">
              <button
                type="button"
                onClick={() => setIsRecomputeConfirmOpen(false)}
                className="px-4 py-2 rounded-xl border dark:border-slate-800 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-900"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isRecomputing}
                onClick={() => {
                  setIsRecomputeConfirmOpen(false);
                  handleRecomputeGrades();
                }}
                className="px-5 py-2 rounded-xl bg-clinical-600 hover:bg-clinical-700 disabled:opacity-50 text-white font-bold text-xs shadow-md flex items-center gap-1.5"
              >
                <Zap className="w-3.5 h-3.5 text-amber-300" />
                Confirm recomputation
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* ----------------------------------------------------
          TAB 4: GRADE SUMMARIES & EXPORT
      ---------------------------------------------------- */}
      {activeSubTab === 'summaries' && (
        <Card className="p-0 overflow-hidden no-print">
          <div className="px-4 sm:px-5 py-4 border-b dark:border-slate-800/80 bg-slate-50/20 dark:bg-slate-900/10 flex flex-col lg:flex-row lg:items-center justify-between gap-3.5">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-bold text-sm sm:text-base text-slate-800 dark:text-slate-200">Comprehensive Grade Sheet</h3>
                <span className="whitespace-nowrap text-[10px] font-bold px-2 py-0.5 rounded-md bg-clinical-50 text-clinical-700 dark:bg-clinical-950/60 dark:text-clinical-400 border border-clinical-200/50">
                  {selectedSubjectCode || 'Course'} · {selectedClassName}
                </span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Final grades and periodic evaluations based on current component scores</p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {!selectedClassIsHistorical && <button
                type="button"
                onClick={() => setIsRecomputeConfirmOpen(true)}
                disabled={isRecomputing || !selectedClassId}
                className="flex items-center gap-1.5 rounded-xl bg-clinical-600 px-3.5 py-2 text-xs font-bold text-white shadow-sm transition-colors hover:bg-clinical-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-clinical-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRecomputing ? 'animate-spin' : ''}`} />
                <span>{isRecomputing ? 'Recomputing...' : 'Recompute grades'}</span>
              </button>}

              {/* Clean Export Group (Excel & PDF) */}
              <div className="flex items-center bg-white dark:bg-slate-900 p-0.5 rounded-xl border border-slate-200/90 dark:border-slate-800 shadow-2xs">
                <button
                  type="button"
                  onClick={handleExportExcel}
                  disabled={isExportingExcel}
                  aria-label="Export comprehensive grading sheet (Excel)"
                  className="flex items-center gap-1.5 whitespace-nowrap px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 hover:text-emerald-700 dark:hover:text-emerald-300 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-wait"
                  title="Export the comprehensive grade sheet (one Excel sheet: Midterm and Finals, Lecture and Laboratory, with grade equivalents)"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  <span>{isExportingExcel ? 'Exporting…' : 'Export Excel'}</span>
                </button>
                <div className="w-px h-3.5 bg-slate-200 dark:bg-slate-800 mx-0.5" />
                <button
                  type="button"
                  onClick={handleExportPDF}
                  disabled={isPreparingGradePdf}
                  className="flex items-center gap-1.5 whitespace-nowrap px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-rose-50 dark:hover:bg-rose-950/40 hover:text-rose-700 dark:hover:text-rose-300 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-wait"
                  aria-label="Export comprehensive grading sheet (PDF)"
                  title="Export the comprehensive grading sheet as a PDF"
                >
                  <FileText className="w-3.5 h-3.5 shrink-0 text-rose-600 dark:text-rose-400" />
                  <span>{isPreparingGradePdf ? 'Preparing…' : 'Export PDF'}</span>
                </button>
              </div>
            </div>
          </div>

          <div className="px-5 py-3 border-b dark:border-slate-800/80 bg-slate-50/10 dark:bg-slate-900/10 flex items-center justify-between gap-3 max-sm:flex-wrap max-sm:gap-y-2">
            <div className="relative flex-1 max-w-sm max-sm:min-w-56">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 w-3.5 h-3.5 text-slate-400" />
              <input
                type="text"
                placeholder="Search student by name or ID..."
                value={summarySearch}
                onChange={(e) => setSummarySearch(e.target.value)}
                className="w-full pl-9 pr-3 py-2 rounded-xl border dark:border-slate-800 bg-white dark:bg-slate-900 text-xs focus:outline-none focus:ring-1 focus:ring-clinical-500"
              />
            </div>
            <NamesToggle className="sm:hidden" />
            <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 hidden sm:inline">
              Showing {sortedSummaryStudents.length} {sortedSummaryStudents.length === 1 ? 'student' : 'students'}
            </span>
          </div>

          {/* Recompute Alert */}
          {recomputeAlert && (
            <div className={`mx-5 my-3 p-4 rounded-2xl border text-xs flex flex-col gap-1.5 ${recomputeAlert.status === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
              : 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200'
              }`}>
              <div className="flex items-center gap-2 font-bold">
                {recomputeAlert.status === 'success' ? (
                  <CheckCircle className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                )}
                <span>{recomputeAlert.message}</span>
              </div>
              {recomputeAlert.details && recomputeAlert.details.length > 0 && (
                <div className="mt-1 pl-6 space-y-0.5 text-[11px] opacity-90">
                  {recomputeAlert.details.map((detail, idx) => (
                    <div key={idx}>• {detail}</div>
                  ))}
                </div>
              )}
            </div>
          )}

          {isPeriodMode && isLectureLaboratoryMode && (
            <p role="note" className="mb-3 flex items-start gap-3 rounded-xl border p-3 text-xs border-slate-200 bg-white text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-clinical-600 dark:text-clinical-400" />
              <span>Lecture and Laboratory results are available after recomputation with the saved component setup. Older combined period results remain historical; unavailable component values are not derived from the new weights.</span>
            </p>
          )}

          <div className="p-3 sm:p-4">
            {(() => {
              const renderPeriodScore = (percentage: number | null, status: string, reasons: string[]) => (
                percentage !== null ? (
                  `${percentage.toFixed(2)}%`
                ) : status === 'pending' ? (
                  <span className="text-slate-500 dark:text-slate-400 font-sans">Pending</span>
                ) : reasons.length > 0 ? (
                  <span className="text-[11px] text-amber-600 dark:text-amber-400 font-semibold" title={reasons.join(', ')}>
                    Incomplete
                  </span>
                ) : (
                  <span className="text-slate-500 dark:text-slate-400 font-sans">—</span>
                )
              );

              const summaryRows = sortedSummaryStudents.map(student => {
                const subj = student.enrolledSubjects.find(sub => sub.code === selectedSubjectCode);
                const computeRes = subj?.enrollmentId ? computeResultsByEnrollment.get(String(subj.enrollmentId)) : null;

                if (isPeriodMode) {
                  const evalResult = extractPeriodEvaluation(subj, computeRes, isPeriodMode);
                  const isFailsRetention = subj && evalResult.overallGwa !== null && evalResult.overallGwa >= settings.retentionThreshold && evalResult.overallGwa < 5.0 && (evalResult.retentionState != null
                      ? evalResult.retentionState === 'remedial'
                      : evalResult.overallPercentage !== null && Number.isFinite(evalResult.overallPercentage)
                        && percentageToGWAExact(evalResult.overallPercentage) >= settings.retentionThreshold);
                  const isFailed = evalResult.overallGwa === 5.0;
                  const isPending = evalResult.statusText === 'PENDING';
                  const isIncomplete = evalResult.overallGwa === null;
                  const remarkLabel = isFailed ? 'RE-ENROLL' : isFailsRetention ? 'FAILS RETENTION' : isPending ? 'PENDING' : isIncomplete ? 'INCOMPLETE' : 'PASS';
                  const remarkTone = isFailed
                    ? 'bg-rose-100 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300'
                    : isFailsRetention
                      ? 'bg-amber-100 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300'
                      : isPending
                        ? 'bg-blue-50 text-blue-600 dark:bg-blue-950/40 dark:text-blue-300'
                        : isIncomplete
                          ? 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                          : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300';
                  const finalGradeNode = evalResult.overallGwa !== null ? (
                    <GradeValue percentage={evalResult.overallPercentage} grade={evalResult.overallGwa} lecture={lectureHoverFor(evalResult.midtermPercentage, evalResult.finalPercentage)}>{formatGrade(evalResult.overallGwa)}</GradeValue>
                  ) : evalResult.historicalGwa !== null ? (
                    <span className="text-[11px] text-amber-600 dark:text-amber-400 font-medium" title="Prior persisted grade; current recomputation is incomplete">
                      Prior: {formatGrade(evalResult.historicalGwa)} (Historical)
                    </span>
                  ) : (
                    '—'
                  );
                  return { student, subj, evalResult, remarkLabel, remarkTone, finalGradeNode };
                }

                // Legacy overall view
                const evalResult = extractPeriodEvaluation(subj, computeRes, isPeriodMode);
                const isFailsRetention = subj && evalResult.overallGwa !== null && evalResult.overallGwa >= settings.retentionThreshold && evalResult.overallGwa < 5.0 && (evalResult.retentionState != null
                    ? evalResult.retentionState === 'remedial'
                    : evalResult.overallPercentage !== null && Number.isFinite(evalResult.overallPercentage)
                      && percentageToGWAExact(evalResult.overallPercentage) >= settings.retentionThreshold);
                const isFailed = Boolean(subj && typeof subj.grade === 'number' && subj.grade === 5.0);
                const hasGrade = Boolean(subj && typeof subj.grade === 'number' && subj.grade > 0);
                const remarkLabel = !hasGrade ? 'UNCOMPUTED' : isFailed ? 'RE-ENROLL' : isFailsRetention ? 'FAILS RETENTION' : 'PASS';
                const remarkTone = !hasGrade
                  ? 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                  : isFailed
                    ? 'bg-rose-100 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300'
                    : isFailsRetention
                      ? 'bg-amber-100 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300'
                      : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300';
                const finalGradeNode = hasGrade && subj ? (
                  <GradeValue percentage={evalResult.overallPercentage} grade={subj.grade} lecture={lectureHoverFor(evalResult.midtermPercentage, evalResult.finalPercentage)}>{formatGrade(subj.grade)}</GradeValue>
                ) : (
                  '—'
                );
                return { student, subj, evalResult, remarkLabel, remarkTone, finalGradeNode };
              });

              return (
                <>
                  {!isPhone ? (
                  <div className="table-pin table-pin-first data-table-ruled data-table-ruled-clinical hidden sm:block">
                    <table className={`w-full text-left text-xs ${isPeriodMode && isLectureLaboratoryMode ? 'min-w-[780px]' : 'min-w-[580px]'}`}>
                      <thead className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        <tr>
                          <th scope="col" className="pl-3.5 pr-2 py-2.5 xl:pl-5 xl:pr-4" aria-sort={ariaSort(summarySort, 'name')}><span className="inline-flex items-center gap-2"><SortableHeader label="Student Details" sortKey="name" sort={summarySort} onSort={setSummarySort} /><NamesToggle /></span></th>
                          {isPeriodMode ? (
                            <>
                              {isLectureLaboratoryMode ? (
                                <>
                                  <th scope="col" className="border-l border-slate-200/70 px-2 py-2.5 text-right leading-tight dark:border-slate-800 xl:whitespace-nowrap xl:px-4">Midterm Lecture %</th>
                                  <th scope="col" className="px-2 py-2.5 text-right leading-tight xl:whitespace-nowrap xl:px-4">Midterm Laboratory %</th>
                                  <th scope="col" className="whitespace-nowrap px-2 py-2.5 text-right xl:px-4">Midterm %</th>
                                  <th scope="col" className="border-l border-slate-200/70 px-2 py-2.5 text-right leading-tight dark:border-slate-800 xl:whitespace-nowrap xl:px-4">Finals Lecture %</th>
                                  <th scope="col" className="px-2 py-2.5 text-right leading-tight xl:whitespace-nowrap xl:px-4">Finals Laboratory %</th>
                                  <th scope="col" className="whitespace-nowrap px-2 py-2.5 text-right xl:px-4">Finals %</th>
                                </>
                              ) : (
                                <>
                                  <th scope="col" className="whitespace-nowrap border-l border-slate-200/70 px-2 py-2.5 text-right dark:border-slate-800 xl:px-4">Midterm %</th>
                                  <th scope="col" className="whitespace-nowrap border-l border-slate-200/70 px-2 py-2.5 text-right dark:border-slate-800 xl:px-4">Final %</th>
                                </>
                              )}
                            </>
                          ) : (
                            <>
                              <th scope="col" className="whitespace-nowrap border-l border-slate-200/70 px-2 py-2.5 text-right dark:border-slate-800 xl:px-4">Quizzes</th>
                              <th scope="col" className="whitespace-nowrap px-2 py-2.5 text-right xl:px-4">Practicum</th>
                              <th scope="col" className="whitespace-nowrap px-2 py-2.5 text-right xl:px-4">Exams</th>
                              <th scope="col" className="whitespace-nowrap px-2 py-2.5 text-right xl:px-4">Attendance</th>
                            </>
                          )}
                          <th scope="col" className="whitespace-nowrap border-l border-slate-200/70 px-2 py-2.5 text-right dark:border-slate-800 xl:px-4" aria-sort={ariaSort(summarySort, 'overall')}><SortableHeader label="Final Grade" sortKey="overall" sort={summarySort} onSort={setSummarySort} align="right" /></th>
                          <th scope="col" className="whitespace-nowrap border-l border-slate-200/70 pl-2 pr-3.5 py-2.5 text-center dark:border-slate-800 xl:pl-4 xl:pr-5">Remarks</th>
                        </tr>
                      </thead>
                      <tbody>
                        {summaryRows.length === 0 ? (
                          <tr>
                            <td colSpan={isPeriodMode ? (isLectureLaboratoryMode ? 9 : 5) : 7} className="px-5 py-8 text-center text-slate-500 dark:text-slate-400">
                              No matching student grade summaries found.
                            </td>
                          </tr>
                        ) : summaryRows.map(({ student, subj, evalResult, remarkLabel, remarkTone, finalGradeNode }) => (
                          <tr key={student.id}>
                            <td className="pl-3.5 pr-2 py-3 xl:pl-5 xl:pr-4">
                              <div className="font-bold text-slate-800 dark:text-slate-100"><StudentName name={sheetName(student)} studentKey={String(student.id)} /></div>
                              <span className="whitespace-nowrap text-[10px] font-bold text-clinical-800 dark:text-clinical-300">{student.studentId}</span>
                            </td>
                            {isPeriodMode ? (
                              <>
                                {isLectureLaboratoryMode ? (
                                  <>
                                    <td className="whitespace-nowrap border-l border-slate-100 px-2 py-3 text-right tabular-nums text-slate-700 dark:border-slate-800/80 dark:text-slate-300 xl:px-4">{formatComponentResultCell(evalResult.midtermComponents?.lecture, evalResult.midtermStatus)}</td>
                                    <td className="whitespace-nowrap px-2 py-3 text-right tabular-nums text-slate-700 dark:text-slate-300 xl:px-4">{formatComponentResultCell(evalResult.midtermComponents?.laboratory, evalResult.midtermStatus)}</td>
                                    <td className="whitespace-nowrap px-2 py-3 text-right tabular-nums text-slate-700 dark:text-slate-300 xl:px-4">{renderPeriodScore(evalResult.midtermPercentage, evalResult.midtermStatus, evalResult.midtermReasons)}</td>
                                    <td className="whitespace-nowrap border-l border-slate-100 px-2 py-3 text-right tabular-nums text-slate-700 dark:border-slate-800/80 dark:text-slate-300 xl:px-4">{formatComponentResultCell(evalResult.finalComponents?.lecture, evalResult.finalStatus)}</td>
                                    <td className="whitespace-nowrap px-2 py-3 text-right tabular-nums text-slate-700 dark:text-slate-300 xl:px-4">{formatComponentResultCell(evalResult.finalComponents?.laboratory, evalResult.finalStatus)}</td>
                                    <td className="whitespace-nowrap px-2 py-3 text-right tabular-nums text-slate-700 dark:text-slate-300 xl:px-4">{renderPeriodScore(evalResult.finalPercentage, evalResult.finalStatus, evalResult.finalReasons)}</td>
                                  </>
                                ) : (
                                  <>
                                    <td className="whitespace-nowrap border-l border-slate-100 px-2 py-3 text-right tabular-nums text-slate-700 dark:border-slate-800/80 dark:text-slate-300 xl:px-4">{renderPeriodScore(evalResult.midtermPercentage, evalResult.midtermStatus, evalResult.midtermReasons)}</td>
                                    <td className="whitespace-nowrap border-l border-slate-100 px-2 py-3 text-right tabular-nums text-slate-700 dark:border-slate-800/80 dark:text-slate-300 xl:px-4">{renderPeriodScore(evalResult.finalPercentage, evalResult.finalStatus, evalResult.finalReasons)}</td>
                                  </>
                                )}
                              </>
                            ) : (
                              <>
                                <td className="whitespace-nowrap border-l border-slate-100 px-2 py-3 text-right tabular-nums text-slate-700 dark:border-slate-800/80 dark:text-slate-300 xl:px-4">{subj && typeof subj.components?.quizzes === 'number' ? `${subj.components.quizzes.toFixed(1)}%` : '—'}</td>
                                <td className="whitespace-nowrap px-2 py-3 text-right tabular-nums text-slate-700 dark:text-slate-300 xl:px-4">{subj && typeof subj.components?.practicum === 'number' ? `${subj.components.practicum.toFixed(1)}%` : '—'}</td>
                                <td className="whitespace-nowrap px-2 py-3 text-right tabular-nums text-slate-700 dark:text-slate-300 xl:px-4">{subj && typeof subj.components?.exams === 'number' ? `${subj.components.exams.toFixed(1)}%` : '—'}</td>
                                <td className="whitespace-nowrap px-2 py-3 text-right tabular-nums text-slate-700 dark:text-slate-300 xl:px-4">{subj && typeof subj.components?.attendance === 'number' ? `${subj.components.attendance.toFixed(1)}%` : '—'}</td>
                              </>
                            )}
                            <td className="whitespace-nowrap border-l border-slate-100 px-2 py-3 text-right text-sm font-extrabold tabular-nums text-slate-800 dark:border-slate-800/80 dark:text-slate-100 xl:px-4">{finalGradeNode}</td>
                            <td className="whitespace-nowrap border-l border-slate-100 pl-2 pr-3.5 py-3 text-center dark:border-slate-800/80 xl:pl-4 xl:pr-5">
                              <span className={`inline-flex whitespace-nowrap px-2.5 py-0.5 rounded text-[9px] font-extrabold uppercase ${remarkTone}`}>
                                {remarkLabel}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  ) : summaryRows.length === 0 ? (
                  <div className="rounded-2xl border border-slate-200 bg-white px-6 py-12 text-center text-xs font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400 md:hidden">
                    No matching student grade summaries found.
                  </div>
                  ) : (
                  <div className="space-y-2.5 sm:hidden">
                    {summaryRows.map(({ student, subj, evalResult, remarkLabel, remarkTone, finalGradeNode }) => {
                      const metrics: Array<{ label: string; value: React.ReactNode; emphasis?: boolean }> = isPeriodMode
                        ? (isLectureLaboratoryMode
                          ? [
                            { label: 'Midterm Lecture %', value: formatComponentResultCell(evalResult.midtermComponents?.lecture, evalResult.midtermStatus) },
                            { label: 'Midterm Laboratory %', value: formatComponentResultCell(evalResult.midtermComponents?.laboratory, evalResult.midtermStatus) },
                            { label: 'Midterm %', value: renderPeriodScore(evalResult.midtermPercentage, evalResult.midtermStatus, evalResult.midtermReasons) },
                            { label: 'Finals Lecture %', value: formatComponentResultCell(evalResult.finalComponents?.lecture, evalResult.finalStatus) },
                            { label: 'Finals Laboratory %', value: formatComponentResultCell(evalResult.finalComponents?.laboratory, evalResult.finalStatus) },
                            { label: 'Finals %', value: renderPeriodScore(evalResult.finalPercentage, evalResult.finalStatus, evalResult.finalReasons) },
                            { label: 'Final Grade', value: finalGradeNode, emphasis: true },
                          ]
                          : [
                            { label: 'Midterm %', value: renderPeriodScore(evalResult.midtermPercentage, evalResult.midtermStatus, evalResult.midtermReasons) },
                            { label: 'Final %', value: renderPeriodScore(evalResult.finalPercentage, evalResult.finalStatus, evalResult.finalReasons) },
                            { label: 'Final Grade', value: finalGradeNode, emphasis: true },
                          ])
                        : [
                          { label: 'Quizzes', value: subj && typeof subj.components?.quizzes === 'number' ? `${subj.components.quizzes.toFixed(1)}%` : '—' },
                          { label: 'Practicum', value: subj && typeof subj.components?.practicum === 'number' ? `${subj.components.practicum.toFixed(1)}%` : '—' },
                          { label: 'Exams', value: subj && typeof subj.components?.exams === 'number' ? `${subj.components.exams.toFixed(1)}%` : '—' },
                          { label: 'Attendance', value: subj && typeof subj.components?.attendance === 'number' ? `${subj.components.attendance.toFixed(1)}%` : '—' },
                          { label: 'Final Grade', value: finalGradeNode, emphasis: true },
                        ];

                      return (
                        <article key={student.id} className="rounded-2xl border border-slate-200/90 border-l-[3px] border-l-clinical-500/80 bg-white p-3 shadow-2xs dark:border-slate-800 dark:border-l-clinical-400/70 dark:bg-slate-900">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="whitespace-nowrap text-[11px] font-extrabold tracking-wide text-clinical-700 dark:text-clinical-300">{student.studentId}</p>
                              <h3 className="mt-0.5 text-[13px] font-bold leading-snug text-slate-800 dark:text-slate-100"><StudentName name={sheetName(student)} studentKey={String(student.id)} /></h3>
                            </div>
                            <span className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-extrabold uppercase ${remarkTone}`}>{remarkLabel}</span>
                          </div>
                          <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-xl bg-slate-50/90 px-2.5 py-2 dark:bg-slate-800/50">
                            {metrics.map(metric => (
                              <div key={metric.label} className="min-w-0">
                                <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">{metric.label}</dt>
                                <dd className={`mt-0.5 whitespace-nowrap text-xs tabular-nums ${metric.emphasis ? 'font-bold text-slate-800 dark:text-slate-100' : 'font-medium text-slate-700 dark:text-slate-200'}`}>{metric.value}</dd>
                              </div>
                            ))}
                          </dl>
                        </article>
                      );
                    })}
                  </div>
                  )}
                </>
              );
            })()}
          </div>
        </Card>
      )}

      {/* ----------------------------------------------------
          PRINT LAYOUT SCREEN (HIDDEN NORMALLY)
      ---------------------------------------------------- */}
      {gradeSheetPrint ? <ComprehensiveGradeSheetPrint snapshot={gradeSheetPrint} /> : (() => {
        const printTitle = 'Class Grade Ledger Report';
        const printClass = availableClasses.find(c => c.id === selectedClassId);
        const section = printClass?.csName || selectedClassId || '—';
        const schoolYear = printClass?.schoolYear || currentSchoolYear;
        const term = printClass?.semester
          ? `${printClass.semester}, S.Y. ${schoolYear}`
          : schoolYear ? `S.Y. ${schoolYear}` : 'Current Academic Year';
        const generated = formatPrintedAt(printedAt ?? new Date());
        const widths = !isPeriodMode ? [11, 27, 9, 9, 9, 9, 12, 14]
          : isLectureLaboratoryMode ? [9, 19, 8.5, 8.5, 7.5, 8.5, 8.5, 7.5, 10, 12.5]
          : [11, 31, 12, 12, 16, 18];
        const bodyRows =
            sortedSummaryStudents.map(student => {
              const subj = student.enrolledSubjects.find(sub => sub.code === selectedSubjectCode);
              const computeRes = subj?.enrollmentId ? computeResultsByEnrollment.get(String(subj.enrollmentId)) : null;

              if (isPeriodMode) {
                const evalResult = extractPeriodEvaluation(subj, computeRes, isPeriodMode);
                const isFailsRetention = subj && evalResult.overallGwa !== null && evalResult.overallGwa >= settings.retentionThreshold && evalResult.overallGwa < 5.0 && (evalResult.retentionState != null
                    ? evalResult.retentionState === 'remedial'
                    : evalResult.overallPercentage !== null && Number.isFinite(evalResult.overallPercentage)
                      && percentageToGWAExact(evalResult.overallPercentage) >= settings.retentionThreshold);
                const isFailed = evalResult.overallGwa === 5.0;
                const isPending = evalResult.statusText === 'PENDING';
                const isIncomplete = evalResult.overallGwa === null;

                const midtermStr = evalResult.midtermPercentage !== null
                  ? `${evalResult.midtermPercentage.toFixed(2)}%`
                  : evalResult.midtermStatus === 'pending'
                    ? 'Pending'
                    : evalResult.midtermReasons.length > 0
                      ? `Incomplete (${evalResult.midtermReasons[0]})`
                      : '—';
                const finalStr = evalResult.finalPercentage !== null
                  ? `${evalResult.finalPercentage.toFixed(2)}%`
                  : evalResult.finalStatus === 'pending'
                    ? 'Pending'
                    : evalResult.finalReasons.length > 0
                      ? `Incomplete (${evalResult.finalReasons[0]})`
                      : '—';
                const gwaStr = evalResult.overallGwa !== null
                  ? formatGrade(evalResult.overallGwa)
                  : evalResult.historicalGwa !== null
                    ? `Prior: ${formatGrade(evalResult.historicalGwa)} (Historical)`
                    : '—';
                const remarksStr = isFailed
                  ? 'RE-ENROLL'
                  : isFailsRetention
                    ? 'FAILS RETENTION'
                    : isPending
                      ? 'PENDING'
                      : isIncomplete
                        ? 'INCOMPLETE'
                        : 'PASS';

                return (
                  <tr key={student.id}>
                    <td className="id">{student.studentId}</td>
                    <td className="nm">{sheetName(student)}</td>
                    {isLectureLaboratoryMode && (
                      <>
                        <td className={printCellClass(formatComponentResultCell(evalResult.midtermComponents?.lecture, evalResult.midtermStatus))}>{formatComponentResultCell(evalResult.midtermComponents?.lecture, evalResult.midtermStatus)}</td>
                        <td className={printCellClass(formatComponentResultCell(evalResult.midtermComponents?.laboratory, evalResult.midtermStatus))}>{formatComponentResultCell(evalResult.midtermComponents?.laboratory, evalResult.midtermStatus)}</td>
                      </>
                    )}
                    <td className={printCellClass(midtermStr)}>{midtermStr}</td>
                    {isLectureLaboratoryMode && (
                      <>
                        <td className={printCellClass(formatComponentResultCell(evalResult.finalComponents?.lecture, evalResult.finalStatus))}>{formatComponentResultCell(evalResult.finalComponents?.lecture, evalResult.finalStatus)}</td>
                        <td className={printCellClass(formatComponentResultCell(evalResult.finalComponents?.laboratory, evalResult.finalStatus))}>{formatComponentResultCell(evalResult.finalComponents?.laboratory, evalResult.finalStatus)}</td>
                      </>
                    )}
                    <td className={printCellClass(finalStr)}>{finalStr}</td>
                    <td className={`grade ${printCellClass(gwaStr)}`}>{gwaStr}</td>
                    <td className={`l ${printCellClass(remarksStr)}`}>{remarksStr}</td>
                  </tr>
                );
              }

              // Legacy print row
              const evalResult = extractPeriodEvaluation(subj, computeRes, isPeriodMode);
              const isFailsRetention = subj && evalResult.overallGwa !== null && evalResult.overallGwa >= settings.retentionThreshold && evalResult.overallGwa < 5.0 && (evalResult.retentionState != null
                  ? evalResult.retentionState === 'remedial'
                  : evalResult.overallPercentage !== null && Number.isFinite(evalResult.overallPercentage)
                    && percentageToGWAExact(evalResult.overallPercentage) >= settings.retentionThreshold);
              const isFailed = subj && typeof subj.grade === 'number' && subj.grade === 5.0;
              const hasGrade = subj && typeof subj.grade === 'number' && subj.grade > 0;
              const remarksStr = !hasGrade ? 'UNCOMPUTED' : isFailed ? 'RE-ENROLL' : isFailsRetention ? 'FAILS RETENTION' : 'PASS';

              return (
                <tr key={student.id}>
                  <td className="id">{student.studentId}</td>
                  <td className="nm">{sheetName(student)}</td>
                  <td>{subj && typeof subj.components?.quizzes === 'number' ? `${subj.components.quizzes.toFixed(1)}%` : '—'}</td>
                  <td>{subj && typeof subj.components?.practicum === 'number' ? `${subj.components.practicum.toFixed(1)}%` : '—'}</td>
                  <td>{subj && typeof subj.components?.exams === 'number' ? `${subj.components.exams.toFixed(1)}%` : '—'}</td>
                  <td>{subj && typeof subj.components?.attendance === 'number' ? `${subj.components.attendance.toFixed(1)}%` : '—'}</td>
                  <td className="grade">{hasGrade ? formatGrade(subj.grade) : '—'}</td>
                  <td className={`l ${printCellClass(remarksStr)}`}>{remarksStr}</td>
                </tr>
              );
            });
        const needsLegend = isPeriodMode && isLectureLaboratoryMode && sortedSummaryStudents.some(student => {
          const subj = student.enrolledSubjects.find(sub => sub.code === selectedSubjectCode);
          const computeRes = subj?.enrollmentId ? computeResultsByEnrollment.get(String(subj.enrollmentId)) : null;
          const ev = extractPeriodEvaluation(subj, computeRes, isPeriodMode);
          return [
            formatComponentResultCell(ev.midtermComponents?.lecture, ev.midtermStatus),
            formatComponentResultCell(ev.midtermComponents?.laboratory, ev.midtermStatus),
            formatComponentResultCell(ev.finalComponents?.lecture, ev.finalStatus),
            formatComponentResultCell(ev.finalComponents?.laboratory, ev.finalStatus),
          ].includes('Unavailable (recompute required)');
        });
        return (
      <div className="print-only hidden bg-white text-slate-900 font-sans ps">
        <PrintStyle title={printTitle} running={`${printTitle} · ${selectedSubjectCode} · ${section} · S.Y. ${schoolYear}`} generated={generated} />
        <PrintHeader
          title={printTitle}
          sub={`${selectedSubjectCode}${activeSubjectName ? ` · ${activeSubjectName}` : ''}`}
          rows={[
            ['Section', section],
            ['Term', term],
            ['Faculty', user?.display_name ?? ''],
            ['Students', String(sortedSummaryStudents.length)],
            ['Date', generated],
          ]}
        />
        <table>
          <colgroup>{widths.map((w, i) => <col key={i} style={{ width: `${w}%` }} />)}</colgroup>
          <thead>
            {isPeriodMode ? (
              isLectureLaboratoryMode ? (
                <>
                  <tr>
                    <th className="l" rowSpan={2}>Student No.</th>
                    <th className="l" rowSpan={2}>Student Name</th>
                    <th className="band" scope="colgroup" colSpan={3}>Midterm</th>
                    <th className="band" scope="colgroup" colSpan={3}>Finals</th>
                    <th rowSpan={2}>Final Grade</th>
                    <th className="l" rowSpan={2}>Remarks</th>
                  </tr>
                  <tr>
                    <th scope="col" aria-label="Midterm Lecture %">Lecture %</th>
                    <th scope="col" aria-label="Midterm Laboratory %">Laboratory %</th>
                    <th scope="col" aria-label="Midterm %">Midterm %</th>
                    <th scope="col" aria-label="Finals Lecture %">Lecture %</th>
                    <th scope="col" aria-label="Finals Laboratory %">Laboratory %</th>
                    <th scope="col" aria-label="Finals %">Finals %</th>
                  </tr>
                </>
              ) : (
                <tr>
                  <th className="l">Student No.</th>
                  <th className="l">Student Name</th>
                  <th>Midterm %</th>
                  <th>Final %</th>
                  <th>Final Grade</th>
                  <th className="l">Remarks</th>
                </tr>
              )
            ) : (
              <tr>
                <th className="l">Student No.</th>
                <th className="l">Student Name</th>
                <th>Quizzes</th>
                <th>Practicum</th>
                <th>Exams</th>
                <th>Attendance</th>
                <th>Final Grade</th>
                <th className="l">Remarks</th>
              </tr>
            )}
          </thead>
          <tbody>{bodyRows}</tbody>
        </table>
        {needsLegend && <PrintLegend />}
        <PrintSignatures faculty={user?.display_name} seal />
      </div>
        );
      })()}

      {activeSubTab === 'import' && !selectedClassIsHistorical && selectedClass && (
        <GradeSheetImportPanel
          classId={selectedClass.id}
          classLabel={`${selectedClass.courseCode} - ${selectedClass.block}`}
          cls={{
            courseName: selectedClass.courseName,
            semester: selectedClass.semester,
            schoolYear: selectedClass.schoolYear,
          }}
          config={loadedConfig}
          configStatus={configLoading ? 'loading' : configError ? 'error' : loadedConfig ? 'configured' : 'unconfigured'}
          configError={configError ?? undefined}
          onRetryConfig={() => { if (currentOffering) void loadGradingConfig(currentOffering); }}
          onOpenWeights={() => setActiveSubTab('components')}
          assessments={assessments.filter(a => a.classId === selectedClass.id && a.status !== 'Archived')}
          scores={assessmentScores}
          students={activeStudents}
          onImport={async (plan) => {
            try {
              const res = await importGradeSheet(plan);
              await refreshAssessments();
              reloadClasses();
              showFeedback(`Imported ${res.scoresSaved} score(s).`, 'success');
            } catch (err: any) {
              showFeedback(err?.message || 'Could not import grade sheet scores.', 'error');
              throw err;
            }
          }}
        />
      )}

      <Modal
        isOpen={maxScoreToConfirm !== null}
        onClose={() => setMaxScoreToConfirm(null)}
        title="Confirm Maximum Score"
      >
        <div className="space-y-4 text-xs">
          <p className="text-slate-700 dark:text-slate-300">Maximum score is {maxScoreToConfirm} points. Is that right?</p>
          <div className="flex justify-end gap-2 pt-3 border-t dark:border-slate-800">
            <button
              type="button"
              onClick={() => setMaxScoreToConfirm(null)}
              className="px-4 py-2 rounded-xl border dark:border-slate-800 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-900"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                setMaxScoreToConfirm(null);
                void handleAssessmentSubmit(null, true);
              }}
              className="px-5 py-2 rounded-xl bg-clinical-600 hover:bg-clinical-700 text-white font-bold text-xs shadow-md"
            >
              Yes, save
            </button>
          </div>
        </div>
      </Modal>

      {/* ASSESSMENT ADD/EDIT MODAL */}
      <Modal
        isOpen={isAssessmentModalOpen}
        onClose={() => setIsAssessmentModalOpen(false)}
        title={editingAssessment ? 'Edit Assessment Spec' : 'Create New Assessment Activity'}
      >
        <form onSubmit={handleAssessmentSubmit} noValidate className="space-y-4">
          {!editingAssessment && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="assessment-use-preset" className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Use Preset
                </label>
                <button
                  type="button"
                  onClick={() => setIsPresetsModalOpen(true)}
                  className="text-xs font-semibold text-clinical-700 hover:text-clinical-800 dark:text-clinical-400 dark:hover:text-clinical-300 underline-offset-2 hover:underline"
                >
                  Manage presets
                </button>
              </div>
              {presetsStatus === 'loading' && assessmentPresets.length === 0 ? (
                <p role="status" className="text-xs text-slate-500 dark:text-slate-400">
                  Loading assessment presets...
                </p>
              ) : presetsStatus === 'error' ? (
                <div className="rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200 flex items-center justify-between gap-2">
                  <div className="flex items-start gap-2 min-w-0">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" aria-hidden="true" />
                    <span>Could not load assessment presets. Select Retry.</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void reloadPresets()}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-rose-700"
                  >
                    <RefreshCw className="h-3 w-3" aria-hidden="true" />
                    Retry
                  </button>
                </div>
              ) : assessmentPresets.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  No presets saved yet. Select Manage presets to create one.
                </p>
              ) : (
                <select
                  id="assessment-use-preset"
                  value={selectedPresetId}
                  onChange={(e) => handleApplyPreset(e.target.value)}
                  className="w-full min-w-0 pl-3.5 pr-9 truncate py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 text-xs focus:outline-none focus:ring-2 focus:ring-clinical-500"
                >
                  <option value="">Choose a preset (optional)</option>
                  {assessmentPresets.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {formatPresetOptionLabel(preset)}
                    </option>
                  ))}
                </select>
              )}
              {presetNotice && (
                <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-2.5 text-xs text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200 flex items-start gap-2">
                  <CheckCircle className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                  <span>{presetNotice}</span>
                </div>
              )}
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor="assessment-title" className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-500">
              Assessment Title / Activity Name
            </label>
            <input
              id="assessment-title"
              type="text"
              required
              maxLength={255}
              {...assessmentFieldAria('title')}
              placeholder="e.g. Molar Crown Prep quiz"
              value={assTitle}
              onChange={(e) => {
                const val = e.target.value;
                setAssTitle(val);
                setTitleSource(val.trim() === '' ? 'empty' : 'user');
              }}
              className={`w-full px-4 py-2.5 rounded-xl border text-slate-800 dark:text-slate-100 text-xs focus:outline-none focus:ring-2 focus:ring-clinical-500 ${assessmentFieldCls('title', 'dark:border-slate-800 bg-white dark:bg-slate-900')}`}
            />
            {assessmentFieldErr('title')}
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-500">
              Target Class / Section
            </label>
            {/* The class comes from the Active Section selector at the top of
                the page, so the page has a single place to choose a class. */}
            <div
              data-testid="assessment-target-class"
              className="w-full px-4 py-2.5 rounded-xl border dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 text-slate-700 dark:text-slate-200 text-xs font-semibold"
            >
              {[...availableClasses, ...(currentAssessmentOffering?.sections ?? [])].find(classItem => classItem.id === assClassId)?.csName
                || 'Choose a class with the Active Section selector at the top of the page.'}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="assessment-period" className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-500">
                Grading Period
              </label>
              <select
                id="assessment-period"
                value={assPeriod}
                onChange={(e) => handlePeriodChange(e.target.value as any)}
                className="w-full pl-4 pr-10 truncate py-2.5 rounded-xl border dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 text-xs focus:outline-none focus:ring-2 focus:ring-clinical-500"
              >
                <option value="Midterm">Midterm period</option>
                <option value="Final">Final period</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="assessment-category" className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-500">
                Category Type
              </label>
              {modalConfigStatus === 'loading' && (
                <div className="w-full px-4 py-2.5 rounded-xl border dark:border-slate-800 bg-slate-50 dark:bg-slate-900 text-slate-500 dark:text-slate-400 text-xs flex items-center gap-2">
                  <RefreshCw className="w-3.5 h-3.5 animate-spin text-clinical-600" />
                  <span>Loading grading categories...</span>
                </div>
              )}
              {modalConfigStatus === 'error' && (
                <div className="rounded-xl border p-3 text-xs border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200 space-y-2">
                  <div className="flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 text-rose-600 dark:text-rose-400 mt-0.5" />
                    <div className="flex-1 font-medium">{modalConfigError || 'Failed to resolve grading configuration.'}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const c = facultyClasses.find(x => x.id === assClassId);
                      const off = c ? getOfferingForClass(c) : currentAssessmentOffering;
                      if (off) loadModalConfigForOffering(off);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs"
                  >
                    <RefreshCw className="w-3 h-3" />
                    Retry loading configuration
                  </button>
                </div>
              )}
              {modalConfigStatus !== 'loading' && modalConfigStatus !== 'error' && (
                <div className="space-y-2">
                  {modalCategoryWarning && (
                    <div className="rounded-xl border p-3 text-xs border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200 flex items-start gap-3">
                      <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400 mt-0.5" />
                      <div>This assessment requires a valid grading category assignment configured in grade weights.</div>
                    </div>
                  )}
                  {!editingAssessment && presetCategoryMismatch && (
                    <div role="status" className="rounded-xl border p-3 text-xs border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200 flex items-start gap-3">
                      <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400 mt-0.5" aria-hidden="true" />
                      <div>{presetCategoryMismatch}</div>
                    </div>
                  )}
                  <select
                    id="assessment-category"
                    value={assGradingCategoryId || assType}
                    onChange={(e) => {
                      const selectedVal = e.target.value;
                      const found = modalEligibleCategories.find(c =>
                        String(c.id) === selectedVal || categoryOptionKey(c, assPeriod) === selectedVal
                      );
                      if (found) {
                        setAssGradingCategoryId(categoryOptionKey(found, assPeriod));
                        setAssType(found.name);
                      } else {
                        setAssGradingCategoryId('');
                        setAssType(selectedVal);
                      }
                      if (!transmutationLockedByPreset) {
                        if (!editingAssessment) setAssTransmutationEnabled(defaultTransmutationEnabled(found?.name ?? selectedVal));
                      }
                      setModalCategoryWarning(false);
                      setPresetCategoryMismatch(null);
                    }}
                    required
                    {...assessmentFieldAria('category')}
                    className={`w-full pl-4 pr-10 truncate py-2.5 rounded-xl border text-slate-800 dark:text-slate-100 text-xs focus:outline-none focus:ring-2 focus:ring-clinical-500 ${assessmentFieldCls('category', 'dark:border-slate-800 bg-white dark:bg-slate-900')}`}
                  >
                    <option value="">Select grading category</option>
                    {(() => {
                      const lectureCategories = modalEligibleCategories.filter(
                        c => (c.component ?? 'Lecture').toLowerCase() === 'lecture'
                      );
                      const labCategories = modalEligibleCategories.filter(
                        c => (c.component ?? '').toLowerCase() === 'laboratory' || (c.component ?? '').toLowerCase() === 'lab'
                      );
                      const otherCategories = modalEligibleCategories.filter(c => {
                        const comp = (c.component ?? '').toLowerCase();
                        return comp !== 'lecture' && comp !== 'laboratory' && comp !== 'lab' && comp !== '';
                      });

                      if (lectureCategories.length === 0 && labCategories.length === 0 && otherCategories.length === 0) {
                        return modalEligibleCategories.map(cat => (
                          <option key={categoryOptionKey(cat, assPeriod)} value={categoryOptionKey(cat, assPeriod)}>
                            {cat.component ? `${cat.component} · ` : ''}{cat.name} ({cat.weight}%)
                          </option>
                        ));
                      }

                      const allCategories = modalConfig?.categories ?? modalEligibleCategories;
                      const bothComponents = allCategories.some(c => c.component === 'Lecture') && allCategories.some(c => c.component === 'Laboratory');
                      return (
                        <>
                          {lectureCategories.length > 0 && (
                            <optgroup label="Lecture Categories">
                              {lectureCategories.map(cat => (
                                <option key={categoryOptionKey(cat, assPeriod)} value={categoryOptionKey(cat, assPeriod)}>
                                  {bothComponents ? 'Lecture · ' : ''}{cat.name} ({cat.weight}%)
                                </option>
                              ))}
                            </optgroup>
                          )}
                          {labCategories.length > 0 && (
                            <optgroup label="Laboratory Categories">
                              {labCategories.map(cat => (
                                <option key={categoryOptionKey(cat, assPeriod)} value={categoryOptionKey(cat, assPeriod)}>
                                  {bothComponents ? 'Laboratory · ' : ''}{cat.name} ({cat.weight}%)
                                </option>
                              ))}
                            </optgroup>
                          )}
                          {otherCategories.length > 0 && (
                            <optgroup label="Other Categories">
                              {otherCategories.map(cat => (
                                <option key={categoryOptionKey(cat, assPeriod)} value={categoryOptionKey(cat, assPeriod)}>
                                  {cat.name} ({cat.weight}%)
                                </option>
                              ))}
                            </optgroup>
                          )}
                        </>
                      );
                    })()}
                  </select>
                  {assessmentFieldErr('category')}
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="assessment-max-score" className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-500">
                Maximum Score (points)
              </label>
              <input
                id="assessment-max-score"
                type="number"
                min="1"
                required
                {...assessmentFieldAria('max-score')}
                placeholder="e.g. 50"
                value={assMaxScore}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === '') {
                    setAssMaxScore('');
                  } else {
                    const num = parseInt(val, 10);
                    setAssMaxScore(isNaN(num) ? '' : num);
                  }
                }}
                className={`w-full px-4 py-2.5 rounded-xl border text-slate-800 dark:text-slate-100 text-xs focus:outline-none focus:ring-2 focus:ring-clinical-500 ${assessmentFieldCls('max-score', 'dark:border-slate-800 bg-white dark:bg-slate-900')}`}
              />
              {assessmentFieldErr('max-score')}
            </div>

            <div className="space-y-1.5">
              <label htmlFor="assessment-due-date" className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-500">
                Due Date
              </label>
              <input
                id="assessment-due-date"
                type="date"
                value={assDueDate ?? ''}
                onChange={(e) => setAssDueDate(e.target.value)}
                className="w-full px-4 py-2.5 rounded-xl border dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 text-xs focus:outline-none"
              />
              <p className="text-[10px] text-slate-500 dark:text-slate-400">Optional. Leave blank for activities without a specific deadline.</p>
            </div>
          </div>

          {/* COLLAPSIBLE ATTENDANCE & TRANSMUTATION ACCORDION */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/40 overflow-hidden transition-all">
            <button
              type="button"
              onClick={() => setIsTransmutationSectionOpen(prev => !prev)}
              className="w-full p-3.5 flex items-center justify-between text-left hover:bg-slate-100/50 dark:hover:bg-slate-800/50 transition-colors"
            >
              <div className="flex items-center gap-2.5">
                <div className={`w-2 h-2 rounded-full ${assTransmutationEnabled ? 'bg-clinical-500 ring-2 ring-clinical-500/20' : 'bg-slate-300 dark:bg-slate-700'}`} />
                <div>
                  <div className="text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-2">
                    <span>Attendance Linking & Transmutation</span>
                    <span className="text-[10px] font-normal text-slate-500 dark:text-slate-400">(Optional)</span>
                    {assTransmutationEnabled ? (
                      <span className="px-2 py-0.5 rounded-full text-[9px] font-bold bg-clinical-50 dark:bg-clinical-950/40 dark:text-clinical-400 border border-clinical-200 dark:border-clinical-800">
                        Active
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-full text-[9px] font-medium bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-500">
                        Off
                      </span>
                    )}
                  </div>
                  <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">Apply (score ÷ maximum score) × 50 + 50, with optional attendance handling</p>
                </div>
              </div>
              <div className="flex items-center gap-1 text-slate-500 dark:text-slate-400">
                {isTransmutationSectionOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </div>
            </button>

            {isTransmutationSectionOpen && (
              <div className="p-4 pt-1 border-t border-slate-200 dark:border-slate-800 space-y-3">
                <label className="flex items-center justify-between gap-3 text-xs font-bold text-slate-700 dark:text-slate-200 pt-2 cursor-pointer">
                  <span>Enable attendance-linked transmutation</span>
                  <input
                    type="checkbox"
                    checked={assTransmutationEnabled}
                    onChange={(event) => {
                      setAssTransmutationEnabled(event.target.checked);
                      setTransmutationLockedByPreset(false);
                    }}
                    className="h-4 w-4 rounded border-slate-300 text-clinical-600 focus:ring-clinical-500 cursor-pointer"
                  />
                </label>
                {assTransmutationEnabled && (
                  <>
                    <p className="text-[10px] text-slate-500 dark:text-slate-400">
                      Preview: 0% raw → 50%, 50% raw → 75%, 100% raw → 100%. Absent → 0%.
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        Attendance Session Date (optional)
                        <select
                          value={assAttendanceDate}
                          onChange={(event) => {
                            const date = event.target.value;
                            const codes = attendanceSessionOptions.find(option => option.date === date)?.codes ?? [];
                            setAssAttendanceDate(date);
                            setAssAttendanceCode(codes.length === 1 ? codes[0] : '');
                          }}
                          className="mt-1.5 w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs"
                        >
                          <option value="">No link (attendance not considered)</option>
                          {attendanceSessionOptions.map(option => (
                            <option key={option.date} value={option.date}>{formatShortDate(option.date)}</option>
                          ))}
                        </select>
                      </label>
                      <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        Attendance Session Code (optional)
                        <select
                          value={assAttendanceCode}
                          onChange={(event) => setAssAttendanceCode(event.target.value)}
                          className="mt-1.5 w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs"
                        >
                          <option value="">No link (attendance not considered)</option>
                          {attendanceCodesForDate.map(code => <option key={code} value={code}>{code}</option>)}
                        </select>
                      </label>
                    </div>
                    <p className="text-[10px] text-slate-500 dark:text-slate-400">
                      💡 Without a linked session, the raw score is transmuted and attendance is not considered. With a linked session, a student is incomplete until the session ends; a student with no attendance record then counts as Absent (0%). You can link a session anytime later.
                    </p>
                  </>
                )}
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <label htmlFor="assessment-instructions" className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-500">
              Instructions
            </label>
            <textarea
              id="assessment-instructions"
              rows={2}
              placeholder="Instructions details..."
              value={assInstructions}
              onChange={(e) => setAssInstructions(e.target.value)}
              className="w-full px-4 py-2.5 rounded-xl border dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 text-xs focus:outline-none focus:ring-2 focus:ring-clinical-500 resize-none"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="assessment-remarks" className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-500">
                Remarks / Metadata
              </label>
              <input
                id="assessment-remarks"
                type="text"
                placeholder="Remarks..."
                value={assRemarks}
                onChange={(e) => setAssRemarks(e.target.value)}
                className="w-full px-4 py-2.5 rounded-xl border dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 text-xs focus:outline-none focus:ring-2 focus:ring-clinical-500"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="assessment-status" className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-500">
                Assessment Status
              </label>
              <select
                id="assessment-status"
                value={assStatus}
                onChange={(e) => setAssStatus(e.target.value as any)}
                className="w-full pl-4 pr-10 truncate py-2.5 rounded-xl border dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 text-xs focus:outline-none"
              >
                <option value="Active">Active / Open</option>
                <option value="Closed">Closed</option>
              </select>
            </div>
          </div>

          {!editingAssessment && isSavePresetOpen && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-3 space-y-2.5">
              <div className="space-y-1.5">
                <label htmlFor="save-as-preset-name" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Preset Name
                </label>
                <input
                  id="save-as-preset-name"
                  type="text"
                  maxLength={80}
                  value={savePresetName}
                  onChange={(e) => {
                    setSavePresetName(e.target.value);
                    if (savePresetError) setSavePresetError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.stopPropagation();
                      void handleSaveCurrentAsPreset();
                    }
                  }}
                  placeholder="e.g. Weekly lecture quiz"
                  aria-invalid={Boolean(savePresetError)}
                  aria-describedby={savePresetError ? 'save-as-preset-err' : undefined}
                  className={`w-full min-w-0 px-3.5 py-2 rounded-xl border text-xs text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-clinical-500 ${
                    savePresetError
                      ? 'border-rose-300 dark:border-rose-700 bg-rose-50/60 dark:bg-rose-950/30'
                      : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
                  }`}
                />
                {savePresetError && (
                  <p id="save-as-preset-err" role="alert" className="text-xs font-medium text-rose-600 dark:text-rose-400">
                    {savePresetError}
                  </p>
                )}
              </div>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsSavePresetOpen(false);
                    setSavePresetName('');
                    setSavePresetError(null);
                  }}
                  disabled={savingCurrentAsPreset}
                  className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveCurrentAsPreset()}
                  disabled={savingCurrentAsPreset}
                  className="px-3.5 py-1.5 rounded-xl bg-clinical-600 hover:bg-clinical-700 text-white text-xs font-semibold shadow-sm disabled:opacity-50"
                >
                  {savingCurrentAsPreset ? 'Saving...' : 'Save preset'}
                </button>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-3">
            <div>
              {!editingAssessment && (
                <button
                  type="button"
                  onClick={() => {
                    setIsSavePresetOpen((prev) => !prev);
                    setSavePresetError(null);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 font-semibold text-xs hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                >
                  <Bookmark className="w-3.5 h-3.5" aria-hidden="true" />
                  Save as preset
                </button>
              )}
            </div>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => setIsAssessmentModalOpen(false)}
                className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 dark:text-slate-400 font-semibold text-xs hover:bg-slate-100 dark:hover:bg-slate-900 transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={
                  modalConfigStatus === 'loading' ||
                  modalConfigStatus === 'error'
                }
                className="px-4 py-2.5 rounded-xl bg-clinical-600 hover:bg-clinical-700 disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold text-xs shadow-md"
              >
                Confirm assessment
              </button>
            </div>
          </div>
        </form>
      </Modal>

      <AssessmentPresetsModal
        isOpen={isPresetsModalOpen}
        onClose={() => setIsPresetsModalOpen(false)}
        presets={assessmentPresets}
        status={presetsStatus}
        error={presetsError}
        onRetry={() => void reloadPresets()}
        onPresetsChange={setAssessmentPresets}
        onPresetDeleted={(deletedId) => {
          if (selectedPresetId === deletedId) {
            setSelectedPresetId('');
            setPresetNotice(null);
          }
        }}
      />

    </div>
  );
};
