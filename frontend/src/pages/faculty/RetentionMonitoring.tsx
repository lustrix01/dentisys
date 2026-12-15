import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useIsPhone } from '../../hooks/useIsPhone';
import { CalendarDays, CheckCircle2, ChevronRight, Info, Plus, Search, Calculator, Filter, Send } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { Card } from '../../components/Card';
import { useAuth } from '../../context/AuthContext';
import { readSharedFilters, sharedYearForPage, writeSharedClass, writeSharedCourse, writeSharedSchoolYear } from '../../utils/sharedFilters';
import { Modal } from '../../components/Modal';
import Tabs from '../../components/Tabs';
import { requestConfirmation, showFeedback } from '../../components/FeedbackCenter';
import {
  getFacultyRetentionApi,
  getFacultyClassesApi,
  saveFacultyRemedialApi,
  saveFacultyCostRecoveryApi,
} from '../../services/apiClient';
import { SortableHeader, ariaSort, comparePersonNames, compareValues, type SortState } from '../../components/SortableHeader';
import { formatShortDate } from '../../utils/sessionDate';
import { formatSchoolYear } from '../../utils/schoolYear';
import { formatClassFilterOption } from '../../utils/classSectionLabel';
import { formatGrade, percentageToGWA } from '../../utils/gradeHelper';
import { manilaDayKey } from '../../services/auditService';
import type {
  FacultyClassItem,
  FacultyRetentionRecord,
  FacultyRetentionState,
} from '../../services/apiClient';
import GradeValue from '../../components/GradeValue';
import { watchlistStatusText } from '../../utils/reportWorkbook';
import { sheetName } from '../../utils/officialGradeSheetExport';
import { NamesToggle, StudentName } from '../../components/NamePrivacyToggle';

type RemedialStage =
  | 'none'
  | 'attempt_1_pending'
  | 'attempt_2_available'
  | 'attempt_2_pending'
  | 'passed'
  | 'cost_recovery_required'
  | 'cost_recovery_passed'
  | 'cost_recovery_failed'
  | 'legacy_unclassified';

type RemedialAttemptStatus = 'pending' | 'passed' | 'failed';

interface RemedialAttemptView {
  attemptNumber: 1 | 2;
  scheduledDate: string | null;
  percentage: number | null;
  status: RemedialAttemptStatus | null;
  notes: string | null;
  updatedAt: string | null;
  completedAt: string | null;
}

interface RemedialProgressionView {
  stage: RemedialStage;
  attempts: RemedialAttemptView[];
  passedAttempt: 1 | 2 | null;
  legacyUnclassified: boolean;
  costRecoveryGrade?: number | null;
  costRecoveryRecordedAt?: string | null;
  /** When the student was cleared: a passing attempt or a passing cost recovery. */
  clearedAt?: string | null;
}

interface RetentionRemedialRow {
  record: FacultyRetentionRecord;
  progression: RemedialProgressionView;
}

type AllowedAttempt = 1 | 2;
type RemedialDisplayStatus = RemedialAttemptStatus | 'available' | 'not_started';

type Notification = {
  type: 'success' | 'info';
  message: string;
  noticeEnrollmentId?: string;
};

const isPersistedText = (value: string | null | undefined): value is string => (
  typeof value === 'string' && value.trim().length > 0
);

const isFiniteNumber = (value: number | null | undefined): value is number => (
  typeof value === 'number' && Number.isFinite(value)
);

// Server-authoritative rule: complete Midterm, no final grade or remedial record, grade 2.5 or worse.
const isMidtermAtRisk = (record: FacultyRetentionRecord): boolean => record.midtermAtRisk === true;

const hasPersistedIdentifiers = (record: FacultyRetentionRecord): boolean => (
  isPersistedText(record.enrollmentId)
  && isPersistedText(record.studentId)
  && isPersistedText(record.classId)
);

const textOrUnavailable = (value: string | null | undefined, label: string): string => (
  isPersistedText(value) ? value : label
);

/** The Student name of a list row: `SURNAME, First Middle Suffix` (UI-001), or null when the record has no name. */
const listName = (record: FacultyRetentionRecord): string | null => (
  isPersistedText(record.studentName) ? sheetName({ ...record, name: record.studentName }) : null
);

/** A Student name drawn through StudentName (hidden until Show names), or the fallback text when there is no name. */
const nameNode = (name: string | null | undefined, fallback: string | null = null, inline = false, studentKey?: string): React.ReactNode => (
  isPersistedText(name) ? <StudentName name={name} inline={inline} studentKey={studentKey} /> : fallback
);
const listNameNode = (record: FacultyRetentionRecord, fallback: string | null = null): React.ReactNode => nameNode(listName(record), fallback, false, String(record.studentId));

const isRecordValue = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
);

const hasRemedialShape = (value: unknown): value is Record<string, unknown> => (
  isRecordValue(value)
);

const legacyEvidenceLabel = (value: unknown): string | null => {
  if (!hasRemedialShape(value)) return null;
  const row = { remedial: value };
  const existing = {
    examDate: typeof value.examDate === 'string' ? value.examDate : '',
    dueDate: typeof value.dueDate === 'string' ? value.dueDate : '',
  };
  const hasLegacyDates = existing.examDate.trim().length > 0 || existing.dueDate.trim().length > 0;
  const legacyPending = row.remedial.status === 'pending';
  return hasLegacyDates || legacyPending ? 'Outcome unavailable pending reconciliation.' : null;
};

const REMEDIAL_STAGES: RemedialStage[] = [
  'none',
  'attempt_1_pending',
  'attempt_2_available',
  'attempt_2_pending',
  'passed',
  'cost_recovery_required',
  'cost_recovery_passed',
  'cost_recovery_failed',
  'legacy_unclassified',
];

const readRemedialStage = (value: unknown): RemedialStage | null => (
  typeof value === 'string' && REMEDIAL_STAGES.includes(value as RemedialStage)
    ? value as RemedialStage
    : null
);

const readAttemptNumber = (value: unknown): AllowedAttempt | null => (
  value === 1 || value === 2 || value === '1' || value === '2'
    ? Number(value) as AllowedAttempt
    : null
);

const readAttemptStatus = (value: unknown): RemedialAttemptStatus | null => (
  value === 'pending' || value === 'passed' || value === 'failed'
    ? value
    : null
);

const readAttempt = (value: unknown): RemedialAttemptView | null => {
  if (!isRecordValue(value)) return null;
  const attemptNumber = readAttemptNumber(value.attemptNumber ?? value.attempt_number);
  if (!attemptNumber) return null;

  const rawDate = value.scheduledDate ?? value.scheduled_date;
  const percentage = typeof value.percentage === 'number' && Number.isFinite(value.percentage)
    ? value.percentage
    : null;
  return {
    attemptNumber,
    scheduledDate: typeof rawDate === 'string' && rawDate.trim().length > 0 ? rawDate : null,
    percentage,
    status: readAttemptStatus(value.outcome ?? value.status),
    notes: typeof value.notes === 'string' && value.notes.trim().length > 0 ? value.notes : null,
    updatedAt: typeof value.updatedAt === 'string' && value.updatedAt.length > 0 ? value.updatedAt : null,
    completedAt: typeof value.completedAt === 'string' && value.completedAt.length > 0 ? value.completedAt : null,
  };
};

// Timestamps arrive as 'YYYY-MM-DD HH:MM:SS.ffffff'; the T form parses in every browser.
// Server timestamps are UTC without a zone; show the Manila day in the same YYYY-MM-DD form as the scheduled date.
const sortRowsBy = <T,>(rows: T[], sort: SortState<string>, getters: Record<string, (row: T) => unknown>): T[] => {
  const get = getters[sort.key];
  return get ? [...rows].sort((a, b) => compareValues(get(a), get(b), sort.dir)) : rows;
};

const formatRecordDate = (value: string): string => {
  const date = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(' ', 'T')}Z`);
  return Number.isNaN(date.getTime()) ? value : manilaDayKey(date);
};

const readRemedialProgression = (record: FacultyRetentionRecord): RemedialProgressionView => {
  const source = record as unknown as { remedialProgression?: unknown; remedial?: unknown };
  const rawProgression = source.remedialProgression
    ?? (isRecordValue(source.remedial) && 'stage' in source.remedial ? source.remedial : null);

  if (isRecordValue(rawProgression)) {
    const declaredStage = readRemedialStage(rawProgression.stage);
    const rawLegacyUnclassified = rawProgression.legacyUnclassified === true
      || rawProgression.legacy_unclassified === true;
    const stage = rawLegacyUnclassified ? 'legacy_unclassified' : (declaredStage ?? 'legacy_unclassified');
    const attempts = Array.isArray(rawProgression.attempts)
      ? rawProgression.attempts.map(readAttempt).filter((attempt): attempt is RemedialAttemptView => attempt !== null)
      : [];
    const passedAttempt = readAttemptNumber(rawProgression.passedAttempt ?? rawProgression.passed_attempt);
    const legacyUnclassified = rawLegacyUnclassified || stage === 'legacy_unclassified';
    const rawCost = rawProgression.costRecovery;
    const costRecoveryGrade = isRecordValue(rawCost) && typeof rawCost.finalGrade === 'number' ? rawCost.finalGrade : null;
    const costRecoveryRecordedAt = isRecordValue(rawCost) && typeof rawCost.recordedAt === 'string' && rawCost.recordedAt.length > 0 ? rawCost.recordedAt : null;
    const clearedAt = stage === 'cost_recovery_passed' && isRecordValue(rawCost) && typeof rawCost.recordedAt === 'string'
      ? rawCost.recordedAt
      : stage === 'passed' ? (attempts.find(attempt => attempt.attemptNumber === passedAttempt)?.updatedAt ?? null) : null;
    return { stage, attempts, passedAttempt, legacyUnclassified, costRecoveryGrade, costRecoveryRecordedAt, clearedAt };
  }

  // A legacy current-state JSON blob is deliberately not interpreted as an attempt.
  // The server must classify it before Faculty can write a new progression.
  if (hasRemedialShape(source.remedial) && Object.keys(source.remedial).length > 0) {
    return { stage: 'legacy_unclassified', attempts: [], passedAttempt: null, legacyUnclassified: true };
  }
  return { stage: 'none', attempts: [], passedAttempt: null, legacyUnclassified: false };
};

const allowedAttemptNumbers = (progression: RemedialProgressionView): AllowedAttempt[] => {
  if (progression.stage === 'none') return [1];
  if (progression.stage === 'attempt_2_available') return [2];
  return [];
};

const pendingAttemptNumber = (progression: RemedialProgressionView): AllowedAttempt | null => {
  if (progression.stage === 'attempt_1_pending') return 1;
  if (progression.stage === 'attempt_2_pending') return 2;
  return null;
};

// Remedial exams are scheduled for today or later (Asia/Manila); the server re-checks.
const manilaToday = (): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());

const canScheduleRecord = (record: FacultyRetentionRecord): boolean => (
  hasPersistedIdentifiers(record)
  && record.state !== 'archived'
  // Older servers omit the flag; only an explicit false hides the student.
  && record.remedialEligible !== false
  && isPersistedText(record.subjectCode)
  && allowedAttemptNumbers(readRemedialProgression(record)).length > 0
);

const stageLabel = (stage: RemedialStage): string => {
  switch (stage) {
    case 'none': return 'No remedial attempt assigned';
    case 'attempt_1_pending': return 'Attempt 1 pending';
    case 'attempt_2_available': return 'Attempt 2 available';
    case 'attempt_2_pending': return 'Attempt 2 pending';
    case 'passed': return 'Cleared (passed remedial)';
    case 'cost_recovery_required': return 'Cost recovery required';
    case 'cost_recovery_passed': return 'Cleared (passed cost recovery)';
    case 'cost_recovery_failed': return 'Failed (did not pass cost recovery)';
    case 'legacy_unclassified': return 'Legacy / unclassified';
    default: return 'Progression unavailable';
  }
};

const attemptStatus = (
  progression: RemedialProgressionView,
  attemptNumber: AllowedAttempt,
): RemedialDisplayStatus => {
  const attempt = progression.attempts.find(item => item.attemptNumber === attemptNumber);
  if (attempt?.status) return attempt.status;
  if (progression.stage === 'attempt_1_pending' && attemptNumber === 1) return 'pending';
  if (progression.stage === 'attempt_2_available' && attemptNumber === 1) return 'failed';
  if (progression.stage === 'attempt_2_pending') return attemptNumber === 1 ? 'failed' : 'pending';
  if (progression.stage === 'passed') return progression.passedAttempt === attemptNumber ? 'passed' : attemptNumber < (progression.passedAttempt ?? 2) ? 'failed' : 'not_started';
  if (progression.stage === 'cost_recovery_required' || progression.stage === 'cost_recovery_passed' || progression.stage === 'cost_recovery_failed') return 'failed';
  if (progression.stage === 'attempt_2_available' && attemptNumber === 2) return 'available';
  return 'not_started';
};

const attemptStatusLabel = (status: RemedialDisplayStatus): string => {
  switch (status) {
    case 'pending': return 'Pending';
    case 'passed': return 'Passed';
    case 'failed': return 'Failed';
    case 'available': return 'Available';
    case 'not_started': return 'Not started';
    default: return 'Unavailable';
  }
};

const retentionStateLabel = (state: FacultyRetentionState): string => {
  switch (state) {
    case 'active': return 'Active';
    case 'remedial': return 'Remedial';
    case 'irregular_reenrollment': return 'Failed';
    case 'cleared': return 'Cleared';
    case 'archived': return 'Archived';
    default: return 'Unavailable';
  }
};

const statusBadgeClasses = (state: FacultyRetentionState): string => {
  switch (state) {
    case 'remedial': return 'bg-accent-50 text-accent-700 dark:bg-accent-950/40 dark:text-accent-300 border border-accent-200/60';
    case 'irregular_reenrollment': return 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 border border-rose-200/60';
    case 'active': return 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200/60';
    case 'cleared': return 'bg-teal-50 text-teal-700 dark:bg-teal-950/40 dark:text-teal-300 border border-teal-200/60';
    case 'archived': return 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400 border border-slate-200 dark:border-slate-700';
    default: return 'bg-slate-100 text-slate-500 border border-slate-200';
  }
};

export const RetentionMonitoring: React.FC = () => {
  const isPhone = useIsPhone();
  const navigate = useNavigate();
  const { user } = useAuth();
  const sharedUserId = user?.user_id;
  const [retentionRecords, setRetentionRecords] = useState<FacultyRetentionRecord[]>([]);
  const [facultyClasses, setFacultyClasses] = useState<FacultyClassItem[]>([]);
  const [serverUnpublishedMidtermCount, setServerUnpublishedMidtermCount] = useState<number | undefined>(undefined);
  const [serverUnsubmittedFinalCount, setServerUnsubmittedFinalCount] = useState<number | undefined>(undefined);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notification, setNotificationState] = useState<Notification | null>(null);
  // Also raise the corner notice: the banner is off-screen when the page is scrolled.
  const setNotification = (n: Notification | null) => {
    setNotificationState(n);
    if (n) showFeedback(n.message, n.type);
  };
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [selectedClassId, setSelectedClassId] = useState('all');
  const [selectedSubjectCode, setSelectedSubjectCode] = useState('all');
  const [selectedSchoolYear, setSelectedSchoolYear] = useState('all');
  const [currentSchoolYear, setCurrentSchoolYear] = useState('');
  const syInitializedRef = useRef(false);
  const [activeTab, setActiveTab] = useState<'watchlist' | 'midterm' | 'remedials'>('watchlist');
  const [searchQuery, setSearchQuery] = useState('');
  const [showAtRiskOnly, setShowAtRiskOnly] = useState(true);
  const [midSort, setMidSort] = useState<SortState<'default' | 'student' | 'grade'>>({ key: 'student', dir: 'asc' });
  const [watchSort, setWatchSort] = useState<SortState<'default' | 'student' | 'grade' | 'state'>>({ key: 'student', dir: 'asc' });
  const [remSort, setRemSort] = useState<SortState<'default' | 'student' | 'stage'>>({ key: 'student', dir: 'asc' });

  const [isScheduleOpen, setIsScheduleOpen] = useState(false);
  const [selectedScheduleEnrollmentId, setSelectedScheduleEnrollmentId] = useState('');
  const [scheduleAttempt, setScheduleAttempt] = useState<AllowedAttempt>(1);
  const [scheduleDate, setScheduleDate] = useState('');
  const [scheduleNotes, setScheduleNotes] = useState('');
  const [resolveNotes, setResolveNotes] = useState('');

  const [selectedResolveEnrollmentId, setSelectedResolveEnrollmentId] = useState<string | null>(null);
  const [resolveAttemptNumber, setResolveAttemptNumber] = useState<AllowedAttempt | null>(null);
  const [remedialScore, setRemedialScore] = useState('');
  const [resolveOutcome, setResolveOutcome] = useState<'pass' | 'fail' | null>(null);
  const [reattemptDate, setReattemptDate] = useState('');
  const hasValidRemedialScore = remedialScore.trim() !== ''
    && Number.isFinite(Number(remedialScore))
    && Number(remedialScore) >= 0
    && Number(remedialScore) <= 100;

  const [selectedPolicyRecord, setSelectedPolicyRecord] = useState<FacultyRetentionRecord | null>(null);
  const [isPolicyOpen, setIsPolicyOpen] = useState(false);

  const refreshRetention = useCallback(async (): Promise<boolean> => {
    setIsLoading(true);
    try {
      const response = await getFacultyRetentionApi();
      const records = Array.isArray(response.retention) ? response.retention : [];
      setRetentionRecords(records);
      setServerUnpublishedMidtermCount(response.unpublishedMidtermClassCount);
      setServerUnsubmittedFinalCount(response.unsubmittedFinalClassCount);
      const curSy = response.currentSchoolYear || '';
      setCurrentSchoolYear(curSy);
      if (!syInitializedRef.current) {
        // 14.10: start on the school year and class or course chosen on another page, when this page has them.
        const shared = readSharedFilters(sharedUserId);
        const sharedYear = sharedYearForPage(shared, {
          years: records.map(r => r.schoolYear).filter(Boolean) as string[],
          currentYear: curSy,
          allowAll: true,
        });
        let startYear: string | null = sharedYear;
        if (sharedYear) {
          setSelectedSchoolYear(sharedYear);
        } else if (curSy) {
          setSelectedSchoolYear(curSy);
          startYear = curSy;
        } else if (records.length > 0) {
          const syOptions = Array.from(new Set(records.map(r => r.schoolYear).filter(Boolean))).sort().reverse();
          if (syOptions.length > 0) {
            setSelectedSchoolYear(syOptions[0] as string);
            startYear = syOptions[0] as string;
          }
        }
        const inYear = (r: FacultyRetentionRecord) => !startYear || startYear === 'all' || r.schoolYear === startYear;
        if (shared.classId && shared.classId !== 'all' && records.some(r => inYear(r) && r.classId === shared.classId)) {
          setSelectedClassId(shared.classId);
        } else if (shared.courseCode && shared.courseCode !== 'all' && records.some(r => inYear(r) && r.subjectCode === shared.courseCode)) {
          setSelectedSubjectCode(shared.courseCode);
        }
        syInitializedRef.current = true;
      }
      setLoadError(null);
      return true;
    } catch (requestError) {
      setRetentionRecords([]);
      setLoadError(requestError instanceof Error ? requestError.message : 'Authoritative retention data is unavailable.');
      return false;
    } finally {
      setIsLoading(false);
    }
  }, [sharedUserId]);

  useEffect(() => {
    void refreshRetention();
    void getFacultyClassesApi().then(response => {
      setFacultyClasses(Array.isArray(response.classes) ? response.classes : []);
    }).catch(() => setFacultyClasses([]));
  }, [refreshRetention]);

  const usableRecords = useMemo(
    () => retentionRecords.filter(hasPersistedIdentifiers),
    [retentionRecords],
  );

  const unavailableRecordCount = retentionRecords.length - usableRecords.length;

  const availableSchoolYears = useMemo(() => {
    const years = new Set<string>();
    if (currentSchoolYear) years.add(currentSchoolYear);
    usableRecords.forEach(record => {
      if (record.schoolYear) years.add(record.schoolYear);
    });
    return Array.from(years).sort((a, b) => b.localeCompare(a));
  }, [usableRecords, currentSchoolYear]);

  const recordsForSchoolYear = useMemo(() => {
    if (selectedSchoolYear === 'all') return usableRecords;
    return usableRecords.filter(record => record.schoolYear === selectedSchoolYear);
  }, [usableRecords, selectedSchoolYear]);

  const classesById = useMemo(() => {
    const map = new Map<string, FacultyClassItem>();
    facultyClasses.forEach(classItem => {
      map.set(String(classItem.id), classItem);
      map.set(String(classItem.csId), classItem);
    });
    return map;
  }, [facultyClasses]);

  const currentActiveClasses = useMemo(() => (
    facultyClasses.filter(c =>
      c.isCurrentSchoolYear !== false
      && !c.isHistorical
      && c.archiveReason !== 'cancelled'
      && c.archiveReason !== 'mistake'
      && !c.isArchived
      && (c.status || '').toLowerCase() === 'active'
    )
  ), [facultyClasses]);

  const unpublishedMidtermClassCount = serverUnpublishedMidtermCount
    ?? currentActiveClasses.filter(c => !c.gradesSubmitted && !c.midtermPublished).length;
  const unsubmittedFinalClassCount = serverUnsubmittedFinalCount
    ?? currentActiveClasses.filter(c => !c.gradesSubmitted).length;
  const isCurrentOrAllSchoolYear = !currentSchoolYear || selectedSchoolYear === 'all' || selectedSchoolYear === currentSchoolYear;

  const remedialWriteBlockedReason = useCallback((record: FacultyRetentionRecord): string | null => {
    const cls = classesById.get(String(record.classId));
    if (record.gradesSubmitted === false || cls?.gradesSubmitted === false) {
      return 'Submit the class grades in Grade Computation before recording a remedial result.';
    }
    if (record.hasOpenGradeChange === true || cls?.gradeChangeStatus === 'draft' || cls?.gradeChangeStatus === 'pending') {
      return 'Finish or discard the open grade change before recording a remedial result.';
    }
    return null;
  }, [classesById]);

  const classFilterLabel = useCallback((record: FacultyRetentionRecord) => {
    const classItem = classesById.get(String(record.classId));
    const courseCode = isPersistedText(record.subjectCode) ? record.subjectCode : classItem?.courseCode || 'Course';
    const courseTitle = classItem?.courseTitle || classItem?.courseName || courseCode;
    const section = classItem?.csName || classItem?.block || (isPersistedText(record.className) ? record.className : `Class (${record.classId})`);
    return formatClassFilterOption(courseCode, section, courseTitle);
  }, [classesById]);

  const subjectOptions = useMemo(() => (
    Array.from(new Set(
      recordsForSchoolYear
        .map(record => record.subjectCode)
        .filter(isPersistedText),
    )).sort((left, right) => left.localeCompare(right))
  ), [recordsForSchoolYear]);

  const classOptions = useMemo(() => {
    const labels = new Map<string, string>();
    recordsForSchoolYear.forEach(record => {
      if (!labels.has(record.classId)) {
        labels.set(
          record.classId,
          classFilterLabel(record),
        );
      }
    });
    return Array.from(labels.entries()).sort(([left], [right]) => left.localeCompare(right));
  }, [classFilterLabel, recordsForSchoolYear]);

  const subjectGroupedClasses = useMemo(() => {
    const groups = new Map<string, { courseTitle: string; classes: Array<{ classId: string; label: string }> }>();
    const seenClasses = new Set<string>();

    recordsForSchoolYear.forEach(record => {
      if (seenClasses.has(record.classId)) return;
      seenClasses.add(record.classId);

      const subj = isPersistedText(record.subjectCode) ? record.subjectCode : 'Other Subjects';
      if (!groups.has(subj)) {
        const classItem = classesById.get(String(record.classId));
        groups.set(subj, { courseTitle: classItem?.courseTitle || classItem?.courseName || subj, classes: [] });
      }
      const label = classFilterLabel(record);
      groups.get(subj)!.classes.push({ classId: record.classId, label });
    });

    return Array.from(groups.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([subjectCode, group]) => ({
        subjectCode,
        courseTitle: group.courseTitle,
        classes: group.classes.sort((a, b) => a.label.localeCompare(b.label)),
      }));
  }, [classFilterLabel, classesById, recordsForSchoolYear]);

  const mixedFilterValue = useMemo(() => {
    if (selectedClassId !== 'all') return `class:${selectedClassId}`;
    if (selectedSubjectCode !== 'all') return `subject:${selectedSubjectCode}`;
    return 'all';
  }, [selectedClassId, selectedSubjectCode]);

  const handleMixedFilterChange = (val: string) => {
    if (val === 'all') {
      setSelectedSubjectCode('all');
      setSelectedClassId('all');
      writeSharedCourse(sharedUserId, 'all');
    } else if (val.startsWith('subject:')) {
      setSelectedSubjectCode(val.replace('subject:', ''));
      setSelectedClassId('all');
      writeSharedCourse(sharedUserId, val.replace('subject:', ''));
    } else if (val.startsWith('class:')) {
      const cid = val.replace('class:', '');
      setSelectedClassId(cid);
      setSelectedSubjectCode('all');
      const record = retentionRecords.find(r => r.classId === cid);
      writeSharedClass(sharedUserId, { id: cid, courseCode: record?.subjectCode ?? '', schoolYear: record?.schoolYear });
    }
  };

  const selectedClassName = useMemo(() => {
    if (selectedClassId === 'all') return '';
    return classOptions.find(([id]) => id === selectedClassId)?.[1] || '';
  }, [selectedClassId, classOptions]);

  useEffect(() => {
    if (selectedClassId !== 'all') {
      const exists = classOptions.some(([cid]) => cid === selectedClassId);
      if (!exists) setSelectedClassId('all');
    }
  }, [classOptions, selectedClassId]);

  useEffect(() => {
    if (selectedSubjectCode !== 'all') {
      const exists = subjectOptions.includes(selectedSubjectCode);
      if (!exists) setSelectedSubjectCode('all');
    }
  }, [subjectOptions, selectedSubjectCode]);

  const filteredRecords = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return usableRecords.filter(record => {
      if (selectedSchoolYear !== 'all' && record.schoolYear !== selectedSchoolYear) return false;
      if (selectedClassId !== 'all' && record.classId !== selectedClassId) return false;
      if (selectedSubjectCode !== 'all' && record.subjectCode !== selectedSubjectCode) return false;
      if (query.length === 0) return true;

      return [
        record.studentName,
        listName(record),
        record.studentNumber,
        record.className,
        record.subjectCode,
        record.enrollmentId,
      ].some(value => isPersistedText(value) && value.toLowerCase().includes(query));
    });
  }, [searchQuery, selectedSchoolYear, selectedClassId, selectedSubjectCode, usableRecords]);

  const watchlistRecords = useMemo(
    () => filteredRecords.filter(record => record.state !== 'active' && record.state !== 'cleared'),
    [filteredRecords],
  );

  const atRiskMidtermCount = useMemo(() => {
    return filteredRecords.filter(isMidtermAtRisk).length;
  }, [filteredRecords]);

  const midtermDisplayRecords = useMemo(() => {
    const computedRecords = filteredRecords.filter(
      record => record.midtermComplete === true
        && isFiniteNumber(record.midtermPercentage)
        && !isFiniteNumber(record.gwa)
        && readRemedialProgression(record).stage === 'none'
    );
    if (!showAtRiskOnly) return computedRecords;
    return computedRecords.filter(isMidtermAtRisk);
  }, [filteredRecords, showAtRiskOnly]);

  const currentAttentionStudents = useMemo(() => new Set(usableRecords.filter(record => record.schoolYear === currentSchoolYear
    && record.state === 'remedial').map(record => record.studentId)).size, [usableRecords, currentSchoolYear]);
  const visibleStudentCount = useMemo(() => new Set(filteredRecords.map(record => record.studentId)).size, [filteredRecords]);

  const remedialRows = useMemo<RetentionRemedialRow[]>(() => {
    const rows: RetentionRemedialRow[] = [];
    filteredRecords.forEach(record => {
      const progression = readRemedialProgression(record);
      if (progression.stage !== 'none') rows.push({ record, progression });
    });
    return rows;
  }, [filteredRecords]);

  const sortedMidterm = midSort.key === 'student'
    ? [...midtermDisplayRecords].sort((a, b) => comparePersonNames(a, b, midSort.dir))
    : sortRowsBy(midtermDisplayRecords, midSort, { grade: r => r.midtermPercentage });
  const sortedWatchlist = watchSort.key === 'student'
    ? [...watchlistRecords].sort((a, b) => comparePersonNames(a, b, watchSort.dir))
    : sortRowsBy(watchlistRecords, watchSort, { grade: r => r.gwa, state: r => r.state });
  const sortedRemedials = remSort.key === 'student'
    ? [...remedialRows].sort((a, b) => comparePersonNames(a.record, b.record, remSort.dir))
    : sortRowsBy(remedialRows, remSort, { stage: r => r.progression.stage });


  const selectedScheduleRecord = useMemo(
    () => usableRecords.find(record => record.enrollmentId === selectedScheduleEnrollmentId) ?? null,
    [selectedScheduleEnrollmentId, usableRecords],
  );

  const selectedResolveRecord = useMemo(
    () => usableRecords.find(record => record.enrollmentId === selectedResolveEnrollmentId) ?? null,
    [selectedResolveEnrollmentId, usableRecords],
  );

  const selectedScheduleProgression = selectedScheduleRecord
    ? readRemedialProgression(selectedScheduleRecord)
    : null;

  const selectedResolveProgression = selectedResolveRecord
    ? readRemedialProgression(selectedResolveRecord)
    : null;

  const selectedPolicyProgression = selectedPolicyRecord
    ? readRemedialProgression(selectedPolicyRecord)
    : null;

  const pendingExams = remedialRows.filter(row => (
    row.progression.stage === 'attempt_1_pending' || row.progression.stage === 'attempt_2_pending'
  )).length;

  // Past school-year classes are view-only; the server rejects these writes too.
  const isPastYearRecord = (record: FacultyRetentionRecord): boolean => (
    currentSchoolYear !== '' && Boolean(record.schoolYear) && record.schoolYear !== currentSchoolYear
  );
  const selectedClassIsPastYear = selectedClassId !== 'all'
    && usableRecords.some(record => record.classId === selectedClassId && isPastYearRecord(record));

  const openSchedule = (record: FacultyRetentionRecord) => {
    const blocked = remedialWriteBlockedReason(record);
    if (blocked) {
      showFeedback(blocked, 'info');
      return;
    }
    if (isPastYearRecord(record)) {
      showFeedback('Past school-year classes are view-only.', 'info');
      return;
    }
    if (!canScheduleRecord(record)) {
      showFeedback('Scheduling is unavailable for this enrollment.', 'info');
      return;
    }
    const candidate = record;
    setSelectedScheduleEnrollmentId(candidate.enrollmentId);
    const allowedAttempts = allowedAttemptNumbers(readRemedialProgression(candidate));
    setScheduleAttempt(allowedAttempts[0] ?? 1);
    setScheduleDate('');
    setScheduleNotes('');
    setIsScheduleOpen(true);
  };

  const [costRecoveryRecord, setCostRecoveryRecord] = useState<FacultyRetentionRecord | null>(null);
  const [costRecoveryGrade, setCostRecoveryGrade] = useState('');
  const openCostRecovery = (row: RetentionRemedialRow) => {
    const blocked = remedialWriteBlockedReason(row.record);
    if (blocked) {
      showFeedback(blocked, 'info');
      return;
    }
    setCostRecoveryRecord(row.record);
    setCostRecoveryGrade('');
  };
  const handleCostRecoverySubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!costRecoveryRecord) return;
    const grade = Number(costRecoveryGrade);
    if (!Number.isFinite(grade) || grade < 1 || grade > 5) {
      showFeedback('Enter the cost recovery final grade from 1.0 to 5.0 using one decimal place.', 'error');
      return;
    }
    if (Math.abs(grade * 10 - Math.round(grade * 10)) > 1e-8) {
      showFeedback('Enter the cost recovery final grade using one decimal place.', 'error');
      return;
    }
    const costRecoveryOutcome = grade <= 2.4 ? 'pass and clear the student' : 'not pass and remain in cost recovery';
    const confirmed = await requestConfirmation(
      <>Record cost recovery grade {grade.toFixed(1)} for {nameNode(costRecoveryRecord.studentName, 'this Student', true)} in {textOrUnavailable(costRecoveryRecord.subjectCode, 'this class')}? This will {costRecoveryOutcome}.</>,
      'Confirm Cost Recovery Result',
      'Record result',
    );
    if (!confirmed) return;
    setIsSubmitting(true);
    try {
      const result = await saveFacultyCostRecoveryApi({ enrollmentId: costRecoveryRecord.enrollmentId, finalGrade: grade });
      setCostRecoveryRecord(null);
      await refreshRetention();
      showFeedback(result.outcome === 'passed'
        ? 'Cost recovery passed: the student is now cleared for this course.'
        : 'Cost recovery recorded as not passed.', result.outcome === 'passed' ? 'success' : 'info');
    } catch (error) {
      showFeedback(error instanceof Error ? error.message : 'Could not record the cost recovery result.', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const openResolve = (row: RetentionRemedialRow) => {
    const blocked = remedialWriteBlockedReason(row.record);
    if (blocked) {
      showFeedback(blocked, 'info');
      return;
    }
    const attemptNumber = pendingAttemptNumber(row.progression);
    if (!attemptNumber) {
      showFeedback('Only a server-authorized pending attempt can be graded.', 'info');
      return;
    }
    setSelectedResolveEnrollmentId(row.record.enrollmentId);
    setResolveAttemptNumber(attemptNumber);
    setRemedialScore('');
    setResolveOutcome(null);
    setReattemptDate('');
    setResolveNotes(row.progression.attempts.find(attempt => attempt.attemptNumber === attemptNumber)?.notes ?? '');
  };

  const resetScheduleForm = () => {
    setIsScheduleOpen(false);
    setSelectedScheduleEnrollmentId('');
    setScheduleAttempt(1);
    setScheduleDate('');
    setScheduleNotes('');
  };

  const resetResolveForm = () => {
    setSelectedResolveEnrollmentId(null);
    setResolveAttemptNumber(null);
    setRemedialScore('');
    setResolveOutcome(null);
    setReattemptDate('');
    setResolveNotes('');
  };

  const handleScheduleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedScheduleRecord || !canScheduleRecord(selectedScheduleRecord)) {
      showFeedback('Scheduling is unavailable because the selected record lacks persisted identifiers.', 'info');
      return;
    }
    const allowedAttempts = allowedAttemptNumbers(readRemedialProgression(selectedScheduleRecord));
    if (!allowedAttempts.includes(scheduleAttempt)) {
      showFeedback('This remedial attempt is no longer available. Refresh the authoritative records and try again.', 'error');
      return;
    }

    setIsSubmitting(true);
    try {
      const saved = await saveFacultyRemedialApi({
        enrollmentId: selectedScheduleRecord.enrollmentId,
        studentId: selectedScheduleRecord.studentId,
        classId: selectedScheduleRecord.classId,
        attemptNumber: scheduleAttempt,
        scheduledDate: scheduleDate.trim().length > 0 ? scheduleDate.trim() : null,
        notes: scheduleNotes.trim().length > 0 ? scheduleNotes.trim() : null,
      });
      const refreshed = await refreshRetention();
      resetScheduleForm();
      const hasDate = scheduleDate.trim().length > 0;
      const savedMessage = hasDate ? 'Remedial exam saved. The notice has not been sent.' : 'Remedial exam saved.';
      setNotification({
        type: refreshed ? 'success' : 'info',
        message: refreshed
          ? savedMessage
          : `${savedMessage} The authoritative list could not be refreshed.`,
        noticeEnrollmentId: hasDate ? saved.enrollmentId ?? undefined : undefined,
      });
    } catch (requestError) {
      showFeedback(requestError instanceof Error ? requestError.message : 'Could not save the remedial exam.', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSelectOutcome = (outcome: 'pass' | 'fail') => {
    if (!hasValidRemedialScore) return;
    setResolveOutcome(outcome);
  };

  const handleScoreChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setRemedialScore(val);
    const num = Number(val);
    if (Number.isFinite(num) && val.trim() !== '' && num >= 0 && num <= 100) {
      if (num >= 75 && resolveOutcome !== 'pass') {
        setResolveOutcome('pass');
      } else if (num < 75 && resolveOutcome !== 'fail') {
        setResolveOutcome('fail');
      }
    } else {
      setResolveOutcome(null);
      setReattemptDate('');
    }
  };

  const handleResolveRemedial = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedResolveRecord || !hasPersistedIdentifiers(selectedResolveRecord)) {
      showFeedback('Remedial resolution is unavailable because the persisted enrollment identifiers are missing.', 'info');
      return;
    }
    if (selectedResolveRecord.state === 'archived') {
      showFeedback('Remedial resolution is unavailable for archived enrollments.', 'info');
      return;
    }
    if (!selectedResolveProgression || !resolveAttemptNumber) {
      showFeedback('Only a server-authorized pending attempt can be graded.', 'info');
      return;
    }

    if (remedialScore.trim().length === 0) {
      showFeedback('Enter a percentage score from 0 to 100.', 'error');
      return;
    }

    const score = Number(remedialScore);
    if (!Number.isFinite(score) || score < 0 || score > 100) {
      showFeedback('Enter a valid percentage score from 0 to 100.', 'error');
      return;
    }
    if (!resolveOutcome) {
      showFeedback('Enter a valid percentage score to determine the remedial outcome.', 'error');
      return;
    }

    const outcomeContradictsScore = resolveOutcome === 'pass' ? score < 75 : resolveOutcome === 'fail' ? score >= 75 : false;
    if (outcomeContradictsScore) {
      showFeedback('The selected outcome does not match the score. 75% or higher passes.', 'error');
      return;
    }

    if (pendingAttemptNumber(selectedResolveProgression) !== resolveAttemptNumber) {
      showFeedback('This remedial attempt is no longer pending. Refresh the authoritative records and try again.', 'error');
      return;
    }

    const resultSummary = score >= 75
      ? 'the student will pass and be cleared'
      : resolveAttemptNumber === 1
        ? `attempt 2 will become available${reattemptDate.trim() ? ` and be scheduled for ${reattemptDate.trim()}` : ''}`
        : 'the student will move to cost recovery';
    const confirmed = await requestConfirmation(
      <>Record {nameNode(selectedResolveRecord.studentName, 'this Student', true)}'s Attempt {resolveAttemptNumber} score of {score.toFixed(2)}% in {textOrUnavailable(selectedResolveRecord.subjectCode, 'this class')}? At the 75% threshold, {resultSummary}. The Student may receive an in-app notification.</>,
      'Confirm Remedial Result',
      'Save result',
    );
    if (!confirmed) return;

    setIsSubmitting(true);
    try {
      const saved = await saveFacultyRemedialApi({
        enrollmentId: selectedResolveRecord.enrollmentId,
        studentId: selectedResolveRecord.studentId,
        classId: selectedResolveRecord.classId,
        attemptNumber: resolveAttemptNumber,
        percentage: score,
        notes: resolveNotes.trim().length > 0 ? resolveNotes.trim() : null,
      });

      let attempt2Failed = false;
      if (resolveAttemptNumber === 1 && score < 75 && reattemptDate.trim().length > 0) {
        try {
          await saveFacultyRemedialApi({
            enrollmentId: selectedResolveRecord.enrollmentId,
            studentId: selectedResolveRecord.studentId,
            classId: selectedResolveRecord.classId,
            attemptNumber: 2,
            scheduledDate: reattemptDate.trim(),
            notes: 'Scheduled for Attempt 2 re-attempt',
          });
        } catch {
          attempt2Failed = true; // Attempt 1 is already saved
        }
      }

      const refreshed = await refreshRetention();
      resetResolveForm();
      const notified = saved.notification?.created === true;
      const notifiedText = notified ? ' Student notified in their portal account.' : '';
      const outcomeMsg = score >= 75
        ? `Remedial exam passed! Student cleared.${notifiedText}`
        : resolveAttemptNumber === 1
          ? (attempt2Failed
              ? `Attempt 1 was saved but attempt 2 could not be scheduled. Schedule it again from Retention Monitoring.${notifiedText}`
              : reattemptDate.trim()
                ? `Attempt 1 marked for re-attempt and attempt 2 scheduled.${notifiedText}`
                : `Attempt 1 marked for re-attempt.${notifiedText}`)
          : `Attempt 2 recorded as not passed. Student moved to cost recovery.${notifiedText}`;

      setNotification({
        type: attempt2Failed ? 'info' : refreshed ? 'success' : 'info',
        message: refreshed
          ? outcomeMsg
          : `${outcomeMsg} (authoritative list could not be refreshed)`,
      });
    } catch (requestError) {
      showFeedback(requestError instanceof Error ? requestError.message : 'Could not save the remedial result.', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const renderStatusBadge = (state: FacultyRetentionState) => (
    <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider ${statusBadgeClasses(state)}`}>
      {retentionStateLabel(state)}
    </span>
  );

  const openPolicyProgression = (record: FacultyRetentionRecord) => {
    setSelectedPolicyRecord(record);
    setIsPolicyOpen(true);
  };

  const renderWatchlistRemedialAction = (record: FacultyRetentionRecord) => {
    if (record.state === 'irregular_reenrollment') {
      return (
        <button
          type="button"
          onClick={() => openPolicyProgression(record)}
          title="View re-enrollment details"
          className="inline-flex min-w-[92px] items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-200/80 bg-rose-50 hover:bg-rose-100 text-rose-700 dark:border-rose-800/60 dark:bg-rose-950/40 dark:text-rose-300 dark:hover:bg-rose-950/70 text-[11px] font-bold transition-colors cursor-pointer"
        >
          <span>Re-enroll</span>
        </button>
      );
    }
    const blocked = remedialWriteBlockedReason(record);
    const disabled = !canScheduleRecord(record) || Boolean(blocked);
    const titleText = blocked
      ?? (!canScheduleRecord(record) ? (record.state === 'archived' ? 'Scheduling unavailable for archived enrollments.' : 'Scheduling unavailable: persisted subject data is missing.') : 'Schedule remedial exam');
    return (
      <button type="button" onClick={() => openSchedule(record)} disabled={disabled} title={titleText} className="inline-flex min-w-[92px] items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg border border-transparent bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-200 disabled:text-slate-500 dark:disabled:bg-slate-800 dark:disabled:text-slate-400 disabled:cursor-not-allowed text-white text-[11px] font-bold transition-all shadow-xs"><Plus className="w-3 h-3" /><span>Remedial</span></button>
    );
  };

  const renderRemedialStageBadge = (stage: RemedialStage, extraClass = '') => (
    <span className={`inline-flex rounded-lg border px-2.5 py-1 text-[11px] font-bold ${
      stage === 'passed' || stage === 'cost_recovery_passed'
        ? 'border-emerald-200/60 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
        : stage === 'cost_recovery_required' || stage === 'cost_recovery_failed'
          ? 'border-rose-200/60 bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300'
          : stage === 'legacy_unclassified'
            ? 'border-slate-200 bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
            : 'border-amber-200/60 bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300'
    } ${extraClass}`}>
      {stage === 'passed' || stage === 'cost_recovery_passed'
        ? 'Cleared'
        : stageLabel(stage)}
    </span>
  );

  const renderRemedialActions = (row: RetentionRemedialRow, wrap: boolean) => {
    const blocked = remedialWriteBlockedReason(row.record);
    const hasWriteAction = (canScheduleRecord(row.record) && !isPastYearRecord(row.record))
      || Boolean(pendingAttemptNumber(row.progression) && row.record.state !== 'archived')
      || (row.progression.stage === 'cost_recovery_required' && row.record.state !== 'archived');
    return (
      <div className="space-y-1">
        <div className={`flex items-center justify-end gap-1.5 ${wrap ? 'flex-wrap' : 'flex-wrap lg:flex-nowrap'}`}>
          <button
            type="button"
            onClick={() => openPolicyProgression(row.record)}
            className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2 py-1 text-[10px] font-bold text-slate-600 dark:text-slate-300 transition-colors hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
            title="View complete attempt history and progression details"
          >
            Details <ChevronRight className="h-3 w-3" />
          </button>
          {canScheduleRecord(row.record) && !isPastYearRecord(row.record) && (
            <button
              type="button"
              disabled={Boolean(blocked)}
              title={blocked ?? undefined}
              onClick={() => openSchedule(row.record)}
              className="shrink-0 whitespace-nowrap px-2 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-200 disabled:text-slate-500 dark:disabled:bg-slate-800 dark:disabled:text-slate-400 disabled:cursor-not-allowed text-white font-bold text-[10px] transition-all cursor-pointer shadow-xs"
            >
              Schedule attempt {allowedAttemptNumbers(row.progression)[0]}
            </button>
          )}
          {pendingAttemptNumber(row.progression) && row.record.state !== 'archived' && (
            <button
              type="button"
              disabled={Boolean(blocked)}
              title={blocked ?? undefined}
              onClick={() => openResolve(row)}
              className="shrink-0 whitespace-nowrap px-2 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-200 disabled:text-slate-500 dark:disabled:bg-slate-800 dark:disabled:text-slate-400 disabled:cursor-not-allowed text-white font-bold text-[10px] transition-all cursor-pointer shadow-xs"
            >
              Grade attempt {pendingAttemptNumber(row.progression)}
            </button>
          )}
          {row.progression.stage === 'cost_recovery_required' && row.record.state !== 'archived' && (
            <button
              type="button"
              disabled={Boolean(blocked)}
              title={blocked ?? undefined}
              onClick={() => openCostRecovery(row)}
              className="shrink-0 whitespace-nowrap px-2 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:bg-slate-200 disabled:text-slate-500 dark:disabled:bg-slate-800 dark:disabled:text-slate-400 disabled:cursor-not-allowed text-white font-bold text-[10px] transition-all cursor-pointer shadow-xs"
            >
              Record cost recovery
            </button>
          )}
          {row.progression.legacyUnclassified && (
            <span className="text-[10px] text-amber-600" title="Legacy remedial data must be classified by the server before another write">
              Legacy / unclassified
            </span>
          )}
          <span className="sr-only" title="No approved authoritative delete endpoint exists">Removal unavailable</span>
        </div>
        {blocked && hasWriteAction && (
          <p className={`text-[10px] font-medium text-amber-700 dark:text-amber-300 ${wrap ? 'text-right' : 'whitespace-normal text-right'}`}>{blocked}</p>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-6 animate-fade-in max-w-7xl mx-auto">

      {notification && (
        <div className="flex items-start gap-3 rounded-xl border p-3 text-xs border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200 animate-fade-in">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /><span className="flex-1">{notification.message}</span>
          {notification.noticeEnrollmentId && (
            <button
              type="button"
              onClick={() => navigate(`/email-management?tab=remedial&enrollment=${encodeURIComponent(notification.noticeEnrollmentId ?? '')}`)}
              className="text-xs font-semibold underline cursor-pointer"
            >
              Preview and send notice
            </button>
          )}
          <button type="button" onClick={() => setNotification(null)} className="text-xs font-semibold cursor-pointer">Dismiss</button>
        </div>
      )}

      {loadError && (
        <div className="flex items-start gap-3 rounded-xl border p-3 text-xs border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          <span className="flex-1">{loadError}</span>
          <button type="button" onClick={() => { void refreshRetention(); }} className="px-3 py-1.5 rounded-lg bg-amber-600 text-white font-bold">Retry</button>
        </div>
      )}

      {unavailableRecordCount > 0 && !loadError && (
        <div className="rounded-xl border p-3 text-xs border-slate-200 bg-white text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">{unavailableRecordCount} retention record(s) are unavailable because the server did not provide all persisted identifiers required for actions.</div>
      )}

      <div className="flex flex-col gap-4">
        <Tabs
          variant="section"
          color="clinical"
          label="Retention views"
          value={activeTab}
          onChange={id => { setActiveTab(id); setSearchQuery(''); }}
          className="order-2 max-w-full no-print"
          tabs={[
            { id: 'watchlist', label: 'Retention Status', shortLabel: 'Status', count: watchlistRecords.length },
            { id: 'remedials', label: 'Remedials', count: pendingExams > 0 ? pendingExams : undefined, countTone: 'amber' },
            { id: 'midterm', label: 'At-Risk Students', shortLabel: 'At-Risk', count: atRiskMidtermCount > 0 ? atRiskMidtermCount : undefined, countTone: 'amber' },
          ]}
        />

        <Card className="order-1 no-print p-4 flex flex-col xl:flex-row gap-4 xl:items-center">
          {/* School Year Selector Filter Pill (Defaults to Current School Year) */}
          <div className="w-full xl:w-64 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3.5 py-2.5 flex items-center gap-2 focus-within:ring-2 focus-within:ring-clinical-500">
            <CalendarDays className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
            <select
              value={selectedSchoolYear}
              onChange={(event) => {
                setSelectedSchoolYear(event.target.value);
                writeSharedSchoolYear(sharedUserId, event.target.value);
              }}
              aria-label="School year"
              className="min-w-0 flex-1 pr-6 bg-transparent text-xs font-semibold text-slate-800 dark:text-slate-100 focus:outline-none cursor-pointer"
            >
              <option value="all">All school years</option>
              {availableSchoolYears.map(sy => (
                <option key={sy} value={sy}>
                  {formatSchoolYear(sy)}{sy === currentSchoolYear ? ' (Current)' : ''}
                </option>
              ))}
            </select>
          </div>

          <div className="w-full xl:flex-1 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3.5 py-2.5 flex items-center gap-2 focus-within:ring-2 focus-within:ring-clinical-500">
            <Filter className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
            <select
              value={mixedFilterValue}
              onChange={(event) => handleMixedFilterChange(event.target.value)}
              aria-label="Class: course code, section, and course title"
              className="min-w-0 flex-1 pr-6 bg-transparent text-xs font-semibold text-slate-800 dark:text-slate-100 focus:outline-none cursor-pointer"
            >
              <option value="all">All classes</option>
              {subjectGroupedClasses.flatMap(group => [
                ...(group.classes.length > 1 ? [
                  <option key={`subject:${group.subjectCode}`} value={`subject:${group.subjectCode}`}>All {group.subjectCode} Sections</option>,
                ] : []),
                ...group.classes.map(cls => (
                    <option key={cls.classId} value={`class:${cls.classId}`}>
                      {cls.label}
                    </option>
                )),
              ])}
            </select>
          </div>
          <div className="relative w-full xl:w-56">
            <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input type="text" placeholder="Search..." aria-label="Search students" value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} className="w-full pl-10 pr-4 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 transition-all shadow-xs" />
          </div>
        </Card>
      </div>

      {selectedSchoolYear !== currentSchoolYear && currentSchoolYear && selectedSchoolYear !== 'all' && (
        <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border p-3 text-xs border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          <div className="flex items-start gap-3">
            <CalendarDays className="mt-0.5 h-4 w-4 shrink-0" />
            <span>You are viewing archived records for <strong>{formatSchoolYear(selectedSchoolYear)}</strong>. Historical classes are view-only.</span>
          </div>
          <button
            type="button"
            onClick={() => { setSelectedSchoolYear(currentSchoolYear); setSelectedClassId('all'); setSelectedSubjectCode('all'); setSearchQuery(''); }}
            className="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-xs cursor-pointer"
          >
            Switch to current school year ({formatSchoolYear(currentSchoolYear)})
          </button>
        </div>
      )}

      {!isLoading && !loadError && <div className="rounded-xl border p-3 text-xs border-slate-200 bg-white text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
        <p className="font-bold">Showing {visibleStudentCount} student{visibleStudentCount === 1 ? '' : 's'} across {filteredRecords.length} course enrollment{filteredRecords.length === 1 ? '' : 's'} · {selectedSchoolYear === 'all' ? 'All school years' : formatSchoolYear(selectedSchoolYear)}</p>
        <p className="mt-1">{currentAttentionStudents} student{currentAttentionStudents === 1 ? ' needs' : 's need'} attention in the current school year ({currentSchoolYear ? formatSchoolYear(currentSchoolYear) : 'unavailable'}). Course enrollments and pending exams are counted separately in the tabs.</p>
        {currentAttentionStudents > 0 && <button type="button" onClick={() => { setSelectedSchoolYear(currentSchoolYear); setSelectedClassId('all'); setSelectedSubjectCode('all'); setSearchQuery(''); setActiveTab('watchlist'); }} className="mt-2 font-bold text-emerald-700 dark:text-emerald-400">View current-year students needing attention</button>}
        {activeTab === 'midterm' && <p className="mt-1">Current retention alerts appear in Retention Status. At-Risk Students are those whose fully graded midterm is 2.5 or worse.</p>}
        {(selectedClassId !== 'all' || selectedSubjectCode !== 'all' || searchQuery.trim() !== '') && <button type="button" onClick={() => { setSelectedClassId('all'); setSelectedSubjectCode('all'); setSearchQuery(''); }} className="mt-2 font-bold text-emerald-700 dark:text-emerald-400">Clear course, section and search filters</button>}
      </div>}

      {activeTab === 'midterm' && (
        <Card className="p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center justify-between gap-4">
            <div className="sm:flex-1 sm:basis-64">
              <div className="flex flex-wrap items-center gap-x-2">
                <h2 className="text-base font-bold text-slate-800 dark:text-slate-100">
                  At-Risk Students
                </h2>
                <NamesToggle className="sm:hidden" />
              </div>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                Students whose midterm is fully graded and whose weighted midterm grade is 2.5 or worse (84% or below on the BUCDM table). Students with a final course grade move to Retention Status.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Link
                to="/email-management?tab=midterm_advisory"
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-bold text-white transition-colors hover:bg-emerald-700"
              >
                <Send className="h-3.5 w-3.5" /> Send advisory
              </Link>
              <button
                type="button"
                onClick={() => setShowAtRiskOnly(prev => !prev)}
                aria-pressed={showAtRiskOnly}
                className={`inline-flex items-center gap-1.5 whitespace-nowrap px-3 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  showAtRiskOnly
                    ? 'bg-amber-100 text-amber-900 border border-amber-300 dark:bg-amber-950/60 dark:text-amber-200 dark:border-amber-800'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300'
                }`}
              >
                <Filter className="w-3.5 h-3.5" />
                <span>Show at-risk only</span>
                {atRiskMidtermCount > 0 && (
                  <span className={`px-1.5 py-0.2 rounded-full text-[10px] ${
                    showAtRiskOnly ? 'bg-amber-500 text-white' : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300'
                  }`}>
                    {atRiskMidtermCount}
                  </span>
                )}
              </button>
            </div>
          </div>

          {!isLoading && isCurrentOrAllSchoolYear && unpublishedMidtermClassCount > 0 && (
            <div role="status" className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200">
              <div className="flex items-start gap-3 min-w-0">
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-clinical-600 dark:text-clinical-400" aria-hidden="true" />
                <span>Some active classes do not have a published Midterm advisory yet. Publish in Grade Computation to list At-Risk students.</span>
              </div>
              <Link to="/grades" className="shrink-0 font-bold text-clinical-700 hover:underline dark:text-clinical-400">
                Open Grade Computation
              </Link>
            </div>
          )}

          {midtermDisplayRecords.length === 0 ? (
            isLoading ? (
              <div role="status" className="p-12 text-center text-sm font-semibold text-slate-500 dark:text-slate-400">Loading records…</div>
            ) : (
            <div className="px-6 py-14 text-center">
              <Search className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" />
              {showAtRiskOnly ? (
                <>
                  <h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">No students are currently identified as at risk (no fully graded midterm of 2.5 or worse).</h3>
                  <button
                    type="button"
                    onClick={() => setShowAtRiskOnly(false)}
                    className="mt-3 text-emerald-600 hover:underline font-bold text-xs"
                  >
                    Show all computed students
                  </button>
                </>
              ) : (
                <h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">No students have computed midterm grades matching these filters.</h3>
              )}
            </div>
            )
          ) : (
            <>
              {!isPhone ? (
              <div className="table-pin table-pin-first data-table-ruled data-table-ruled-clinical hidden sm:block">
                <table className="w-full min-w-[650px] md:min-w-0 lg:min-w-[650px] text-left text-xs">
                  <thead className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    <tr>
                      <th scope="col" className="whitespace-nowrap pl-3.5 pr-2 py-2.5 xl:pl-5 xl:pr-4" aria-sort={ariaSort(midSort, 'student')}><span className="inline-flex items-center gap-2"><SortableHeader label="Student" sortKey="student" sort={midSort} onSort={setMidSort} /><NamesToggle /></span></th>
                      <th scope="col" className="whitespace-nowrap border-l border-slate-200/70 px-2 py-2.5 text-right dark:border-slate-800 xl:px-4" aria-sort={ariaSort(midSort, 'grade')}><SortableHeader label="Final Midterm Grade" sortKey="grade" sort={midSort} onSort={setMidSort} align="right" /></th>
                      <th scope="col" className="whitespace-nowrap border-l border-slate-200/70 px-2 py-2.5 dark:border-slate-800 xl:px-4">Class</th>
                      <th scope="col" className="whitespace-nowrap border-l border-slate-200/70 px-2 py-2.5 text-center dark:border-slate-800 xl:px-4">Risk Standing</th>
                      <th scope="col" className="whitespace-nowrap pl-2 pr-3.5 py-2.5 text-center xl:pl-4 xl:pr-5">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedMidterm.map(record => (
                      <tr key={record.enrollmentId}>
                        <td className="pl-3.5 pr-2 py-3 xl:pl-5 xl:pr-4">
                          <div className="min-w-0">
                            <div className="font-bold text-slate-800 dark:text-slate-100">{listNameNode(record)}</div>
                            <span className="mt-0.5 block whitespace-nowrap text-[11px] font-bold text-clinical-800 dark:text-clinical-300">{record.studentNumber}</span>
                          </div>
                        </td>
                        <td className="whitespace-nowrap border-l border-slate-100 px-2 py-3 text-right tabular-nums dark:border-slate-800/80 xl:px-4">
                          {isFiniteNumber(record.midtermPercentage) ? (
                            <div>
                              <span className="font-bold text-slate-800 dark:text-slate-100">{record.midtermPercentage.toFixed(2)}%</span>
                              <span className="ml-1.5 text-[11px] font-normal text-slate-500 dark:text-slate-400">
                                (Final Midterm grade: <GradeValue percentage={record.midtermPercentage} raw={record.midtermRawPercentage} period="Midterm">{percentageToGWA(record.midtermPercentage, 'Midterm').toFixed(1)}</GradeValue>)
                              </span>
                            </div>
                          ) : (
                            <span className="italic text-slate-500 dark:text-slate-400">Incomplete assessments</span>
                          )}
                        </td>
                        <td className="whitespace-nowrap border-l border-slate-100 px-2 py-3 font-medium text-slate-700 dark:border-slate-800/80 dark:text-slate-200 xl:px-4">{record.className}</td>
                        <td className="whitespace-nowrap border-l border-slate-100 px-2 py-3 text-center dark:border-slate-800/80 xl:px-4">
                          {isMidtermAtRisk(record) && (
                            <span className="inline-flex rounded-full px-2 py-1 text-[10px] font-bold bg-amber-500/10 text-amber-700 dark:text-amber-300">At risk</span>
                          )}
                        </td>
                        <td className="whitespace-nowrap pl-2 pr-3.5 py-3 text-center xl:pl-4 xl:pr-5">
                          <span className="inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200/60">
                            {watchlistStatusText(record)}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              ) : (
              <div className="space-y-2.5 sm:hidden">
                {sortedMidterm.map(record => (
                  <article key={record.enrollmentId} className="rounded-2xl border border-slate-200/90 border-l-[3px] border-l-clinical-500/80 bg-white p-3 shadow-2xs dark:border-slate-800 dark:border-l-clinical-400/70 dark:bg-slate-900">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="whitespace-nowrap text-[11px] font-extrabold tracking-wide text-clinical-800 dark:text-clinical-300">{record.studentNumber}</p>
                        <h3 className="mt-0.5 text-[13px] font-bold leading-snug text-slate-800 dark:text-slate-100">{listNameNode(record)}</h3>
                      </div>
                      <div className="flex flex-wrap items-center justify-end gap-1 min-[480px]:shrink-0">
                        {isMidtermAtRisk(record) && (
                          <span className="inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold bg-amber-500/10 text-amber-700 dark:text-amber-300 min-[480px]:whitespace-nowrap">At risk</span>
                        )}
                        <span className="inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200/60 min-[480px]:whitespace-nowrap">
                          {watchlistStatusText(record)}
                        </span>
                      </div>
                    </div>
                    <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-xl bg-slate-50/90 px-2.5 py-2 dark:bg-slate-800/50">
                      <div className="col-span-2 min-w-0">
                        <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">Final Midterm Grade</dt>
                        <dd className="mt-0.5 text-xs tabular-nums text-slate-800 dark:text-slate-100">
                          {isFiniteNumber(record.midtermPercentage) ? (
                            <>
                              <span className="font-bold">{record.midtermPercentage.toFixed(2)}%</span>
                              <span className="ml-1.5 text-[11px] font-normal text-slate-500 dark:text-slate-400">
                                (Final Midterm grade: <GradeValue percentage={record.midtermPercentage} raw={record.midtermRawPercentage} period="Midterm">{percentageToGWA(record.midtermPercentage, 'Midterm').toFixed(1)}</GradeValue>)
                              </span>
                            </>
                          ) : (
                            <span className="italic text-slate-500 dark:text-slate-400">Incomplete assessments</span>
                          )}
                        </dd>
                      </div>
                      <div className="col-span-2 min-w-0">
                        <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">Class</dt>
                        <dd className="mt-0.5 text-xs font-medium text-slate-700 dark:text-slate-200">{record.className}</dd>
                      </div>
                    </dl>
                  </article>
                ))}
              </div>
              )}
            </>
          )}
          <p className="text-[11px] text-slate-500">Midterm scores provide an early review. Final retention decisions appear in Retention Status.</p>
        </Card>
      )}

      {activeTab === 'watchlist' && (
        <Card className="p-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-4 pb-4 border-b border-slate-100 dark:border-slate-800">
            <div><div className="flex flex-wrap items-center gap-x-2"><h2 className="text-base font-bold font-heading text-slate-800 dark:text-slate-100">Retention Status ({watchlistRecords.length})</h2><NamesToggle className="sm:hidden" /></div><p className="text-xs text-slate-500 dark:text-slate-400">Final grades and computed retention status. Select a status to view policy progression.</p></div>
          </div>
          {!isLoading && isCurrentOrAllSchoolYear && unsubmittedFinalClassCount > 0 && (
            <div role="status" className="mb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200">
              <div className="flex items-start gap-3 min-w-0">
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-clinical-600 dark:text-clinical-400" aria-hidden="true" />
                <span>Final grades and Retention Status appear after grades are submitted in Grade Computation.</span>
              </div>
              <Link to="/grades" className="shrink-0 font-bold text-clinical-700 hover:underline dark:text-clinical-400">
                Open Grade Computation
              </Link>
            </div>
          )}
          {watchlistRecords.length === 0 ? (
            // Outside the table so the message is not centred across a table wider than a phone screen.
            isLoading ? <div role="status" className="p-12 text-center text-sm font-semibold text-slate-500 dark:text-slate-400">Loading retention records…</div> : <div className="px-6 py-14 text-center"><Search className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" /><h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">{selectedClassId !== 'all' || selectedSubjectCode !== 'all' || searchQuery.trim() ? 'No students needing retention action match these filters.' : 'No students need retention action in this school year.'}</h3></div>
          ) : (
            <>
              {!isPhone ? (
              <div className="table-pin table-pin-first data-table-ruled data-table-ruled-clinical hidden sm:block">
                <table className="w-full min-w-[680px] md:min-w-0 lg:min-w-[700px] text-left text-[11px] lg:text-xs">
                  <thead className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    <tr>
                      <th scope="col" className="whitespace-nowrap pl-2 pr-1 py-2.5 lg:pl-3.5 lg:pr-2 xl:pl-5 xl:pr-4" aria-sort={ariaSort(watchSort, 'student')}><span className="inline-flex items-center gap-2"><SortableHeader label="Student" sortKey="student" sort={watchSort} onSort={setWatchSort} /><NamesToggle /></span></th>
                      <th scope="col" className="whitespace-nowrap border-l border-slate-200/70 px-1 py-2.5 text-right dark:border-slate-800 lg:px-2 xl:px-4" aria-sort={ariaSort(watchSort, 'grade')}><SortableHeader label="Course Grade" sortKey="grade" sort={watchSort} onSort={setWatchSort} align="right" /></th>
                      <th scope="col" className="whitespace-nowrap border-l border-slate-200/70 px-1 py-2.5 dark:border-slate-800 lg:px-2 xl:px-4">Student No.</th>
                      <th scope="col" className="whitespace-nowrap px-1 py-2.5 lg:px-2 xl:px-4">Subject</th>
                      <th scope="col" className="whitespace-nowrap px-1 py-2.5 lg:px-2 xl:px-4">Class</th>
                      <th scope="col" className="whitespace-nowrap border-l border-slate-200/70 px-1 py-2.5 text-center dark:border-slate-800 lg:px-2 xl:px-4" aria-sort={ariaSort(watchSort, 'state')}><SortableHeader label="State" sortKey="state" sort={watchSort} onSort={setWatchSort} align="center" /></th>
                      <th scope="col" className="whitespace-nowrap border-l border-slate-200/70 pl-1 pr-2 py-2.5 text-right dark:border-slate-800 lg:pl-2 lg:pr-3.5 xl:pl-4 xl:pr-5">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedWatchlist.map(record => (
                      <tr key={record.enrollmentId}>
                        <td className="pl-2 pr-1 py-3 font-bold text-slate-800 dark:text-slate-100 lg:pl-3.5 lg:pr-2 xl:pl-5 xl:pr-4">{listNameNode(record, 'Student name unavailable')}</td>
                        <td className="whitespace-nowrap border-l border-slate-100 px-1 py-3 text-right tabular-nums dark:border-slate-800/80 lg:px-2 xl:px-4">
                          <div className="font-bold text-slate-800 dark:text-slate-100">{isFiniteNumber(record.gwa) ? <GradeValue percentage={record.percentage} grade={record.gwa}>{formatGrade(record.gwa)}</GradeValue> : 'Grade unavailable'}</div>
                        </td>
                        <td className="whitespace-nowrap border-l border-slate-100 px-1 py-3 font-bold text-clinical-800 dark:border-slate-800/80 dark:text-clinical-300 lg:px-2 xl:px-4">{textOrUnavailable(record.studentNumber, 'Student number unavailable')}</td>
                        <td className="whitespace-nowrap px-1 py-3 font-bold text-clinical-800 dark:text-clinical-300 lg:px-2 xl:px-4">{textOrUnavailable(record.subjectCode, 'Subject code unavailable')}</td>
                        <td className="whitespace-nowrap px-1 py-3 font-medium text-slate-700 dark:text-slate-200 lg:px-2 xl:px-4">{textOrUnavailable(record.className, `Class name unavailable (${record.classId})`)}</td>
                        <td className="whitespace-nowrap border-l border-slate-100 px-1 py-3 text-center dark:border-slate-800/80 lg:px-2 xl:px-4">
                          <button type="button" onClick={() => openPolicyProgression(record)} className="inline-flex items-center gap-1 rounded-full transition-colors hover:ring-2 hover:ring-emerald-300 lg:gap-1.5" title="View retention policy progression"><span>{renderStatusBadge(record.state)}</span><ChevronRight className="h-3 w-3 text-slate-400" /></button>
                        </td>
                        <td className="whitespace-nowrap border-l border-slate-100 pl-1 pr-2 py-2 text-right dark:border-slate-800/80 lg:pl-2 lg:pr-3.5 xl:pl-4 xl:pr-5">
                          <div className="flex items-center justify-end gap-1.5">{renderWatchlistRemedialAction(record)}</div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              ) : (
              <div className="space-y-2.5 sm:hidden">
                {sortedWatchlist.map(record => (
                  <article key={record.enrollmentId} className="rounded-2xl border border-slate-200/90 border-l-[3px] border-l-clinical-500/80 bg-white p-3 shadow-2xs dark:border-slate-800 dark:border-l-clinical-400/70 dark:bg-slate-900">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="whitespace-nowrap text-[11px] font-extrabold tracking-wide text-clinical-800 dark:text-clinical-300">{textOrUnavailable(record.studentNumber, 'Student number unavailable')}</p>
                        <h3 className="mt-0.5 text-[13px] font-bold leading-snug text-slate-800 dark:text-slate-100">{listNameNode(record, 'Student name unavailable')}</h3>
                      </div>
                      <button type="button" onClick={() => openPolicyProgression(record)} className="inline-flex items-center gap-1 rounded-full transition-colors hover:ring-2 hover:ring-emerald-300 min-[480px]:shrink-0 min-[480px]:whitespace-nowrap" title="View retention policy progression">
                        <span>{renderStatusBadge(record.state)}</span>
                        <ChevronRight className="h-3 w-3 shrink-0 text-slate-400" />
                      </button>
                    </div>
                    <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-xl bg-slate-50/90 px-2.5 py-2 dark:bg-slate-800/50">
                      <div className="min-w-0">
                        <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">Course grade</dt>
                        <dd className="mt-0.5 text-xs font-bold tabular-nums text-slate-800 dark:text-slate-100">
                          {isFiniteNumber(record.gwa) ? <GradeValue percentage={record.percentage} grade={record.gwa}>{formatGrade(record.gwa)}</GradeValue> : 'Grade unavailable'}
                        </dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">Subject</dt>
                        <dd className="mt-0.5 whitespace-nowrap text-xs font-bold text-clinical-800 dark:text-clinical-300">{textOrUnavailable(record.subjectCode, 'Subject code unavailable')}</dd>
                      </div>
                      <div className="col-span-2 min-w-0">
                        <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">Class</dt>
                        <dd className="mt-0.5 text-xs font-medium text-slate-700 dark:text-slate-200">{textOrUnavailable(record.className, `Class name unavailable (${record.classId})`)}</dd>
                      </div>
                    </dl>
                    <div className="mt-2 flex justify-end gap-1.5">{renderWatchlistRemedialAction(record)}</div>
                  </article>
                ))}
              </div>
              )}
            </>
          )}
        </Card>
      )}

      {activeTab === 'remedials' && (
        <Card className="p-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-4 pb-4 border-b border-slate-100 dark:border-slate-800">
            <div><div className="flex flex-wrap items-center gap-x-2"><h2 className="text-base font-bold font-heading text-slate-800 dark:text-slate-100">Remedial Progression ({remedialRows.length})</h2><NamesToggle className="sm:hidden" /></div><p className="text-xs text-slate-500 dark:text-slate-400">Attempt stages, scores and outcomes are read from the authoritative retention API. Removal is unavailable because no approved authoritative delete contract exists.</p></div>
            <Link
              to="/email-management?tab=remedial"
              className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-bold text-white transition-colors hover:bg-emerald-700"
            >
              <Send className="h-3.5 w-3.5" /> Send remedial notices
            </Link>
          </div>
          {!isLoading && isCurrentOrAllSchoolYear && unsubmittedFinalClassCount > 0 && (
            <div role="status" className="mb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200">
              <div className="flex items-start gap-3 min-w-0">
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-clinical-600 dark:text-clinical-400" aria-hidden="true" />
                <span>Final grades and Retention Status appear after grades are submitted in Grade Computation.</span>
              </div>
              <Link to="/grades" className="shrink-0 font-bold text-clinical-700 hover:underline dark:text-clinical-400">
                Open Grade Computation
              </Link>
            </div>
          )}
          {remedialRows.length === 0 ? (
            // Outside the table so the message is not centred across a table wider than a phone screen.
            isLoading ? <div role="status" className="p-12 text-center text-sm font-semibold text-slate-500 dark:text-slate-400">Loading remedial records…</div> : <div className="px-6 py-14 text-center"><Search className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" /><h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">No remedial records match the selected filters.</h3></div>
          ) : (
            <>
              {!isPhone ? (
              <div className="table-pin table-pin-first data-table-ruled data-table-ruled-clinical hidden sm:block">
                <table className="w-full min-w-[720px] md:min-w-0 lg:min-w-[820px] text-left text-[11px] lg:text-xs">
                  <thead className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    <tr>
                      <th scope="col" className="whitespace-nowrap pl-2.5 pr-1.5 py-2.5 lg:pl-3.5 lg:pr-2 xl:pl-5 xl:pr-4" aria-sort={ariaSort(remSort, 'student')}><span className="inline-flex items-center gap-2"><SortableHeader label="Student" sortKey="student" sort={remSort} onSort={setRemSort} /><NamesToggle /></span></th>
                      <th scope="col" className="whitespace-nowrap border-l border-slate-200/70 px-1.5 py-2.5 text-right dark:border-slate-800 lg:px-2 xl:px-4">Original Grade</th>
                      <th scope="col" className="whitespace-nowrap border-l border-slate-200/70 px-1.5 py-2.5 dark:border-slate-800 lg:px-2 xl:px-4">Subject / Class</th>
                      <th scope="col" className="whitespace-nowrap border-l border-slate-200/70 px-1.5 py-2.5 text-right dark:border-slate-800 lg:px-2 xl:px-4">Attempts</th>
                      <th scope="col" className="whitespace-nowrap border-l border-slate-200/70 px-1.5 py-2.5 text-center dark:border-slate-800 lg:px-2 xl:px-4" aria-sort={ariaSort(remSort, 'stage')}><SortableHeader label="Current Stage" sortKey="stage" sort={remSort} onSort={setRemSort} align="center" /></th>
                      <th scope="col" className="whitespace-nowrap border-l border-slate-200/70 pl-1.5 pr-2.5 py-2.5 text-right dark:border-slate-800 lg:pl-2 lg:pr-3.5 xl:pl-4 xl:pr-5">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedRemedials.map(row => {
                      const activeAttemptNumber = row.progression.attempts.length === 2
                        ? 2
                        : (row.progression.attempts[0]?.attemptNumber ?? 1);
                      return (
                        <tr key={row.record.enrollmentId}>
                          <td className="pl-2.5 pr-1.5 py-3 lg:pl-3.5 lg:pr-2 xl:pl-5 xl:pr-4">
                            <div className="min-w-0">
                              <div className="font-bold text-slate-800 dark:text-slate-100">{listNameNode(row.record, 'Student name unavailable')}</div>
                              <span className="mt-0.5 block whitespace-nowrap text-[11px] font-bold text-clinical-800 dark:text-clinical-300">{textOrUnavailable(row.record.studentNumber, 'Student number unavailable')}</span>
                            </div>
                          </td>
                          <td className="whitespace-nowrap border-l border-slate-100 px-1.5 py-3 text-right font-bold tabular-nums text-slate-800 dark:border-slate-800/80 dark:text-slate-100 lg:px-2 xl:px-4">
                            {isFiniteNumber(row.record.gwa) ? <GradeValue percentage={row.record.percentage} grade={row.record.gwa}>{formatGrade(row.record.gwa)}</GradeValue> : <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">Grade unavailable</span>}
                          </td>
                          <td className="border-l border-slate-100 px-1.5 py-3 dark:border-slate-800/80 lg:px-2 xl:px-4">
                            <span className="whitespace-nowrap font-bold text-clinical-800 dark:text-clinical-300">{textOrUnavailable(row.record.subjectCode, 'Subject code unavailable')}</span>
                            <span className="mt-0.5 block whitespace-nowrap text-[11px] font-medium text-slate-500 dark:text-slate-400">{textOrUnavailable(row.record.className, `Class name unavailable (${row.record.classId})`)}</span>
                          </td>
                          <td className="whitespace-nowrap border-l border-slate-100 px-1.5 py-3 text-right font-bold tabular-nums text-slate-800 dark:border-slate-800/80 dark:text-slate-200 lg:px-2 xl:px-4">
                            Attempt {activeAttemptNumber}
                          </td>
                          <td className="border-l border-slate-100 px-1.5 py-3 text-center dark:border-slate-800/80 lg:px-2 xl:px-4">
                            {renderRemedialStageBadge(row.progression.stage)}
                          </td>
                          <td className="whitespace-nowrap border-l border-slate-100 pl-1.5 pr-2.5 py-2 text-right dark:border-slate-800/80 lg:pl-2 lg:pr-3.5 xl:pl-4 xl:pr-5">
                            {renderRemedialActions(row, false)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              ) : (
              <div className="space-y-2.5 sm:hidden">
                {sortedRemedials.map(row => {
                  const activeAttemptNumber = row.progression.attempts.length === 2
                    ? 2
                    : (row.progression.attempts[0]?.attemptNumber ?? 1);
                  return (
                    <article key={row.record.enrollmentId} className="rounded-2xl border border-slate-200/90 border-l-[3px] border-l-clinical-500/80 bg-white p-3 shadow-2xs dark:border-slate-800 dark:border-l-clinical-400/70 dark:bg-slate-900">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="whitespace-nowrap text-[11px] font-extrabold tracking-wide text-clinical-800 dark:text-clinical-300">{textOrUnavailable(row.record.studentNumber, 'Student number unavailable')}</p>
                          <h3 className="mt-0.5 text-[13px] font-bold leading-snug text-slate-800 dark:text-slate-100">{listNameNode(row.record, 'Student name unavailable')}</h3>
                        </div>
                        {renderRemedialStageBadge(row.progression.stage, 'min-[480px]:shrink-0 min-[480px]:whitespace-nowrap')}
                      </div>
                      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-xl bg-slate-50/90 px-2.5 py-2 dark:bg-slate-800/50">
                        <div className="min-w-0">
                          <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">Original Grade</dt>
                          <dd className="mt-0.5 text-xs font-bold tabular-nums text-slate-800 dark:text-slate-100">
                            {isFiniteNumber(row.record.gwa) ? <GradeValue percentage={row.record.percentage} grade={row.record.gwa}>{formatGrade(row.record.gwa)}</GradeValue> : <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">Grade unavailable</span>}
                          </dd>
                        </div>
                        <div className="min-w-0">
                          <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">Attempts</dt>
                          <dd className="mt-0.5 whitespace-nowrap text-xs font-bold tabular-nums text-slate-800 dark:text-slate-200">Attempt {activeAttemptNumber}</dd>
                        </div>
                        <div className="min-w-0">
                          <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">Subject</dt>
                          <dd className="mt-0.5 whitespace-nowrap text-xs font-bold text-clinical-800 dark:text-clinical-300">{textOrUnavailable(row.record.subjectCode, 'Subject code unavailable')}</dd>
                        </div>
                        <div className="min-w-0">
                          <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">Class</dt>
                          <dd className="mt-0.5 text-xs font-medium text-slate-700 dark:text-slate-200">{textOrUnavailable(row.record.className, `Class name unavailable (${row.record.classId})`)}</dd>
                        </div>
                      </dl>
                      <div className="mt-2">{renderRemedialActions(row, true)}</div>
                    </article>
                  );
                })}
              </div>
              )}
            </>
          )}
        </Card>
      )}


      {isScheduleOpen && (
        <Modal isOpen={isScheduleOpen} onClose={resetScheduleForm} title="Schedule Remedial Exam">
          <form onSubmit={handleScheduleSubmit} className="space-y-4 text-xs">
            {selectedScheduleRecord && (
              <dl className="grid grid-cols-3 gap-2 rounded-xl border border-slate-200 bg-slate-50/60 p-3 dark:border-slate-700 dark:bg-slate-900">
                <div><dt className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400">Student</dt><dd className="font-bold text-slate-800 dark:text-slate-100">{nameNode(selectedScheduleRecord.studentName, 'Student name unavailable')}<span className="block font-mono text-[10px] font-normal text-slate-500 dark:text-slate-400">{textOrUnavailable(selectedScheduleRecord.studentNumber, 'Student number unavailable')}</span></dd></div>
                <div><dt className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400">Course</dt><dd className="font-mono font-bold text-slate-800 dark:text-slate-100">{textOrUnavailable(selectedScheduleRecord.subjectCode, 'Subject code unavailable')}</dd></div>
                <div><dt className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400">Section</dt><dd className="font-bold text-slate-800 dark:text-slate-100">{textOrUnavailable(selectedScheduleRecord.className, `Class name unavailable (${selectedScheduleRecord.classId})`)}</dd></div>
              </dl>
            )}
            <div><label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Attempt</label><select required value={scheduleAttempt} onChange={(event) => setScheduleAttempt(Number(event.target.value) as AllowedAttempt)} className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900 text-slate-800 dark:text-slate-100 font-medium cursor-pointer" disabled={!selectedScheduleProgression || allowedAttemptNumbers(selectedScheduleProgression).length <= 1}>{selectedScheduleProgression && allowedAttemptNumbers(selectedScheduleProgression).map(attemptNumber => <option key={attemptNumber} value={attemptNumber}>Attempt {attemptNumber}</option>)}</select><p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">The server-authorized stage determines whether attempt 1 or attempt 2 can be scheduled.</p></div>
            <div><label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Remedial Exam Date <span className="font-normal text-slate-500 dark:text-slate-400">(optional)</span></label><input type="date" min={manilaToday()} value={scheduleDate} onChange={(event) => setScheduleDate(event.target.value)} className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900 text-slate-800 dark:text-slate-100 font-medium" /><p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">Today or later.</p></div>
            <div><label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Notes <span className="font-normal text-slate-500 dark:text-slate-400">(optional)</span></label><textarea value={scheduleNotes} onChange={(event) => setScheduleNotes(event.target.value)} maxLength={500} rows={2} className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900 text-slate-800 dark:text-slate-100" /></div>
            <div className="pt-2 flex justify-end gap-2"><button type="button" onClick={resetScheduleForm} className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold">Cancel</button><button type="submit" disabled={isSubmitting || !selectedScheduleRecord || !canScheduleRecord(selectedScheduleRecord)} className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 disabled:cursor-not-allowed text-white font-bold shadow-md shadow-emerald-600/20">{isSubmitting ? 'Saving...' : 'Confirm & schedule exam'}</button></div>
          </form>
        </Modal>
      )}

      {selectedResolveRecord && (
        <Modal isOpen={Boolean(selectedResolveRecord)} onClose={resetResolveForm} title="Grade Remedial Exam Result">
          <form onSubmit={handleResolveRemedial} className="space-y-4 text-xs">
            <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
              <div>
                <p className="font-bold text-slate-800 dark:text-slate-100 text-sm">
                  {nameNode(selectedResolveRecord.studentName, 'Student name unavailable')}
                </p>
                <p className="text-slate-500 dark:text-slate-400 text-[11px] font-mono">
                  {textOrUnavailable(selectedResolveRecord.studentNumber, 'No ID')} · {textOrUnavailable(selectedResolveRecord.subjectCode, 'Subject unavailable')}
                </p>
              </div>
              <span className="px-2.5 py-1 rounded-full font-bold text-[11px] bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                Attempt {resolveAttemptNumber ?? 1}
              </span>
            </div>

            {/* Percentage Score Input */}
            <div>
              <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">
                Percentage Score (%)
              </label>
              <input
                type="number"
                min="0"
                max="100"
                step="any"
                required
                value={remedialScore}
                onChange={handleScoreChange}
                placeholder="Enter score"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900 text-slate-800 dark:text-slate-100 font-bold text-sm"
              />
              <span className="text-[11px] text-slate-500 dark:text-slate-400 block mt-1">
                The server determines pass or fail at 75% or higher. This form sends only the attempt number and percentage.
              </span>
            </div>

            {/* Outcome Selection Buttons */}
            <div>
              <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1.5">
                Outcome Option
              </label>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={!hasValidRemedialScore}
                  onClick={() => handleSelectOutcome('pass')}
                  className={`p-3 rounded-xl border-2 text-left transition-all cursor-pointer ${
                    resolveOutcome === 'pass'
                      ? 'border-emerald-500 bg-emerald-50/80 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-100 shadow-sm'
                      : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:border-slate-300'
                  } disabled:cursor-not-allowed disabled:opacity-60`}
                >
                  <div className="font-bold text-sm flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300">
                    <CheckCircle2 className="w-4 h-4" />
                    Pass
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                    Score ≥ 75%. Remedial passed and student is cleared.
                  </p>
                </button>

                <button
                  type="button"
                  disabled={!hasValidRemedialScore}
                  onClick={() => handleSelectOutcome('fail')}
                  className={`p-3 rounded-xl border-2 text-left transition-all cursor-pointer ${
                    resolveOutcome === 'fail'
                      ? resolveAttemptNumber === 1
                        ? 'border-amber-500 bg-amber-50/80 dark:bg-amber-950/40 text-amber-900 dark:text-amber-100 shadow-sm'
                        : 'border-rose-500 bg-rose-50/80 dark:bg-rose-950/40 text-rose-900 dark:text-rose-100 shadow-sm'
                      : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:border-slate-300'
                  } disabled:cursor-not-allowed disabled:opacity-60`}
                >
                  <div className={`font-bold text-sm flex items-center gap-1.5 ${
                    resolveAttemptNumber === 1 ? 'text-amber-700 dark:text-amber-300' : 'text-rose-700 dark:text-rose-300'
                  }`}>
                    <CalendarDays className="w-4 h-4" />
                    {resolveAttemptNumber === 1 ? 'Re-attempt' : 'Cost Recovery'}
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                    {resolveAttemptNumber === 1
                      ? 'Score < 75%. Flagged for attempt 2 re-attempt.'
                      : 'Score < 75%. Move to cost recovery program.'}
                  </p>
                </button>
              </div>
            </div>

            {/* Optional Re-attempt schedule date for Attempt 1 */}
            {resolveOutcome === 'fail' && resolveAttemptNumber === 1 && (
              <div className="rounded-xl border p-3 text-xs border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200 space-y-2">
                <label className="font-bold text-amber-900 dark:text-amber-200 block text-xs">
                  Schedule Re-Attempt Date <span className="font-normal text-amber-700 dark:text-amber-400">(optional)</span>
                </label>
                <input
                  type="date"
                  min={manilaToday()}
                  value={reattemptDate}
                  onChange={(event) => setReattemptDate(event.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-amber-300 dark:border-amber-800 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 font-medium text-xs"
                />
                <p className="text-[11px] text-amber-700 dark:text-amber-400">
                  Optionally schedule attempt 2 now (today or later).
                </p>
              </div>
            )}

            {/* Cost recovery notification for Attempt 2 */}
            {resolveOutcome === 'fail' && resolveAttemptNumber === 2 && (
              <div className="rounded-xl border p-3 text-xs border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
                <p className="font-bold text-rose-900 dark:text-rose-200 text-xs">
                  Cost Recovery Progression
                </p>
                <p className="text-[11px] text-rose-700 dark:text-rose-300 mt-0.5">
                  Both remedial attempts will be failed. The student will be transferred to cost recovery.
                </p>
              </div>
            )}

            <div>
              <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">
                Notes <span className="font-normal text-slate-500 dark:text-slate-400">(optional)</span>
              </label>
              <textarea
                value={resolveNotes}
                onChange={(event) => setResolveNotes(event.target.value)}
                maxLength={500}
                rows={2}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900 text-slate-800 dark:text-slate-100"
              />
            </div>

            <p className="text-[11px] text-slate-500 dark:text-slate-400 italic">
              The student will be automatically notified in their own account.
            </p>

            <div className="pt-2 flex justify-end gap-2">
              <button
                type="button"
                onClick={resetResolveForm}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSubmitting || !hasValidRemedialScore || !resolveOutcome}
                className={`px-5 py-2 rounded-xl font-bold shadow-md transition-all text-white disabled:bg-slate-300 disabled:cursor-not-allowed ${
                  resolveOutcome === 'pass'
                    ? 'bg-emerald-600 hover:bg-emerald-700 shadow-emerald-600/20'
                    : resolveOutcome === null
                      ? 'bg-slate-400 shadow-none'
                      : resolveAttemptNumber === 1
                      ? 'bg-amber-600 hover:bg-amber-700 shadow-amber-600/20'
                      : 'bg-rose-600 hover:bg-rose-700 shadow-rose-600/20'
                }`}
              >
                {isSubmitting
                  ? 'Saving...'
                  : resolveOutcome === null
                    ? 'Enter score to continue'
                    : resolveOutcome === 'pass'
                    ? 'Save exam grade (pass)'
                    : resolveAttemptNumber === 1
                      ? 'Record re-attempt'
                      : 'Record cost recovery'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {costRecoveryRecord && (
        <Modal isOpen={Boolean(costRecoveryRecord)} onClose={() => setCostRecoveryRecord(null)} title="Record Cost Recovery Result">
          <form onSubmit={handleCostRecoverySubmit} className="space-y-4 text-xs">
            <p className="text-slate-600 dark:text-slate-300">{nameNode(costRecoveryRecord.studentName, 'Student name unavailable')} · {textOrUnavailable(costRecoveryRecord.subjectCode, 'Subject code unavailable')}</p>
            <p className="text-slate-500 dark:text-slate-400">Both remedial attempts were failed. Enter the final grade earned in the cost recovery program. A grade better than the retention trigger clears the student; otherwise the course is failed. The original course grade is not changed.</p>
            <label className="font-bold text-slate-700 dark:text-slate-300 block">
              Cost Recovery Final Grade (1.0 – 5.0)
              <input type="number" min="1" max="5" step="0.1" required value={costRecoveryGrade} onChange={(event) => setCostRecoveryGrade(event.target.value)} placeholder="e.g. 2.4"
                className="mt-1 w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900 text-slate-800 dark:text-slate-100 font-medium" />
            </label>
            <div className="pt-2 flex justify-end gap-2">
              <button type="button" onClick={() => setCostRecoveryRecord(null)} className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold">Cancel</button>
              <button type="submit" disabled={isSubmitting} className="px-5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:bg-slate-300 text-white font-bold">{isSubmitting ? 'Saving…' : 'Record result'}</button>
            </div>
          </form>
        </Modal>
      )}

      {isPolicyOpen && selectedPolicyRecord && (
        <Modal
          isOpen={isPolicyOpen}
          onClose={() => {
            setIsPolicyOpen(false);
            setSelectedPolicyRecord(null);
          }}
          title="Remedial Record"
        >
          <div className="space-y-4 text-xs">
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-900/60">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="font-bold text-slate-800 dark:text-slate-100">{nameNode(selectedPolicyRecord.studentName, 'Student name unavailable', false, String(selectedPolicyRecord.studentId))}</p>
                  <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">{textOrUnavailable(selectedPolicyRecord.studentNumber, 'Student number unavailable')} {'\u00b7'} {textOrUnavailable(selectedPolicyRecord.subjectCode, 'Subject code unavailable')} {'\u00b7'} {textOrUnavailable(selectedPolicyRecord.className, `Class name unavailable (${selectedPolicyRecord.classId})`)}</p>
                </div>
                {renderStatusBadge(selectedPolicyRecord.state)}
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2 text-[11px]">
                <div className="rounded-xl bg-white px-3 py-2 dark:bg-slate-950"><span className="block text-slate-500 dark:text-slate-400">Final Grade</span><span className="font-bold text-slate-800 dark:text-slate-100">{isFiniteNumber(selectedPolicyRecord.gwa) ? <GradeValue percentage={selectedPolicyRecord.percentage} grade={selectedPolicyRecord.gwa}>{formatGrade(selectedPolicyRecord.gwa)}</GradeValue> : 'Unavailable'}</span></div>
                <div className="rounded-xl bg-white px-3 py-2 dark:bg-slate-950"><span className="block text-slate-500 dark:text-slate-400">Recorded Score</span><span className="font-bold text-slate-800 dark:text-slate-100">{isFiniteNumber(selectedPolicyRecord.percentage) ? `${selectedPolicyRecord.percentage.toFixed(2)}%` : 'Unavailable'}</span></div>
              </div>
            </div>
            {selectedPolicyRecord.state === 'irregular_reenrollment' ? (
              <div className="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200 space-y-1.5">
                <p className="font-bold">Re-enrollment required outside DentiSYS</p>
                <p>A Failed (5.0) final course grade is not eligible for remedial attempts in DentiSYS. In-person re-enrollment outside DentiSYS is required.</p>
              </div>
            ) : selectedPolicyProgression && (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-3 rounded-xl border p-3 text-xs border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200">
                  <div><p className="font-bold text-emerald-800 dark:text-emerald-200">{stageLabel(selectedPolicyProgression.stage)}</p><p className="text-[10px] text-emerald-700/80 dark:text-emerald-300/80">Server-authoritative remedial stage</p></div>
                  {selectedPolicyProgression.stage === 'passed' && <CheckCircle2 className="h-4 w-4 text-emerald-600" />}
                </div>
                <div className="space-y-2">
                  {([1, 2] as AllowedAttempt[]).map(attemptNumber => {
                    const attempt = selectedPolicyProgression.attempts.find(item => item.attemptNumber === attemptNumber);
                    const status = attemptStatus(selectedPolicyProgression, attemptNumber);
                    return <div key={attemptNumber} className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white px-3 py-2.5 dark:border-slate-800 dark:bg-slate-950"><div className="flex-1"><p className="font-bold text-slate-800 dark:text-slate-100">Attempt {attemptNumber}</p><p className="text-[10px] text-slate-500 dark:text-slate-400">{attempt?.scheduledDate ? `Scheduled ${attempt.scheduledDate} · ` : ''}{isFiniteNumber(attempt?.percentage) ? `${attempt.percentage.toFixed(2)}% · ` : ''}{attemptStatusLabel(status)}</p>{attempt?.completedAt ? <p className="text-[10px] text-slate-500 dark:text-slate-400">Completed {formatRecordDate(attempt.completedAt)}</p> : attempt?.updatedAt ? <p className="text-[10px] text-slate-500 dark:text-slate-400">Last updated {formatRecordDate(attempt.updatedAt)}</p> : null}{attempt && <p className="mt-1 text-[10px] text-slate-600 dark:text-slate-300">{attempt.notes ?? <span className="text-slate-400 dark:text-slate-500">No notes</span>}</p>}</div><span className="text-[10px] font-bold text-slate-500 dark:text-slate-400">{status === 'passed' ? 'Passed' : status === 'failed' ? 'Failed' : status === 'pending' ? 'Pending' : status === 'available' ? 'Available' : 'Not started'}</span></div>;
                  })}
                </div>
                {isFiniteNumber(selectedPolicyProgression.costRecoveryGrade) && (
                  <div className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 dark:border-slate-800 dark:bg-slate-950">
                    <p className="font-bold text-slate-800 dark:text-slate-100">Cost recovery</p>
                    <p className="text-[10px] text-slate-500 dark:text-slate-400">Final grade {selectedPolicyProgression.costRecoveryGrade.toFixed(2)} · {selectedPolicyProgression.stage === 'cost_recovery_passed' ? 'Passed' : 'Failed'}{selectedPolicyProgression.costRecoveryRecordedAt ? ` · Recorded ${formatRecordDate(selectedPolicyProgression.costRecoveryRecordedAt)}` : ''}</p>
                  </div>
                )}
                <p className="rounded-xl border p-3 text-xs border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">Original final grade remains unchanged. A remedial pass changes progression readiness only. Legacy records are not interpreted as a new attempt.</p>
              </div>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
};
