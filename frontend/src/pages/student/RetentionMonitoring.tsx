import React, { useEffect, useState, useMemo } from 'react';
import { AlertCircle, AlertTriangle, Calendar, Clock, CheckCircle2, ChevronDown, ChevronUp, BookOpen, History } from 'lucide-react';
import { Card } from '../../components/Card';
import { Modal } from '../../components/Modal';
import Tabs from '../../components/Tabs';
import { useApp } from '../../context/AppContext';
import { useAuth } from '../../context/AuthContext';
import { canAccessAuthoritativeStudentBiometrics, isStudentPrototypeAllowed } from './studentGates';
import { useRuntimeConfig } from '../../context/RuntimeConfigContext';
import { StudentUnavailable } from './RealStudentSurfaces';
import { getStudentAcademicRetentionApi } from '../../services/apiClient';
import type { Student, StudentAcademicClass } from '../../types';
import GradeValue from '../../components/GradeValue';
import { formatGrade } from '../../utils/gradeHelper';
import { SortableHeader, ariaSort, compareValues, type SortState } from '../../components/SortableHeader';
import { formatSchoolYear } from '../../utils/schoolYear';
import { semesterLabel } from '../../utils/academicTermDefaults';

const courseKind = (cls: StudentAcademicClass): string | null => {
  const hasLab = Boolean(cls.meetings?.some(m => m.component === 'Laboratory') || cls.gradingComponentMode === 'lecture_laboratory' || cls.labRoom);
  const hasLec = Boolean(cls.meetings?.some(m => m.component === 'Lecture') || cls.gradingComponentMode || cls.lecRoom);
  if (hasLec && hasLab) return 'Lecture & Laboratory';
  if (hasLab) return 'Laboratory';
  if (hasLec) return 'Lecture';
  return cls.isClinical ? 'Clinical Lab' : null;
};

const retentionStateLabel = (state: string | null | undefined): string => {
  switch (state?.toLowerCase()) {
    case 'active': return 'Active';
    case 'remedial': return 'Remedial';
    case 'irregular_reenrollment': return 'Failed';
    case 'cleared': return 'Cleared';
    case 'archived': return 'Archived';
    default: return state || 'State unavailable';
  }
};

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
}

interface RemedialProgressionView {
  stage: RemedialStage;
  attempts: RemedialAttemptView[];
  passedAttempt: 1 | 2 | null;
  legacyUnclassified: boolean;
}

const isRecordValue = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
);

const readAttemptNumber = (value: unknown): 1 | 2 | null => (
  value === 1 || value === 2 || value === '1' || value === '2'
    ? Number(value) as 1 | 2
    : null
);

const readProgressionStage = (value: unknown): RemedialStage | null => (
  value === 'none'
    || value === 'attempt_1_pending'
    || value === 'attempt_2_available'
    || value === 'attempt_2_pending'
    || value === 'passed'
    || value === 'cost_recovery_required'
    || value === 'cost_recovery_passed'
    || value === 'cost_recovery_failed'
    || value === 'legacy_unclassified'
    ? value
    : null
);

const readRemedialProgression = (record: StudentAcademicClass): RemedialProgressionView => {
  const source = record as unknown as { remedialProgression?: unknown; remedial?: unknown };
  const rawProgression = source.remedialProgression
    ?? (isRecordValue(source.remedial) && 'stage' in source.remedial ? source.remedial : null);

  if (isRecordValue(rawProgression)) {
    const declaredStage = readProgressionStage(rawProgression.stage);
    const rawLegacyUnclassified = rawProgression.legacyUnclassified === true
      || rawProgression.legacy_unclassified === true;
    const stage = rawLegacyUnclassified ? 'legacy_unclassified' : (declaredStage ?? 'legacy_unclassified');
    const attempts = Array.isArray(rawProgression.attempts)
      ? rawProgression.attempts.flatMap(value => {
        if (!isRecordValue(value)) return [];
        const attemptNumber = readAttemptNumber(value.attemptNumber ?? value.attempt_number);
        if (!attemptNumber) return [];
        const rawDate = value.scheduledDate ?? value.scheduled_date;
        const rawStatus = value.outcome ?? value.status;
        return [{
          attemptNumber,
          scheduledDate: typeof rawDate === 'string' && rawDate.trim().length > 0 ? rawDate : null,
          percentage: typeof value.percentage === 'number' && Number.isFinite(value.percentage) ? value.percentage : null,
          status: rawStatus === 'pending' || rawStatus === 'passed' || rawStatus === 'failed' ? rawStatus : null,
        } as RemedialAttemptView];
      })
      : [];
    const passedAttempt = readAttemptNumber(rawProgression.passedAttempt ?? rawProgression.passed_attempt);
    const legacyUnclassified = rawLegacyUnclassified || stage === 'legacy_unclassified';
    return { stage, attempts, passedAttempt, legacyUnclassified };
  }

  if (isRecordValue(source.remedial) && Object.keys(source.remedial).length > 0) {
    return { stage: 'legacy_unclassified', attempts: [], passedAttempt: null, legacyUnclassified: true };
  }
  return { stage: 'none', attempts: [], passedAttempt: null, legacyUnclassified: false };
};

const attemptStatus = (progression: RemedialProgressionView, attemptNumber: 1 | 2): RemedialAttemptStatus | 'available' | 'not_started' => {
  const attempt = progression.attempts.find(item => item.attemptNumber === attemptNumber);
  if (attempt?.status) return attempt.status;
  if (progression.stage === 'attempt_1_pending' && attemptNumber === 1) return 'pending';
  if (progression.stage === 'attempt_2_available' && attemptNumber === 1) return 'failed';
  if (progression.stage === 'attempt_2_available' && attemptNumber === 2) return 'available';
  if (progression.stage === 'attempt_2_pending') return attemptNumber === 1 ? 'failed' : 'pending';
  if (progression.stage === 'passed') return progression.passedAttempt === attemptNumber ? 'passed' : attemptNumber < (progression.passedAttempt ?? 2) ? 'failed' : 'not_started';
  if (progression.stage === 'cost_recovery_required' || progression.stage === 'cost_recovery_passed' || progression.stage === 'cost_recovery_failed') return 'failed';
  return 'not_started';
};

const attemptStatusLabel = (status: RemedialAttemptStatus | 'available' | 'not_started'): string => {
  switch (status) {
    case 'pending': return 'Pending';
    case 'passed': return 'Passed';
    case 'failed': return 'Failed';
    case 'available': return 'Available';
    case 'not_started': return 'Not started';
    default: return '—';
  }
};

const GradePill: React.FC<{ grade: number | null; percentage?: number | null }> = ({ grade, percentage }) => {
  if (grade === null) {
    return <span className="text-slate-500 dark:text-slate-400 italic text-xs">Pending</span>;
  }
  const isSafe = grade < 2.5;
  const isLimit = grade === 2.5;

  return (
    <span className={`font-bold text-sm ${
      isSafe ? 'text-emerald-600 dark:text-emerald-400' : isLimit ? 'text-amber-600 dark:text-amber-400' : 'text-rose-600 dark:text-rose-400'
    }`}>
      <GradeValue percentage={percentage} grade={grade}>{formatGrade(grade)}</GradeValue>
    </span>
  );
};

export const RetentionMonitoring: React.FC = () => {
  const { user } = useAuth();
  const { students = [], settings } = useApp();

  const config = useRuntimeConfig();
  const isAuthoritative = canAccessAuthoritativeStudentBiometrics(user);

  const [authRecords, setAuthRecords] = useState<StudentAcademicClass[]>([]);
  const [atRiskCount, setAtRiskCount] = useState<number>(0);
  const [midtermAtRiskCount, setMidtermAtRiskCount] = useState<number>(0);
  const [currentSchoolYear, setCurrentSchoolYear] = useState<string | null>(null);
  const [hasPendingGrades, setHasPendingGrades] = useState(true);
  const [courseSort, setCourseSort] = useState<SortState<'none' | 'course'>>({ key: 'none', dir: 'asc' });
  const [activeTab, setActiveTab] = useState<'current' | 'remedials' | 'midterm' | 'past'>('current');
  const [reenrollCourse, setReenrollCourse] = useState<StudentAcademicClass | null>(null);
  const [loading, setLoading] = useState<boolean>(isAuthoritative);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isAuthoritative) return;
    setLoading(true);
    setError(null);
    getStudentAcademicRetentionApi()
      .then((res) => {
        setAuthRecords(res.retention.records);
        setAtRiskCount(res.retention.atRiskCount);
        setMidtermAtRiskCount(res.retention.midtermAtRiskCount ?? 0);
        setCurrentSchoolYear(res.retention.currentSchoolYear ?? null);
        setHasPendingGrades(res.retention.hasPendingGrades);
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : 'Could not load retention monitoring data. Reload the page.');
      })
      .finally(() => {
        setLoading(false);
      });
  }, [isAuthoritative]);

  const currentMockStudent = students.find(s =>
    s.email.toLowerCase() === (user?.login_email || '').toLowerCase() ||
    s.studentId.toLowerCase() === (user?.login_email || '').toLowerCase()
  ) || students[0];

  const studentName = isAuthoritative
    ? (user?.display_name || 'Student')
    : (currentMockStudent?.name || user?.display_name || 'Student');

  const studentId = isAuthoritative
    ? (user?.student?.student_number || '—')
    : (currentMockStudent?.studentId || '2024-DENT-0004');

  // Active School Year vs Past
  const { currentRecords, pastRecords } = useMemo(() => {
    const current: StudentAcademicClass[] = [];
    const past: StudentAcademicClass[] = [];
    authRecords.forEach(r => {
      if (r.isPast === true) {
        past.push(r);
      } else if (r.isCurrent === true || (r.isCurrent === undefined && currentSchoolYear !== null && r.schoolYear === currentSchoolYear)) {
        current.push(r);
      }
    });
    return {
      currentRecords: current,
      pastRecords: past,
    };
  }, [authRecords, currentSchoolYear]);

  // Deficient Records with Remedials
  const deficientRecords = useMemo(() => {
    return authRecords.filter(r => {
      const prog = readRemedialProgression(r);
      const state = (r.retentionState || '').toLowerCase();
      const isDeficient = state === 'remedial';
      return prog.stage !== 'none' || isDeficient;
    });
  }, [authRecords]);

  // Retention is computed only. Only the server's
  // classified progression can establish active remedial work.
  const remedialReviewRecords = deficientRecords.filter(record =>
    ['none', 'legacy_unclassified'].includes(readRemedialProgression(record).stage));
  const activeRemedialRecords = deficientRecords.filter(record => currentRecords.includes(record)
    && !['none', 'legacy_unclassified', 'passed', 'cost_recovery_passed'].includes(readRemedialProgression(record).stage));
  const remedialHistoryRecords = deficientRecords.filter(record =>
    !remedialReviewRecords.includes(record) && !activeRemedialRecords.includes(record));
  const remedialRecordCount = activeRemedialRecords.length + remedialHistoryRecords.length;

  // Midterm Advisory Records (published Midterm snapshot, before Final submission, 2.5 or worse)
  const midtermRiskRecords = useMemo(() => {
    return currentRecords.filter(r =>
      Boolean(r.midtermEvaluation?.isAtRisk)
      && r.midtermEvaluation?.published !== false
      && r.grade === null
    );
  }, [currentRecords]);

  // Current courses with a published Midterm advisory still waiting on a student's missing Midterm scores.
  const midtermWaitingRecords = useMemo(() => currentRecords.filter(r =>
    r.midtermEvaluation && r.midtermEvaluation.published !== false && !r.midtermEvaluation.complete && r.midtermEvaluation.totalCount > 0
    && r.grade === null && readRemedialProgression(r).stage === 'none'
  ), [currentRecords]);
  const byCourse = (rows: StudentAcademicClass[]) => courseSort.key === 'none' ? rows : [...rows].sort((a, b) => compareValues(a.courseCode, b.courseCode, courseSort.dir));

  // Group past records by school year & semester
  const pastSemesters = useMemo(() => {
    const groups: Record<string, { schoolYear: string; semester: string; records: StudentAcademicClass[] }> = {};
    pastRecords.forEach(r => {
      const sy = r.schoolYear || 'Historical';
      const sem = r.semester || 'Semester';
      const key = `${sy}__${sem}`;
      if (!groups[key]) {
        groups[key] = { schoolYear: sy, semester: sem, records: [] };
      }
      groups[key].records.push(r);
    });
    return Object.entries(groups).map(([key, data]) => ({
      key,
      schoolYear: data.schoolYear,
      semester: data.semester,
      records: data.records,
    }));
  }, [pastRecords]);

  const [expandedSemesters, setExpandedSemesters] = useState<Record<string, boolean>>({});

  const toggleSemester = (key: string) => {
    setExpandedSemesters(prev => ({
      ...prev,
      [key]: prev[key] === undefined ? false : !prev[key],
    }));
  };

  if (!isAuthoritative) {
    if (!isStudentPrototypeAllowed(user, config, 'academic')) return <StudentUnavailable title="Retention Monitoring unavailable" />;
    const threshold = typeof settings?.retentionThreshold === 'number' ? settings.retentionThreshold : null;
    const sampleSubjects = currentMockStudent?.enrolledSubjects ?? [];
    return (
      <div className="space-y-4 max-w-7xl mx-auto">
        <div role="status" className="p-4 rounded-xl bg-amber-50 text-amber-900 border border-amber-200">Development-only Retention prototype — sample data, not official academic decisions.</div>
        <Card className="p-5 space-y-3">
          <h2 className="font-bold">Course Performance Breakdown ({sampleSubjects.length} Enrolled)</h2>
          <p className="text-xs">Sample retention threshold: {threshold === null ? 'Unavailable' : threshold.toFixed(2)}</p>
          <div className="space-y-2 md:hidden">
            {sampleSubjects.length === 0 ? <p className="py-4 text-center text-xs text-slate-500">No sample courses available.</p> : sampleSubjects.map(subject => (
              <article key={subject.code} className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs dark:border-slate-800 dark:bg-slate-950/40">
                <h3 className="font-bold">{subject.code} · {subject.name}</h3>
                <dl className="mt-2 grid grid-cols-2 gap-2">
                  <div><dt className="text-[10px] text-slate-500">Sample Grade</dt><dd className="font-mono font-semibold">{formatGrade(subject.grade)}</dd></div>
                  <div><dt className="text-[10px] text-slate-500">Sample Standing</dt><dd>{threshold === null ? 'Unavailable' : subject.isClinical && subject.grade >= threshold ? 'Sample retention review' : 'No sample retention review'}</dd></div>
                </dl>
              </article>
            ))}
          </div>
          <div className="overflow-x-auto">
            <table className="hidden w-full min-w-[520px] text-left text-xs md:table">
              <thead className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400"><tr><th className="p-2">Course</th><th className="p-2">Sample Grade</th><th className="p-2">Sample Standing</th></tr></thead>
              <tbody>{sampleSubjects.length === 0 && <tr><td colSpan={3} className="p-2">No sample courses available.</td></tr>}{sampleSubjects.map(subject => <tr key={subject.code}>
                <td className="p-2">{subject.code} · {subject.name}</td>
                <td className="p-2 font-mono">{formatGrade(subject.grade)}</td>
                <td className="p-2">{threshold === null ? 'Unavailable' : subject.isClinical && subject.grade >= threshold ? 'Sample retention review' : 'No sample retention review'}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </Card>
      </div>
    );
  }

  if (loading) {
    return (
      <div role="status" className="rounded-3xl border border-slate-200/80 bg-white p-12 text-center text-sm font-semibold text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">Loading retention data…</div>
    );
  }

  if (error) {
    return (
      <div className="max-w-xl mx-auto pt-6" role="alert">
        <Card className="p-5 border-rose-200 bg-rose-50/60 dark:bg-rose-950/20 text-center space-y-3">
          <AlertCircle className="w-6 h-6 text-rose-600 mx-auto" />
          <p className="text-sm font-bold text-rose-900 dark:text-rose-100">{error}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="px-4 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-bold"
          >
            Retry
          </button>
        </Card>
      </div>
    );
  }

  const isStandingAtRisk = atRiskCount > 0;
  const standingPending = hasPendingGrades || currentRecords.length === 0 || currentRecords.some(record => record.grade === null);
  // "No grade yet" names a class with no grade; once any current subject is graded, the overall standing is only pending.
  const noGradeYet = currentRecords.every(record => record.grade === null);

  return (
    <div className="space-y-5">
      {/* 1. Header Bar: Simple & Direct */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-2">
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Student: <strong className="text-slate-700 dark:text-slate-200">{studentName}</strong> <span className="whitespace-nowrap">({studentId})</span>
        </p>

        {/* Status Pill & Limit */}
        <div className="flex flex-wrap items-center gap-3">
          <span className={`shrink-0 whitespace-nowrap px-3 py-1.5 rounded-xl text-xs font-bold ${
            isStandingAtRisk
              ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 border border-rose-200/60'
              : midtermAtRiskCount > 0
                ? 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 border border-amber-200/60'
                : standingPending ? 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300' : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200/60'
          }`}>
            {isStandingAtRisk ? 'Retention warning' : midtermAtRiskCount > 0 ? 'Midterm advisory' : standingPending ? (noGradeYet ? 'No grade yet' : 'Grades pending') : 'Active standing · Cleared'}
          </span>
          <span className="shrink-0 whitespace-nowrap text-xs font-mono bg-slate-100 dark:bg-slate-800 px-2.5 py-1.5 rounded-xl font-bold text-slate-600 dark:text-slate-300">
            Limit: 2.50
          </span>
        </div>
      </div>

      {/* 2. Simple Tabs */}
      <Tabs
        variant="section"
        color="blue"
        label="Retention views"
        value={activeTab}
        onChange={setActiveTab}
        tabs={[
          { id: 'current', label: 'Active Courses', icon: <BookOpen className="w-3.5 h-3.5" />, count: currentRecords.length },
          { id: 'remedials', label: 'Remedial Exams', icon: <Calendar className="w-3.5 h-3.5" />, count: remedialRecordCount > 0 ? remedialRecordCount : undefined, countTone: 'rose' },
          { id: 'midterm', label: 'Midterm Advisory', icon: <AlertTriangle className="w-3.5 h-3.5" />, count: midtermAtRiskCount > 0 ? midtermAtRiskCount : undefined, countTone: 'amber' },
          ...(pastRecords.length > 0 ? [{ id: 'past' as const, label: 'Past Courses', icon: <History className="w-3.5 h-3.5" />, count: pastRecords.length }] : []),
        ]}
      />

      {/* 3. Content Views */}

      {/* --- TAB 1: ACTIVE COURSES --- */}
      {activeTab === 'current' && (
        <Card className="overflow-hidden border border-slate-200 dark:border-slate-800 p-0">
          <div className="space-y-2 p-3 md:hidden">
            {currentRecords.length === 0 ? (
              <div className="px-6 py-14 text-center">
                <BookOpen className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" />
                <h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">No courses enrolled for the active term.</h3>
              </div>
            ) : byCourse(currentRecords).map(cls => {
              const isPending = cls.grade === null;
              const retentionState = (cls.retentionState || '').toLowerCase();
              const isAtRisk = retentionState === 'remedial';
              const isFailed = retentionState === 'irregular_reenrollment';
              const hasRemedial = readRemedialProgression(cls).stage !== 'none';
              return (
                <article key={cls.enrollmentId} className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs dark:border-slate-800 dark:bg-slate-950/40">
                  <h3 className="font-bold text-slate-800 dark:text-slate-100"><span className="font-mono text-blue-600 dark:text-blue-400">{cls.courseCode}</span> {'\u00b7'} {cls.courseName}</h3>
                  <p className="mt-0.5 text-[10px] text-slate-500 dark:text-slate-400">{[courseKind(cls), `${cls.units} Units`, cls.instructorName || 'Faculty'].filter(Boolean).join(' \u00b7 ')}</p>
                  <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2">
                    <div><dt className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">Midterm</dt><dd className="mt-0.5 font-semibold">{cls.midtermEvaluation?.complete ? <>{cls.midtermEvaluation.percentage !== null ? `${cls.midtermEvaluation.percentage.toFixed(1)}%` : '\u2014'}{cls.midtermEvaluation.isAtRisk && <span className="ml-1 text-[10px] text-amber-700 dark:text-amber-300">At risk</span>}</> : cls.grade !== null ? <span className="text-slate-400 dark:text-slate-500">{'\u2014'}</span> : <span className="italic text-slate-500">Pending</span>}</dd></div>
                    <div><dt className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">Final Grade</dt><dd className="mt-0.5"><GradePill grade={cls.grade} percentage={cls.percentage} /></dd></div>
                    <div className="col-span-2"><dt className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">Standing</dt><dd className="mt-0.5 flex flex-wrap items-center gap-2"><span className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${!isPending && (isAtRisk || isFailed) ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300' : !isPending ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'}`}>{isPending ? 'In progress' : isFailed ? 'Failed' : isAtRisk ? 'Deficient' : 'Cleared'}</span></dd></div>
                  </dl>
                  {(isFailed || hasRemedial) && (
                    <div className="mt-2.5 flex justify-end border-t border-slate-200/70 pt-2 dark:border-slate-800/80">
                      {isFailed ? (
                        <button
                          type="button"
                          onClick={() => setReenrollCourse(cls)}
                          className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-rose-200/80 bg-rose-50 px-3 py-1.5 text-[11px] font-bold text-rose-700 transition-colors hover:border-rose-300 hover:bg-rose-100 dark:border-rose-800/60 dark:bg-rose-950/40 dark:text-rose-300 dark:hover:border-rose-700 dark:hover:bg-rose-950/70 cursor-pointer"
                        >
                          <span>Re-enroll</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setActiveTab('remedials')}
                          className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-rose-200/80 bg-rose-50 px-3 py-1.5 text-[11px] font-bold text-rose-700 transition-colors hover:border-rose-300 hover:bg-rose-100 dark:border-rose-800/60 dark:bg-rose-950/40 dark:text-rose-300 dark:hover:border-rose-700 dark:hover:bg-rose-950/70 cursor-pointer"
                        >
                          <Calendar className="h-3.5 w-3.5 shrink-0" />
                          <span>View exam</span>
                        </button>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
          <div className="hidden table-pin table-pin-first md:block">
            <table className="w-full min-w-[560px] text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 font-bold uppercase tracking-wider text-[10px] bg-slate-50/50 dark:bg-slate-800/40">
                  <th className="py-3 px-4" aria-sort={ariaSort(courseSort, 'course')}><SortableHeader label="Course" sortKey="course" sort={courseSort} onSort={setCourseSort} /></th>
                  <th className="py-3 px-4 text-center">Midterm</th>
                  <th className="py-3 px-4 text-center">Final Grade</th>
                  <th className="py-3 px-4 text-center">Standing</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60 font-medium">
                {currentRecords.length === 0 ? (
                  <tr>
                    <td colSpan={5}>
                      <div className="px-6 py-14 text-center">
                        <BookOpen className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" />
                        <h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">No courses enrolled for the active term.</h3>
                      </div>
                    </td>
                  </tr>
                ) : (
                  byCourse(currentRecords).map(cls => {
                    const isPending = cls.grade === null;
                    const retentionState = (cls.retentionState || '').toLowerCase();
                    const isAtRisk = retentionState === 'remedial';
                    const isFailed = retentionState === 'irregular_reenrollment';
                    const prog = readRemedialProgression(cls);
                    const hasRemedial = prog.stage !== 'none';

                    return (
                      <tr key={cls.enrollmentId} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40 transition-colors">
                        <td className="py-3.5 px-4">
                          <div className="space-y-0.5">
                            <span className="font-mono font-bold text-blue-600 dark:text-blue-400 text-sm mr-2 whitespace-nowrap">
                              {cls.courseCode}
                            </span>
                            <span className="text-slate-800 dark:text-slate-100 font-semibold">
                              {cls.courseName}
                            </span>
                            <div className="text-[10px] text-slate-500 dark:text-slate-400">
                              {[courseKind(cls), `${cls.units} Units`, cls.instructorName || 'Faculty'].filter(Boolean).join(' · ')}
                            </div>
                          </div>
                        </td>

                        <td className="py-3.5 px-4 text-center">
                          {cls.midtermEvaluation?.complete ? (
                            <div className="inline-flex flex-col items-center">
                              <span className="font-mono font-bold text-slate-800 dark:text-slate-100">
                                {cls.midtermEvaluation.percentage !== null ? `${cls.midtermEvaluation.percentage.toFixed(1)}%` : '—'}
                              </span>
                              {cls.midtermEvaluation.isAtRisk && (
                                <span className="text-[9px] font-bold text-amber-600 dark:text-amber-400">
                                  At risk
                                </span>
                              )}
                            </div>
                          ) : cls.grade !== null ? (
                            <span className="text-slate-400 dark:text-slate-500">—</span>
                          ) : (
                            <span className="text-slate-500 dark:text-slate-400 italic">Pending</span>
                          )}
                        </td>

                        <td className="py-3.5 px-4 text-center">
                          <GradePill grade={cls.grade} percentage={cls.percentage} />
                        </td>

                        <td className="py-3.5 px-4 text-center">
                          <div className="flex items-center justify-center gap-2">
                            <span className={`shrink-0 whitespace-nowrap px-2.5 py-0.5 rounded-full text-[10px] font-bold ${
                              !isPending && (isAtRisk || isFailed)
                                ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300'
                                : !isPending
                                  ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                                  : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                            }`}>
                              {isPending ? 'In progress' : isFailed ? 'Failed' : isAtRisk ? 'Deficient' : 'Cleared'}
                            </span>
                          </div>
                        </td>

                        <td className="py-3 px-4 text-right">
                          {isFailed ? (
                            <button
                              type="button"
                              onClick={() => setReenrollCourse(cls)}
                              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-rose-200/80 bg-rose-50 px-2.5 py-1.5 text-[11px] font-bold text-rose-700 transition-colors hover:border-rose-300 hover:bg-rose-100 dark:border-rose-800/60 dark:bg-rose-950/40 dark:text-rose-300 dark:hover:border-rose-700 dark:hover:bg-rose-950/70 cursor-pointer"
                            >
                              <span>Re-enroll</span>
                            </button>
                          ) : hasRemedial ? (
                            <button
                              type="button"
                              onClick={() => setActiveTab('remedials')}
                              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-rose-200/80 bg-rose-50 px-2.5 py-1.5 text-[11px] font-bold text-rose-700 transition-colors hover:border-rose-300 hover:bg-rose-100 dark:border-rose-800/60 dark:bg-rose-950/40 dark:text-rose-300 dark:hover:border-rose-700 dark:hover:bg-rose-950/70 cursor-pointer"
                            >
                              <Calendar className="h-3.5 w-3.5 shrink-0" />
                              <span>View exam</span>
                            </button>
                          ) : (
                            <span className="text-slate-400 dark:text-slate-500">{'\u2014'}</span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* --- TAB 2: REMEDIAL EXAMS (CARDS) --- */}
      {activeTab === 'remedials' && (
        deficientRecords.length === 0 ? (
          <Card className="p-8 text-center space-y-2 border border-slate-200 dark:border-slate-800">
            <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto" />
            <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">{standingPending ? 'Remedial requirements pending' : 'No remedial exams required'}</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">{standingPending ? 'Final grades are pending; remedial requirements cannot yet be confirmed.' : 'No remedial requirements are recorded.'}</p>
          </Card>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {remedialReviewRecords.length > 0 && <h3 className="md:col-span-2 font-bold text-sm">Retention Review / Unassigned</h3>}
            {remedialReviewRecords.map(cls => <Card key={cls.enrollmentId} className="p-4 border border-slate-200 dark:border-slate-800 space-y-2">
              <h4 className="text-xs font-bold"><span className="font-mono text-blue-600 mr-2">{cls.courseCode}</span>{cls.courseName}</h4>
              <p className="text-xs">Original Course Grade: {cls.grade === null ? 'Pending' : <GradeValue percentage={cls.percentage} grade={cls.grade}>{formatGrade(cls.grade)}</GradeValue>}</p>
              <p className="text-xs">Retention: {retentionStateLabel(cls.retentionState)}</p>
              <p className="text-[10px] text-slate-500">{semesterLabel(cls.semester)} · {formatSchoolYear(cls.schoolYear)}</p>
              <p className="text-xs font-semibold">{readRemedialProgression(cls).stage === 'none' ? 'No remedial attempt assigned.' : 'Remedial progression needs Faculty review.'}</p>
            </Card>)}
            {[...activeRemedialRecords, ...remedialHistoryRecords].map((cls, index) => {
              const progression = readRemedialProgression(cls);
              const attempt1 = progression.attempts.find(a => a.attemptNumber === 1);
              const attempt2 = progression.attempts.find(a => a.attemptNumber === 2);
              const activeAttemptNumber = progression.passedAttempt ?? (progression.stage === 'attempt_2_available' || progression.stage === 'attempt_2_pending' ? 2 : 1);
              const activeAttempt = activeAttemptNumber === 2 ? attempt2 : attempt1;
              const isCostRecovery = progression.stage === 'cost_recovery_required' || progression.stage === 'cost_recovery_failed' || progression.stage === 'cost_recovery_passed';

              return (
                <React.Fragment key={cls.enrollmentId}>
                {(index === 0 || index === activeRemedialRecords.length) && <h3 className="md:col-span-2 font-bold text-sm">{index < activeRemedialRecords.length ? 'Active Remediation' : 'Completed / Historical Remediation'}</h3>}
                <Card className="p-4 border border-slate-200 dark:border-slate-800 space-y-3">
                  <div className="flex items-start justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-2">
                    <div>
                      <span className="font-mono font-bold text-blue-600 dark:text-blue-400 text-sm">
                        {cls.courseCode}
                      </span>
                      <h4 className="text-xs font-bold text-slate-800 dark:text-slate-100 leading-tight">
                        {cls.courseName}
                      </h4>
                      <p className="text-[10px] text-slate-500 dark:text-slate-400">Faculty: {cls.instructorName || 'Faculty'}</p>
                    </div>
                    <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">
                      Grade: {cls.grade !== null ? <GradeValue percentage={cls.percentage} grade={cls.grade}>{formatGrade(cls.grade)}</GradeValue> : '—'}
                    </span>
                  </div>

                  <p className="text-[10px] text-slate-500">{semesterLabel(cls.semester)} · {formatSchoolYear(cls.schoolYear)} · {progression.stage.replaceAll('_', ' ')}</p>
                  {/* Scheduled Exam Date */}
                  <div className="flex items-start gap-3 rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
                    <Clock className="mt-0.5 h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
                    <div>
                      <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 block">
                        {progression.stage === 'passed' ? 'Passed Exam Date' : isCostRecovery ? 'Remedial Exam History' : activeAttempt?.status === 'pending' ? 'Scheduled Exam Date' : 'Exam Schedule'}
                      </span>
                      <span className="text-sm font-mono font-extrabold text-slate-800 dark:text-slate-100">
                        {isCostRecovery ? 'Both remedial attempts completed' : progression.stage === 'passed' ? activeAttempt?.scheduledDate || 'Date unavailable' : activeAttempt?.status === 'pending' ? activeAttempt.scheduledDate || 'Schedule to be announced by faculty' : 'Schedule to be announced by faculty'}
                      </span>
                    </div>
                  </div>

                  {/* Attempts Progression */}
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    {([1, 2] as const).map(attemptNum => {
                      const att = progression.attempts.find(item => item.attemptNumber === attemptNum);
                      const attStatus = attemptStatus(progression, attemptNum);
                      const attLabel = attemptStatusLabel(attStatus);

                      return (
                        <div
                          key={attemptNum}
                          className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30"
                        >
                          <div className="flex items-center justify-between text-[11px] font-bold mb-1">
                            <span className="text-slate-600 dark:text-slate-300">
                              {attemptNum === 1 ? 'Attempt 1' : 'Attempt 2'}
                            </span>
                            <span className={`px-1.5 py-0.2 rounded text-[9px] font-bold ${
                              attStatus === 'passed'
                                ? 'bg-emerald-100 text-emerald-800'
                                : attStatus === 'failed'
                                  ? 'bg-rose-100 text-rose-800'
                                  : attStatus === 'pending'
                                    ? 'bg-blue-100 text-blue-800'
                                    : 'bg-slate-200 text-slate-600'
                            }`}>
                              {attLabel}
                            </span>
                          </div>
                          <span className="font-mono text-[10px] text-slate-500 block">
                            {typeof att?.percentage === 'number' ? `Score: ${att.percentage.toFixed(1)}%` : 'No score yet'}
                            {att?.scheduledDate && <span className="block">Exam Date: {att.scheduledDate}</span>}
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  {/* Cost Recovery Warning */}
                  {isCostRecovery && (
                    <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
                      {progression.stage === 'cost_recovery_passed' ? 'Cost recovery passed · Course cleared.' : progression.stage === 'cost_recovery_failed' ? 'Cost recovery failed · Course remains unresolved.' : 'Cost recovery required (both remedial attempts completed without passing).'}
                    </div>
                  )}
                </Card>
                </React.Fragment>
              );
            })}
          </div>
        )
      )}

      {/* --- TAB 3: MIDTERM ADVISORY (NO REMEDIAL EXAM, JUST REMINDER) --- */}
      {activeTab === 'midterm' && (
        <div className="space-y-3">
          {midtermWaitingRecords.map(record => (
            <p key={record.enrollmentId} role="status" className="text-xs text-blue-700 dark:text-blue-300">
              Waiting for all midterm scores in {record.courseCode} ({record.midtermEvaluation?.gradedCount ?? 0} of {record.midtermEvaluation?.totalCount ?? 0} graded).
            </p>
          ))}
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
            <strong>Advisory Reminder:</strong> Remedial exams are not held at midterm. This is an early notification to consult your Faculty before final exams.
          </div>

          <Card className="overflow-hidden border border-slate-200 dark:border-slate-800 max-md:p-0">
            <div className="space-y-2 p-3 md:hidden">
              {midtermRiskRecords.length === 0 ? (
                <div className="px-6 py-14 text-center">
                  <CheckCircle2 className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" />
                  <h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">{currentRecords.length === 0 ? 'No current courses available for a midterm advisory.' : 'No courses are on the Midterm Advisory.'}</h3>
                </div>
              ) : byCourse(midtermRiskRecords).map(cls => (
                <article key={cls.enrollmentId} className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs dark:border-slate-800 dark:bg-slate-950/40">
                  <h3 className="font-bold text-slate-800 dark:text-slate-100"><span className="font-mono text-blue-600 dark:text-blue-400">{cls.courseCode}</span> · {cls.courseName}</h3>
                  <p className="mt-0.5 text-[10px] text-slate-500 dark:text-slate-400">Faculty: {cls.instructorName || 'Faculty'}</p>
                  <dl className="mt-3 grid grid-cols-2 gap-2">
                    <div><dt className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">Midterm Score</dt><dd className="mt-0.5 font-mono font-bold">{typeof cls.midtermEvaluation?.percentage === 'number' ? `${cls.midtermEvaluation.percentage.toFixed(1)}%` : 'Pending'}</dd></div>
                    <div><dt className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">Midterm Grade</dt><dd className="mt-0.5 font-mono font-extrabold text-amber-600 dark:text-amber-400">{typeof cls.midtermEvaluation?.grade === 'number' ? <GradeValue percentage={cls.midtermEvaluation.percentage} raw={cls.midtermEvaluation.rawPercentage} period="Midterm" grade={cls.midtermEvaluation.grade}>{formatGrade(cls.midtermEvaluation.grade)}</GradeValue> : 'Pending'}</dd></div>
                    <div className="col-span-2"><dt className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">Recommendation</dt><dd className="mt-0.5 text-slate-600 dark:text-slate-300"><span className="block font-bold">At risk · Midterm</span>Review lessons and consult your Faculty before finals.</dd></div>
                  </dl>
                </article>
              ))}
            </div>
            <div className="hidden table-pin table-pin-first md:block">
              <table className="w-full min-w-[620px] text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 font-bold uppercase tracking-wider text-[10px] bg-slate-50/50 dark:bg-slate-800/40">
                    <th className="py-3 px-4" aria-sort={ariaSort(courseSort, 'course')}><SortableHeader label="Course" sortKey="course" sort={courseSort} onSort={setCourseSort} /></th>
                    <th className="py-3 px-4 text-center">Midterm Score</th>
                    <th className="py-3 px-4 text-center">Midterm Grade</th>
                    <th className="py-3 px-4">Recommendation</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60 font-medium">
                  {midtermRiskRecords.length === 0 ? (
                    <tr>
                      <td colSpan={4}>
                        <div className="px-6 py-14 text-center">
                          <CheckCircle2 className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" />
                          <h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">{currentRecords.length === 0 ? 'No current courses available for a midterm advisory.' : 'No courses are on the Midterm Advisory.'}</h3>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    byCourse(midtermRiskRecords).map(cls => (
                      <tr key={cls.enrollmentId} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40 transition-colors">
                        <td className="py-3.5 px-4">
                          <span className="font-mono font-bold text-blue-600 dark:text-blue-400 text-sm mr-2">
                            {cls.courseCode}
                          </span>
                          <span className="font-semibold text-slate-800 dark:text-slate-100">
                            {cls.courseName}
                          </span>
                          <div className="text-[10px] text-slate-500 dark:text-slate-400">
                            Faculty: {cls.instructorName || 'Faculty'}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 text-center font-mono font-bold text-slate-800 dark:text-slate-100">
                          {typeof cls.midtermEvaluation?.percentage === 'number' ? `${cls.midtermEvaluation.percentage.toFixed(1)}%` : 'Pending'}
                        </td>
                        <td className="py-3.5 px-4 text-center font-mono font-extrabold text-amber-600 dark:text-amber-400">
                          {typeof cls.midtermEvaluation?.grade === 'number' ? <GradeValue percentage={cls.midtermEvaluation.percentage} raw={cls.midtermEvaluation.rawPercentage} period="Midterm" grade={cls.midtermEvaluation.grade}>{formatGrade(cls.midtermEvaluation.grade)}</GradeValue> : 'Pending'}
                        </td>
                        <td className="py-3.5 px-4 text-slate-500">
                          <span className="block font-bold">At risk · Midterm</span>
                          Review lessons and consult your Faculty before finals.
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}

      {/* --- TAB 4: PAST COURSES --- */}
      {activeTab === 'past' && (
        pastSemesters.length === 0 ? (
          <Card className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
            No past course history available.
          </Card>
        ) : (
          <div className="space-y-3">
            {pastSemesters.map(sem => {
              const isExpanded = expandedSemesters[sem.key] ?? true;

              return (
                <div
                  key={sem.key}
                  className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden bg-white dark:bg-slate-900"
                >
                  <button
                    type="button"
                    onClick={() => toggleSemester(sem.key)}
                    className="w-full flex items-center justify-between p-3.5 bg-slate-50/70 hover:bg-slate-100/70 dark:bg-slate-800/40 text-left cursor-pointer"
                  >
                    <div>
                      <h4 className="font-bold text-xs text-slate-800 dark:text-slate-100">
                        {formatSchoolYear(sem.schoolYear)} · {semesterLabel(sem.semester)}
                      </h4>
                      <p className="text-[10px] text-slate-500 dark:text-slate-400">
                        {sem.records.length} {sem.records.length === 1 ? 'Course' : 'Courses'}
                      </p>
                    </div>
                    {isExpanded ? <ChevronUp className="w-4 h-4 text-slate-400" /> : <ChevronDown className="w-4 h-4 text-slate-400" />}
                  </button>

                  {isExpanded && (
                    <>
                    <ul className="divide-y divide-slate-100 border-t border-slate-100 px-3 dark:divide-slate-800 dark:border-slate-800 md:hidden">
                      {sem.records.map(cls => (
                        <li key={cls.enrollmentId} className="space-y-2 py-3 text-xs">
                          <h5 className="font-bold text-slate-800 dark:text-slate-100"><span className="font-mono text-blue-600 dark:text-blue-400">{cls.courseCode}</span> · {cls.courseName}</h5>
                          <dl className="grid grid-cols-2 gap-2">
                            <div><dt className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">Grade</dt><dd className="mt-0.5"><GradePill grade={cls.grade} percentage={cls.percentage} /></dd></div>
                            <div><dt className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">Status</dt><dd className="mt-0.5 text-[10px] font-bold text-slate-600 dark:text-slate-300">{retentionStateLabel(cls.retentionState)}</dd></div>
                          </dl>
                        </li>
                      ))}
                    </ul>
                    <div className="hidden table-pin table-pin-first border-t border-slate-100 p-3 dark:border-slate-800 md:block">
                      <table className="w-full min-w-[520px] text-left text-xs border-collapse">
                        <thead>
                          <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 font-bold uppercase tracking-wider text-[10px]">
                            <th className="py-2 px-3">Course</th>
                            <th className="py-2 px-3 text-center">Grade</th>
                            <th className="py-2 px-3">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60 font-medium">
                          {sem.records.map(cls => (
                            <tr key={cls.enrollmentId}>
                              <td className="py-2.5 px-3">
                                <span className="font-mono font-bold text-blue-600 mr-2">{cls.courseCode}</span>
                                <span>{cls.courseName}</span>
                              </td>
                              <td className="py-2.5 px-3 text-center">
                                <GradePill grade={cls.grade} percentage={cls.percentage} />
                              </td>
                              <td className="py-2.5 px-3">
                                <span className="text-[10px] font-bold text-slate-600 dark:text-slate-300">
                                  {retentionStateLabel(cls.retentionState)}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )
      )}

      {reenrollCourse && (
        <Modal
          isOpen={Boolean(reenrollCourse)}
          onClose={() => setReenrollCourse(null)}
          title="Course Re-enrollment"
        >
          <div className="space-y-4 text-xs">
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-900/60">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="font-bold text-slate-800 dark:text-slate-100">
                    <span className="font-mono text-blue-600 dark:text-blue-400 mr-1.5">{reenrollCourse.courseCode}</span>
                    {reenrollCourse.courseName}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                    {reenrollCourse.className} {'\u00b7'} {reenrollCourse.instructorName || 'Faculty'}
                  </p>
                </div>
                <span className="shrink-0 whitespace-nowrap rounded-full bg-rose-50 px-2.5 py-0.5 text-[10px] font-bold text-rose-700 border border-rose-200/60 dark:bg-rose-950/40 dark:text-rose-300">
                  Failed
                </span>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2 text-[11px]">
                <div className="rounded-xl bg-white px-3 py-2 dark:bg-slate-950">
                  <span className="block text-slate-500 dark:text-slate-400">Final Grade</span>
                  <span className="font-bold text-slate-800 dark:text-slate-100">
                    {reenrollCourse.grade !== null ? <GradeValue percentage={reenrollCourse.percentage} grade={reenrollCourse.grade}>{formatGrade(reenrollCourse.grade)}</GradeValue> : 'Pending'}
                  </span>
                </div>
                <div className="rounded-xl bg-white px-3 py-2 dark:bg-slate-950">
                  <span className="block text-slate-500 dark:text-slate-400">Standing</span>
                  <span className="font-bold text-rose-700 dark:text-rose-300">Failed</span>
                </div>
              </div>
            </div>
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200 space-y-1.5">
              <p className="font-bold">In-person re-enrollment required outside DentiSYS</p>
              <p>A Failed (5.0) final course grade is not eligible for remedial exams in DentiSYS. Coordinate with the College of Dental Medicine office to re-enroll in this course in person.</p>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
};
