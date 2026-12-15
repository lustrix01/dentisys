import React, { useMemo, useState, useEffect, useRef, useCallback } from 'react';
import { useIsPhone } from '../../hooks/useIsPhone';
import {
  CheckCircle2,
  Clock3,
  History,
  Send,
  Briefcase,
  Copy,
  AlertCircle,
  XCircle,
  Search,
  BookMarked,
  UserPlus,
  CalendarDays,
  Filter,
  Inbox,
  Info
} from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { Card } from '../../components/Card';
import Tabs from '../../components/Tabs';
import { showFeedback, requestConfirmation } from '../../components/FeedbackCenter';
import { useApp } from '../../context/AppContext';
import { useAuth } from '../../context/AuthContext';
import { readSharedFilters, sharedClassForPage, sharedCourseForPage, sharedYearForPage, writeSharedClass, writeSharedCourse, writeSharedFilters, writeSharedSchoolYear } from '../../utils/sharedFilters';
import { EmailHistoryTable } from '../../components/email/EmailHistoryTable';
import type { EmailAction } from '../../components/email/emailHistory';
import { EmailPreviewModal, EmailPreviewType } from '../../components/email/EmailPreviewModal';
import {
  createSecretaryInvitation,
  fetchSecretaryInvitations,
  revokeSecretaryInvitation,
  SecretaryInvitation,
  validateBicolUEmail,
} from '../../services/authService';
import { createStudentInvitation, removeSecretaryAppointmentApi, getFacultyRetentionApi, saveFacultyRemedialApi, sendFacultyEmailApi, type FacultyRetentionRecord } from '../../services/apiClient';
import { Student } from '../../types';
import { SortableHeader, ariaSort, comparePersonNames, type PersonNameLike, type SortState } from '../../components/SortableHeader';
import { sheetName } from '../../utils/officialGradeSheetExport';
import { NamesToggle, StudentEmail, StudentName } from '../../components/NamePrivacyToggle';
import { formatSchoolYear } from '../../utils/schoolYear';
import { formatClassFilterOption } from '../../utils/classSectionLabel';
import { courseOptions, sectionOptions } from '../../utils/emailRecipientFilter';
import { getFacultyStudentsApi, getFacultyClassesApi, getFacultyEmailLogsApi } from '../../services/apiClient';

type Tab = 'student_invites' | 'secretary' | 'midterm_advisory' | 'remedial' | 'history';

const initialLogs: EmailAction[] = [];
const isOfficialBicolEmail = (email: string): boolean => validateBicolUEmail(email, ['bicol-u.edu.ph']).isValid;

type StudentSort = SortState<'default' | 'student'>;
const sortByStudent = <T,>(rows: T[], sort: StudentSort, person: (row: T) => PersonNameLike): T[] => (
  sort.key === 'default' ? rows : [...rows].sort((a, b) => comparePersonNames(person(a), person(b), sort.dir))
);

/** A notice row's Student name as listed: `SURNAME, First Middle Suffix` (UI-001); empty when the record has no name. */
const noticeName = (row: FacultyRetentionRecord): string => (row.studentName ? sheetName({ ...row, name: row.studentName }) : '');
/** The listed name and email of a notice row, hidden until Show names (15.2); the fallback text when the record has none. */
const noticeNameNode = (row: FacultyRetentionRecord): React.ReactNode => (row.studentName ? <StudentName name={noticeName(row)} studentKey={String(row.studentId || row.enrollmentId)} /> : 'Student name unavailable');
const noticeEmailNode = (row: FacultyRetentionRecord): React.ReactNode => (row.email ? <StudentEmail email={row.email} studentKey={String(row.studentId || row.enrollmentId)} /> : 'No valid institutional email on file');

const remedialDateLabel = (value?: string | null): string | undefined => {
  if (!value) return undefined;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return value;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12));
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' }).format(date);
};

const manilaToday = (): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());

export const EmailManagement: React.FC = () => {
  const { user } = useAuth();
  const isPhone = useIsPhone();

  const [dbStudents, setDbStudents] = useState<Student[]>([]);
  const [classes, setClasses] = useState<any[]>([]);
  const [retentionRecords, setRetentionRecords] = useState<FacultyRetentionRecord[]>([]);
  const [serverUnpublishedMidtermCount, setServerUnpublishedMidtermCount] = useState<number | undefined>(undefined);
  const [serverUnsubmittedFinalCount, setServerUnsubmittedFinalCount] = useState<number | undefined>(undefined);
  const [currentSchoolYear, setCurrentSchoolYear] = useState<string>('');
  const [selectedSchoolYear, setSelectedSchoolYear] = useState<string>('all');
  const syInitializedRef = useRef(false);

  useEffect(() => {
    Promise.all([
      getFacultyStudentsApi().catch(() => []),
      getFacultyClassesApi().catch(() => ({ status: 'success', currentSchoolYear: '', classes: [] })),
    ]).then(([stRes, clsRes]) => {
      if (Array.isArray(stRes)) {
        setDbStudents(stRes as unknown as Student[]);
      }
      if (clsRes?.classes && Array.isArray(clsRes.classes)) {
        // CLS-003: Cancelled and Created-by-mistake classes are hidden.
        setClasses(clsRes.classes.filter((c: any) => c.archiveReason !== 'cancelled' && c.archiveReason !== 'mistake'));
      }
      const curSy = clsRes?.currentSchoolYear || '';
      if (curSy) {
        setCurrentSchoolYear(curSy);
        if (!syInitializedRef.current) {
          // 14.10: start on the school year, course and class chosen on another page, when this page has them.
          const shared = readSharedFilters(user?.user_id);
          const visible: any[] = (Array.isArray(clsRes?.classes) ? clsRes.classes : [])
            .filter((c: any) => c.archiveReason !== 'cancelled' && c.archiveReason !== 'mistake');
          const year = sharedYearForPage(shared, {
            years: visible.map((c: any) => c.schoolYear as string).filter(Boolean),
            currentYear: curSy,
            allowAll: true,
          }) ?? curSy;
          setSelectedSchoolYear(year);
          const inYear = visible.filter((c: any) => year === 'all' || c.schoolYear === year);
          const course = sharedCourseForPage(shared, { codes: inYear.map((c: any) => c.courseCode as string), allowAll: true });
          if (course) setSelectedCourse(course);
          const classId = sharedClassForPage(shared, {
            ids: inYear
              .filter((c: any) => !course || course === 'all' || c.courseCode === course)
              .map((c: any) => String(c.csId || c.id || '')),
          });
          if (classId) setSelectedClassId(classId);
          syInitializedRef.current = true;
        }
      } else if (!syInitializedRef.current && clsRes?.classes && clsRes.classes.length > 0) {
        const syOptions = Array.from(new Set(clsRes.classes.map((c: any) => c.schoolYear).filter(Boolean))).sort().reverse();
        if (syOptions.length > 0) {
          setSelectedSchoolYear(syOptions[0] as string);
          syInitializedRef.current = true;
        }
      }
    });
  }, []);

  const classSchoolYearMap = useMemo(() => {
    const map = new Map<string, string>();
    classes.forEach(c => {
      if (c.schoolYear) {
        map.set(String(c.id), c.schoolYear);
        map.set(String(c.csId), c.schoolYear);
        if (c.csName) map.set(c.csName, c.schoolYear);
        if (c.block) map.set(c.block, c.schoolYear);
      }
    });
    return map;
  }, [classes]);

  const availableSchoolYears = useMemo(() => {
    const years = new Set<string>();
    if (currentSchoolYear) years.add(currentSchoolYear);
    classes.forEach(c => {
      if (c.schoolYear) years.add(c.schoolYear);
    });
    return Array.from(years).sort((a, b) => b.localeCompare(a));
  }, [classes, currentSchoolYear]);

  const assignedClasses = useMemo(() => {
    const filtered = selectedSchoolYear === 'all'
      ? classes
      : classes.filter(c => c.schoolYear === selectedSchoolYear);
    return filtered;
  }, [classes, selectedSchoolYear]);

  const classIdOf = (classItem: any) => String(classItem.csId || classItem.id || '');

  // Deep links from Retention Monitoring can preselect one or more notice recipients.
  const [searchParams] = useSearchParams();
  const [tab, setTab] = useState<Tab>(() => {
    const requestedTab = searchParams.get('tab');
    return requestedTab === 'remedial' || requestedTab === 'midterm_advisory' ? requestedTab : 'student_invites';
  });
  const preselectEnrollmentIds = useRef(searchParams.getAll('enrollment'));
  const [selected, setSelected] = useState<string[]>([]);

  // Filter Dropdown States
  const [selectedClassId, setSelectedClassId] = useState<string>('all');
  const selectedClass = useMemo(
    () => classes.find(classItem => classIdOf(classItem) === selectedClassId) ?? null,
    [classes, selectedClassId],
  );
  // Email History has its own type filter; it is not the class selector.
  const [historyTypeFilter, setHistoryTypeFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  // Course and class section narrow the eligible recipient rows; individual recipients are selected from the rows.
  const [selectedCourse, setSelectedCourse] = useState<string>('all');
  const courses = useMemo(() => courseOptions(assignedClasses), [assignedClasses]);
  const sectionChoices = useMemo(() => sectionOptions(assignedClasses, selectedCourse), [assignedClasses, selectedCourse]);

  useEffect(() => {
    if (selectedCourse !== 'all' && !courses.some(course => course.code === selectedCourse)) setSelectedCourse('all');
  }, [courses, selectedCourse]);
  useEffect(() => {
    if (selectedClassId !== 'all' && !sectionChoices.some(classItem => classIdOf(classItem) === selectedClassId)) {
      setSelectedClassId('all');
    }
  }, [sectionChoices, selectedClassId]);
  const [preview, setPreview] = useState(false);
  const [previewType, setPreviewType] = useState<EmailPreviewType>('consent');
  const [previewStudentId, setPreviewStudentId] = useState('');

  const [logs, setLogs] = useState<EmailAction[]>(initialLogs);
  const [studentInvitationStates, setStudentInvitationStates] = useState<Record<string, { status: 'Sent' | 'Failed' | 'Pending' | 'Suppressed'; sentAt: string }>>({});
  const [secretaryInvs, setSecretaryInvs] = useState<SecretaryInvitation[]>([]);
  // Development-only activation links, returned once when an invitation is issued.
  const [secretaryDevLinks, setSecretaryDevLinks] = useState<Record<string, string>>({});

  const [notice, setNotice] = useState<{ type: 'success' | 'error' | 'warning'; message: React.ReactNode } | null>(null);
  // Also raise the corner notice: the banner is off-screen when the page is scrolled.
  const notify = useCallback((n: { type: 'success' | 'error' | 'warning'; message: React.ReactNode }) => {
    setNotice(n);
    showFeedback(n.message, n.type === 'warning' ? 'info' : n.type);
  }, []);
  const [isSending, setIsSending] = useState(false);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [loadingRetention, setLoadingRetention] = useState(false);
  const [editingRemedialId, setEditingRemedialId] = useState<string | null>(null);
  const [remedialDateDraft, setRemedialDateDraft] = useState('');
  const [savingRemedialId, setSavingRemedialId] = useState<string | null>(null);

  const safeStudents = useMemo(() => dbStudents || [], [dbStudents]);
  // The invitation list carries one name string only; the Student's name parts come from the roster (shown as stored when not found).
  const invitationName = (inv: SecretaryInvitation) => {
    const found = safeStudents.find(candidate => candidate.studentId === inv.studentId);
    return found ? sheetName(found) : inv.studentName;
  };

  const loadSecretaryInvitations = useCallback(async () => {
    try {
      setSecretaryInvs(await fetchSecretaryInvitations());
    } catch (err) {
      setNotice({ type: 'error', message: err instanceof Error ? err.message : 'Could not load invitations.' });
    }
  }, []);

  const fetchEmailLogs = useCallback(async () => {
    setLoadingLogs(true);
    try {
      const res = await getFacultyEmailLogsApi();
        if (Array.isArray(res.actions)) {
          setLogs(res.actions);
          const latestByEmail: Record<string, { status: 'Sent' | 'Failed' | 'Pending' | 'Suppressed'; sentAt: string }> = {};
          for (const action of res.actions) {
            if (action.type !== 'Student Invitation') continue;
            for (const recipient of action.recipients) {
              const key = recipient.email.toLowerCase();
              if (!latestByEmail[key]) latestByEmail[key] = { status: recipient.status, sentAt: action.sentAt };
            }
          }
          setStudentInvitationStates(latestByEmail);
        }
    } catch {
      // The immediate invitation result remains visible if a later refresh fails.
    } finally {
      setLoadingLogs(false);
    }
  }, []);

  const loadRetentionRecords = useCallback(async () => {
    setLoadingRetention(true);
    try {
      const response = await getFacultyRetentionApi();
      setRetentionRecords(Array.isArray(response.retention) ? response.retention : []);
      setServerUnpublishedMidtermCount(response.unpublishedMidtermClassCount);
      setServerUnsubmittedFinalCount(response.unsubmittedFinalClassCount);
    } catch (error) {
      notify({ type: 'error', message: error instanceof Error ? error.message : 'Could not load the current Midterm and Remedial eligibility list.' });
    } finally {
      setLoadingRetention(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadSecretaryInvitations();
    void fetchEmailLogs();
    void loadRetentionRecords();
  }, [dbStudents, loadSecretaryInvitations, fetchEmailLogs, loadRetentionRecords]);

  // Filter students based on selected School Year, Class Section filter & search
  const filteredStudents = useMemo(() => {
    return safeStudents.filter((s) => {
      const matchesSchoolYear = selectedSchoolYear === 'all' ||
        (s.classSections && s.classSections.some(sec => classSchoolYearMap.get(String(sec.classId)) === selectedSchoolYear || classSchoolYearMap.get(sec.className || '') === selectedSchoolYear)) ||
        (s.classId && classSchoolYearMap.get(String(s.classId)) === selectedSchoolYear);

      const matchesClass = selectedClassId === 'all'
        || s.classSections?.some(cs => String(cs.classId) === selectedClassId
          || cs.className === selectedClass?.csName
          || cs.className === selectedClass?.block);
      const matchesSearch = (s.name || '').toLowerCase().includes(search.toLowerCase()) ||
                            sheetName({ ...s, name: s.name || '' }).toLowerCase().includes(search.toLowerCase()) ||
                            (s.studentId || '').toLowerCase().includes(search.toLowerCase()) ||
                            (s.email || '').toLowerCase().includes(search.toLowerCase());
      const matchesCourse = selectedCourse === 'all' || s.classSections?.some(cs => sectionChoices.some(c => String(cs.classId) === classIdOf(c) || cs.className === c.csName || cs.className === c.block));
      return matchesSchoolYear && matchesCourse && matchesClass && matchesSearch;
    });
  }, [safeStudents, selectedCourse, sectionChoices, selectedClassId, selectedClass, selectedSchoolYear, search, classSchoolYearMap]);
  const invitationEligibleStudents = useMemo(
    () => filteredStudents.filter(student => isOfficialBicolEmail(student.email)),
    [filteredStudents],
  );

  // REG-006: Secretary tab lists one row per (student, section) so a Student can hold several appointments.
  const secretaryRows = useMemo(() => filteredStudents.flatMap((student) =>
    (student.classSections ?? [])
      .filter((sec) =>
        (selectedClassId === 'all' || String(sec.classId) === selectedClassId || sec.className === selectedClass?.csName || sec.className === selectedClass?.block) &&
        (selectedSchoolYear === 'all' || classSchoolYearMap.get(String(sec.classId)) === selectedSchoolYear || classSchoolYearMap.get(sec.className || '') === selectedSchoolYear))
      .map((section) => ({ key: `${student.id}|${section.classId}`, student, section }))
  ), [filteredStudents, selectedClassId, selectedClass, selectedSchoolYear, classSchoolYearMap]);

  const noticeRows = useMemo(() => retentionRecords.flatMap(record => {
    const student = safeStudents.find(candidate => String(candidate.id) === String(record.studentId) || String(candidate.studentId) === String(record.studentId));
    const classId = String(record.classId);
    const matchesClass = selectedClassId === 'all' || classId === selectedClassId;
    const matchesCourse = selectedCourse === 'all' || sectionChoices.some(c => classIdOf(c) === classId);
    const matchesYear = selectedSchoolYear === 'all' || record.schoolYear === selectedSchoolYear;
    const query = search.trim().toLowerCase();
    const matchesSearch = !query || `${record.studentName ?? ''} ${noticeName(record)} ${record.studentNumber ?? ''} ${student?.email ?? ''} ${record.subjectCode ?? ''} ${record.className ?? ''}`.toLowerCase().includes(query);
    const pendingAttempt = tab === 'remedial'
      ? record.remedialProgression?.attempts.find(attempt => attempt.outcome === 'pending')
      : undefined;
    // Keep persisted pending attempts visible, including ones that still need
    // a date, so Faculty can see what is preventing an email from being sent.
    const eligible = tab === 'midterm_advisory' ? record.midtermAtRisk === true : Boolean(pendingAttempt);
    if (!eligible || !matchesClass || !matchesCourse || !matchesYear || !matchesSearch) return [];
    const hasRecordLastName = Boolean(record.lastName?.trim());
    return [{
      ...record,
      firstName: hasRecordLastName ? record.firstName : (record.firstName ?? student?.firstName ?? null),
      middleName: hasRecordLastName ? record.middleName : (record.middleName ?? student?.middleName ?? null),
      lastName: hasRecordLastName ? record.lastName : (student?.lastName ?? null),
      suffix: hasRecordLastName ? record.suffix : (record.suffix ?? student?.suffix ?? null),
      email: record.email || student?.email || '',
      pendingAttempt,
    }];
  }), [retentionRecords, safeStudents, selectedClassId, selectedCourse, sectionChoices, selectedSchoolYear, search, tab]);

  const currentActiveClasses = useMemo(() => (
    classes.filter((c: any) =>
      c.isCurrentSchoolYear !== false
      && !c.isHistorical
      && c.archiveReason !== 'cancelled'
      && c.archiveReason !== 'mistake'
      && !c.isArchived
      && String(c.status || '').toLowerCase() === 'active'
    )
  ), [classes]);
  const unpublishedMidtermClassCount = serverUnpublishedMidtermCount
    ?? currentActiveClasses.filter((c: any) => !c.gradesSubmitted && !c.midtermPublished).length;
  const unsubmittedFinalClassCount = serverUnsubmittedFinalCount
    ?? currentActiveClasses.filter((c: any) => !c.gradesSubmitted).length;
  const isCurrentOrAllSchoolYear = !currentSchoolYear || selectedSchoolYear === 'all' || selectedSchoolYear === currentSchoolYear;

  const isRemedialRowBlocked = useCallback((row: FacultyRetentionRecord) => {
    const cls = classes.find((c: any) => classIdOf(c) === String(row.classId));
    return row.gradesSubmitted === false
      || row.hasOpenGradeChange === true
      || cls?.gradesSubmitted === false
      || cls?.gradeChangeStatus === 'draft'
      || cls?.gradeChangeStatus === 'pending';
  }, [classes]);

  const selectableNoticeRows = noticeRows.filter(row =>
    isOfficialBicolEmail(row.email)
    && (tab !== 'remedial' || (Boolean(row.pendingAttempt?.scheduledDate) && !isRemedialRowBlocked(row)))
  );
  const selectedNoticeRows = selectableNoticeRows.filter(row => selected.includes(row.enrollmentId));

  // Tick linked students once, after the list has loaded. Unknown or ineligible ids are ignored.
  useEffect(() => {
    const ids = preselectEnrollmentIds.current;
    if (ids.length === 0 || loadingRetention || retentionRecords.length === 0) return;
    preselectEnrollmentIds.current = [];
    if (tab === 'remedial' || tab === 'midterm_advisory') {
      setSelected(selectableNoticeRows
        .filter(row => ids.includes(String(row.enrollmentId)))
        .map(row => row.enrollmentId));
    }
  }, [loadingRetention, retentionRecords, selectableNoticeRows, tab]);

  const [secretarySort, setSecretarySort] = useState<StudentSort>({ key: 'student', dir: 'asc' });
  const [studentSort, setStudentSort] = useState<StudentSort>({ key: 'student', dir: 'asc' });
  const [noticeSort, setNoticeSort] = useState<StudentSort>({ key: 'student', dir: 'asc' });
  const sortedSecretaryRows = sortByStudent(secretaryRows, secretarySort, row => row.student);
  const sortedFilteredStudents = sortByStudent(filteredStudents, studentSort, student => student);
  const sortedNoticeRows = sortByStudent(noticeRows, noticeSort, row => row);

  const toggleSelect = (id: string) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  // A section has one Secretary: choosing a student unticks the others of that section.
  const toggleSecretarySelect = (key: string) => {
    const classId = key.split('|')[1];
    setSelected((prev) => (prev.includes(key) ? prev.filter((x) => x !== key) : [...prev.filter((x) => x.split('|')[1] !== classId), key]));
  };

  // Spec: one Secretary per section, counting a pending invitation.
  const sectionHasSecretary = (classId: string, className: string) =>
    safeStudents.some((st) => st.classSections?.some((sec) => String(sec.classId) === String(classId) && sec.isSecretary))
    || secretaryInvs.some((inv) => inv.status === 'Pending' && inv.className === className);

  const toggleSelectAll = () => {
    if (invitationEligibleStudents.length > 0 && selected.length === invitationEligibleStudents.length) {
      setSelected([]);
    } else {
      setSelected(invitationEligibleStudents.map(s => s.id));
    }
  };

  const invitationClassId = (student: Student): string | null => {
    if (!/^\d+$/.test(student.id)) return null;
    const sections = student.classSections ?? [];
    const target = selectedClassId === 'all'
      ? sections[0]
      : sections.find(section => String(section.classId) === selectedClassId || section.className === selectedClass?.csName || section.className === selectedClass?.block);
    return target && /^\d+$/.test(target.classId) ? target.classId : null;
  };

  // Send Email Action (Student Invites & Secretary Invites)
  const handleSendEmails = async () => {
    if (!selected.length) {
      notify({ type: 'error', message: 'Select at least one student recipient.' });
      return;
    }

    const isSecretaryAppointment = tab === 'secretary';
    const selectedSectionNames = Array.from(new Set(selected.map(key => {
      const [studentKey, sectionIdFromKey] = isSecretaryAppointment ? key.split('|') : [key, ''];
      const student = safeStudents.find(candidate => candidate.id === studentKey || candidate.studentId === studentKey);
      const sectionId = sectionIdFromKey || (student ? invitationClassId(student) : null);
      return student?.classSections?.find(section => String(section.classId) === String(sectionId))?.className;
    }).filter((className): className is string => Boolean(className))));
    const sectionSummary = selectedSectionNames.length > 0
      ? `${selectedSectionNames.slice(0, 3).join(', ')}${selectedSectionNames.length > 3 ? `, and ${selectedSectionNames.length - 3} more` : ''}`
      : 'the selected class sections';
    const confirmationMessage = isSecretaryAppointment
      ? `Confirm ${selected.length} Class Secretary appointment${selected.length === 1 ? '' : 's'} for ${sectionSummary}? Selected Students will gain attendance-management access. Students without DentiSYS accounts will receive an invitation; ineligible entries will be skipped.`
      : `Send Student account invitations for ${selected.length} selected student${selected.length === 1 ? '' : 's'} in ${sectionSummary}? Already registered Students and ineligible addresses may be skipped.`;
    const confirmed = await requestConfirmation(
      confirmationMessage,
      isSecretaryAppointment ? 'Confirm Class Secretary Appointments' : 'Send Student Invitations',
      isSecretaryAppointment ? 'Appoint and send' : 'Send invitations',
    );
    if (!confirmed) return;

    setIsSending(true);
    setNotice(null);

    const emailActionId = crypto.randomUUID(); // one id per click, shared by every request below
    if (tab === 'secretary') {
      // Send Secretary Invitations for selected students
      let count = 0;
      const refusals: React.ReactNode[] = [];
      for (const key of selected) {
        const [studentId, rowClassId] = key.split('|');
        const student = safeStudents.find((s) => s.id === studentId || s.studentId === studentId);
        if (!student) continue;
        if (!isOfficialBicolEmail(student.email)) {
          refusals.push(<><StudentName name={student.name} inline />: only @bicol-u.edu.ph addresses can receive invitations.</>);
          continue;
        }
        const classId = /^\d+$/.test(student.id) && /^\d+$/.test(rowClassId ?? '') ? rowClassId : null;
        if (!classId) {
          notify({ type: 'error', message: <>No class section found for <StudentName name={student.name} inline />.</> });
          continue;
        }

        const res = await createSecretaryInvitation({
          studentId: student.studentId,
          studentName: student.name,
          email: student.email,
          facultyName: user?.display_name || 'Faculty Member',
          className: student.classSections?.find(section => section.classId === classId)?.className ?? '',
          classId,
          emailActionId,
        });

        if (res.success) {
          count++;
          const issued = res.invitation;
          if (issued?.devLink) {
            setSecretaryDevLinks(prev => ({ ...prev, [issued.id]: issued.devLink as string }));
          }
        } else {
          refusals.push(<><StudentName name={student.name} inline />: {res.message}</>);
        }
      }

      await loadSecretaryInvitations();
      await fetchEmailLogs();
      setSelected([]);
      setIsSending(false);
      // Green when all succeeded; amber (not red) listing each refusal.
      if (count > 0 || refusals.length > 0) {
        notify({
          type: refusals.length ? 'warning' : 'success',
          message: <>
            {count > 0 ? `Class Secretary appointment processed for ${count} student${count === 1 ? '' : 's'}: students with an account are appointed now; others receive an invitation that activates their Student account.` : ''}
            {refusals.length > 0 && <> Not appointed: {refusals.map((refusal, index) => <React.Fragment key={index}>{index > 0 && ' '}{refusal}</React.Fragment>)}</>}
          </>,
        });
      }
      const refreshed = await getFacultyStudentsApi();
      if (Array.isArray(refreshed)) setDbStudents(refreshed as unknown as Student[]);
    } else if (tab === 'student_invites') {
      let successCount = 0;
      let failedCount = 0;
      let deliveryFailedCount = 0;
      let registeredCount = 0;
      let unsupportedEmailCount = 0;
      for (const studentId of selected) {
        const student = safeStudents.find((candidate) => candidate.id === studentId);
        if (student && !isOfficialBicolEmail(student.email)) {
          unsupportedEmailCount++;
          continue;
        }
        const accountStatus = student?.accountStatus ?? 'none';
        if (student && accountStatus !== 'none' && accountStatus !== 'pending') {
          registeredCount++;
          continue;
        }
        const classId = student ? invitationClassId(student) : null;
        if (!student || !classId) {
          failedCount++;
          continue;
        }
        try {
          const response = await createStudentInvitation({ studentId: student.id, classId, emailActionId });
          successCount++;
          if (response.delivery_status === 'Failed') deliveryFailedCount++;
        } catch {
          failedCount++;
        }
      }

      setSelected([]);
      await fetchEmailLogs();
      setIsSending(false);
      notify({
        type: failedCount > 0 ? 'error' : deliveryFailedCount > 0 ? 'warning' : 'success',
        message: (deliveryFailedCount > 0
          ? `Student invitations: ${successCount} issued, ${deliveryFailedCount} email deliveries failed, ${failedCount} failed or skipped.`
          : `Student invitations: ${successCount} issued, ${failedCount} failed or skipped.`)
          + (registeredCount > 0 ? ` ${registeredCount} already registered (not re-invited).` : '')
          + (unsupportedEmailCount > 0 ? ` ${unsupportedEmailCount} skipped: only @bicol-u.edu.ph addresses can receive invitations.` : ''),
      });
    }
  };

  const handleSendNotices = async () => {
    if (!selectedNoticeRows.length || (previewType !== 'midterm_advisory' && previewType !== 'remedial_notice')) return;
    setIsSending(true);
    setNotice(null);
    try {
      const result = await sendFacultyEmailApi({
        enrollmentIds: selectedNoticeRows.map(row => row.enrollmentId),
        emailType: previewType === 'midterm_advisory' ? 'Midterm Advisory' : 'Remedial Notice',
      });
      setPreview(false);
      setSelected([]);
      await Promise.all([fetchEmailLogs(), loadRetentionRecords()]);
      notify({ type: result.failedCount ? 'warning' : 'success', message: result.message });
    } catch (error) {
      notify({ type: 'error', message: error instanceof Error ? error.message : 'Could not send the selected student notices.' });
      await loadRetentionRecords();
    } finally {
      setIsSending(false);
    }
  };

  const handleSaveRemedialDate = async (row: FacultyRetentionRecord & { pendingAttempt?: { attemptNumber: 1 | 2; scheduledDate: string | null } }) => {
    const scheduledDate = remedialDateDraft.trim();
    if (!scheduledDate) {
      notify({ type: 'error', message: 'Choose a remedial exam date before saving. The date is required to send the student email.' });
      return;
    }
    if (scheduledDate < manilaToday()) {
      notify({ type: 'error', message: 'Choose today or a future date for the remedial exam.' });
      return;
    }
    if (!row.pendingAttempt) {
      notify({ type: 'error', message: 'This attempt is no longer pending. Refresh the Remedial Notices list and try again.' });
      return;
    }

    setSavingRemedialId(row.enrollmentId);
    try {
      await saveFacultyRemedialApi({
        enrollmentId: row.enrollmentId,
        attemptNumber: row.pendingAttempt.attemptNumber,
        scheduledDate,
      });
      setEditingRemedialId(null);
      setRemedialDateDraft('');
      await Promise.all([loadRetentionRecords(), fetchEmailLogs()]);
      notify({
        type: 'success',
        message: 'Remedial exam date saved. The notice has not been sent; select the student and choose Preview to send it.',
      });
    } catch (error) {
      notify({ type: 'error', message: error instanceof Error ? error.message : 'Could not save the remedial exam date.' });
    } finally {
      setSavingRemedialId(null);
    }
  };


  const handleRemoveSecretary = async (student: Student, classId: string, className: string) => {
    if (!(await requestConfirmation(<>Remove <StudentName name={student.name} inline /> as Class Secretary of {className}? Their Student access stays the same.</>, 'Remove Class Secretary', 'Remove'))) return;
    setIsSending(true);
    setNotice(null);
    try {
      const response = await removeSecretaryAppointmentApi(student.id, classId);
      notify({ type: 'success', message: response.message });
      const refreshed = await getFacultyStudentsApi();
      if (Array.isArray(refreshed)) setDbStudents(refreshed as unknown as Student[]);
    } catch (error) {
      notify({ type: 'error', message: error instanceof Error ? error.message : 'Could not remove the appointment.' });
      try {
        const refreshed = await getFacultyStudentsApi();
        if (Array.isArray(refreshed)) setDbStudents(refreshed as unknown as Student[]);
      } catch { /* keep the original error notice */ }
    } finally {
      setIsSending(false);
    }
  };

  const handleRevoke = async (id: string, studentId: string) => {
    const res = await revokeSecretaryInvitation(id, studentId);
    if (res.success) {
      notify({ type: 'success', message: 'Class Secretary invitation revoked.' });
      await loadSecretaryInvitations();
      await fetchEmailLogs();
    } else {
      notify({ type: 'error', message: res.message });
    }
  };

  const handleCopyLink = (link: string) => {
    navigator.clipboard.writeText(link);
    notify({ type: 'success', message: 'Secretary invitation link copied to clipboard.' });
  };

  return (
    <div className="space-y-6 animate-fade-in max-w-7xl mx-auto">
      {notice && (
        <div
          className={`p-4 rounded-2xl border text-xs font-semibold flex items-center justify-between gap-3 animate-fade-in ${
            notice.type === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-800 dark:text-emerald-300'
              : notice.type === 'warning'
                ? 'bg-amber-500/10 border-amber-500/20 text-amber-800 dark:text-amber-300'
                : 'bg-rose-500/10 border-rose-500/20 text-rose-800 dark:text-rose-300'
          }`}
        >
          <div className="flex items-center gap-2.5">
            {notice.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-500 flex-shrink-0" />
            ) : (
              <AlertCircle className={`w-4 h-4 flex-shrink-0 ${notice.type === 'warning' ? 'text-amber-500' : 'text-rose-500'}`} />
            )}
            <span>{notice.message}</span>
          </div>
          <button onClick={() => setNotice(null)} className="text-slate-500 dark:text-slate-400 hover:text-slate-600 text-xs cursor-pointer">
            Dismiss
          </button>
        </div>
      )}

      {/* 2. Control Bar: Tabs & Pill Filter Dropdowns Below */}
      <div className="flex flex-col gap-4">
        {/* Tabs Navigation */}
        <Tabs
          variant="section"
          color="clinical"
          label="Email sections"
          value={tab}
          onChange={id => {
            setTab(id);
            setSelected([]);
            if (id === 'midterm_advisory' || id === 'remedial') void loadRetentionRecords();
          }}
          className="order-2 min-w-0 max-w-full w-full no-print"
          tabs={[
            { id: 'student_invites', label: 'Student Class Invitations', shortLabel: 'Students' },
            { id: 'secretary', label: 'Class Secretary Invitations', shortLabel: 'Secretary' },
            { id: 'midterm_advisory', label: 'Midterm Advisory', shortLabel: 'Midterm' },
            { id: 'remedial', label: 'Remedial Notices', shortLabel: 'Remedial' },
            { id: 'history', label: 'Email History Log', shortLabel: 'History', count: logs.length },
          ]}
        />

        {/* Filters & Search Bar Positioned Below */}
        <Card className="order-1 no-print p-4 flex flex-col xl:flex-row xl:flex-wrap gap-4 xl:items-center">
          {/* Course and Class Section filters */}
          <div className="w-full xl:w-48 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3.5 py-2.5 flex items-center gap-2 focus-within:ring-2 focus-within:ring-clinical-500">
            <BookMarked className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
            <select
              value={selectedCourse}
              onChange={(e) => { setSelectedCourse(e.target.value); setSelectedClassId('all'); writeSharedCourse(user?.user_id, e.target.value); }}
              aria-label="Course"
              className="min-w-0 flex-1 pr-6 bg-transparent text-xs font-semibold text-slate-800 dark:text-slate-100 focus:outline-none cursor-pointer"
            >
              <option value="all">All courses</option>
              {courses.map(course => <option key={course.code} value={course.code}>{course.code} · {course.title}</option>)}
            </select>
          </div>

          <div className="w-full xl:flex-1 xl:min-w-[14rem] rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3.5 py-2.5 flex items-center gap-2 focus-within:ring-2 focus-within:ring-clinical-500">
            <Filter className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
            <select
              value={selectedClassId}
              onChange={(e) => {
                setSelectedClassId(e.target.value);
                const chosen = sectionChoices.find((classItem: any) => classIdOf(classItem) === e.target.value);
                if (chosen) writeSharedClass(user?.user_id, { id: e.target.value, courseCode: chosen.courseCode, schoolYear: chosen.schoolYear });
                else writeSharedFilters(user?.user_id, { classId: 'all' });
              }}
              aria-label="Class: course code, section, and course title"
              className="min-w-0 flex-1 pr-6 bg-transparent text-xs font-semibold text-slate-800 dark:text-slate-100 focus:outline-none cursor-pointer"
            >
              <option value="all">All class sections</option>
              {sectionChoices.map((classItem: any) => {
                const classId = classIdOf(classItem);
                const courseCode = classItem.courseCode || 'Course';
                const courseTitle = classItem.courseTitle || classItem.courseName || courseCode;
                const section = classItem.csName || classItem.block || 'Section';
                return <option key={classId} value={classId}>{formatClassFilterOption(courseCode, section, courseTitle)}</option>;
              })}
            </select>
          </div>

          {/* School Year Selector Filter Dropdown */}
          <div className="w-full xl:w-60 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3.5 py-2.5 flex items-center gap-2 focus-within:ring-2 focus-within:ring-clinical-500">
            <CalendarDays className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
            <select
              value={selectedSchoolYear}
              onChange={(e) => {
                setSelectedSchoolYear(e.target.value);
                writeSharedSchoolYear(user?.user_id, e.target.value);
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

          {/* Search Bar (hidden on History: the history list has its own search) */}
          {tab !== 'history' && <div className="relative w-full xl:w-56 xl:flex-1 xl:min-w-[14rem]">
            <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              placeholder="Search Student Number, name..."
              aria-label="Search students by Student Number, name or email"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pl-10 pr-4 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 transition-all shadow-xs"
            />
          </div>}
        </Card>
      </div>

      {/* ----------------------------------------------------
          TAB 1: STUDENT CLASS INVITATIONS
      ---------------------------------------------------- */}
      {tab === 'student_invites' && (
        <Card className="p-6">
          <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center justify-between gap-4 mb-4 pb-4 border-b border-slate-100 dark:border-slate-800">
            <div className="sm:flex-1 sm:basis-64">
              <div className="flex flex-wrap items-center gap-x-2">
                <h2 className="text-base font-bold font-heading text-slate-800 dark:text-slate-100">
                  Student Class Roster Invitations ({filteredStudents.length})
                </h2>
                <NamesToggle className="sm:hidden" />
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Select enrolled dental students to dispatch class onboarding invitations & activation instructions via email.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setPreviewType('class_invitation');
                  setPreviewStudentId(selected[0] || filteredStudents[0]?.id || '');
                  setPreview(true);
                }}
                className="whitespace-nowrap px-4 max-sm:px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold hover:bg-slate-200 transition-all cursor-pointer"
              >
                Preview email
              </button>

              <button
                type="button"
                disabled={isSending || selected.length === 0}
                onClick={handleSendEmails}
                className="inline-flex whitespace-nowrap items-center gap-2 px-5 max-sm:px-3 py-2 rounded-xl bg-clinical-600 hover:bg-clinical-700 active:scale-[0.99] text-white font-bold text-xs shadow-md shadow-clinical-600/20 transition-all cursor-pointer disabled:opacity-50"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{isSending ? 'Sending emails...' : `Send invitations (${selected.length})`}</span>
              </button>
            </div>
          </div>

          {filteredStudents.length === 0 ? (
            <div className="px-6 py-14 text-center">
              <Search className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" />
              <h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">No enrolled students match current section filter.</h3>
            </div>
          ) : (
            <>
              {!isPhone ? (
              <div className="table-pin table-pin-first data-table-ruled data-table-ruled-clinical hidden sm:block">
                <table className="w-full min-w-[600px] text-left text-xs">
                  <thead className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    <tr>
                      <th scope="col" className="w-10 pl-3.5 pr-2 py-2.5 xl:pl-5 xl:pr-4">
                        <input
                          type="checkbox"
                          checked={invitationEligibleStudents.length > 0 && selected.length === invitationEligibleStudents.length}
                          onChange={toggleSelectAll}
                          aria-label="Select all students"
                          className="w-4 h-4 accent-emerald-600 cursor-pointer"
                        />
                      </th>
                      <th scope="col" className="px-2 py-2.5 xl:px-4" aria-sort={ariaSort(secretarySort, 'student')}><span className="inline-flex items-center gap-2"><SortableHeader label="Student Details" sortKey="student" sort={secretarySort} onSort={setSecretarySort} /><NamesToggle /></span></th>
                      <th scope="col" className="whitespace-nowrap px-2 py-2.5 xl:px-4">Enrolled Class Section</th>
                      <th scope="col" className="whitespace-nowrap border-l border-slate-200/70 px-2 py-2.5 text-center dark:border-slate-800 xl:px-4">Roster Invitation Status</th>
                      <th scope="col" className="whitespace-nowrap border-l border-slate-200/70 pl-2 pr-3.5 py-2.5 text-right dark:border-slate-800 xl:pl-4 xl:pr-5">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedFilteredStudents.map(student => {
                      const isChecked = selected.includes(student.id);
                      const invitation = studentInvitationStates[student.email.toLowerCase()];
                      const accountStatus = student.accountStatus ?? 'none';
                      const isAccountKnown = accountStatus === 'active' || accountStatus === 'secretary' || accountStatus === 'disabled';
                      const statusLabel = isAccountKnown
                        ? (accountStatus === 'active' ? 'Registered' : accountStatus === 'secretary' ? 'Secretary account' : 'Account disabled')
                        : !isOfficialBicolEmail(student.email) ? 'Unsupported email domain'
                          : invitation
                            ? invitation.status === 'Sent' ? 'Invitation sent'
                              : invitation.status === 'Failed' ? 'Invitation issued · Delivery failed'
                                : 'Invitation pending'
                            : accountStatus === 'pending' ? 'Invitation pending' : 'Enrolled & ready';
                      const statusTone = isAccountKnown
                        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border-emerald-200/60'
                        : !isOfficialBicolEmail(student.email)
                          ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 border-rose-200/60'
                          : invitation?.status === 'Failed'
                            ? 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 border-amber-200/60'
                            : invitation
                              ? 'bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300 border-blue-200/60'
                              : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border-emerald-200/60';
                      return (
                        <tr key={student.id}>
                          <td className="pl-3.5 pr-2 py-3 xl:pl-5 xl:pr-4">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              disabled={!isOfficialBicolEmail(student.email)}
                              onChange={() => toggleSelect(student.id)}
                              aria-label={`Select ${student.name}`}
                              className="w-4 h-4 accent-emerald-600 cursor-pointer"
                            />
                          </td>

                          <td className="px-2 py-3 xl:px-4">
                            <span className="font-bold text-slate-800 dark:text-slate-100 block"><StudentName name={sheetName(student)} studentKey={String(student.id)} /></span>
                            <span className="text-[10px] text-slate-500 dark:text-slate-400">
                              <span className="whitespace-nowrap font-bold text-clinical-800 dark:text-clinical-300">{student.studentId}</span>
                              <span> • </span>
                              <span className="[overflow-wrap:anywhere]"><StudentEmail email={student.email} studentKey={String(student.id)} /></span>
                            </span>
                            {!isOfficialBicolEmail(student.email) && <span className="mt-1 block text-[10px] font-semibold text-rose-600 dark:text-rose-300">Only @bicol-u.edu.ph addresses can receive invitations.</span>}
                          </td>

                          <td className="whitespace-nowrap px-2 py-3 font-bold text-clinical-800 dark:text-clinical-300 xl:px-4">
                            {student.classSections?.[0]?.className || 'Section 4-A'}
                          </td>

                          <td className="whitespace-nowrap border-l border-slate-100 px-2 py-3 text-center dark:border-slate-800/80 xl:px-4">
                            <span className={`whitespace-nowrap px-2.5 py-1 rounded-full text-[10px] font-extrabold uppercase border ${statusTone}`}>{statusLabel}</span>
                          </td>

                          <td className="whitespace-nowrap border-l border-slate-100 pl-2 pr-3.5 py-2 text-right dark:border-slate-800/80 xl:pl-4 xl:pr-5">
                            <button
                              type="button"
                              onClick={() => {
                                setPreviewType('class_invitation');
                                setPreviewStudentId(student.id);
                                setPreview(true);
                              }}
                              className="px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-700 dark:text-slate-200 text-[11px] font-bold transition-all cursor-pointer"
                            >
                              Preview
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              ) : (
              <div className="space-y-2.5 sm:hidden">
                <label className="flex items-center gap-2.5 px-1 pb-1 text-xs font-bold text-slate-600 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={invitationEligibleStudents.length > 0 && selected.length === invitationEligibleStudents.length}
                    onChange={toggleSelectAll}
                    aria-label="Select all students"
                    className="w-4 h-4 accent-emerald-600 cursor-pointer"
                  />
                  <span>Select all</span>
                </label>
                {sortedFilteredStudents.map(student => {
                  const isChecked = selected.includes(student.id);
                  const invitation = studentInvitationStates[student.email.toLowerCase()];
                  const accountStatus = student.accountStatus ?? 'none';
                  const isAccountKnown = accountStatus === 'active' || accountStatus === 'secretary' || accountStatus === 'disabled';
                  const statusLabel = isAccountKnown
                    ? (accountStatus === 'active' ? 'Registered' : accountStatus === 'secretary' ? 'Secretary account' : 'Account disabled')
                    : !isOfficialBicolEmail(student.email) ? 'Unsupported email domain'
                      : invitation
                        ? invitation.status === 'Sent' ? 'Invitation sent'
                          : invitation.status === 'Failed' ? 'Invitation issued · Delivery failed'
                            : 'Invitation pending'
                        : accountStatus === 'pending' ? 'Invitation pending' : 'Enrolled & ready';
                  const statusTone = isAccountKnown
                    ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border-emerald-200/60'
                    : !isOfficialBicolEmail(student.email)
                      ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 border-rose-200/60'
                      : invitation?.status === 'Failed'
                        ? 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 border-amber-200/60'
                        : invitation
                          ? 'bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300 border-blue-200/60'
                          : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border-emerald-200/60';
                  return (
                    <article key={student.id} className="rounded-2xl border border-slate-200/90 border-l-[3px] border-l-clinical-500/80 bg-white p-3 shadow-2xs dark:border-slate-800 dark:border-l-clinical-400/70 dark:bg-slate-900">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            disabled={!isOfficialBicolEmail(student.email)}
                            onChange={() => toggleSelect(student.id)}
                            aria-label={`Select ${student.name}`}
                            className="mt-0.5 w-4 h-4 shrink-0 accent-emerald-600 cursor-pointer"
                          />
                          <div className="min-w-0">
                            <p className="whitespace-nowrap text-[11px] font-extrabold tracking-wide text-clinical-800 dark:text-clinical-300">{student.studentId}</p>
                            <h3 className="mt-0.5 text-[13px] font-bold leading-snug text-slate-800 dark:text-slate-100"><StudentName name={sheetName(student)} studentKey={String(student.id)} /></h3>
                          </div>
                        </div>
                        <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold min-[480px]:whitespace-nowrap text-right ${statusTone}`}>{statusLabel}</span>
                      </div>
                      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-xl bg-slate-50/90 px-2.5 py-2 dark:bg-slate-800/50">
                        <div className="col-span-2 min-w-0">
                          <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">Email</dt>
                          <dd className="mt-0.5 [overflow-wrap:anywhere] text-xs font-medium text-slate-700 dark:text-slate-200"><StudentEmail email={student.email} studentKey={String(student.id)} /></dd>
                          {!isOfficialBicolEmail(student.email) && <p className="mt-1 text-[10px] font-semibold text-rose-600 dark:text-rose-300">Only @bicol-u.edu.ph addresses can receive invitations.</p>}
                        </div>
                        <div className="col-span-2 min-w-0">
                          <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">Enrolled Class Section</dt>
                          <dd className="mt-0.5 whitespace-nowrap text-xs font-bold text-clinical-800 dark:text-clinical-300">{student.classSections?.[0]?.className || 'Section 4-A'}</dd>
                        </div>
                      </dl>
                      <div className="mt-2 flex justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setPreviewType('class_invitation');
                            setPreviewStudentId(student.id);
                            setPreview(true);
                          }}
                          className="px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-700 dark:text-slate-200 text-[11px] font-bold transition-all cursor-pointer"
                        >
                          Preview
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
              )}
            </>
          )}
        </Card>
      )}

      {/* ----------------------------------------------------
          TAB 2: CLASS SECRETARY INVITATIONS
      ---------------------------------------------------- */}
      {tab === 'secretary' && (
        <Card className="p-6 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-100 dark:border-slate-800 pb-4">
            <div>
              <div className="flex flex-wrap items-center gap-x-2">
                <h2 className="text-base font-bold font-heading text-slate-800 dark:text-slate-100">
                  Class Secretary Appointment Invitations
                </h2>
                <NamesToggle className="sm:hidden" />
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                A Class Secretary can start attendance sessions and mark attendance for this section.
              </p>
            </div>

            <button
              type="button"
              disabled={isSending || selected.length === 0}
              onClick={handleSendEmails}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-clinical-600 hover:bg-clinical-700 active:scale-[0.99] text-white font-bold text-xs shadow-md shadow-clinical-600/20 transition-all cursor-pointer disabled:opacity-50"
            >
              <Briefcase className="w-3.5 h-3.5" />
              <span>{isSending ? 'Issuing...' : `Appoint Secretary (${selected.length})`}</span>
            </button>
          </div>

          {/* Student selection for Secretary appointment */}
          {!isPhone ? (
          <div className="table-pin table-pin-first data-table-ruled data-table-ruled-clinical hidden sm:block">
            <table className="w-full min-w-[600px] text-left text-xs">
              <thead className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                <tr>
                  <th scope="col" className="w-12 pl-3.5 pr-2 py-2.5 xl:pl-5 xl:pr-4">Select</th>
                  <th scope="col" className="px-2 py-2.5 xl:px-4" aria-sort={ariaSort(studentSort, 'student')}><span className="inline-flex items-center gap-2"><SortableHeader label="Student Details" sortKey="student" sort={studentSort} onSort={setStudentSort} /><NamesToggle /></span></th>
                  <th scope="col" className="whitespace-nowrap px-2 py-2.5 xl:px-4">Class Section</th>
                  <th scope="col" className="whitespace-nowrap border-l border-slate-200/70 pl-2 pr-3.5 py-2.5 text-center dark:border-slate-800 xl:pl-4 xl:pr-5">Role Standing</th>
                </tr>
              </thead>
              <tbody>
                {sortedSecretaryRows.map(({ key, student, section }) => {
                  const isChecked = selected.includes(key);
                  const sectionTaken = sectionHasSecretary(section.classId, section.className);
                  return (
                    <tr key={key}>
                      <td className="pl-3.5 pr-2 py-3 xl:pl-5 xl:pr-4">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          disabled={sectionTaken || !isOfficialBicolEmail(student.email)}
                          onChange={() => toggleSecretarySelect(key)}
                          aria-label={`Select ${student.name} for ${section.className || 'this section'}`}
                          className="w-4 h-4 accent-emerald-600 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
                        />
                      </td>

                      <td className="px-2 py-3 xl:px-4">
                        <span className="font-bold text-slate-800 dark:text-slate-100 block"><StudentName name={sheetName(student)} studentKey={String(student.id)} /></span>
                        <span className="text-[10px] text-slate-500 dark:text-slate-400">
                          <span className="whitespace-nowrap font-bold text-clinical-800 dark:text-clinical-300">{student.studentId}</span>
                          <span> • </span>
                          <span className="[overflow-wrap:anywhere]"><StudentEmail email={student.email} studentKey={String(student.id)} /></span>
                        </span>
                      </td>

                      <td className="whitespace-nowrap px-2 py-3 font-bold text-clinical-800 dark:text-clinical-300 xl:px-4">
                        {section.className || '—'}
                      </td>

                      <td className="border-l border-slate-100 pl-2 pr-3.5 py-2 text-center dark:border-slate-800/80 xl:pl-4 xl:pr-5">
                        {section.isSecretary ? (
                          <span className="inline-flex items-center gap-2">
                            <span className="whitespace-nowrap px-2.5 py-1 rounded-full text-[10px] font-extrabold uppercase bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">Class Secretary</span>
                            <button type="button" disabled={isSending} onClick={() => void handleRemoveSecretary(student, section.classId, section.className)} className="px-2.5 py-1 rounded-lg bg-rose-50 text-rose-700 font-bold text-[10px] hover:bg-rose-100 disabled:opacity-50 cursor-pointer">Remove</button>
                          </span>
                        ) : (
                          <span className="whitespace-nowrap px-2.5 py-1 rounded-full text-[10px] font-extrabold uppercase bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                            {student.accountStatus === 'active' || student.accountStatus === 'secretary' ? 'Student (has account)' : 'Student (no account yet)'}
                          </span>
                        )}
                        {!isOfficialBicolEmail(student.email) && <span className="block mt-1 text-[10px] font-semibold text-rose-600 dark:text-rose-300">Only @bicol-u.edu.ph addresses can receive invitations.</span>}
                        {sectionTaken && !section.isSecretary && (
                          <span className="block mt-1 text-[10px] text-slate-500 dark:text-slate-400">Section already has a Class Secretary</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          ) : (
          <div className="space-y-2.5 sm:hidden">
            {sortedSecretaryRows.map(({ key, student, section }) => {
              const isChecked = selected.includes(key);
              const sectionTaken = sectionHasSecretary(section.classId, section.className);
              const roleLabel = section.isSecretary
                ? 'Class Secretary'
                : (student.accountStatus === 'active' || student.accountStatus === 'secretary' ? 'Student (has account)' : 'Student (no account yet)');
              const roleClass = section.isSecretary
                ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300';
              return (
                <article key={key} className="rounded-2xl border border-slate-200/90 border-l-[3px] border-l-clinical-500/80 bg-white p-3 shadow-2xs dark:border-slate-800 dark:border-l-clinical-400/70 dark:bg-slate-900">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={isChecked}
                        disabled={sectionTaken || !isOfficialBicolEmail(student.email)}
                        onChange={() => toggleSecretarySelect(key)}
                        aria-label={`Select ${student.name} for ${section.className || 'this section'}`}
                        className="mt-0.5 w-4 h-4 shrink-0 accent-emerald-600 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
                      />
                      <div className="min-w-0">
                        <p className="whitespace-nowrap text-[11px] font-extrabold tracking-wide text-clinical-800 dark:text-clinical-300">{student.studentId}</p>
                        <h3 className="mt-0.5 text-[13px] font-bold leading-snug text-slate-800 dark:text-slate-100"><StudentName name={sheetName(student)} studentKey={String(student.id)} /></h3>
                      </div>
                    </div>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold min-[480px]:whitespace-nowrap text-right ${roleClass}`}>{roleLabel}</span>
                  </div>
                  <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-xl bg-slate-50/90 px-2.5 py-2 dark:bg-slate-800/50">
                    <div className="col-span-2 min-w-0">
                      <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">Email</dt>
                      <dd className="mt-0.5 [overflow-wrap:anywhere] text-xs font-medium text-slate-700 dark:text-slate-200"><StudentEmail email={student.email} studentKey={String(student.id)} /></dd>
                      {!isOfficialBicolEmail(student.email) && <p className="mt-1 text-[10px] font-semibold text-rose-600 dark:text-rose-300">Only @bicol-u.edu.ph addresses can receive invitations.</p>}
                    </div>
                    <div className="col-span-2 min-w-0">
                      <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">Class Section</dt>
                      <dd className="mt-0.5 whitespace-nowrap text-xs font-bold text-clinical-800 dark:text-clinical-300">{section.className || '—'}</dd>
                      {sectionTaken && !section.isSecretary && (
                        <p className="mt-1 text-[10px] text-slate-500 dark:text-slate-400">Section already has a Class Secretary</p>
                      )}
                    </div>
                  </dl>
                  {section.isSecretary && (
                    <div className="mt-2 flex justify-end gap-1.5">
                      <button type="button" disabled={isSending} onClick={() => void handleRemoveSecretary(student, section.classId, section.className)} className="px-2.5 py-1 rounded-lg bg-rose-50 text-rose-700 font-bold text-[10px] hover:bg-rose-100 disabled:opacity-50 cursor-pointer">Remove</button>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
          )}

          {/* Active Secretary Invitations Ledger */}
          <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-3">
            <div className="flex flex-wrap items-center gap-x-2">
              <h3 className="font-bold text-sm text-slate-800 dark:text-slate-100">
                Pending Secretary Invitations ({secretaryInvs.length})
              </h3>
              <NamesToggle />
            </div>

            {secretaryInvs.length === 0 ? (
              <div className="px-6 py-14 text-center"><Inbox className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" /><h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">No pending Secretary invitations.</h3></div>
            ) : (
              <div className="space-y-2">
                {secretaryInvs.map(inv => (
                  <div key={inv.id} className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 text-xs">
                    <div>
                      <span className="font-bold text-slate-800 dark:text-slate-100 block"><StudentName name={invitationName(inv)} studentKey={String(inv.id || inv.email)} /> (<StudentEmail email={inv.email} studentKey={String(inv.id || inv.email)} />)</span>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400 font-mono">Status: {inv.status.toUpperCase()}</span>
                    </div>

                    <div className="flex items-center gap-2">
                      {inv.status === 'Pending' && secretaryDevLinks[inv.id] && (
                        <button
                          type="button"
                          onClick={() => handleCopyLink(secretaryDevLinks[inv.id])}
                          className="px-3 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-700 dark:text-slate-300 font-bold text-[11px] flex items-center gap-1 cursor-pointer"
                        >
                          <Copy className="w-3 h-3" />
                          Copy dev link
                        </button>
                      )}

                      {inv.status === 'Pending' && (
                        <button
                          type="button"
                          onClick={() => handleRevoke(inv.id, inv.studentId)}
                          className="px-3 py-1 rounded-lg bg-rose-50 text-rose-700 font-bold text-[11px] hover:bg-rose-100 transition-colors cursor-pointer"
                        >
                          Revoke
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Card>
      )}

      {(tab === 'midterm_advisory' || tab === 'remedial') && (
        <Card className="p-4 sm:p-6">
          <div className="mb-4 flex flex-col gap-3 border-b border-slate-100 pb-4 dark:border-slate-800 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2">
                <h2 className="text-base font-bold font-heading text-slate-800 dark:text-slate-100">
                  {tab === 'midterm_advisory' ? `Midterm Advisory (${noticeRows.length})` : `Scheduled Remedial Notices (${noticeRows.length})`}
                </h2>
                <NamesToggle className="sm:hidden" />
              </div>
              <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                {tab === 'midterm_advisory'
                  ? 'Students currently on the Midterm Watchlist are listed with their weighted midterm grade. Students receive a portal notification when the Midterm advisory is published; this tab sends the follow-up email, which remains informational and does not include grades.'
                  : 'Pending attempts are listed with their scheduled date. Saving a date does not send email.'}
                {' Emails are sent only after you preview and confirm.'}
              </p>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:shrink-0">
              <button
                type="button"
                disabled={loadingRetention || selectableNoticeRows.length === 0}
                onClick={() => setSelected(selectedNoticeRows.length === selectableNoticeRows.length ? [] : selectableNoticeRows.map(row => row.enrollmentId))}
                className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 sm:w-auto"
              >
                {selectedNoticeRows.length === selectableNoticeRows.length && selectableNoticeRows.length > 0 ? 'Clear selection' : 'Select all eligible'}
              </button>
              <button
                type="button"
                disabled={isSending || selectedNoticeRows.length === 0}
                onClick={() => {
                  setPreviewType(tab === 'midterm_advisory' ? 'midterm_advisory' : 'remedial_notice');
                  setPreviewStudentId(selectedNoticeRows[0]?.enrollmentId ?? '');
                  setPreview(true);
                }}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-clinical-600 px-4 py-2.5 text-xs font-bold text-white hover:bg-clinical-700 disabled:opacity-50 sm:w-auto"
              >
                <Send className="h-3.5 w-3.5" /> Preview &amp; send ({selectedNoticeRows.length})
              </button>
            </div>
          </div>

          {!loadingRetention && isCurrentOrAllSchoolYear && tab === 'midterm_advisory' && unpublishedMidtermClassCount > 0 && (
            <div role="status" className="mb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200">
              <div className="flex items-start gap-3 min-w-0">
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-clinical-600 dark:text-clinical-400" aria-hidden="true" />
                <span>Some active classes do not have a published Midterm advisory yet. Publish in Grade Computation to send Midterm advisory emails.</span>
              </div>
              <Link to="/grades" className="shrink-0 font-bold text-clinical-700 hover:underline dark:text-clinical-400">
                Open Grade Computation
              </Link>
            </div>
          )}

          {!loadingRetention && isCurrentOrAllSchoolYear && tab === 'remedial' && unsubmittedFinalClassCount > 0 && (
            <div role="status" className="mb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200">
              <div className="flex items-start gap-3 min-w-0">
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-clinical-600 dark:text-clinical-400" aria-hidden="true" />
                <span>Final grades and Remedial notices become available after grades are submitted in Grade Computation.</span>
              </div>
              <Link to="/grades" className="shrink-0 font-bold text-clinical-700 hover:underline dark:text-clinical-400">
                Open Grade Computation
              </Link>
            </div>
          )}

          {loadingRetention ? (
            <div role="status" className="p-12 text-center text-sm font-semibold text-slate-500 dark:text-slate-400">Loading current eligibility…</div>
          ) : noticeRows.length === 0 ? (
            <div className="px-6 py-14 text-center">
              <Search className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" />
              <h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">
                {tab === 'midterm_advisory' ? 'No students currently qualify for a Midterm Advisory.' : 'No scheduled pending remedial attempts match these filters.'}
              </h3>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Try another class, school year, or search term.</p>
            </div>
          ) : tab === 'midterm_advisory' ? (
            <>
              {!isPhone ? (
              <div className="table-pin table-pin-first data-table-ruled data-table-ruled-clinical hidden sm:block">
                <table className="w-full min-w-[600px] text-left text-xs">
                  <thead className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    <tr>
                      <th scope="col" className="w-12 pl-3.5 pr-2 py-2.5 xl:pl-5 xl:pr-4">Select</th>
                      <th scope="col" className="px-2 py-2.5 xl:px-4" aria-sort={ariaSort(noticeSort, 'student')}><span className="inline-flex items-center gap-2"><SortableHeader label="Student details" sortKey="student" sort={noticeSort} onSort={setNoticeSort} /><NamesToggle /></span></th>
                      <th scope="col" className="whitespace-nowrap px-2 py-2.5 xl:px-4">Class section</th>
                      <th scope="col" className="whitespace-nowrap border-l border-slate-200/70 px-2 py-2.5 text-right dark:border-slate-800 xl:px-4">Midterm grade</th>
                      <th scope="col" className="whitespace-nowrap px-2 py-2.5 text-right xl:px-4">Midterm GWA</th>
                      <th scope="col" className="whitespace-nowrap border-l border-slate-200/70 pl-2 pr-3.5 py-2.5 text-center dark:border-slate-800 xl:pl-4 xl:pr-5">Advisory email</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedNoticeRows.map(row => {
                      const isChecked = selected.includes(row.enrollmentId);
                      return (
                        <tr key={row.enrollmentId}>
                          <td className="pl-3.5 pr-2 py-3 align-middle xl:pl-5 xl:pr-4">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              disabled={!isOfficialBicolEmail(row.email)}
                              onChange={() => toggleSelect(row.enrollmentId)}
                              aria-label={`Select ${row.studentName ?? 'student'} for Midterm Advisory`}
                              className="mt-0.5 h-4 w-4 accent-emerald-600 disabled:opacity-40"
                            />
                          </td>
                          <td className="px-2 py-3 xl:px-4">
                            <span className="block font-bold text-slate-800 dark:text-slate-100">{noticeNameNode(row)}</span>
                            <span className="mt-0.5 block text-[11px] text-slate-500 dark:text-slate-400">
                              {row.studentNumber && <><span className="whitespace-nowrap font-bold text-clinical-800 dark:text-clinical-300">{row.studentNumber}</span><span className="px-1.5">•</span></>}
                              <span className="[overflow-wrap:anywhere]">{noticeEmailNode(row)}</span>
                            </span>
                            {row.email && !isOfficialBicolEmail(row.email) && <span className="mt-1 block text-[10px] font-semibold text-rose-600 dark:text-rose-300">Update to an @bicol-u.edu.ph address before sending.</span>}
                          </td>
                          <td className="whitespace-nowrap px-2 py-3 font-bold text-clinical-800 dark:text-clinical-300 xl:px-4">
                            {row.className || 'Class section'}
                          </td>
                          <td className="whitespace-nowrap border-l border-slate-100 px-2 py-3 text-right font-semibold tabular-nums text-slate-700 dark:border-slate-800/80 dark:text-slate-300 xl:px-4">
                            {row.midtermPercentage == null ? 'Unavailable' : `${Number(row.midtermPercentage).toFixed(0)}%`}
                          </td>
                          <td className="whitespace-nowrap px-2 py-3 text-right font-semibold tabular-nums text-slate-700 dark:text-slate-300 xl:px-4">
                            {row.midtermGwa == null ? 'Unavailable' : Number(row.midtermGwa).toFixed(1)}
                          </td>
                          <td className="whitespace-nowrap border-l border-slate-100 pl-2 pr-3.5 py-3 text-center dark:border-slate-800/80 xl:pl-4 xl:pr-5">
                            <span className={`inline-flex rounded-full px-3 py-1.5 text-[10px] font-bold ${row.midtermAdvisorySent ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'}`}>
                              {row.midtermAdvisorySent ? 'Sent' : 'Not sent'}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              ) : (
              <div className="space-y-2.5 sm:hidden">
                {sortedNoticeRows.map(row => {
                  const isChecked = selected.includes(row.enrollmentId);
                  return (
                    <article key={row.enrollmentId} className="rounded-2xl border border-slate-200/90 border-l-[3px] border-l-clinical-500/80 bg-white p-3 shadow-2xs dark:border-slate-800 dark:border-l-clinical-400/70 dark:bg-slate-900">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            disabled={!isOfficialBicolEmail(row.email)}
                            onChange={() => toggleSelect(row.enrollmentId)}
                            aria-label={`Select ${row.studentName ?? 'student'} for Midterm Advisory`}
                            className="mt-0.5 h-4 w-4 shrink-0 accent-emerald-600 disabled:opacity-40"
                          />
                          <div className="min-w-0">
                            {row.studentNumber && <p className="whitespace-nowrap text-[11px] font-extrabold tracking-wide text-clinical-800 dark:text-clinical-300">{row.studentNumber}</p>}
                            <h3 className="mt-0.5 text-[13px] font-bold leading-snug text-slate-800 dark:text-slate-100">{noticeNameNode(row)}</h3>
                          </div>
                        </div>
                        <span className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-bold ${row.midtermAdvisorySent ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'}`}>
                          {row.midtermAdvisorySent ? 'Sent' : 'Not sent'}
                        </span>
                      </div>
                      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-xl bg-slate-50/90 px-2.5 py-2 dark:bg-slate-800/50">
                        <div className="col-span-2 min-w-0">
                          <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">Email</dt>
                          <dd className="mt-0.5 [overflow-wrap:anywhere] text-xs font-medium text-slate-700 dark:text-slate-200">{noticeEmailNode(row)}</dd>
                          {row.email && !isOfficialBicolEmail(row.email) && <p className="mt-1 text-[10px] font-semibold text-rose-600 dark:text-rose-300">Update to an @bicol-u.edu.ph address before sending.</p>}
                        </div>
                        <div className="col-span-2 min-w-0">
                          <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">Class Section</dt>
                          <dd className="mt-0.5 whitespace-nowrap text-xs font-bold text-clinical-800 dark:text-clinical-300">{row.className || 'Class section'}</dd>
                        </div>
                        <div className="min-w-0">
                          <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">Midterm Grade</dt>
                          <dd className="mt-0.5 whitespace-nowrap text-xs font-semibold tabular-nums text-slate-700 dark:text-slate-200">{row.midtermPercentage == null ? 'Unavailable' : `${Number(row.midtermPercentage).toFixed(0)}%`}</dd>
                        </div>
                        <div className="min-w-0">
                          <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">Midterm GWA</dt>
                          <dd className="mt-0.5 whitespace-nowrap text-xs font-semibold tabular-nums text-slate-700 dark:text-slate-200">{row.midtermGwa == null ? 'Unavailable' : Number(row.midtermGwa).toFixed(1)}</dd>
                        </div>
                      </dl>
                    </article>
                  );
                })}
              </div>
              )}
            </>
          ) : (
            <>
              {!isPhone ? (
              <div className="table-pin table-pin-first data-table-ruled data-table-ruled-clinical hidden sm:block">
                <table className="w-full min-w-[600px] text-left text-xs">
                  <thead className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    <tr>
                      <th scope="col" className="w-12 pl-3.5 pr-2 py-2.5 xl:pl-5 xl:pr-4">Select</th>
                      <th scope="col" className="px-2 py-2.5 xl:px-4" aria-sort={ariaSort(noticeSort, 'student')}><span className="inline-flex items-center gap-2"><SortableHeader label="Student details" sortKey="student" sort={noticeSort} onSort={setNoticeSort} /><NamesToggle /></span></th>
                      <th scope="col" className="whitespace-nowrap px-2 py-2.5 xl:px-4">Class section</th>
                      <th scope="col" className="whitespace-nowrap border-l border-slate-200/70 px-2 py-2.5 dark:border-slate-800 xl:px-4">Attempt / date</th>
                      <th scope="col" className="whitespace-nowrap px-2 py-2.5 text-center xl:px-4">Email status</th>
                      <th scope="col" className="whitespace-nowrap border-l border-slate-200/70 pl-2 pr-3.5 py-2.5 text-right dark:border-slate-800 xl:pl-4 xl:pr-5">Schedule</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedNoticeRows.map(row => {
                      const isChecked = selected.includes(row.enrollmentId);
                      const hasScheduledDate = Boolean(row.pendingAttempt?.scheduledDate);
                      const rowBlocked = isRemedialRowBlocked(row);
                      const isEditing = editingRemedialId === row.enrollmentId;
                      const isSaving = savingRemedialId === row.enrollmentId;
                      const statusClass = row.remedialNoticeStatus === 'Sent'
                        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                        : row.remedialNoticeStatus === 'Failed'
                          ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300'
                          : row.remedialNoticeStatus === 'Suppressed'
                            ? 'bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-200'
                            : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300';
                      const statusLabel = !hasScheduledDate
                        ? 'Waiting for date'
                        : row.remedialNoticeStatus === 'Sent'
                          ? 'Email sent'
                          : row.remedialNoticeStatus === 'Failed'
                            ? 'Email failed · retry available'
                            : row.remedialNoticeStatus === 'Suppressed'
                              ? 'Mailpit only'
                              : row.remedialNoticeStatus === 'Pending'
                                ? 'Email pending'
                                : 'Email not sent';
                      return (
                        <tr key={row.enrollmentId}>
                          <td className="pl-3.5 pr-2 py-3 align-middle xl:pl-5 xl:pr-4">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              disabled={!isOfficialBicolEmail(row.email) || !hasScheduledDate || rowBlocked}
                              onChange={() => toggleSelect(row.enrollmentId)}
                              aria-label={`Select ${row.studentName ?? 'student'} for Remedial Notice`}
                              title={rowBlocked ? 'Submit the class grades and close any open grade change in Grade Computation before sending.' : undefined}
                              className="h-4 w-4 accent-emerald-600 disabled:opacity-40"
                            />
                          </td>
                          <td className="px-2 py-3 xl:px-4">
                            <span className="block font-bold text-slate-800 dark:text-slate-100">{noticeNameNode(row)}</span>
                            <span className="mt-0.5 block [overflow-wrap:anywhere] text-[11px] text-slate-500 dark:text-slate-400">{noticeEmailNode(row)}</span>
                            {row.email && !isOfficialBicolEmail(row.email) && <span className="mt-1 block text-[10px] font-semibold text-rose-600 dark:text-rose-300">Update to an @bicol-u.edu.ph address before sending.</span>}
                          </td>
                          <td className="whitespace-nowrap px-2 py-3 font-bold text-clinical-800 dark:text-clinical-300 xl:px-4">
                            {row.className || 'Class section'}
                          </td>
                          <td className="whitespace-nowrap border-l border-slate-100 px-2 py-3 font-semibold text-slate-700 dark:border-slate-800/80 dark:text-slate-300 xl:px-4">
                            <span className="block">Attempt {row.pendingAttempt?.attemptNumber ?? '—'}</span>
                            <span className="mt-0.5 block text-[11px] font-normal text-slate-500 dark:text-slate-400">{remedialDateLabel(row.pendingAttempt?.scheduledDate) ?? 'Date not set'}</span>
                          </td>
                          <td className="whitespace-nowrap px-2 py-3 text-center xl:px-4">
                            <span className={`inline-flex rounded-full px-3 py-1.5 text-[10px] font-bold ${statusClass}`}>{statusLabel}</span>
                          </td>
                          <td className="border-l border-slate-100 pl-2 pr-3.5 py-2 text-right dark:border-slate-800/80 xl:pl-4 xl:pr-5">
                            {isEditing ? (
                              <div className="flex min-w-[300px] flex-wrap items-center justify-end gap-2">
                                <input
                                  type="date"
                                  aria-label={`Remedial exam date for ${row.studentName ?? 'student'}`}
                                  min={manilaToday()}
                                  value={remedialDateDraft}
                                  onChange={(event) => setRemedialDateDraft(event.target.value)}
                                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-clinical-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                                />
                                <button
                                  type="button"
                                  disabled={isSaving || !remedialDateDraft}
                                  onClick={() => void handleSaveRemedialDate(row)}
                                  className="rounded-lg bg-clinical-600 px-3 py-2 text-xs font-bold text-white hover:bg-clinical-700 disabled:cursor-not-allowed disabled:opacity-50"
                                >{isSaving ? 'Saving…' : 'Save date'}</button>
                                <button
                                  type="button"
                                  disabled={isSaving}
                                  onClick={() => { setEditingRemedialId(null); setRemedialDateDraft(''); }}
                                  className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                                >Cancel</button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={rowBlocked}
                                title={rowBlocked ? 'Submit the class grades and close any open grade change in Grade Computation before updating remedial dates.' : undefined}
                                onClick={() => {
                                  setEditingRemedialId(row.enrollmentId);
                                  setRemedialDateDraft(row.pendingAttempt?.scheduledDate ?? '');
                                }}
                                className="whitespace-nowrap rounded-lg border border-slate-200 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                              >{hasScheduledDate ? 'Edit date' : 'Add date'}</button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              ) : (
              <div className="space-y-2.5 sm:hidden">
                {sortedNoticeRows.map(row => {
                  const isChecked = selected.includes(row.enrollmentId);
                  const hasScheduledDate = Boolean(row.pendingAttempt?.scheduledDate);
                  const rowBlocked = isRemedialRowBlocked(row);
                  const isEditing = editingRemedialId === row.enrollmentId;
                  const isSaving = savingRemedialId === row.enrollmentId;
                  const statusClass = row.remedialNoticeStatus === 'Sent'
                    ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                    : row.remedialNoticeStatus === 'Failed'
                      ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300'
                      : row.remedialNoticeStatus === 'Suppressed'
                        ? 'bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-200'
                        : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300';
                  const statusLabel = !hasScheduledDate
                    ? 'Waiting for date'
                    : row.remedialNoticeStatus === 'Sent'
                      ? 'Email sent'
                      : row.remedialNoticeStatus === 'Failed'
                        ? 'Email failed · retry available'
                        : row.remedialNoticeStatus === 'Suppressed'
                          ? 'Mailpit only'
                          : row.remedialNoticeStatus === 'Pending'
                            ? 'Email pending'
                            : 'Email not sent';
                  return (
                    <article key={row.enrollmentId} className="rounded-2xl border border-slate-200/90 border-l-[3px] border-l-clinical-500/80 bg-white p-3 shadow-2xs dark:border-slate-800 dark:border-l-clinical-400/70 dark:bg-slate-900">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            disabled={!isOfficialBicolEmail(row.email) || !hasScheduledDate || rowBlocked}
                            onChange={() => toggleSelect(row.enrollmentId)}
                            aria-label={`Select ${row.studentName ?? 'student'} for Remedial Notice`}
                            title={rowBlocked ? 'Submit the class grades and close any open grade change in Grade Computation before sending.' : undefined}
                            className="mt-0.5 h-4 w-4 shrink-0 accent-emerald-600 disabled:opacity-40"
                          />
                          <div className="min-w-0">
                            <h3 className="text-[13px] font-bold leading-snug text-slate-800 dark:text-slate-100">{noticeNameNode(row)}</h3>
                          </div>
                        </div>
                        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold min-[480px]:whitespace-nowrap text-right ${statusClass}`}>{statusLabel}</span>
                      </div>
                      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-xl bg-slate-50/90 px-2.5 py-2 dark:bg-slate-800/50">
                        <div className="col-span-2 min-w-0">
                          <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">Email</dt>
                          <dd className="mt-0.5 [overflow-wrap:anywhere] text-xs font-medium text-slate-700 dark:text-slate-200">{noticeEmailNode(row)}</dd>
                          {row.email && !isOfficialBicolEmail(row.email) && <p className="mt-1 text-[10px] font-semibold text-rose-600 dark:text-rose-300">Update to an @bicol-u.edu.ph address before sending.</p>}
                        </div>
                        <div className="min-w-0">
                          <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">Class Section</dt>
                          <dd className="mt-0.5 whitespace-nowrap text-xs font-bold text-clinical-800 dark:text-clinical-300">{row.className || 'Class section'}</dd>
                        </div>
                        <div className="min-w-0">
                          <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">Attempt / Date</dt>
                          <dd className="mt-0.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
                            <span className="block">Attempt {row.pendingAttempt?.attemptNumber ?? '—'}</span>
                            <span className="block text-[11px] font-normal text-slate-500 dark:text-slate-400">{remedialDateLabel(row.pendingAttempt?.scheduledDate) ?? 'Date not set'}</span>
                          </dd>
                        </div>
                      </dl>
                      <div className="mt-2 flex flex-wrap justify-end gap-1.5">
                        {isEditing ? (
                          <>
                            <input
                              type="date"
                              aria-label={`Remedial exam date for ${row.studentName ?? 'student'}`}
                              min={manilaToday()}
                              value={remedialDateDraft}
                              onChange={(event) => setRemedialDateDraft(event.target.value)}
                              className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-clinical-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                            />
                            <button
                              type="button"
                              disabled={isSaving || !remedialDateDraft}
                              onClick={() => void handleSaveRemedialDate(row)}
                              className="rounded-lg bg-clinical-600 px-3 py-2 text-xs font-bold text-white hover:bg-clinical-700 disabled:cursor-not-allowed disabled:opacity-50"
                            >{isSaving ? 'Saving…' : 'Save date'}</button>
                            <button
                              type="button"
                              disabled={isSaving}
                              onClick={() => { setEditingRemedialId(null); setRemedialDateDraft(''); }}
                              className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                            >Cancel</button>
                          </>
                        ) : (
                          <button
                            type="button"
                            disabled={rowBlocked}
                            title={rowBlocked ? 'Submit the class grades and close any open grade change in Grade Computation before updating remedial dates.' : undefined}
                            onClick={() => {
                              setEditingRemedialId(row.enrollmentId);
                              setRemedialDateDraft(row.pendingAttempt?.scheduledDate ?? '');
                            }}
                            className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                          >{hasScheduledDate ? 'Edit date' : 'Add date'}</button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
              )}
            </>
          )}
        </Card>
      )}


      {/* ----------------------------------------------------
          TAB 3: EMAIL HISTORY LOG
      ---------------------------------------------------- */}
      {tab === 'history' && (
        <Card className="p-6">
          <div className="mb-4 pb-4 border-b border-slate-100 dark:border-slate-800">
            <h2 className="text-base font-bold font-heading text-slate-800 dark:text-slate-100">
              Email Dispatch History ({logs.length})
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">Complete transmission audit ledger for student notifications & invitations.</p>
          </div>

          <EmailHistoryTable actions={logs} search={search} onSearch={setSearch} filter={historyTypeFilter} onFilter={setHistoryTypeFilter} color="clinical" hideStudentNames />
        </Card>
      )}

      {/* Email Preview Modal */}
      {preview && (() => {
        const isNoticePreview = previewType === 'midterm_advisory' || previewType === 'remedial_notice';
        const noticePreviewRow = isNoticePreview ? selectedNoticeRows.find(row => row.enrollmentId === previewStudentId) ?? selectedNoticeRows[0] : null;
        const previewStudent = safeStudents.find(s => s.id === previewStudentId) || filteredStudents[0] || null;
        const targetClass = noticePreviewRow
          ? `${noticePreviewRow.subjectCode || 'Course'} · ${noticePreviewRow.className || 'Class Section'}`
          : previewStudent?.classSections?.[0]?.className || previewStudent?.className || (selectedClassId !== 'all' ? selectedClassId : 'Class Section');
        const classSection = noticePreviewRow?.className || 'Class Section';
        const courseCode = noticePreviewRow?.subjectCode || '';
        const sectionRepeatsCourse = Boolean(courseCode) && classSection.toLowerCase().startsWith(courseCode.toLowerCase());
        const emailClassName = noticePreviewRow && (previewType === 'midterm_advisory' || sectionRepeatsCourse)
          ? classSection
          : targetClass;
        const tokenSnippet = (previewStudent?.studentId || 'sample').toLowerCase().replace(/[^a-z0-9]/g, '');
        return (
          <EmailPreviewModal
            isOpen={preview}
            onClose={() => setPreview(false)}
            type={previewType}
            recipientName={noticePreviewRow?.studentName || previewStudent?.name || 'Dental Student'}
            recipientEmail={noticePreviewRow?.email || previewStudent?.email}
            facultyName={user?.display_name || 'Dr. Roberto Santos, DMD'}
            className={emailClassName}
            schoolYear={noticePreviewRow?.schoolYear || (selectedSchoolYear !== 'all' ? selectedSchoolYear : currentSchoolYear || '2026-2027')}
            invitationLink={`https://dentisys.bicol-u.edu.ph/activate-student?token=inv_${tokenSnippet}_act`}
            recipientCount={isNoticePreview ? selectedNoticeRows.length : 1}
            recipientList={isNoticePreview ? selectedNoticeRows.map(row => <><StudentName name={row.studentName || 'Student'} inline studentKey={String(row.studentId || row.enrollmentId)} /> &lt;<StudentEmail email={row.email} studentKey={String(row.studentId || row.enrollmentId)} />&gt;</>) : []}
            remedialAttempt={noticePreviewRow?.pendingAttempt?.attemptNumber}
            scheduledDate={remedialDateLabel(noticePreviewRow?.pendingAttempt?.scheduledDate)}
            onSend={isNoticePreview ? () => void handleSendNotices() : undefined}
            isSending={isSending}
          />
        );
      })()}

    </div>
  );
};
