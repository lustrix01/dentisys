import { SortableHeader, ariaSort, comparePersonNames, compareValues, type SortState } from '../../components/SortableHeader';
import { formatShortDate } from '../../utils/sessionDate';
import { sheetName } from '../../utils/officialGradeSheetExport';
import { formatSchoolYear } from '../../utils/schoolYear';
import { stripCourseCodePrefix } from '../../utils/classSectionLabel';
import { filterPersonNameInput, personNameFieldError, preventInvalidPersonNameKey, type PersonNamePartKey } from '../../utils/personNameValidation';
import React, { useCallback, useState, useEffect, useMemo, useRef } from 'react';
import { useIsPhone } from '../../hooks/useIsPhone';
import { createPortal, flushSync } from 'react-dom';
import {
  BookOpen,
  Search,
  Users,
  Calendar,
  MapPin,
  ChevronRight,
  GraduationCap,
  X,
  RefreshCw,
  ShieldCheck,
  Info,
  BookMarked,
  CalendarDays,
  FileSpreadsheet,
  Plus,
  Upload,
  FileText,
  Mail,
  Send,
  CheckCircle2,
  UserPlus,
  Trash2,
  Pencil,
  AlertCircle,
  MoreVertical,
  Archive,
  RotateCcw,
  ArrowLeft,
} from 'lucide-react';
import { isViewOnlyClass, isArchivedCurrentYear, archiveGroup, type ArchiveReason } from '../../utils/classArchiving';
import { Student } from '../../types';
import { Card } from '../../components/Card';
import { Modal } from '../../components/Modal';
import { gradeStatusChip } from '../../utils/gradeStatusChip';
import { ClassCardJoinCode } from '../../components/ClassJoinPanel';
import { ClassJoinButton } from '../../components/ClassJoinPanel';
import { AutoSessionsPanel } from '../../components/AutoSessionsPanel';
import Tabs from '../../components/Tabs';
import { ListToolbar, SearchField } from '../../components/FilterBars';
import { showFeedback, requestConfirmation } from '../../components/FeedbackCenter';
import { ensureStudentNamesShown, NamesToggle, StudentEmail, StudentName } from '../../components/NamePrivacyToggle';
import {
  getFacultyClassesApi,
  type AcademicTerm,
  getFacultyCoursesApi,
  getFacultyStudentsApi,
  createFacultyClassApi,
  updateFacultyClassApi,
  getAvailableStudentsForClassApi,
  enrollStudentsInClassApi,
  unenrollStudentFromClassApi,
  archiveClassApi,
  restoreClassApi,
  updateFacultyStudentApi,
  createStudentInvitation,
  removeSecretaryAppointmentApi,
  getFacultyEmailLogsApi,
  createStudentApi,
  FacultyClassItem,
  CourseCatalogItem,
  ApiError
} from '../../services/apiClient';

import {
  ClassSessionSlot,
  SCHEDULE_DAYS,
  SCHEDULE_PRESETS,
  checkScheduleConflicts,
  formatSessionsForSubmission,
  displayMeetingTime,
  meetingDayKey,
} from '../../utils/scheduleHelper';
import { MeetingTimes, type DayTimes } from '../../components/MeetingTimes';
import { RoomSelector, RetiredRoomWarning, retiredRoomError, useRooms } from '../../components/RoomSelector';
import { OverlapConfirmModal, overlapsFrom, type BookingOverlap } from '../../components/OverlapConfirmModal';
import { RosterImportModal } from '../../components/RosterImportModal';
import { recordAudit } from '../../services/auditService';
import { createSecretaryInvitation, fetchSecretaryInvitations, validateBicolUEmail, type SecretaryInvitation } from '../../services/authService';
import { useAuth } from '../../context/AuthContext';
import { downloadXlsx } from '../../utils/xlsxDownload';
import { apiFieldErrors } from '../../utils/apiFieldErrors';
import { buildClassList, termLine } from '../../utils/reportWorkbook';

const DEFAULT_EMAIL_DOMAIN = 'bicol-u.edu.ph';
const isOfficialBicolEmail = (email: string): boolean => validateBicolUEmail(email, [DEFAULT_EMAIL_DOMAIN]).isValid;
const nameFieldError = (key: PersonNamePartKey, value: string): string | null => value.trim() ? personNameFieldError(key, value) : null;

type CourseComponents = 'both' | 'lecture' | 'lab';

const componentsFromUnits = (lectureUnits?: number | null, labUnits?: number | null): CourseComponents | null => {
  const lec = Number(lectureUnits ?? 0);
  const lab = Number(labUnits ?? 0);
  if (lec > 0 && lab > 0) return 'both';
  if (lec > 0) return 'lecture';
  if (lab > 0) return 'lab';
  return null;
};

const slotTypesFor = (components: CourseComponents): Array<'Lecture' | 'Laboratory'> => (
  components === 'both' ? ['Lecture', 'Laboratory'] : components === 'lecture' ? ['Lecture'] : ['Laboratory']
);

const defaultSlotFor = (type: 'Lecture' | 'Laboratory'): ClassSessionSlot => {
  const config = type === 'Lecture'
    ? { room: '', days: [] as string[], startTime: '08:00 AM', endTime: '09:00 AM' }
    : { room: '', days: [] as string[], startTime: '10:00 AM', endTime: '01:00 PM' };
  return {
    id: `session-${type.toLowerCase()}`,
    type,
    ...config,
    ...(type === 'Lecture' ? { lectureData: config } : { labData: config }),
  };
};

// Class sections store canonical semester codes; show readable labels.
const canonicalSemester = (value: string | null | undefined): '1ST' | '2ND' | 'SUMMER' => {
  const upper = (value || '').toUpperCase();
  if (upper.includes('2ND') || upper.includes('SECOND')) return '2ND';
  if (upper.includes('SUMMER')) return 'SUMMER';
  return '1ST';
};
// "Room 302 · Tue & Thu 8:00–9:00 AM": days that share a room and time are grouped.
const venueSummary = (cls: FacultyClassItem, component: 'Lecture' | 'Laboratory', fallback?: string | null): string | null => {
  const rows = (cls.meetings ?? []).filter(meeting => meeting.component === component);
  if (rows.length === 0) return fallback || null;
  if (fallback && fallback.split(';').length !== rows.length) return fallback; // keep legacy text that has no meeting
  const clock = (time: string) => displayMeetingTime(time);
  const groups = new Map<string, { room: string; days: string[]; start: string; end: string }>();
  for (const m of rows) {
    const key = `${m.room}|${m.startTime}|${m.endTime}`;
    const group = groups.get(key) ?? { room: m.room, days: [], start: clock(m.startTime), end: clock(m.endTime) };
    group.days.push(m.day);
    groups.set(key, group);
  }
  return Array.from(groups.values()).map(g => {
    const days = g.days.length > 1 ? `${g.days.slice(0, -1).join(', ')} & ${g.days[g.days.length - 1]}` : g.days[0];
    const sameHalf = g.start.slice(-2) === g.end.slice(-2);
    return `${g.room} · ${days} ${sameHalf ? g.start.slice(0, -3) : g.start}–${g.end}`;
  }).join('; ');
};
const termDate = (iso: string | null, withYear = false): string => (
  new Date(`${iso}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(withYear ? { year: 'numeric' } : {}) })
);
const studentsLabel = (n: number, word: 'Student' | 'student' = 'Student') => `${n} ${word}${n === 1 ? '' : 's'}`;
const semesterLabel = (value: string | null | undefined): string => (
  { '1ST': '1st Semester', '2ND': '2nd Semester', SUMMER: 'Summer' }[canonicalSemester(value)]
);

const parseUnitsInput = (value: string): number | null => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed * 10) / 10 : null;
};

const parseRoomSchedule = (raw: string | undefined | null) => {
  if (!raw || !raw.trim()) {
    return { room: '', days: [] as string[], startTime: '08:00 AM', endTime: '09:00 AM' };
  }
  const parenMatch = raw.match(/^([^(]+)\s*\(([^)]+)\)$/);
  if (parenMatch) {
    const room = parenMatch[1].trim();
    const inside = parenMatch[2].trim();
    const timeMatch = inside.match(/(\d{1,2}:\d{2}\s*[APap][Mm])\s*-\s*(\d{1,2}:\d{2}\s*[APap][Mm])/);
    const foundDays = SCHEDULE_DAYS.filter(d => new RegExp('\\b' + d + '\\b', 'i').test(inside));
    return {
      room,
      days: foundDays,
      startTime: timeMatch ? timeMatch[1].toUpperCase() : '08:00 AM',
      endTime: timeMatch ? timeMatch[2].toUpperCase() : '09:00 AM',
    };
  }
  const timeMatch = raw.match(/(\d{1,2}:\d{2}\s*[APap][Mm])\s*-\s*(\d{1,2}:\d{2}\s*[APap][Mm])/);
  const foundDays = SCHEDULE_DAYS.filter(d => new RegExp('\\b' + d + '\\b', 'i').test(raw));
  if (timeMatch || foundDays.length > 0) {
    const roomClean = raw.replace(/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/gi, '').replace(/\d{1,2}:\d{2}\s*[APap][Mm]\s*-\s*\d{1,2}:\d{2}\s*[APap][Mm]/gi, '').replace(/[()]/g, '').trim();
    return {
      room: roomClean || raw.trim(),
      days: foundDays,
      startTime: timeMatch ? timeMatch[1].toUpperCase() : '08:00 AM',
      endTime: timeMatch ? timeMatch[2].toUpperCase() : '09:00 AM',
    };
  }
  return {
    room: raw.trim(),
    days: [] as string[],
    startTime: '08:00 AM',
    endTime: '09:00 AM',
  };
};



export const ClassesAndRosters: React.FC = () => {
  const isPhone = useIsPhone();
  const [classes, setClasses] = useState<FacultyClassItem[]>([]);
  const [studentsList, setStudentsList] = useState<Student[]>([]);
  const [courses, setCourses] = useState<CourseCatalogItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [isSendingInvitations, setIsSendingInvitations] = useState(false);

  // Active view tab: 'classes' or 'roster'
  const [activeTab, setActiveTab] = useState<'classes' | 'archived' | 'roster'>('classes');

  // Search query, School Year filter, and Class Section filter
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedSchoolYear, setSelectedSchoolYear] = useState<string>('all');
  const [archivedSchoolYear, setArchivedSchoolYear] = useState<string>('all');
  const [archiveTarget, setArchiveTarget] = useState<FacultyClassItem | null>(null);
  const [archiveReasonChoice, setArchiveReasonChoice] = useState<ArchiveReason | ''>('');
  const [archiveRemedialOnly, setArchiveRemedialOnly] = useState(false);
  const [restoreTarget, setRestoreTarget] = useState<FacultyClassItem | null>(null);
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [selectedClassFilterId, setSelectedClassFilterId] = useState<string>('all');
  const syInitializedRef = useRef(false);

  // Selected Class & Modals
  const [selectedClass, setSelectedClass] = useState<FacultyClassItem | null>(null);
  const [isPrintingClassList, setIsPrintingClassList] = useState(false);
  const [isCreateClassOpen, setIsCreateClassOpen] = useState(false);

  // Student Enrollment Modal States
  const [isAddStudentOpen, setIsAddStudentOpen] = useState(false);
  const [isClassRosterImportOpen, setIsClassRosterImportOpen] = useState(false);
  const [isStudentsImportOpen, setIsStudentsImportOpen] = useState(false);
  const [targetEnrollCsId, setTargetEnrollCsId] = useState<number>(0);
  const [enrollTab, setEnrollTab] = useState<'directory' | 'manual'>('directory');
  const [openStudentMenuId, setOpenStudentMenuId] = useState<string | null>(null);
  // Fixed position of the open row menu, from its button, so no table clipping can hide it.
  const [menuPos, setMenuPos] = useState<{ top?: number; bottom?: number; right: number } | null>(null);
  // Latest Student Invitation delivery status per e-mail (same source as Email Management).
  const [inviteStatusByEmail, setInviteStatusByEmail] = useState<Record<string, string>>({});
  const [pendingSecretaryInvs, setPendingSecretaryInvs] = useState<SecretaryInvitation[]>([]);
  const { user } = useAuth();
  const [availableStudents, setAvailableStudents] = useState<Array<{
    id: string;
    studentId: string;
    name: string;
    prefix?: string | null;
    firstName?: string | null;
    middleName?: string | null;
    lastName?: string | null;
    suffix?: string | null;
    email: string;
    yearLevel: number | null;
    status: string;
  }>>([]);
  const [loadingAvailable, setLoadingAvailable] = useState(false);
  const [selectedStudentIds, setSelectedStudentIds] = useState<number[]>([]);
  const [availSearchQuery, setAvailSearchQuery] = useState('');
  const [isSubmittingEnroll, setIsSubmittingEnroll] = useState(false);

  // Form States: New Class Creation
  const [newCourseId, setNewCourseId] = useState<number>(0);
  const [newCourseCode, setNewCourseCode] = useState('');
  const [newCourseName, setNewCourseName] = useState('');
  const [newBlock, setNewBlock] = useState('');
  const [newSchoolYear, setNewSchoolYear] = useState('');
  const [academicTerms, setAcademicTerms] = useState<AcademicTerm[]>([]);
  const [newTermId, setNewTermId] = useState('');
  const [newYearLevel, setNewYearLevel] = useState(4);
  // Course components: lecture and/or laboratory, each with its own units
  // and its own schedule.
  const [newComponents, setNewComponents] = useState<CourseComponents>('lecture');
  const [newLectureUnits, setNewLectureUnits] = useState('3');
  const [newLabUnits, setNewLabUnits] = useState('1');

  // Session Slots: User can customize sessions (Lecture/Lab, Room, Days, Time)
  const [sessionSlots, setSessionSlots] = useState<ClassSessionSlot[]>([
    {
      id: 'session-1',
      type: 'Lecture',
      room: '',
      days: [],
      startTime: '08:00 AM',
      endTime: '09:00 AM',
    },
  ]);
  const [isSubmittingClass, setIsSubmittingClass] = useState(false);
  const [createAttempted, setCreateAttempted] = useState(false);

  // Form States: Edit Class Section
  const [editingClass, setEditingClass] = useState<FacultyClassItem | null>(null);
  const [editCourseCode, setEditCourseCode] = useState('');
  const [editCourseName, setEditCourseName] = useState('');
  const [editBlock, setEditBlock] = useState('');
  const [editYearLevel, setEditYearLevel] = useState(4);
  const [editOriginalSchedule, setEditOriginalSchedule] = useState('');
  const rooms = useRooms();
  const [editLecRoom, setEditLecRoom] = useState('');
  const [editLecDayTimes, setEditLecDayTimes] = useState<DayTimes>({});
  const [editLabDayTimes, setEditLabDayTimes] = useState<DayTimes>({});
  const [editLecDays, setEditLecDays] = useState<string[]>([]);
  const [editLecStartTime, setEditLecStartTime] = useState('08:00 AM');
  const [editLecEndTime, setEditLecEndTime] = useState('09:00 AM');
  const [editLabRoom, setEditLabRoom] = useState('');
  const [editLabDays, setEditLabDays] = useState<string[]>([]);
  const [editLabStartTime, setEditLabStartTime] = useState('10:00 AM');
  const [editLabEndTime, setEditLabEndTime] = useState('01:00 PM');
  const [editSemester, setEditSemester] = useState('1ST');
  const [editComponents, setEditComponents] = useState<CourseComponents>('lecture');
  const [editLectureUnits, setEditLectureUnits] = useState('3');
  const [editLabUnits, setEditLabUnits] = useState('1');
  const [editSchoolYear, setEditSchoolYear] = useState('2025-2026');
  const [editError, setEditError] = useState<string | null>(null);
  const [classOverlap, setClassOverlap] = useState<{ overlaps: BookingOverlap[]; mode: 'create' | 'edit' } | null>(null);
  // ATT-008: a schedule save that moves or revokes N upcoming auto-sessions asks first; keeps the overlap choice already made.
  const [autoChange, setAutoChange] = useState<{ count: number; confirmOverlap: boolean } | null>(null);
  const autoGoBackRef = useRef<HTMLButtonElement>(null);
  const [serverClash, setServerClash] = useState<string | null>(null);
  const [isUpdatingClass, setIsUpdatingClass] = useState(false);

  // Student roster profile edit state. Membership and canonical Student number
  // remain server-owned; this modal edits only the fields in the roster API.
  const [editingStudent, setEditingStudent] = useState<Student | null>(null);
  const [editStudentFirstName, setEditStudentFirstName] = useState('');
  const [editStudentPrefix, setEditStudentPrefix] = useState('');
  const [editStudentSuffix, setEditStudentSuffix] = useState('');
  const [editStudentMiddleName, setEditStudentMiddleName] = useState('');
  const [editStudentLastName, setEditStudentLastName] = useState('');
  const [editStudentEmail, setEditStudentEmail] = useState('');
  const [editStudentYearLevel, setEditStudentYearLevel] = useState(4);
  const [editStudentError, setEditStudentError] = useState<string | null>(null);
  // Server field errors shown under the Add / Edit Student fields.
  const [addStudentFieldErrors, setAddStudentFieldErrors] = useState<Record<string, string>>({});
  const [editStudentFieldErrors, setEditStudentFieldErrors] = useState<Record<string, string>>({});
  const serverFieldError = (errors: Record<string, string>, key: string, id: string) =>
    errors[key] ? <p id={id} role="alert" className="mt-1 text-[10px] font-semibold text-rose-600 dark:text-rose-400">{errors[key]}</p> : null;
  const [isUpdatingStudent, setIsUpdatingStudent] = useState(false);

  // Form States: Add Student Manually (C4 Split-Name Interface)
  const [studentIdInput, setStudentIdInput] = useState('');
  const [studentFirstName, setStudentFirstName] = useState('');
  const [studentPrefix, setStudentPrefix] = useState('');
  const [studentSuffix, setStudentSuffix] = useState('');
  const [studentMiddleName, setStudentMiddleName] = useState('');
  const [studentLastName, setStudentLastName] = useState('');
  const [studentEmailInput, setStudentEmailInput] = useState('');
  const [studentYearInput, setStudentYearInput] = useState(4);
  const [isSubmittingNewStudent, setIsSubmittingNewStudent] = useState(false);
  // True while the name/email fields hold an existing Student's details.
  const [studentAutofilled, setStudentAutofilled] = useState(false);

  // An existing Student ID number (not yet in the target class) is enrolled
  // as-is instead of registering a duplicate Student.
  const existingStudentMatch = useMemo(() => {
    const wanted = studentIdInput.trim().toLowerCase();
    if (wanted === '') return null;
    return availableStudents.find(st => (st.studentId || '').trim().toLowerCase() === wanted) ?? null;
  }, [availableStudents, studentIdInput]);
  const studentAlreadyInTargetClass = useMemo(() => {
    const wanted = studentIdInput.trim().toLowerCase();
    if (wanted === '' || existingStudentMatch) return false;
    return studentsList.some(st => (st.studentId || '').trim().toLowerCase() === wanted
      && (st.classSections || []).some(section => String(section.classId) === String(targetEnrollCsId)));
  }, [studentsList, studentIdInput, existingStudentMatch, targetEnrollCsId]);

  useEffect(() => { setAddStudentFieldErrors({}); }, [isAddStudentOpen]);
  useEffect(() => { setEditStudentFieldErrors({}); }, [editingStudent]);

  useEffect(() => {
    if (existingStudentMatch) {
      setStudentPrefix(existingStudentMatch.prefix || '');
      setStudentFirstName(existingStudentMatch.firstName || '');
      setStudentMiddleName(existingStudentMatch.middleName || '');
      setStudentLastName(existingStudentMatch.lastName || '');
      setStudentSuffix(existingStudentMatch.suffix || '');
      setStudentEmailInput(existingStudentMatch.email || '');
      if (existingStudentMatch.yearLevel) setStudentYearInput(Math.min(Math.max(Number(existingStudentMatch.yearLevel), 1), 6));
      setStudentAutofilled(true);
    } else if (studentAutofilled) {
      setStudentPrefix('');
      setStudentFirstName('');
      setStudentMiddleName('');
      setStudentLastName('');
      setStudentSuffix('');
      setStudentEmailInput('');
      setStudentAutofilled(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [existingStudentMatch]);

  // Derived read-only composed name preview
  const composedStudentName = useMemo(() => {
    return [studentPrefix.trim(), studentFirstName.trim(), studentMiddleName.trim(), studentLastName.trim(), studentSuffix.trim()]
      .filter(Boolean)
      .join(' ');
  }, [studentPrefix, studentFirstName, studentMiddleName, studentLastName, studentSuffix]);


  // Notification Banner
  const [notification, setNotificationState] = useState<{ type: 'success' | 'info'; message: React.ReactNode } | null>(null);
  // Also raise the corner notice: the banner is off-screen when the page is scrolled.
  const setNotification = (n: { type: 'success' | 'info'; message: React.ReactNode } | null) => {
    setNotificationState(n);
    if (n) showFeedback(n.message, n.type);
  };
  const [fetchError, setFetchError] = useState<string | null>(null);

  // Fetch authoritative data from PostgreSQL APIs
  const fetchData = async () => {
    setLoading(true);
    setFetchError(null);
    try {
      const [clsRes, crsRes, rosterRes, logsRes, secInvs] = await Promise.all([
        getFacultyClassesApi(),
        getFacultyCoursesApi(),
        getFacultyStudentsApi(),
        getFacultyEmailLogsApi().catch(() => null),
        fetchSecretaryInvitations().catch(() => [] as SecretaryInvitation[]),
      ]);
      const latestInvite: Record<string, string> = {};
      for (const action of logsRes?.actions ?? []) {
        if (action.type !== 'Student Invitation') continue;
        for (const recipient of action.recipients) {
          const key = recipient.email.toLowerCase();
          if (!latestInvite[key]) latestInvite[key] = recipient.status;
        }
      }
      setInviteStatusByEmail(latestInvite);
      setPendingSecretaryInvs((secInvs ?? []).filter(inv => inv.status === 'Pending'));

      const classData = Array.isArray(clsRes.classes) ? clsRes.classes : [];
      setClasses(classData);
      const currentSy = clsRes.currentSchoolYear || '';
      setNewSchoolYear(currentSy);
      const terms = (clsRes.academicTerms ?? []).filter(term => term.id !== null && term.schoolYear === currentSy);
      setAcademicTerms(terms);
      setNewTermId(previous => terms.some(term => String(term.id) === previous) ? previous : String(terms[0]?.id ?? ''));
      if (!syInitializedRef.current && currentSy) {
        setSelectedSchoolYear(currentSy);
        syInitializedRef.current = true;
      }

      const courseData = Array.isArray(crsRes.courses) ? crsRes.courses : [];
      setCourses(courseData);

      const studentData = Array.isArray(rosterRes) ? (rosterRes as unknown as Student[]) : [];
      setStudentsList(studentData);
    } catch (err: any) {
      console.error('Failed to load authoritative classes and rosters:', err);
      setFetchError(err instanceof Error ? err.message : 'Failed to load authoritative classes and rosters from server.');
      setClasses([]);
      setStudentsList([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, []);

  useEffect(() => {
    const close = () => setOpenStudentMenuId(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    if (openStudentMenuId) {
      document.addEventListener('click', close);
      document.addEventListener('keydown', onKey);
      window.addEventListener('scroll', close, true);
      window.addEventListener('resize', close);
      return () => {
        document.removeEventListener('click', close);
        document.removeEventListener('keydown', onKey);
        window.removeEventListener('scroll', close, true);
        window.removeEventListener('resize', close);
      };
    }
  }, [openStudentMenuId]);

  // Available School Years derived from classes
  const availableSchoolYears = useMemo(() => {
    const years = new Set([newSchoolYear, ...classes.map(c => c.schoolYear)].filter(Boolean));
    return Array.from(years);
  }, [classes, newSchoolYear]);

  // The server supplies eligibility; do not infer an academic year from the clock.
  // CLS-003: archived classes are view-only exactly like past school-year classes.
  const isHistoricalClass = useCallback((classItem: FacultyClassItem | null | undefined) => isViewOnlyClass(classItem), []);
  // The server says "Archived classes are view-only."; past-year classes keep their own wording.
  const viewOnlyClassLabel = (classItem: FacultyClassItem | null | undefined) => isArchivedCurrentYear(classItem) ? 'Archived classes' : 'Past school-year classes';

  const isStudentEditable = useCallback((student: Student) => {
    const sections = student.classSections ?? [];
    if (sections.length === 0) return false;
    return sections.some(section => {
      const classItem = classes.find(c => String(c.csId) === String(section.classId));
      return Boolean(classItem) && !isHistoricalClass(classItem);
    });
  }, [classes, isHistoricalClass]);

  // Map classId to schoolYear for fast lookup in student filtering
  const classSchoolYearMap = useMemo(() => {
    const map = new Map<string, string>();
    classes.forEach(c => {
      map.set(String(c.id), c.schoolYear);
      map.set(String(c.csId), c.schoolYear);
    });
    return map;
  }, [classes]);

  // Available class sections for the class section filter dropdown (constrained by school year if chosen)
  const availableClassFilterOptions = useMemo(() => {
    if (activeTab === 'classes') return classes.filter(c => !isViewOnlyClass(c));
    if (activeTab === 'archived') {
      return classes.filter(c => isViewOnlyClass(c) && (archivedSchoolYear === 'all' || c.schoolYear === archivedSchoolYear));
    }
    if (selectedSchoolYear === 'all') return classes;
    return classes.filter(c => c.schoolYear === selectedSchoolYear);
  }, [classes, selectedSchoolYear, archivedSchoolYear, activeTab]);

  // Keep selectedClassFilterId valid when school year changes
  useEffect(() => {
    if (selectedClassFilterId !== 'all') {
      const exists = availableClassFilterOptions.some(
        c => String(c.id) === String(selectedClassFilterId) || String(c.csId) === String(selectedClassFilterId)
      );
      if (!exists) {
        setSelectedClassFilterId('all');
      }
    }
  }, [availableClassFilterOptions, selectedClassFilterId]);

  // Filtered assigned classes by School Year, Class Section, and Search
  const filteredClasses = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return classes.filter(cls => {
      if (isViewOnlyClass(cls)) return false;
      const matchesSearch =
        !query ||
        cls.courseCode.toLowerCase().includes(query) ||
        cls.courseName.toLowerCase().includes(query) ||
        cls.block.toLowerCase().includes(query) ||
        cls.csName.toLowerCase().includes(query) ||
        (cls.lecRoom && cls.lecRoom.toLowerCase().includes(query)) ||
        (cls.labRoom && cls.labRoom.toLowerCase().includes(query));

      const matchesClass = selectedClassFilterId === 'all' ||
        String(cls.id) === String(selectedClassFilterId) ||
        String(cls.csId) === String(selectedClassFilterId);

      return matchesSearch && matchesClass;
    });
  }, [classes, searchQuery, selectedClassFilterId]);

  // CLS-003: Archived Classes tab, split into Completed and Cancelled / Created by mistake.
  const archivedGroups = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const list = classes.filter(cls => {
      if (!isViewOnlyClass(cls)) return false;
      const matchesSearch = !query ||
        cls.courseCode.toLowerCase().includes(query) ||
        cls.courseName.toLowerCase().includes(query) ||
        cls.block.toLowerCase().includes(query) ||
        cls.csName.toLowerCase().includes(query) ||
        (cls.lecRoom && cls.lecRoom.toLowerCase().includes(query)) ||
        (cls.labRoom && cls.labRoom.toLowerCase().includes(query));
      const matchesYear = archivedSchoolYear === 'all' || cls.schoolYear === archivedSchoolYear;
      const matchesClass = selectedClassFilterId === 'all' ||
        String(cls.id) === String(selectedClassFilterId) ||
        String(cls.csId) === String(selectedClassFilterId);
      return matchesSearch && matchesYear && matchesClass;
    });
    return {
      total: list.length,
      completed: list.filter(c => archiveGroup(c) === 'completed'),
      removed: list.filter(c => archiveGroup(c) === 'removed'),
    };
  }, [classes, searchQuery, archivedSchoolYear, selectedClassFilterId]);

  const openArchiveDialog = (cls: FacultyClassItem) => {
    setArchiveTarget(cls);
    setArchiveReasonChoice('');
    setArchiveRemedialOnly(false);
  };

  const handleArchiveSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!archiveTarget || !archiveReasonChoice) return;
    setArchiveBusy(true);
    try {
      const res = await archiveClassApi({ csId: archiveTarget.csId, reason: archiveReasonChoice });
      showFeedback(res.message, 'success');
      setArchiveTarget(null);
      setActiveTab('archived');
      setArchivedSchoolYear('all');
      await fetchData();
    } catch (err: any) {
      const message = err?.message || 'Failed to archive class section.';
      // The class data does not say who has a pending remedial, so the server's 409 switches the dialog to Finished only.
      if (/pending remedial/i.test(message)) {
        setArchiveRemedialOnly(true);
        setArchiveReasonChoice('finished');
      }
      showFeedback(message, 'error');
    } finally {
      setArchiveBusy(false);
    }
  };

  const handleRestoreSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!restoreTarget) return;
    setArchiveBusy(true);
    try {
      const res = await restoreClassApi({ csId: restoreTarget.csId });
      showFeedback(res.message, 'success');
      setRestoreTarget(null);
      setActiveTab('classes');
      await fetchData();
    } catch (err: any) {
      showFeedback(err?.message || 'Failed to restore class section.', 'error');
    } finally {
      setArchiveBusy(false);
    }
  };

  // Filtered student roster by Search, Class Filter, and School Year Filter
  const [rosterSort, setRosterSort] = useState<SortState<'default' | 'studentId' | 'name'>>({ key: 'name', dir: 'asc' });
  const filteredStudents = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const matching = studentsList.filter((student) => {
      const matchesSearch = !query || (
        (student.name && student.name.toLowerCase().includes(query)) ||
        sheetName(student).toLowerCase().includes(query) ||
        (student.studentId && student.studentId.toLowerCase().includes(query)) ||
        (student.email && student.email.toLowerCase().includes(query))
      );

      const matchesClass = selectedClassFilterId === 'all' ||
        (student.classSections && student.classSections.some(sec => String(sec.classId) === String(selectedClassFilterId))) ||
        String(student.classId) === String(selectedClassFilterId);

      const matchesSchoolYear = selectedSchoolYear === 'all' ||
        (student.classSections && student.classSections.some(sec => classSchoolYearMap.get(String(sec.classId)) === selectedSchoolYear)) ||
        (student.classId && classSchoolYearMap.get(String(student.classId)) === selectedSchoolYear);

      return matchesSearch && matchesClass && matchesSchoolYear;
    });
    if (rosterSort.key === 'default') return matching;
    if (rosterSort.key === 'name') {
      return [...matching].sort((a, b) => comparePersonNames(a, b, rosterSort.dir));
    }
    const key = rosterSort.key;
    return [...matching].sort((a, b) => compareValues(a[key], b[key], rosterSort.dir));
  }, [studentsList, searchQuery, selectedClassFilterId, selectedSchoolYear, classSchoolYearMap, rosterSort]);

  const handleOpenClassRoster = (cls: FacultyClassItem) => {
    setSelectedClass(cls);
    if (cls.schoolYear && selectedSchoolYear !== 'all' && selectedSchoolYear !== cls.schoolYear) {
      setSelectedSchoolYear(cls.schoolYear);
    }
    setSelectedClassFilterId(cls.id);
    setSearchQuery('');
    setActiveTab('roster');
  };

  // Load available unenrolled students for a target class section
  const loadAvailableStudents = async (csId: number) => {
    if (!csId || csId <= 0) {
      setAvailableStudents([]);
      return;
    }
    setLoadingAvailable(true);
    setSelectedStudentIds([]);
    setAvailSearchQuery('');
    try {
      const res = await getAvailableStudentsForClassApi(csId);
      if (Array.isArray(res.students)) {
        setAvailableStudents(res.students);
      } else {
        setAvailableStudents([]);
      }
    } catch (err) {
      console.error('Failed to fetch available students:', err);
      setAvailableStudents([]);
    } finally {
      setLoadingAvailable(false);
    }
  };

  // Open the Add / Enroll Student modal
  const handleOpenAddStudent = async (cls?: FacultyClassItem) => {
    if (cls && isHistoricalClass(cls)) {
      showFeedback(`${viewOnlyClassLabel(cls)} are view-only. Adding students is unavailable.`, 'info');
      return;
    }
    const targetId = cls
      ? cls.csId
      : (selectedClassFilterId !== 'all' ? Number(selectedClassFilterId) : (classes.find(c => !isHistoricalClass(c))?.csId || 0));
    if (!targetId || isHistoricalClass(classes.find(c => c.csId === targetId))) {
      showFeedback('Select a current school-year class to enroll students.', 'info');
      return;
    }

    setTargetEnrollCsId(targetId);
    let targetClassItem = cls;
    if (!targetClassItem && targetId > 0) {
      targetClassItem = classes.find(c => c.csId === targetId);
    }
    if (targetClassItem) {
      setSelectedClass(targetClassItem);
    }

    setEnrollTab('manual');
    void loadAvailableStudents(targetId);
    setStudentAutofilled(false);
    setStudentIdInput('');
    setStudentFirstName('');
    setStudentMiddleName('');
    setStudentLastName('');
    setStudentEmailInput('');
    const defaultYear = targetClassItem?.yearLevel ? Math.min(Math.max(Number(targetClassItem.yearLevel), 1), 6) : 4;
    setStudentYearInput(defaultYear);
    setIsAddStudentOpen(true);
  };

  // Handler: Open Edit Class Section Modal
  const handleOpenEditClass = (cls: FacultyClassItem) => {
    if (isHistoricalClass(cls)) {
      showFeedback(`${viewOnlyClassLabel(cls)} are view-only. Editing is unavailable.`, 'info');
      return;
    }
    setEditingClass(cls);
    setEditCourseCode(cls.courseCode || '');
    setEditCourseName(cls.courseName || '');
    setEditBlock(cls.block || '');
    setEditYearLevel(cls.yearLevel || 4);

    const parsedLec = parseRoomSchedule(cls.lecRoom);
    setEditLecRoom(parsedLec.room);
    setEditLecDays(parsedLec.days);
    setEditLecStartTime(parsedLec.startTime || '08:00 AM');
    setEditLecEndTime(parsedLec.endTime || '09:00 AM');

    const parsedLab = parseRoomSchedule(cls.labRoom);
    setEditLabRoom(parsedLab.room);
    setEditLabDays(parsedLab.days);
    setEditLabStartTime(parsedLab.startTime || '10:00 AM');
    setEditLabEndTime(parsedLab.endTime || '01:00 PM');
    const lectureMeetings = cls.meetings?.filter(meeting => meeting.component === 'Lecture') ?? [];
    const labMeetings = cls.meetings?.filter(meeting => meeting.component === 'Laboratory') ?? [];
    setEditLecDayTimes(Object.fromEntries(lectureMeetings.map((meeting, index) => [meetingDayKey(lectureMeetings.map(row => row.day), index), { startTime: displayMeetingTime(meeting.startTime), endTime: displayMeetingTime(meeting.endTime), room: meeting.room }])));
    setEditLabDayTimes(Object.fromEntries(labMeetings.map((meeting, index) => [meetingDayKey(labMeetings.map(row => row.day), index), { startTime: displayMeetingTime(meeting.startTime), endTime: displayMeetingTime(meeting.endTime), room: meeting.room }])));
    if (lectureMeetings.length) { setEditLecDays(lectureMeetings.map(meeting => meeting.day)); setEditLecRoom(lectureMeetings[0].room); }
    if (labMeetings.length) { setEditLabDays(labMeetings.map(meeting => meeting.day)); setEditLabRoom(labMeetings[0].room); }


    setEditSemester(canonicalSemester(cls.semester));
    // Older courses without a recorded split: infer from the rooms in use.
    setEditComponents(componentsFromUnits(cls.lectureUnits, cls.labUnits)
      ?? (cls.lecRoom && cls.labRoom ? 'both' : cls.labRoom && !cls.lecRoom ? 'lab' : 'lecture'));
    setEditLectureUnits(String(cls.lectureUnits || 3));
    setEditLabUnits(String(cls.labUnits || 1));
    setEditOriginalSchedule(JSON.stringify({
      components: componentsFromUnits(cls.lectureUnits, cls.labUnits) ?? (cls.lecRoom && cls.labRoom ? 'both' : cls.labRoom && !cls.lecRoom ? 'lab' : 'lecture'),
      lecRoom: lectureMeetings[0]?.room ?? parsedLec.room, lecDays: lectureMeetings.length ? lectureMeetings.map(row => row.day) : parsedLec.days,
      lecTimes: Object.fromEntries(lectureMeetings.map((meeting, index) => [meetingDayKey(lectureMeetings.map(row => row.day), index), { startTime: displayMeetingTime(meeting.startTime), endTime: displayMeetingTime(meeting.endTime), room: meeting.room }])),
      labRoom: labMeetings[0]?.room ?? parsedLab.room, labDays: labMeetings.length ? labMeetings.map(row => row.day) : parsedLab.days,
      labTimes: Object.fromEntries(labMeetings.map((meeting, index) => [meetingDayKey(labMeetings.map(row => row.day), index), { startTime: displayMeetingTime(meeting.startTime), endTime: displayMeetingTime(meeting.endTime), room: meeting.room }])),
    }));
    setEditSchoolYear(cls.schoolYear || '2025-2026');
    setEditError(null);
  };

  const handleOpenEditStudent = (student: Student) => {
    if (!isStudentEditable(student)
      || (selectedClassFilterId !== 'all' && isHistoricalClass(classes.find(c => String(c.csId) === selectedClassFilterId)))) {
      const filteredClass = selectedClassFilterId === 'all' ? undefined : classes.find(c => String(c.csId) === selectedClassFilterId);
      showFeedback(isArchivedCurrentYear(filteredClass) ? 'Archived classes are view-only.' : 'Past school-year rosters are view-only.', 'info');
      return;
    }
    setEditingStudent(student);
    // Never infer name boundaries from a display name: compound names are ambiguous.
    setEditStudentPrefix(student.prefix || '');
    setEditStudentFirstName(student.firstName || '');
    setEditStudentMiddleName(student.middleName || '');
    setEditStudentLastName(student.lastName || '');
    setEditStudentSuffix(student.suffix || '');
    setEditStudentEmail(student.email || '');
    setEditStudentYearLevel(student.yearLevel || 4);
    setEditStudentError(null);
  };

  const handleUpdateStudent = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editingStudent) return;

    const firstName = editStudentFirstName.trim();
    const middleName = editStudentMiddleName.trim();
    const lastName = editStudentLastName.trim();
    const email = editStudentEmail.trim() && (editStudentEmail.includes('@')
      ? editStudentEmail.trim() : `${editStudentEmail.trim()}@bicol-u.edu.ph`);
    if (firstName.length < 2 || lastName.length < 2) {
      setEditStudentError('First name and last name must each contain at least two characters.');
      return;
    }
    if (!email) {
      setEditStudentError('Institutional email is required for roster edits.');
      return;
    }
    if (!isOfficialBicolEmail(email)) {
      setEditStudentError('Use an official @bicol-u.edu.ph email address.');
      return;
    }
    if (!Number.isInteger(editStudentYearLevel) || editStudentYearLevel < 1 || editStudentYearLevel > 6) {
      setEditStudentError('Year level must be between 1 and 6.');
      return;
    }

    setIsUpdatingStudent(true);
    setEditStudentError(null);
    setEditStudentFieldErrors({});
    try {
      await updateFacultyStudentApi(editingStudent.id, {
        prefix: editStudentPrefix.trim(),
        suffix: editStudentSuffix.trim(),
        firstName,
        middleName,
        lastName,
        email,
        yearLevel: editStudentYearLevel,
      });
      setEditingStudent(null);
      showFeedback(`Updated ${firstName}${middleName ? ` ${middleName}` : ''} ${lastName}.`, 'success');
      await fetchData();
    } catch (error) {
      setEditStudentFieldErrors(apiFieldErrors(error));
      setEditStudentError(error instanceof Error ? error.message : 'Could not save the student roster changes.');
    } finally {
      setIsUpdatingStudent(false);
    }
  };

  const editCodeIsNew = useMemo(
    () => editCourseCode.trim() !== '' && !courses.some(c => c.courseCode.toLowerCase() === editCourseCode.trim().toLowerCase()),
    [courses, editCourseCode]
  );
  const editTermLocked = Boolean(editingClass?.hasGrades);
  const editCodeChanged = editCourseCode.trim().toLowerCase() !== (editingClass?.courseCode || '').trim().toLowerCase();
  // Components/units: free for a brand-new code; otherwise only the course's
  // creator (or anyone, if never recorded) may change them, and only before
  // the class has scores or grades.
  const editUnitsLocked = !(editCodeIsNew && editCodeChanged)
    && (editCodeChanged || editTermLocked || !editingClass?.courseUnitsEditable);
  // The schedules shown follow the selected components.
  const editVisibleComponents: CourseComponents = editComponents;

  // A retired room (slot room or any chosen day's own room) blocks saving; only picked components are given in.
  const firstRetiredSlotRoom = (slots: ClassSessionSlot[]): string | null => {
    for (const slot of slots) {
      const names = [slot.room, ...slot.days.map(day => slot.dayTimes?.[day]?.room)];
      for (const name of names) { const msg = retiredRoomError(rooms, name); if (msg) return msg; }
    }
    return null;
  };

  // Handler: Update Class Section
  const handleUpdateClass = async (e: React.FormEvent | null, confirmOverlap = false, confirmAutoSessions = false) => {
    e?.preventDefault();
    if (!editingClass) return;
    setEditError(null);

    const rawId = editingClass.csId ?? editingClass.id;
    const parsedCsId = typeof rawId === 'number' ? rawId : parseInt(String(rawId).replace(/\D+/g, ''), 10);
    if (isNaN(parsedCsId) || parsedCsId <= 0) {
      const errMsg = 'Invalid class ID. Cannot update class section.';
      setEditError(errMsg);
      showFeedback(errMsg, 'error');
      return;
    }

    if (!editBlock.trim()) {
      setEditError('Enter a section / block.');
      return;
    }


    const codeChanged = editCourseCode.trim().toLowerCase() !== (editingClass.courseCode || '').trim().toLowerCase();
    const semesterChanged = editSemester !== canonicalSemester(editingClass.semester);
    const newCatalogCode = codeChanged && editCodeIsNew;
    const includesLecture = editComponents !== 'lab';
    const includesLab = editComponents !== 'lecture';
    const lectureUnits = includesLecture ? parseUnitsInput(editLectureUnits) : null;
    const labUnits = includesLab ? parseUnitsInput(editLabUnits) : null;
    if (!editUnitsLocked && ((includesLecture && lectureUnits === null) || (includesLab && labUnits === null))) {
      setEditError('Enter the units for each selected component (lecture and/or laboratory).');
      return;
    }
    const unitsChanged = !editUnitsLocked && (
      lectureUnits !== ((editingClass.lectureUnits ?? 0) > 0 ? editingClass.lectureUnits : null)
      || labUnits !== ((editingClass.labUnits ?? 0) > 0 ? editingClass.labUnits : null)
    );

    const editSlots: ClassSessionSlot[] = [
      ...(includesLecture ? [{ id: 'edit-lecture', type: 'Lecture' as const, room: editLecRoom, days: editLecDays, startTime: editLecStartTime, endTime: editLecEndTime, dayTimes: editLecDayTimes }] : []),
      ...(includesLab ? [{ id: 'edit-lab', type: 'Laboratory' as const, room: editLabRoom, days: editLabDays, startTime: editLabStartTime, endTime: editLabEndTime, dayTimes: editLabDayTimes }] : []),
    ];
    const retired = firstRetiredSlotRoom(editSlots);
    if (retired) { setEditError(retired); return; }
    const scheduleChanged = JSON.stringify({ components: editComponents, lecRoom: editLecRoom, lecDays: editLecDays, lecTimes: editLecDayTimes, labRoom: editLabRoom, labDays: editLabDays, labTimes: editLabDayTimes }) !== editOriginalSchedule;
    const scheduledSlots = editSlots.filter(slot => slot.days.length > 0);
    const conflict = scheduleChanged && scheduledSlots.length ? checkScheduleConflicts(scheduledSlots, classes, newSchoolYear, parsedCsId) : null;
    if (conflict) { setEditError(conflict); return; }
    const formatted = formatSessionsForSubmission(editSlots);
    setIsUpdatingClass(true);
    try {
      const res = await updateFacultyClassApi({
        csId: parsedCsId,
        // Course and semester are sent only when changed: they are locked
        // once scores or grades exist.
        courseCode: codeChanged ? editCourseCode.trim() : undefined,
        courseName: editCourseName.trim() || undefined,
        // The stored name is kept unless the course code or block changed.
        csName: codeChanged || editBlock.trim() !== (editingClass.block || '').trim()
          ? `${editCourseCode.trim()}-${editBlock.trim()}`
          : undefined,
        block: editBlock.trim(),
        yearLevel: editYearLevel,
        semester: semesterChanged ? editSemester : undefined,
        // A component the class no longer has loses its schedule.
        ...(scheduleChanged ? {
          lecRoom: includesLecture ? (formatted.lecRoom || undefined) : '',
          labRoom: includesLab ? (formatted.labRoom || undefined) : '',
          meetings: formatted.meetings,
        } : {}),
        ...(newCatalogCode || unitsChanged ? { lectureUnits, labUnits } : {}),
        confirmOverlap: confirmOverlap || undefined,
        confirmAutoSessions: confirmAutoSessions || undefined,
      });
      setClassOverlap(null);
      setAutoChange(null);

      if (res && (res.status === 'ok' || res.status === 'success')) {
        showFeedback(`Class ${editCourseCode} (${editBlock.trim()}) updated successfully!`, 'success');
        setEditingClass(null);
        await fetchData();
      } else {
        setEditError(res?.message || 'Failed to update class section.');
      }
    } catch (err: any) {
      const found = overlapsFrom(err, 'CLASS_SESSION_OVERLAP');
      if (found) { setClassOverlap({ overlaps: found, mode: 'edit' }); return; }
      if (err instanceof ApiError && err.status === 409 && err.code === 'AUTO_SESSIONS_CHANGE') {
        setClassOverlap(null);
        setAutoChange({ count: Number(err.details?.count) || 0, confirmOverlap });
        return;
      }
      setClassOverlap(null);
      setAutoChange(null);
      setEditError(err?.message || 'Failed to save class section updates to backend.');
    } finally {
      setIsUpdatingClass(false);
    }
  };

  // Catalog course matching the typed code (shared across Faculty).
  const selectedCatalogCourse = useMemo(
    () => courses.find(c => c.courseCode.toLowerCase() === newCourseCode.trim().toLowerCase()) ?? null,
    [courses, newCourseCode]
  );
  // Units are part of the shared catalog: fixed once recorded for a course.
  const catalogUnitsLocked = Boolean(selectedCatalogCourse
    && componentsFromUnits(selectedCatalogCourse.lectureUnits, selectedCatalogCourse.labUnits));

  // Keep exactly one schedule per selected component (lecture and/or lab).
  useEffect(() => {
    setSessionSlots(prev => slotTypesFor(newComponents).map(type => prev.find(slot => slot.type === type) ?? defaultSlotFor(type)));
  }, [newComponents]);

  // Schedule Conflict Detection: verifies all session slots against active classes
  const scheduleConflict = useMemo<string | null>(() => {
    return checkScheduleConflicts(sessionSlots, classes, newSchoolYear);
  }, [sessionSlots, classes, newSchoolYear]);

  useEffect(() => { setServerClash(null); }, [sessionSlots]);

  const handleUpdateSlot = (id: string, updates: Partial<ClassSessionSlot>) => {
    setSessionSlots(prev =>
      prev.map(s => {
        if (s.id !== id) return s;

        // If toggling type between Lecture and Laboratory
        if (updates.type && updates.type !== s.type) {
          const nextType = updates.type;
          const currentConfig = {
            room: s.room,
            days: s.days,
            startTime: s.startTime,
            endTime: s.endTime,
          };
          const oldCache = s.type === 'Lecture' ? { lectureData: currentConfig } : { labData: currentConfig };
          const cachedForNext = nextType === 'Lecture' ? s.lectureData : s.labData;

          if (cachedForNext) {
            return {
              ...s,
              ...oldCache,
              type: nextType,
              room: cachedForNext.room,
              days: cachedForNext.days,
              startTime: cachedForNext.startTime,
              endTime: cachedForNext.endTime,
            };
          } else {
            // Keep user's inputted room, days, and times without wiping anything
            return {
              ...s,
              ...oldCache,
              type: nextType,
            };
          }
        }

        // Standard updates (room, days, times)
        const updated = { ...s, ...updates };
        const currentConfig = {
          room: updated.room,
          days: updated.days,
          startTime: updated.startTime,
          endTime: updated.endTime,
        };
        if (updated.type === 'Lecture') {
          updated.lectureData = currentConfig;
        } else {
          updated.labData = currentConfig;
        }
        return updated;
      })
    );
  };

  const handleOpenCreateClassModal = () => {
    if (!newSchoolYear) {
      showFeedback('Current active school year is unavailable. Class creation is disabled.', 'error');
      return;
    }
    // Switch filter to the current active school year so the faculty member can immediately see the new class
    if (selectedSchoolYear !== 'all' && selectedSchoolYear !== newSchoolYear) {
      setSelectedSchoolYear(newSchoolYear);
    }
    setSelectedClassFilterId('all');
    setNewCourseId(0);
    setNewCourseCode('');
    setNewCourseName('');
    setNewYearLevel(4);
    setNewBlock('');
    setNewComponents('lecture');
    setNewLectureUnits('3');
    setNewLabUnits('1');
    setSessionSlots([defaultSlotFor('Lecture')]);
    setCreateAttempted(false);
    setIsCreateClassOpen(true);
  };

  // Field problems for the Create Class form (shown inline once Save was pressed).
  const createClassProblems = useMemo(() => {
    const out: { key: string; label: string; message: string }[] = [];
    const add = (key: string, label: string, message: string) => out.push({ key, label, message });
    const unitsMsg = 'Enter units between 0.5 and 20.';
    if (!newCourseCode.trim()) add('code', 'Course Code', 'Enter a course code.');
    if (!newCourseName.trim()) add('title', 'Course Title', 'Enter the course title.');
    if (newComponents !== 'lab' && parseUnitsInput(newLectureUnits) === null) add('lecUnits', 'Lecture Units', unitsMsg);
    if (newComponents !== 'lecture' && parseUnitsInput(newLabUnits) === null) add('labUnits', 'Laboratory Units', unitsMsg);
    if (!newBlock.trim()) add('block', 'Section / Block', 'Enter the section or block.');
    if (academicTerms.length === 0) add('term', 'Academic term', `No open term is available for ${newSchoolYear}. Ask the Superadmin to add the term, then try again.`);
    else if (!newTermId || !academicTerms.some(term => String(term.id) === newTermId)) add('term', 'Academic term', 'Choose an academic term.');
    sessionSlots.forEach(slot => {
      const kind = slot.type.toLowerCase();
      if (!slot.room.trim()) add(`room-${slot.id}`, `${slot.type} room`, `Choose a ${kind} room.`);
      else { const retired = firstRetiredSlotRoom([slot]); if (retired) add(`room-${slot.id}`, `${slot.type} room`, retired); }
      if (slot.days.length === 0) add(`days-${slot.id}`, `${slot.type} days`, `Pick at least one ${kind} day.`);
    });
    return out;
  }, [newCourseCode, newCourseName, newComponents, newLectureUnits, newLabUnits, newBlock, newTermId, newSchoolYear, academicTerms, sessionSlots, rooms]);
  const shownProblems = createAttempted ? createClassProblems : [];
  const problemMsg = (key: string) => shownProblems.find(p => p.key === key)?.message;
  const invalidCls = 'border-rose-300 dark:border-rose-700 bg-rose-50/60 dark:bg-rose-950/30';
  const fieldCls = (key: string, base: string) => (problemMsg(key) ? invalidCls : base);
  const fieldErr = (key: string) => {
    const msg = problemMsg(key);
    return msg ? <p id={`err-${key}`} className="mt-1 text-[10px] font-semibold text-rose-600 dark:text-rose-400">{msg}</p> : null;
  };
  const fieldAria = (key: string) => (problemMsg(key) ? { 'aria-invalid': true as const, 'aria-describedby': `err-${key}` } : {});
  const focusCreateField = (key: string) => {
    const el = document.getElementById(`create-${key}`);
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el?.focus({ preventScroll: true });
  };

  // Handler: Create Class via authoritative API with strict conflict prevention
  const handleCreateClass = async (e: React.FormEvent | null, confirmOverlap = false) => {
    e?.preventDefault();
    if (createClassProblems.length > 0) {
      setCreateAttempted(true);
      focusCreateField(createClassProblems[0].key);
      return;
    }
    if (scheduleConflict) {
      showFeedback(scheduleConflict, 'error');
      return;
    }
    if (!newSchoolYear) {
      showFeedback('Classes can only be created for the current active school year. Reload the page to load the current school year.', 'error');
      return;
    }

    let targetCourseId = newCourseId;
    if (!targetCourseId || targetCourseId <= 0) {
      const found = courses.find(c => c.courseCode.toLowerCase() === newCourseCode.trim().toLowerCase());
      if (found) {
        targetCourseId = found.id;
      }
    }

    const csName = `${newCourseCode.trim()}-${newBlock.trim()}`;
    const includesLecture = newComponents !== 'lab';
    const includesLab = newComponents !== 'lecture';
    const lectureUnits = includesLecture ? parseUnitsInput(newLectureUnits) : null;
    const labUnits = includesLab ? parseUnitsInput(newLabUnits) : null;

    const { lecRoom, labRoom, meetings } = formatSessionsForSubmission(sessionSlots);

    setIsSubmittingClass(true);
    try {
      const res = await createFacultyClassApi({
        csName,
        courseId: targetCourseId > 0 ? targetCourseId : undefined,
        courseCode: newCourseCode.trim(),
        courseName: newCourseName.trim(),
        academicTermId: Number(newTermId),
        yearLevel: newYearLevel,
        block: newBlock.trim(),
        lecRoom: includesLecture ? (lecRoom || undefined) : undefined,
        labRoom: includesLab ? (labRoom || undefined) : undefined,
        lectureUnits,
        labUnits,
        meetings,
        confirmOverlap: confirmOverlap || undefined,
      });
      setClassOverlap(null);

      showFeedback(res.message || `Class section ${csName} created successfully for the current school year (${formatSchoolYear(newSchoolYear)}).`, 'success');
      setIsCreateClassOpen(false);
      setCreateAttempted(false);
      setSelectedClassFilterId('all');
      if (selectedSchoolYear !== 'all' && selectedSchoolYear !== newSchoolYear) {
        setSelectedSchoolYear(newSchoolYear);
      }
      await fetchData();
    } catch (err: any) {
      const found = overlapsFrom(err, 'CLASS_SESSION_OVERLAP');
      if (found) { setClassOverlap({ overlaps: found, mode: 'create' }); return; }
      setClassOverlap(null);
      if (/conflict/i.test(err.message || '')) setServerClash(err.message);
      showFeedback(err.message || 'Failed to create class section.', 'error');
    } finally {
      setIsSubmittingClass(false);
    }
  };

  // Handler: Enroll Selected Students via authoritative API
  const handleEnrollStudents = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetEnrollCsId || targetEnrollCsId <= 0) {
      showFeedback('Select a class section.', 'error');
      return;
    }
    if (selectedStudentIds.length === 0) {
      showFeedback('Select at least one student to enroll.', 'error');
      return;
    }

    setIsSubmittingEnroll(true);
    try {
      const res = await enrollStudentsInClassApi({
        csId: targetEnrollCsId,
        studentIds: selectedStudentIds,
      });

      showFeedback(`Enrolled ${studentsLabel(selectedStudentIds.length, 'student')}.`, 'success');
      setIsAddStudentOpen(false);
      setSelectedStudentIds([]);
      await fetchData();
    } catch (err: any) {
      showFeedback(err.message || 'Failed to enroll students.', 'error');
    } finally {
      setIsSubmittingEnroll(false);
    }
  };

  // Handler: Register New Student & Enroll via authoritative API (C4 Split Names)
  const handleRegisterNewStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (existingStudentMatch) {
      if (!isOfficialBicolEmail(existingStudentMatch.email)) {
        showFeedback(<>Cannot add <StudentName name={existingStudentMatch.name} inline />: correct the Student's email to an official @bicol-u.edu.ph address in the roster, then try again.</>, 'error');
        return;
      }
      if (!targetEnrollCsId || targetEnrollCsId <= 0) {
        showFeedback('Please select a target class section.', 'error');
        return;
      }
      setIsSubmittingNewStudent(true);
      try {
        const res = await enrollStudentsInClassApi({
          csId: targetEnrollCsId,
          studentIds: [Number(existingStudentMatch.id)],
        });
        showFeedback('Enrolled 1 student.', 'success');
        setIsAddStudentOpen(false);
        setStudentIdInput('');
        await fetchData();
      } catch (err: any) {
        showFeedback(err.message || 'Failed to enroll the existing student.', 'error');
      } finally {
        setIsSubmittingNewStudent(false);
      }
      return;
    }
    if (studentAlreadyInTargetClass) {
      showFeedback('This student is already enrolled in the selected class.', 'info');
      return;
    }
    if (!studentIdInput.trim() || !studentFirstName.trim() || !studentLastName.trim() || !studentEmailInput.trim()) {
      showFeedback('Fill in Student Number, first name, last name, and email.', 'error');
      return;
    }
    const normalizedEmail = (studentEmailInput.includes('@') ? studentEmailInput.trim() : `${studentEmailInput.trim()}@${DEFAULT_EMAIL_DOMAIN}`).toLowerCase();
    if (!isOfficialBicolEmail(normalizedEmail)) {
      showFeedback('Use an official @bicol-u.edu.ph email address.', 'error');
      return;
    }
    if (!targetEnrollCsId || targetEnrollCsId <= 0) {
      showFeedback('Please select a target class section.', 'error');
      return;
    }

    setIsSubmittingNewStudent(true);
    setAddStudentFieldErrors({});
    try {
      const res = await createStudentApi({
        studentId: studentIdInput.trim(),
        prefix: studentPrefix.trim(),
        suffix: studentSuffix.trim(),
        firstName: studentFirstName.trim(),
        middleName: studentMiddleName.trim() || undefined,
        lastName: studentLastName.trim(),
        email: normalizedEmail,
        yearLevel: studentYearInput,
        classId: String(targetEnrollCsId),
      });

      showFeedback('Student added to the class.', 'success');
      setIsAddStudentOpen(false);
      setStudentIdInput('');
      setStudentFirstName('');
      setStudentPrefix('');
      setStudentSuffix('');
      setStudentMiddleName('');
      setStudentLastName('');
      setStudentEmailInput('');
      await fetchData();
    } catch (err: any) {
      setAddStudentFieldErrors(apiFieldErrors(err));
      showFeedback(err.message || 'Failed to register student.', 'error');
    } finally {
      setIsSubmittingNewStudent(false);
    }
  };

  // Handler: Unenroll / Remove Student from Class via authoritative API
  const handleDeleteStudent = async (student: Student, specificCsId?: number) => {
    let csId: number | null = specificCsId ?? null;
    if (!csId) {
      if (selectedClassFilterId !== 'all') {
        csId = parseInt(selectedClassFilterId, 10);
      } else {
        const facultySections = (student.classSections || []).filter(s =>
          classes.some(c => String(c.csId) === String(s.classId))
        );
        if (facultySections.length > 1) {
          showFeedback('Select a class section before removing a Student enrolled in multiple assigned classes.', 'info');
          return;
        }
        if (facultySections.length === 1) {
          csId = parseInt(facultySections[0].classId, 10);
        }
      }
    }

    if (!csId || isNaN(csId)) {
      showFeedback(<>No assigned class section found to remove <StudentName name={student.name} inline /> from.</>, 'error');
      return;
    }

    const targetClass = classes.find(c => c.csId === csId);
    if (isHistoricalClass(targetClass)) {
      showFeedback(`${viewOnlyClassLabel(targetClass)} are view-only. Students cannot be removed.`, 'info');
      return;
    }
    const className = targetClass ? `${targetClass.courseCode} (${targetClass.block})` : `Class #${csId}`;

    const confirmed = await requestConfirmation(
      <>Are you sure you want to remove <StudentName name={student.name} inline /> ({student.studentId}) from {className}?</>,
      'Remove Student from Class'
    );
    if (!confirmed) return;

    try {
      const res = await unenrollStudentFromClassApi({
        csId,
        studentId: parseInt(student.id, 10),
      });
      showFeedback(res.message || <><StudentName name={student.name} inline /> removed from {className}.</>, 'success');
      await fetchData();
    } catch (err: any) {
      showFeedback(err.message || 'Failed to remove student from class section.', 'error');
    }
  };

  // Handler: Send Email Invitation to Student
  const invitationClassId = (student: Student): string | null => {
    if (!/^\d+$/.test(student.id)) return null;
    const sections = student.classSections ?? [];
    const selected = sections.find(section => String(section.classId) === String(selectedClassFilterId));
    const target = selectedClassFilterId === 'all'
      ? sections.find(section => classes.some(c => String(c.csId) === String(section.classId) && !isHistoricalClass(c)))
      : selected;
    if (target && isHistoricalClass(classes.find(c => String(c.csId) === String(target.classId)))) return null;
    return target && /^\d+$/.test(String(target.classId)) ? String(target.classId) : null;
  };

  const sectionHasSecretary = (classId: string, className: string) =>
    studentsList.some(s => s.classSections?.some(sec => String(sec.classId) === classId && sec.isSecretary))
    || pendingSecretaryInvs.some(inv => inv.className === className);

  const handleMakeSecretary = async (student: Student, classId: string, className: string) => {
    if (!isOfficialBicolEmail(student.email)) {
      showFeedback('Only official @bicol-u.edu.ph addresses can receive invitations.', 'error');
      return;
    }
    const res = await createSecretaryInvitation({
      studentId: student.studentId,
      studentName: student.name,
      email: student.email,
      facultyName: user?.display_name || 'Faculty Member',
      className,
      classId,
    });
    showFeedback(res.message, res.success ? 'success' : 'info');
    await fetchData();
  };

  const handleRemoveSecretary = async (student: Student, classId: string, className: string) => {
    const confirmed = await requestConfirmation(
      <>Remove <StudentName name={student.name} inline /> as Class Secretary of {className}? Their Student access stays the same.</>,
      'Remove Class Secretary',
      'Remove',
    );
    if (!confirmed) return;
    try {
      const res = await removeSecretaryAppointmentApi(student.id, classId);
      showFeedback(res.message, 'success');
    } catch (err) {
      showFeedback(err instanceof Error ? err.message : 'Could not remove the appointment.', 'error');
    }
    await fetchData();
  };

  const handleSendStudentEmailInvite = async (student: Student) => {
    if (!isOfficialBicolEmail(student.email)) {
      setNotification({ type: 'info', message: <>Cannot invite <StudentName name={student.name} inline />: use an official @bicol-u.edu.ph address.</> });
      return;
    }
    const classId = invitationClassId(student);
    if (!classId) {
      setNotification({ type: 'info', message: <><StudentName name={student.name} inline /> has no server-authoritative class enrollment to invite from.</> });
      return;
    }
    setIsSendingInvitations(true);
    try {
      const response = await createStudentInvitation({ studentId: student.id, classId });
      setNotification({ type: response.delivery_status === 'Failed' ? 'info' : 'success', message: response.message });
      await fetchData();
    } catch (error) {
      setNotification({ type: 'info', message: error instanceof Error ? error.message : <>Could not invite <StudentName name={student.name} inline />.</> });
    } finally {
      setIsSendingInvitations(false);
    }
  };

  const classListExportInput = (cls: FacultyClassItem) => ({
    courseCode: cls.courseCode, courseTitle: cls.courseName, section: cls.csName, yearLevel: cls.yearLevel, units: cls.units,
    lectureUnits: cls.lectureUnits, labUnits: cls.labUnits, faculty: cls.instructorName, schedules: cls.schedule,
    semester: cls.semester, schoolYear: cls.schoolYear,
    students: studentsList.filter(st => st.classSections?.some(sec => String(sec.classId) === String(cls.csId)) || String(st.classId) === String(cls.csId)),
  });

  // Class list Excel and printable PDF use the same enrolled-student data.
  const handleExportClassList = async () => {
    if (!(await ensureStudentNamesShown())) return;
    if (!selectedClass) return;
    const cls = selectedClass;
    recordAudit({ action: 'Exported class list', module: 'Classes & Rosters', description: `Exported class list for ${cls.courseCode} ${cls.csName} as Excel.`, status: 'Success' });
    try {
      const { fileName, sheet } = buildClassList(classListExportInput(cls));
      await downloadXlsx(fileName, [sheet]);
    } catch (err) {
      showFeedback(err instanceof Error ? err.message : 'Could not export the class list.', 'info');
    }
  };

  const handleExportClassListPDF = async () => {
    if (!(await ensureStudentNamesShown())) return;
    if (!selectedClass) return;
    const cls = selectedClass;
    const { fileName } = buildClassList(classListExportInput(cls));
    const originalTitle = document.title;
    const printTitle = fileName.replace(/\.xlsx$/i, '.pdf');
    const restoreAfterPrint = () => {
      setIsPrintingClassList(false);
      document.title = originalTitle;
      window.removeEventListener('afterprint', restoreAfterPrint);
    };
    recordAudit({ action: 'Exported class list', module: 'Classes & Rosters', description: `Exported class list for ${cls.courseCode} ${cls.csName} as PDF.`, status: 'Success' });
    window.addEventListener('afterprint', restoreAfterPrint);
    document.title = printTitle;
    flushSync(() => setIsPrintingClassList(true));
    try {
      window.print();
    } catch {
      restoreAfterPrint();
      showFeedback('Could not open the print dialog for the class list.', 'info');
    }
  };

const handleSendAllStudentInvites = async () => {
    const needsInvitation = filteredStudents.filter(student => {
      const accountStatus = student.accountStatus ?? 'none';
      return accountStatus === 'none' || accountStatus === 'pending';
    });
    const invitable = needsInvitation.filter(student => isOfficialBicolEmail(student.email));
    const unsupportedEmailCount = needsInvitation.length - invitable.length;
    const alreadyRegistered = filteredStudents.length - needsInvitation.length;
    if (invitable.length > 0) {
      const classLabel = selectedClass
        ? `${selectedClass.courseCode} · ${selectedClass.block}`
        : 'the currently filtered roster';
      const confirmed = await requestConfirmation(
        `Send Student account invitations to ${invitable.length} eligible student${invitable.length === 1 ? '' : 's'} in ${classLabel}? Already registered Students and unsupported email addresses will be skipped.`,
        'Send Student Invitations',
        `Send ${invitable.length} invitation${invitable.length === 1 ? '' : 's'}`,
      );
      if (!confirmed) return;
    }
    setIsSendingInvitations(true);
    const emailActionId = crypto.randomUUID(); // one id for the whole bulk click
    const results = await Promise.all(invitable.map(async student => {
      const classId = invitationClassId(student);
      if (!classId) return { issued: false, deliveryFailed: false };
      try {
        const response = await createStudentInvitation({ studentId: student.id, classId, emailActionId });
        return { issued: true, deliveryFailed: response.delivery_status === 'Failed' };
      } catch {
        return { issued: false, deliveryFailed: false };
      }
    }));
    const invited = results.filter(result => result.issued).length;
    const deliveryFailed = results.filter(result => result.deliveryFailed).length;
    const skippedNote = `${alreadyRegistered > 0 ? ` ${alreadyRegistered} already registered (skipped).` : ''}${unsupportedEmailCount > 0 ? ` ${unsupportedEmailCount} skipped: only @bicol-u.edu.ph addresses can receive invitations.` : ''}`;
    const resultMessage = invitable.length === 0
      ? 'No Student invitations were issued.'
      : deliveryFailed > 0
        ? `Issued ${invited} of ${results.length} Student invitations; ${deliveryFailed} email deliveries failed. Review the roster and retry any that failed.`
        : `Issued ${invited} of ${results.length} Student invitations. Review the roster and retry any that failed.`;
    setIsSendingInvitations(false);
    setNotification({
      type: invited === results.length && deliveryFailed === 0 && unsupportedEmailCount === 0 ? 'success' : 'info',
      message: `${resultMessage}${skippedNote}`,
    });
    await fetchData();
  };

  // Filtered available students in the enroll modal
  const filteredAvailableStudents = useMemo(() => {
    return availableStudents.filter(st => {
      const q = availSearchQuery.toLowerCase();
      return st.name.toLowerCase().includes(q) ||
             st.studentId.toLowerCase().includes(q) ||
             st.email.toLowerCase().includes(q);
    });
  }, [availableStudents, availSearchQuery]);

  const toggleSelectStudent = (idNum: number) => {
    setSelectedStudentIds(prev =>
      prev.includes(idNum) ? prev.filter(id => id !== idNum) : [...prev, idNum]
    );
  };

  const toggleSelectAllAvailable = () => {
    if (selectedStudentIds.length === filteredAvailableStudents.length && filteredAvailableStudents.length > 0) {
      setSelectedStudentIds([]);
    } else {
      setSelectedStudentIds(filteredAvailableStudents.map(st => parseInt(st.id, 10)));
    }
  };

  // One class card, shared by Assigned Classes and Archived Classes.
  const renderClassCard = (cls: FacultyClassItem) => {
    const historicalClass = isHistoricalClass(cls);
    const hasLecture = Number(cls.lectureUnits ?? 0) > 0
      || Boolean(cls.lecRoom)
      || cls.meetings?.some(meeting => meeting.component === 'Lecture') === true;
    const hasLaboratory = Number(cls.labUnits ?? 0) > 0
      || Boolean(cls.labRoom)
      || cls.meetings?.some(meeting => meeting.component === 'Laboratory') === true;
    const componentsLabel = hasLecture && hasLaboratory
      ? 'Lecture & Laboratory'
      : hasLecture
        ? 'Lecture'
        : hasLaboratory
          ? 'Laboratory'
          : null;
                const archivedClass = historicalClass;
                const reason = cls.archiveReason ?? (historicalClass ? 'finished' : null);
                const canRestore = Boolean(cls.archiveReason) && !cls.isHistorical && cls.isCurrentSchoolYear !== false;
                const archivedDate = cls.archivedAt ? new Date(cls.archivedAt.replace(' ', 'T')) : null;
                const archivedDateLabel = archivedDate && !Number.isNaN(archivedDate.getTime()) ? formatShortDate(cls.archivedAt?.slice(0, 10)) : (cls.archivedAt ?? '');
                const reasonLabel = reason === 'cancelled' ? 'Cancelled' : reason === 'mistake' ? 'Created by mistake' : 'Finished';
                const cleanSection = stripCourseCodePrefix(cls.courseCode, cls.csName || cls.block);
                const showSectionLabel = Boolean(cleanSection) && cleanSection.toLowerCase() !== (cls.courseCode ?? '').trim().toLowerCase();
                const editButton = (
                  <button
                    type="button"
                    onClick={() => handleOpenEditClass(cls)}
                    disabled={historicalClass}
                    aria-label="Edit"
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200/80 bg-slate-100 text-slate-600 transition-colors hover:border-slate-300 hover:bg-slate-200 dark:border-slate-700/80 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-slate-600 dark:hover:bg-slate-700 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
                    title={archivedClass ? 'Archived classes are view-only.' : historicalClass ? 'Past school-year classes are view-only.' : 'Edit class section details'}
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                );
                return (
                <article key={cls.id} className={`rounded-2xl border border-slate-200/90 border-l-[3px] border-l-clinical-500/80 bg-white p-4 sm:p-5 shadow-2xs transition-all hover:shadow-sm dark:border-slate-800 dark:border-l-clinical-400/70 dark:bg-slate-900 flex flex-col justify-between space-y-3.5 ${historicalClass ? 'border-slate-300/80 dark:border-slate-700' : ''}`}>
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span className="text-[11px] font-extrabold tracking-wide text-clinical-800 dark:text-clinical-300 whitespace-nowrap">
                            {cls.courseCode} &bull; Year {cls.yearLevel}
                          </span>
                          {showSectionLabel && (
                            <span className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
                              {cleanSection}
                            </span>
                          )}
                        </div>
                        <h3 className="mt-0.5 text-[15px] font-bold font-heading leading-snug text-slate-800 dark:text-slate-100">
                          {cls.courseName}
                        </h3>
                        {componentsLabel && (
                          <div className="mt-1.5">
                            <span className="inline-flex whitespace-nowrap px-2 py-0.5 rounded-md bg-sky-50 dark:bg-sky-950/30 text-sky-700 dark:text-sky-300 text-[10px] font-bold" data-testid="class-course-components">
                              {componentsLabel}
                            </span>
                          </div>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {!historicalClass ? (() => {
                          const chip = gradeStatusChip(cls);
                          return (
                            <span data-testid="class-grade-status" className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-bold ${chip.tone}`}>
                              {chip.label}
                            </span>
                          );
                        })() : (reason === 'cancelled' || reason === 'mistake'
                          ? <span className="shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-900">{reasonLabel}</span>
                          : <span className="shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-bold bg-slate-100 text-slate-500 border border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700">Completed</span>)}
                        {editButton}
                        {!historicalClass && (
                          <button
                            type="button"
                            onClick={() => openArchiveDialog(cls)}
                            aria-label="Archive"
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200/80 bg-slate-100 text-slate-600 transition-colors hover:border-slate-300 hover:bg-slate-200 dark:border-slate-700/80 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-slate-600 dark:hover:bg-slate-700 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
                            title="Archive this class section"
                          >
                            <Archive className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="rounded-xl bg-slate-50/90 px-3 py-2.5 dark:bg-slate-800/50 space-y-2">
                      <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5">
                        <div>
                          <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">Enrolled</dt>
                          <dd className="mt-0.5 text-xs font-semibold tabular-nums text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5">
                            <Users className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
                            <span>{studentsLabel(cls.enrolledCount)}</span>
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">Term</dt>
                          <dd className="mt-0.5 text-xs font-semibold tabular-nums text-slate-700 dark:text-slate-200">
                            {semesterLabel(cls.semester)} &middot; {formatSchoolYear(cls.schoolYear || '2025-2026')}
                          </dd>
                        </div>
                      </dl>
                      <div className="border-t border-slate-200/70 pt-2 dark:border-slate-700/60 space-y-1.5 text-xs text-slate-500 dark:text-slate-400">
                        <div className="flex items-start gap-2">
                          <MapPin className="w-3.5 h-3.5 text-clinical-600 dark:text-clinical-400 flex-shrink-0 mt-0.5" />
                          <div className="space-y-0.5">
                            {cls.lecRoom && (
                              <div>
                                <span className="font-bold text-slate-700 dark:text-slate-200">Lec:</span> {venueSummary(cls, 'Lecture', cls.lecRoom)}
                              </div>
                            )}
                            {cls.labRoom && (
                              <div>
                                <span className="font-bold text-slate-700 dark:text-slate-200">{'Lab:'}</span> {venueSummary(cls, 'Laboratory', cls.labRoom)}
                              </div>
                            )}
                            {!cls.lecRoom && !cls.labRoom && <div>Venue / Schedule TBA</div>}
                          </div>
                        </div>
                        {!historicalClass && cls.joinCode && <ClassCardJoinCode code={cls.joinCode} enabled={cls.joinCodeEnabled !== false} />}
                      </div>
                    </div>

                    {!historicalClass && <RetiredRoomWarning rooms={rooms} names={[cls.lecRoom, cls.labRoom].map(room => room?.replace(/\s+\([A-Z][a-z]{2}\b.*\)$/, '')).concat((cls.meetings ?? []).map(meeting => meeting.room))} />}
                    {archivedClass && (
                      <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                        {cls.archiveReason
                          ? `Archived ${archivedDateLabel} · ${reasonLabel}`
                          : `Archived automatically when ${formatSchoolYear(cls.schoolYear)} ended`}
                      </div>
                    )}
                  </div>

                  <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2 max-sm:gap-1.5">
                    {canRestore ? (
                      <button
                        onClick={() => setRestoreTarget(cls)}
                        className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white transition-all cursor-pointer"
                        title="Restore this class section"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Restore</span>
                      </button>
                    ) : (
                    <button
                      onClick={() => handleOpenAddStudent(cls)}
                      disabled={historicalClass}
                      className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 max-[359px]:px-2 py-1.5 max-sm:whitespace-nowrap lg:max-[1535px]:whitespace-nowrap rounded-lg bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-600 hover:text-white transition-all cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
                      title={archivedClass ? 'Archived classes are view-only.' : historicalClass ? 'Past school-year classes are view-only.' : 'Add student to class roster'}
                    >
                      <UserPlus className="w-3.5 h-3.5" />
                      <span>Add student</span>
                    </button>
                    )}

                    <button
                      onClick={() => handleOpenClassRoster(cls)}
                      className="inline-flex items-center gap-1 text-xs font-bold px-2.5 max-[359px]:px-2 py-1.5 max-sm:whitespace-nowrap lg:max-[1535px]:whitespace-nowrap rounded-lg text-clinical-700 dark:text-clinical-300 bg-clinical-50 dark:bg-clinical-950/40 hover:bg-clinical-100 dark:hover:bg-clinical-900/50 transition-colors cursor-pointer"
                      title="View class roster"
                    >
                      <span>View roster</span>
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                </article>
                );
  };

  if (isPrintingClassList && selectedClass) {
    const cls = selectedClass;
    const printData = classListExportInput(cls);
    const printStudents = [...printData.students].sort((a, b) =>
      (a.lastName ?? a.name).localeCompare(b.lastName ?? b.name) || a.name.localeCompare(b.name));
    const program = cls.csName.split('-')[0];
    const units = cls.lectureUnits != null && cls.labUnits != null
      ? `Academic ${cls.lectureUnits.toFixed(1)} · Lab ${cls.labUnits.toFixed(1)} · Credit ${cls.units.toFixed(1)}`
      : `Credit ${cls.units.toFixed(1)}`;

    return (
      <main className="hidden print-only print-area bg-white text-[#1E2939]">
        <style>{'@page { size: A4 landscape; margin: 12mm; }'}</style>
        <div className="mx-auto max-w-6xl px-6 py-5">
          <header className="mb-5 border-b-[3px] border-[#0E436C] pb-4 text-center">
            <p className="text-xs">Republic of the Philippines</p>
            <p className="text-sm font-bold tracking-wide text-[#0E436C]">BICOL UNIVERSITY</p>
            <p className="text-sm font-bold tracking-wide text-[#0E436C]">COLLEGE OF DENTAL MEDICINE</p>
            <h1 className="mt-3 text-lg font-extrabold text-[#0E436C]" style={{ fontFamily: 'Sora, Poppins, Inter, -apple-system, "Segoe UI", Roboto, Arial, sans-serif' }}>OFFICIAL LIST OF ENROLLED STUDENTS</h1>
            <p className="mt-1 text-sm font-semibold">{termLine(cls.semester, cls.schoolYear)}</p>
          </header>

          <section className="mb-5 grid grid-cols-2 gap-x-10 gap-y-1 text-xs leading-5">
            <p><strong>Course Code:</strong> {cls.courseCode}</p>
            <p><strong>Course Title:</strong> {cls.courseName}</p>
            <p><strong>Class Section:</strong> {cls.csName}</p>
            <p><strong>Year Level:</strong> {cls.yearLevel}</p>
            <p><strong>Units:</strong> {units}</p>
            <p><strong>Faculty:</strong> {cls.instructorName || ''}</p>
            <p className="col-span-2"><strong>Schedules:</strong> {cls.schedule || ''}</p>
          </section>

          <table className="w-full border-collapse text-xs">
            <thead className="bg-[#E1F0FD] text-[#075F9D]">
              <tr className="border-y-2 border-[#0776C2] text-left">
                {['#', 'Student No.', 'Program', 'Name', 'Gender', 'Year Level', 'Contact #'].map(label => (
                  <th key={label} className="px-2.5 py-2 font-bold">{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {printStudents.map((student, index) => {
                const studentDetails = student as Student & { gender?: string | null; contact?: string | null };
                const name = student.lastName
                  ? `${student.lastName}, ${[student.firstName, student.middleName, student.suffix].filter(Boolean).join(' ')}`.trim()
                  : student.name;
                return (
                  <tr key={student.id} className="border-b border-[#F5F5F5] align-top">
                    <td className="px-2.5 py-1.5">{index + 1}</td>
                    <td className="px-2.5 py-1.5">{student.studentId}</td>
                    <td className="px-2.5 py-1.5">{program}</td>
                    <td className="px-2.5 py-1.5">
                      <div className="font-semibold">{name}</div>
                      <div className="text-slate-600">{student.email || 'No University Email'}</div>
                    </td>
                    <td className="px-2.5 py-1.5">{studentDetails.gender || ''}</td>
                    <td className="px-2.5 py-1.5">{student.yearLevel ?? ''}</td>
                    <td className="px-2.5 py-1.5">{studentDetails.contact || ''}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="mt-4 text-xs font-bold">Total Number of Students: {printStudents.length}</p>
        </div>
      </main>
    );
  }

  return (
    <div className="space-y-6">

      {fetchError && (
        <div className="flex items-start gap-3 rounded-xl border p-3 text-xs border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200 animate-fade-in">
            <Info className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="flex-1">{fetchError}</span>
          <button onClick={() => void fetchData()} className="px-3 py-1 bg-rose-600 text-white rounded-lg hover:bg-rose-700 font-bold text-xs">Retry</button>
        </div>
      )}

      {notification && (
        <div className={`flex items-start gap-3 rounded-xl border p-3 text-xs animate-fade-in ${notification.type === 'success' ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200' : 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200'}`}>
          {notification.type === 'success' ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> : <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />}
          <span className="flex-1">{notification.message}</span>
          <button onClick={() => setNotification(null)} className="text-xs font-semibold cursor-pointer">Dismiss</button>
        </div>
      )}

      {/* Unified Toolbar: list switch, search, filter / actions */}
      {activeTab !== 'roster' && (
        <ListToolbar
          left={
            <>
              <Tabs
                variant="switch"
                color="emerald"
                label="Class views"
                value={activeTab}
                onChange={setActiveTab}
                tabs={[
                  { id: 'classes', label: 'Assigned Classes', icon: <BookMarked className="w-4 h-4" />, count: filteredClasses.length },
                  { id: 'archived', label: 'Archived Classes', icon: <Archive className="w-4 h-4" />, count: archivedGroups.total },
                ]}
              />
              {activeTab === 'archived' && (
                <div className="flex items-center gap-2 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 hover:border-emerald-500 transition-colors sm:shrink-0">
                  <CalendarDays className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <select
                    value={archivedSchoolYear}
                    onChange={(e) => setArchivedSchoolYear(e.target.value)}
                    aria-label="School year"
                    className="bg-transparent text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none cursor-pointer w-full truncate pr-1"
                  >
                    <option value="all">All school years</option>
                    {availableSchoolYears.map(sy => (
                      <option key={sy} value={sy}>{formatSchoolYear(sy)}</option>
                    ))}
                  </select>
                </div>
              )}
              <SearchField
                compact={activeTab === 'archived'}
                color="emerald"
                placeholder={activeTab === 'classes' ? "Search code, title, block..." : "Search..."}
                ariaLabel={activeTab === 'classes' ? undefined : 'Search archived classes'}
                value={searchQuery}
                onChange={setSearchQuery}
              />
            </>
          }
          right={
            <>
              <button
                onClick={() => setIsClassRosterImportOpen(true)}
                className="flex min-h-11 items-center justify-center gap-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 px-3.5 py-2 text-xs font-bold text-emerald-700 dark:text-emerald-300 transition-all hover:bg-emerald-100 dark:hover:bg-emerald-900/40 active:scale-[0.99] cursor-pointer whitespace-nowrap sm:min-h-0"
              >
                <Upload className="w-4 h-4 shrink-0" />
                <span>Import class and roster</span>
              </button>
              <button
                onClick={handleOpenCreateClassModal}
                disabled={!newSchoolYear}
                className="flex min-h-11 items-center justify-center gap-1.5 rounded-xl bg-clinical-600 px-3.5 py-2 text-xs font-bold text-white shadow-md shadow-clinical-600/20 transition-all hover:bg-clinical-700 active:scale-[0.99] cursor-pointer whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-0"
              >
                <Plus className="w-4 h-4 shrink-0" />
                <span>Create class</span>
              </button>
            </>
          }
        />
      )}

      {/* TAB 1: ASSIGNED CLASSES */}
      {activeTab === 'classes' && (
        <>
          {loading ? (
            <div role="status" className="rounded-3xl border border-slate-200/80 bg-white p-12 text-center text-sm font-semibold text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">Loading assigned classes…</div>
          ) : filteredClasses.length === 0 ? (
            <div className="rounded-3xl border border-slate-200 bg-white px-6 py-14 text-center dark:border-slate-800 dark:bg-slate-900">
              <BookMarked className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" />
              <h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">No assigned classes found</h3>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 mx-auto max-w-sm">
                {searchQuery
                  ? 'No class sections match your search query.'
                  : (selectedSchoolYear !== 'all' && selectedSchoolYear !== newSchoolYear)
                    ? `Viewing past school year (${formatSchoolYear(selectedSchoolYear)}). Past school-year records are view-only. Class creation is only permitted for the current school year (${formatSchoolYear(newSchoolYear)}).`
                    : 'You do not have any class sections assigned for the selected criteria. Create a class section to get started.'}
              </p>
              {searchQuery && <button type="button" onClick={() => setSearchQuery('')} className="mt-3 inline-flex min-h-10 items-center gap-1.5 rounded-lg px-3 text-xs font-bold text-emerald-700 hover:bg-emerald-50 dark:text-emerald-300 dark:hover:bg-emerald-950/40"><X className="h-3.5 w-3.5" />Clear filters</button>}
              {!searchQuery && (selectedSchoolYear === 'all' || selectedSchoolYear === newSchoolYear) && (
                <button
                  onClick={handleOpenCreateClassModal}
                  disabled={!newSchoolYear}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs cursor-pointer shadow-md shadow-emerald-600/20"
                >
                  <Plus className="w-4 h-4" />
                  <span>Create class section</span>
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-5">
              {filteredClasses.map(renderClassCard)}
            </div>
          )}
        </>
      )}

      {archiveTarget && (
        <Modal isOpen={Boolean(archiveTarget)} onClose={() => setArchiveTarget(null)} title="Archive Class Section">
          <form onSubmit={handleArchiveSubmit} className="space-y-4 text-xs">
            <p className="text-slate-600 dark:text-slate-300">{archiveTarget.courseCode} ({archiveTarget.block}) · {archiveTarget.courseName} · {studentsLabel(archiveTarget.enrolledCount)}</p>
            <p className="text-slate-500 dark:text-slate-400">Choose why you are archiving this class.</p>
            {archiveRemedialOnly && (
              <div className="rounded-xl border p-3 text-xs border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                A Student in this class has a pending remedial, so it can only be archived as finished.
              </div>
            )}
            {([
              { key: 'finished', label: 'Finished', text: 'The class is done. Students keep seeing it and their grades under past classes. Remedial and cost recovery results can still be recorded.' },
              { key: 'cancelled', label: 'Cancelled', text: `The class will not continue. It is hidden from Students and the Class Secretary. The ${studentsLabel(archiveTarget.enrolledCount).replace(' ', ' enrolled ')} are notified.` },
              { key: 'mistake', label: 'Created by mistake', text: 'The class should not exist. It is hidden from Students and the Class Secretary. No one is notified.' },
            ] as const).map(option => {
              const off = archiveRemedialOnly && option.key !== 'finished';
              return (
                <label
                  key={option.key}
                  className={`flex gap-2.5 items-start p-3 rounded-xl border cursor-pointer ${archiveReasonChoice === option.key ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40' : 'border-slate-200 dark:border-slate-700'} ${off ? 'opacity-45 cursor-not-allowed' : ''}`}
                >
                  <input
                    type="radio"
                    name="archive-reason"
                    value={option.key}
                    checked={archiveReasonChoice === option.key}
                    disabled={off}
                    onChange={() => setArchiveReasonChoice(option.key)}
                    className="mt-0.5 accent-emerald-600"
                  />
                  <span>
                    <span className="block font-bold text-slate-700 dark:text-slate-200">{option.label}</span>
                    <span className="text-slate-500 dark:text-slate-400">{option.text}</span>
                  </span>
                </label>
              );
            })}
            <div>
              <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">Also happens</div>
              <ul className="list-disc pl-4 text-slate-600 dark:text-slate-300 space-y-1">
                {(archiveTarget.scheduledSessionCount ?? 0) > 0 && (
                  <li>{archiveTarget.scheduledSessionCount} scheduled attendance {archiveTarget.scheduledSessionCount === 1 ? 'session is' : 'sessions are'} revoked.</li>
                )}
                {archiveTarget.secretaryName && (
                  <li>{archiveTarget.secretaryName}&apos;s Class Secretary appointment for {archiveTarget.csName || archiveTarget.block} ends.</li>
                )}
                <li>The class becomes view-only. Nothing is deleted.</li>
              </ul>
            </div>
            <div className="pt-2 flex justify-end gap-2">
              <button type="button" onClick={() => setArchiveTarget(null)} className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold">Cancel</button>
              <button type="submit" disabled={!archiveReasonChoice || archiveBusy} className="px-5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:bg-slate-300 text-white font-bold">{archiveBusy ? 'Saving…' : 'Archive class'}</button>
            </div>
          </form>
        </Modal>
      )}

      {restoreTarget && (
        <Modal isOpen={Boolean(restoreTarget)} onClose={() => setRestoreTarget(null)} title="Restore Class Section">
          <form onSubmit={handleRestoreSubmit} className="space-y-4 text-xs">
            <p className="text-slate-600 dark:text-slate-300">{restoreTarget.courseCode} ({restoreTarget.block}) returns to Assigned Classes and can be edited again.</p>
            <ul className="list-disc pl-4 text-slate-600 dark:text-slate-300 space-y-1">
              <li>Revoked attendance sessions and the Class Secretary appointment do not come back. Appoint a Secretary again if needed.</li>
              {restoreTarget.archiveReason === 'cancelled' && <li>The {studentsLabel(restoreTarget.enrolledCount).replace(' ', ' enrolled ')} are notified that the class is back.</li>}
            </ul>
            <div className="pt-2 flex justify-end gap-2">
              <button type="button" onClick={() => setRestoreTarget(null)} className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold">Cancel</button>
              <button type="submit" disabled={archiveBusy} className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 text-white font-bold">{archiveBusy ? 'Saving…' : 'Restore class'}</button>
            </div>
          </form>
        </Modal>
      )}

      {/* TAB: ARCHIVED CLASSES */}
      {activeTab === 'archived' && (
        <>
          {loading ? (
            <div role="status" className="rounded-3xl border border-slate-200/80 bg-white p-12 text-center text-sm font-semibold text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">Loading archived classes…</div>
          ) : (
            <div className="space-y-6">
              {([
                { key: 'completed', title: 'Completed', note: 'Students still see these classes and their grades. Remedial and cost recovery results can still be recorded.', list: archivedGroups.completed, empty: 'No completed classes found' },
                { key: 'removed', title: 'Cancelled or Created by Mistake', note: 'Hidden from Students and the Class Secretary. Shown only here and in the audit log.', list: archivedGroups.removed, empty: 'No cancelled or mistaken classes found' },
              ] as const).map(group => (
                <div key={group.key} className="space-y-3">
                  <div>
                    <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">{group.title}</h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">{group.note}</p>
                  </div>
                  {group.list.length === 0 ? (
                    <div className="rounded-3xl border border-slate-200 bg-white px-6 py-14 text-center dark:border-slate-800 dark:bg-slate-900">
                      <Archive className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" />
                      <h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">{group.empty}</h3>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-5">
                      {group.list.map(renderClassCard)}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {/* TAB: DEDICATED STUDENT ROSTER (OPENED VIA CLASS CARD "VIEW ROSTER") */}
      {activeTab === 'roster' && (
        <Card className="p-6">
          <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center justify-between gap-4 mb-4 pb-4 border-b border-slate-100 dark:border-slate-800">
            <div className="flex flex-col items-start gap-1.5 min-w-0">
              <button
                type="button"
                onClick={() => {
                  setSelectedClassFilterId('all');
                  setActiveTab('classes');
                  setSearchQuery('');
                }}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-1.5 py-1 text-xs font-semibold text-slate-500 transition-colors hover:text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 dark:text-slate-400 dark:hover:text-slate-100 cursor-pointer group flex-shrink-0"
              >
                <ArrowLeft className="w-4 h-4 transition-transform group-hover:-translate-x-0.5" />
                <span>Back to classes</span>
              </button>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2">
                <h2 className="text-base font-bold font-heading text-slate-800 dark:text-slate-100 flex items-center gap-2 truncate max-sm:flex-wrap max-sm:whitespace-normal max-sm:overflow-visible">
                  <span>{selectedClass ? `${selectedClass.courseCode} (${selectedClass.block})` : 'Class'} Roster</span>
                  <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 flex-shrink-0">
                    {filteredStudents.length} {filteredStudents.length === 1 ? 'Student' : 'Students'}
                  </span>
                </h2>
                <NamesToggle className="sm:hidden" />
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate max-sm:whitespace-normal">
                  {selectedClass?.courseName ? `${selectedClass.courseName} • ` : ''}Room: {(selectedClass && (venueSummary(selectedClass, 'Lecture', selectedClass.lecRoom) || venueSummary(selectedClass, 'Laboratory', selectedClass.labRoom))) || 'N/A'}
                </p>
              </div>
            </div>

          </div>
            {/* Roster toolbar: list actions on the left (same order as before), export on the right. */}
            <ListToolbar
              className="mb-4"
              left={
                <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => handleOpenAddStudent()}
                  className="inline-flex items-center gap-1.5 px-3.5 max-[374px]:px-2.5 py-2 whitespace-nowrap rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-md shadow-emerald-600/20 transition-all cursor-pointer"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>Add student</span>
                </button>
                <button
                  onClick={() => setIsStudentsImportOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 max-[374px]:px-2.5 py-2 whitespace-nowrap rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 text-xs font-bold transition-all cursor-pointer shadow-xs"
                  title="Import student roster from registrar CSV or PDF file"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Import students</span>
                </button>
                {selectedClass && !isViewOnlyClass(selectedClass) && <ClassJoinButton csId={selectedClass.csId} onApproved={() => void fetchData()} />}
                <button
                  onClick={handleSendAllStudentInvites}
                  disabled={isSendingInvitations || filteredStudents.length === 0}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 whitespace-nowrap rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-800 dark:text-slate-200 text-xs font-bold transition-all cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Mail className="w-3.5 h-3.5" />
                  <span>Send invites to all</span>
                </button>
                </div>
              }
              right={
                <div className="flex items-center bg-white p-0.5 rounded-xl border border-slate-200/90 shadow-2xs dark:bg-slate-900 dark:border-slate-800">
                  <button
                    type="button"
                    onClick={handleExportClassList}
                    disabled={!selectedClass}
                    aria-label="Export class list as Excel"
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 hover:text-emerald-700 dark:hover:text-emerald-300 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                    title="Download the class list as an Excel workbook"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                    <span>Export Excel</span>
                  </button>
                  <div className="w-px h-3.5 bg-slate-200 dark:bg-slate-800 mx-0.5" />
                  <button
                    type="button"
                    onClick={handleExportClassListPDF}
                    disabled={!selectedClass}
                    aria-label="Export class list as PDF"
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-rose-50 dark:hover:bg-rose-950/40 hover:text-rose-700 dark:hover:text-rose-300 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                    title="Open a styled class list for printing or saving as PDF"
                  >
                    <FileText className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400" />
                    <span>Export PDF</span>
                  </button>
                </div>
              }
            />

          {loading ? (
            <div role="status" className="rounded-2xl border border-slate-200/80 bg-white p-12 text-center text-sm font-semibold text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
              Loading student roster…
            </div>
          ) : filteredStudents.length === 0 ? (
            <div className="rounded-2xl border border-slate-200/80 bg-white px-6 py-14 text-center dark:border-slate-800 dark:bg-slate-900">
              <Users className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" />
              <h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">
                {searchQuery
                  ? 'No students match your search criteria.'
                  : 'No students are currently enrolled in this class section.'}
              </h3>
              {searchQuery && <button type="button" onClick={() => setSearchQuery('')} className="mt-3 inline-flex min-h-10 items-center gap-1.5 rounded-lg px-3 text-xs font-bold text-emerald-700 hover:bg-emerald-50 dark:text-emerald-300 dark:hover:bg-emerald-950/40"><X className="h-3.5 w-3.5" />Clear filters</button>}
              {classes.length > 0 && !searchQuery && (
                <button
                  onClick={() => handleOpenAddStudent()}
                  className="inline-flex items-center gap-1.5 mt-3 px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs cursor-pointer shadow-sm"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>Enroll Students</span>
                </button>
              )}
            </div>
          ) : (() => {
            const renderStatusChip = (st: typeof filteredStudents[number]) => {
              const accountStatus = st.accountStatus ?? 'none';
              if (!isOfficialBicolEmail(st.email)) {
                return <span className="shrink-0 whitespace-nowrap rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-bold text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">Unsupported email domain</span>;
              }
              if (accountStatus === 'active' || accountStatus === 'secretary') {
                return (
                  <span className="shrink-0 inline-flex items-center gap-1 whitespace-nowrap px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold">
                    <CheckCircle2 className="w-3 h-3" />
                    <span>Registered</span>
                  </span>
                );
              }
              const inviteStatus = inviteStatusByEmail[st.email.toLowerCase()];
              const [label, tone] = inviteStatus === 'Failed'
                ? ['Delivery failed', 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300']
                : inviteStatus || accountStatus === 'pending'
                  ? ['Invite sent', 'bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300']
                  : ['Not invited', 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'];
              return <span className={`shrink-0 whitespace-nowrap px-2 py-0.5 rounded-full text-[10px] font-bold ${tone}`}>{label}</span>;
            };

            const handleToggleStudentMenu = (st: typeof filteredStudents[number], e: React.MouseEvent<HTMLButtonElement>) => {
              if (openStudentMenuId === st.id) { setOpenStudentMenuId(null); return; }
              const r = e.currentTarget.getBoundingClientRect();
              const right = window.innerWidth - r.right;
              // Open upward when the menu (about 250px) does not fit below.
              setMenuPos(window.innerHeight - r.bottom < 250 && r.top > window.innerHeight - r.bottom
                ? { bottom: window.innerHeight - r.top + 6, right }
                : { top: r.bottom + 6, right });
              setOpenStudentMenuId(st.id);
            };

            const menuButtonClass = (isOpen: boolean) => `inline-flex h-9 w-9 sm:h-8 sm:w-8 items-center justify-center rounded-lg border transition-colors cursor-pointer disabled:opacity-40 ${
              isOpen
                ? 'border-slate-300 bg-slate-200 text-slate-900 dark:border-slate-600 dark:bg-slate-700 dark:text-white'
                : 'border-slate-200/80 bg-slate-100 text-slate-600 hover:border-slate-300 hover:bg-slate-200 dark:border-slate-700/80 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-slate-600 dark:hover:bg-slate-700'
            }`;

            const openStudent = openStudentMenuId !== null ? filteredStudents.find(s => s.id === openStudentMenuId) : undefined;
            const openStudentSections = openStudent
              ? (selectedClassFilterId !== 'all'
                ? (openStudent.classSections || []).filter(s => String(s.classId) === String(selectedClassFilterId))
                : (openStudent.classSections || []))
              : [];

            return (
              <>
                {!isPhone ? (
                <div className="table-pin table-pin-first data-table-ruled data-table-ruled-clinical hidden sm:block">
                  <table className="w-full min-w-[600px] text-left text-xs">
                    <thead className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      <tr>
                        <th scope="col" className="whitespace-nowrap pl-3.5 pr-2 py-2.5 xl:pl-5 xl:pr-4" aria-sort={ariaSort(rosterSort, 'studentId')}><SortableHeader label="Student No." sortKey="studentId" sort={rosterSort} onSort={setRosterSort} /></th>
                        <th scope="col" className="px-2 py-2.5 xl:px-4" aria-sort={ariaSort(rosterSort, 'name')}><span className="inline-flex items-center gap-2"><SortableHeader label="Full Name" sortKey="name" sort={rosterSort} onSort={setRosterSort} /><NamesToggle /></span></th>
                        <th scope="col" className="px-2 py-2.5 xl:px-4">BU Email Address</th>
                        <th scope="col" className="px-2 py-2.5 xl:px-4">Enrolled Class Section</th>
                        <th scope="col" className="whitespace-nowrap border-l border-slate-200/70 px-2 py-2.5 text-right dark:border-slate-800 xl:px-4">Year Level</th>
                        <th scope="col" className="whitespace-nowrap border-l border-slate-200/70 pl-2 pr-3.5 py-2.5 text-right dark:border-slate-800 xl:pl-4 xl:pr-5">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredStudents.map((st) => {
                        const assignedSections = st.classSections || [];
                        const displayedSections = selectedClassFilterId !== 'all'
                          ? assignedSections.filter(s => String(s.classId) === String(selectedClassFilterId))
                          : assignedSections;
                        const assignedClassLabel = displayedSections.map(s => s.className).join(', ') || 'No class section';

                        return (
                          <tr key={st.id}>
                            <td className="whitespace-nowrap pl-3.5 pr-2 py-3 font-bold text-clinical-800 dark:text-clinical-300 xl:pl-5 xl:pr-4">
                              {st.studentId}
                            </td>
                            <td className="px-2 py-3 font-medium text-slate-800 dark:text-slate-100 xl:px-4">
                              <StudentName name={sheetName(st)} studentKey={String(st.id)} />
                            </td>
                            <td className="max-w-[140px] break-all px-2 py-3 text-slate-600 dark:text-slate-300 xl:max-w-none xl:break-normal xl:px-4">
                              <StudentEmail email={st.email} studentKey={String(st.id)} />
                              {!isOfficialBicolEmail(st.email) && <span className="mt-1 block text-[10px] font-semibold text-rose-600 dark:text-rose-300">Only @bicol-u.edu.ph addresses can receive invitations.</span>}
                            </td>
                            <td className="whitespace-nowrap px-2 py-3 font-bold text-clinical-800 dark:text-clinical-300 xl:px-4">
                              {assignedClassLabel}
                            </td>
                            <td className="whitespace-nowrap border-l border-slate-100 px-2 py-3 text-right tabular-nums text-slate-600 dark:border-slate-800/80 dark:text-slate-400 xl:px-4">
                              Year {st.yearLevel}
                            </td>
                            <td className="border-l border-slate-100 pl-2 pr-3.5 py-2 text-right dark:border-slate-800/80 xl:whitespace-nowrap xl:pl-4 xl:pr-5">
                              <div className="relative inline-flex flex-wrap items-center justify-end gap-1 xl:flex-nowrap xl:gap-1.5" onClick={(e) => e.stopPropagation()}>
                                {displayedSections.some(sec => sec.isSecretary) && (
                                  <span className="whitespace-nowrap px-2 py-0.5 rounded-full text-[10px] font-bold bg-clinical-50 dark:bg-clinical-950/40 text-clinical-700 dark:text-clinical-300 border border-clinical-200/60 dark:border-clinical-800/40">Class Secretary</span>
                                )}
                                {renderStatusChip(st)}

                                <button
                                  type="button"
                                  onClick={(e) => handleToggleStudentMenu(st, e)}
                                  className={menuButtonClass(openStudentMenuId === st.id)}
                                  title="Actions"
                                  aria-label={`Actions for ${st.name}`}
                                  aria-haspopup="menu"
                                  aria-expanded={openStudentMenuId === st.id}
                                >
                                  <MoreVertical className="w-4 h-4" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                ) : (
                <div className="space-y-2.5 sm:hidden">
                  {filteredStudents.map((st) => {
                    const assignedSections = st.classSections || [];
                    const displayedSections = selectedClassFilterId !== 'all'
                      ? assignedSections.filter(s => String(s.classId) === String(selectedClassFilterId))
                      : assignedSections;
                    const assignedClassLabel = displayedSections.map(s => s.className).join(', ') || 'No class section';

                    return (
                      <article key={st.id} className="rounded-2xl border border-slate-200/90 border-l-[3px] border-l-clinical-500/80 bg-white p-3 shadow-2xs dark:border-slate-800 dark:border-l-clinical-400/70 dark:bg-slate-900">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="whitespace-nowrap text-[11px] font-extrabold tracking-wide text-clinical-800 dark:text-clinical-300">{st.studentId}</p>
                            <h3 className="mt-0.5 text-[13px] font-bold leading-snug text-slate-800 dark:text-slate-100 break-words"><StudentName name={sheetName(st)} studentKey={String(st.id)} /></h3>
                          </div>
                          <div className="flex flex-col items-end gap-1 shrink-0">
                            {renderStatusChip(st)}
                            {displayedSections.some(sec => sec.isSecretary) && (
                              <span className="shrink-0 whitespace-nowrap px-2 py-0.5 rounded-full text-[10px] font-bold bg-clinical-50 dark:bg-clinical-950/40 text-clinical-700 dark:text-clinical-300 border border-clinical-200/60 dark:border-clinical-800/40">Class Secretary</span>
                            )}
                          </div>
                        </div>
                        <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-xl bg-slate-50/90 px-2.5 py-2 dark:bg-slate-800/50">
                          <div className="col-span-2 min-w-0">
                            <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">BU Email Address</dt>
                            <dd className="mt-0.5 break-all text-xs font-medium text-slate-700 dark:text-slate-200">
                              <StudentEmail email={st.email} studentKey={String(st.id)} />
                              {!isOfficialBicolEmail(st.email) && <span className="mt-1 block text-[10px] font-semibold text-rose-600 dark:text-rose-300">Only @bicol-u.edu.ph addresses can receive invitations.</span>}
                            </dd>
                          </div>
                          <div className="min-w-0">
                            <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">Enrolled Class Section</dt>
                            <dd className="mt-0.5 whitespace-nowrap text-xs font-bold text-clinical-800 dark:text-clinical-300">{assignedClassLabel}</dd>
                          </div>
                          <div className="min-w-0">
                            <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">Year Level</dt>
                            <dd className="mt-0.5 whitespace-nowrap text-xs font-medium tabular-nums text-slate-700 dark:text-slate-200">Year {st.yearLevel}</dd>
                          </div>
                        </dl>
                        <div className="mt-2 flex justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={(e) => handleToggleStudentMenu(st, e)}
                            className={menuButtonClass(openStudentMenuId === st.id)}
                            title="Actions"
                            aria-label={`Actions for ${st.name}`}
                            aria-haspopup="menu"
                            aria-expanded={openStudentMenuId === st.id}
                          >
                            <MoreVertical className="w-4 h-4" />
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>
                )}

                {openStudent && menuPos && createPortal(
                  <div style={menuPos} onClick={(e) => e.stopPropagation()} className="fixed w-44 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xl shadow-slate-900/10 py-1.5 z-[60] text-xs text-left">
                    {/* Edit */}
                    <button
                      type="button"
                      onClick={() => {
                        setOpenStudentMenuId(null);
                        handleOpenEditStudent(openStudent);
                      }}
                      disabled={!isStudentEditable(openStudent)}
                      className="w-full px-3 py-2 text-left flex items-center gap-2.5 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 font-semibold transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <Pencil className="w-3.5 h-3.5 text-blue-500" />
                      <span>Edit Student</span>
                    </button>

                    {/* Invite */}
                    {(() => {
                      const accountStatus = openStudent.accountStatus ?? 'none';
                      const isReissue = accountStatus === 'pending';
                      const isRegistered = accountStatus === 'active' || accountStatus === 'secretary';
                      return (
                        <button
                          type="button"
                          onClick={() => {
                            setOpenStudentMenuId(null);
                            handleSendStudentEmailInvite(openStudent);
                          }}
                          disabled={isSendingInvitations || isRegistered || !isOfficialBicolEmail(openStudent.email)}
                          className="w-full px-3 py-2 text-left flex items-center gap-2.5 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                          title={!isOfficialBicolEmail(openStudent.email) ? 'Only @bicol-u.edu.ph addresses are supported' : isRegistered ? 'Student already has an active account' : undefined}
                        >
                          <Send className="w-3.5 h-3.5 text-emerald-500" />
                          <span>{isRegistered ? 'Already registered' : isReissue ? 'Reissue invite' : 'Send invite'}</span>
                        </button>
                      );
                    })()}

                    {/* Class Secretary (current school year only) */}
                    {openStudentSections.filter(sec => !isHistoricalClass(classes.find(c => String(c.csId) === String(sec.classId)))).map(sec => {
                      const classId = String(sec.classId);
                      const suffix = openStudentSections.length > 1 ? ` (${sec.className})` : '';
                      if (sec.isSecretary) {
                        return (
                          <button key={classId} type="button"
                            onClick={() => { setOpenStudentMenuId(null); void handleRemoveSecretary(openStudent, classId, sec.className); }}
                            className="w-full px-3 py-2 text-left flex items-center gap-2.5 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 font-semibold transition-colors cursor-pointer">
                            <ShieldCheck className="w-3.5 h-3.5 text-rose-500" />
                            <span>Remove as Class Secretary{suffix}</span>
                          </button>
                        );
                      }
                      if (sectionHasSecretary(classId, sec.className)) return null;
                      return (
                        <button key={classId} type="button"
                          onClick={() => { setOpenStudentMenuId(null); void handleMakeSecretary(openStudent, classId, sec.className); }}
                          className="w-full px-3 py-2 text-left flex items-center gap-2.5 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 font-semibold transition-colors cursor-pointer">
                          <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
                          <span>Make Class Secretary{suffix}</span>
                        </button>
                      );
                    })}

                    <div className="my-1 border-t border-slate-100 dark:border-slate-800"></div>

                    {/* Delete */}
                    <button
                      type="button"
                      onClick={() => {
                        setOpenStudentMenuId(null);
                        handleDeleteStudent(openStudent);
                      }}
                      className="w-full px-3 py-2 text-left flex items-center gap-2.5 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 font-semibold transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5 text-rose-500" />
                      <span>Remove from class</span>
                    </button>
                  </div>,
                  document.body
                )}
              </>
            );
          })()}
        </Card>
      )}

      {/* Modal: Register Student */}
      {isAddStudentOpen && (
        <Modal
          isOpen={isAddStudentOpen}
          onClose={() => setIsAddStudentOpen(false)}
          title={selectedClass ? `Register Student to ${selectedClass.courseCode} (${selectedClass.block})` : "Register Student to Class"}
        >
          <div className="space-y-4 text-xs">
            {/* Target Class Selector & Import File Action */}
            <div>
              <div className="flex items-center justify-between mb-1">
                <label htmlFor="add-student-class" className="font-bold text-slate-700 dark:text-slate-300 block">Target Class Section</label>
                <button
                  type="button"
                  onClick={() => {
                    setIsAddStudentOpen(false);
                    setIsStudentsImportOpen(true);
                  }}
                  className="text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:text-emerald-700 flex items-center gap-1.5 cursor-pointer hover:underline"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Import file (CSV / PDF)</span>
                </button>
              </div>
              <select
                id="add-student-class"
                value={targetEnrollCsId}
                onChange={(e) => {
                  const idNum = Number(e.target.value);
                  setTargetEnrollCsId(idNum);
                  const matched = classes.find(c => c.csId === idNum);
                  if (matched) {
                    setSelectedClass(matched);
                    if (matched.yearLevel) {
                      setStudentYearInput(Math.min(Math.max(Number(matched.yearLevel), 1), 6));
                    }
                  }
                  void loadAvailableStudents(idNum);
                }}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900 text-slate-800 dark:text-slate-100 font-medium cursor-pointer"
              >
                {classes.map(c => (
                  <option key={c.csId} value={c.csId} disabled={isHistoricalClass(c)}>{c.courseCode} - {c.courseName} ({c.block}){isHistoricalClass(c) ? ' - View only' : ''}</option>
                ))}
              </select>
            </div>

            <form onSubmit={handleRegisterNewStudent} className="space-y-4">
              <div>
                <label htmlFor="add-student-id" className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Student Number *</label>
                <input
                  id="add-student-id"
                  type="text"
                  required
                  minLength={3}
                  maxLength={50}
                  value={studentIdInput}
                  onChange={(e) => setStudentIdInput(e.target.value)}
                  placeholder="e.g. 2024-DENT-0012"
                  aria-describedby="student-id-lookup-status"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900 text-slate-800 dark:text-slate-100 font-medium"
                />
                <p id="student-id-lookup-status" role="status" className="mt-1 text-[11px] font-semibold">
                  {loadingAvailable
                    ? <span className="text-slate-500 dark:text-slate-400">Checking existing students…</span>
                    : existingStudentMatch
                      ? isOfficialBicolEmail(existingStudentMatch.email)
                        ? <span className="text-emerald-600 dark:text-emerald-400">Existing student found: <StudentName name={existingStudentMatch.name} inline />. Their details are filled in and they will be enrolled in this class.</span>
                        : <span className="text-rose-600 dark:text-rose-300">Existing student found, but their email is not @bicol-u.edu.ph. Correct the roster email before enrolling them.</span>
                      : studentAlreadyInTargetClass
                        ? <span className="text-amber-600 dark:text-amber-400">This student is already enrolled in the selected class.</span>
                        : <span className="text-slate-500 dark:text-slate-400">Enter an existing student's Student Number to fill in their details automatically.</span>}
                </p>
                {serverFieldError(addStudentFieldErrors, 'studentId', 'err-add-student-id')}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <label className="font-bold text-slate-700 dark:text-slate-300">
                  Prefix
                  <input value={studentPrefix} readOnly={studentAutofilled} onChange={event => setStudentPrefix(filterPersonNameInput('prefix', event.target.value, (event.nativeEvent as InputEvent).isComposing))} onCompositionEnd={event => setStudentPrefix(filterPersonNameInput('prefix', event.currentTarget.value))} onKeyDown={event => preventInvalidPersonNameKey('prefix', event)} maxLength={50} placeholder="e.g. Ms."
                    className="mt-1 w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900 text-xs" />
                </label>
                <div>
                  <label htmlFor="add-student-first" className="font-bold text-slate-700 dark:text-slate-300 block mb-1">First Name *</label>
                  <input
                    id="add-student-first"
                    type="text"
                    required
                    value={studentFirstName}
                    readOnly={studentAutofilled}
                    onChange={event => setStudentFirstName(filterPersonNameInput('firstName', event.target.value, (event.nativeEvent as InputEvent).isComposing))} onCompositionEnd={event => setStudentFirstName(filterPersonNameInput('firstName', event.currentTarget.value))} onKeyDown={event => preventInvalidPersonNameKey('firstName', event)}
                    placeholder="e.g. Juan"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900 text-slate-800 dark:text-slate-100 font-medium text-xs"
                  />
                  {nameFieldError('firstName', studentFirstName) && <span role="alert" className="mt-1 block text-[10px] font-medium text-rose-600 dark:text-rose-300">{nameFieldError('firstName', studentFirstName)}</span>}
                  {serverFieldError(addStudentFieldErrors, 'firstName', 'err-add-firstName')}
                </div>
                <div>
                  <label htmlFor="add-student-middle" className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Middle Name</label>
                  <input
                    id="add-student-middle"
                    type="text"
                    value={studentMiddleName}
                    readOnly={studentAutofilled}
                    onChange={event => setStudentMiddleName(filterPersonNameInput('middleName', event.target.value, (event.nativeEvent as InputEvent).isComposing))} onCompositionEnd={event => setStudentMiddleName(filterPersonNameInput('middleName', event.currentTarget.value))} onKeyDown={event => preventInvalidPersonNameKey('middleName', event)}
                    placeholder="e.g. Santos"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900 text-slate-800 dark:text-slate-100 font-medium text-xs"
                  />
                  {nameFieldError('middleName', studentMiddleName) && <span role="alert" className="mt-1 block text-[10px] font-medium text-rose-600 dark:text-rose-300">{nameFieldError('middleName', studentMiddleName)}</span>}
                  {serverFieldError(addStudentFieldErrors, 'middleName', 'err-add-middleName')}
                </div>
                <div>
                  <label htmlFor="add-student-last" className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Last Name *</label>
                  <input
                    id="add-student-last"
                    type="text"
                    required
                    value={studentLastName}
                    readOnly={studentAutofilled}
                    onChange={event => setStudentLastName(filterPersonNameInput('lastName', event.target.value, (event.nativeEvent as InputEvent).isComposing))} onCompositionEnd={event => setStudentLastName(filterPersonNameInput('lastName', event.currentTarget.value))} onKeyDown={event => preventInvalidPersonNameKey('lastName', event)}
                    placeholder="e.g. Dela Cruz"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900 text-slate-800 dark:text-slate-100 font-medium text-xs"
                  />
                  {nameFieldError('lastName', studentLastName) && <span role="alert" className="mt-1 block text-[10px] font-medium text-rose-600 dark:text-rose-300">{nameFieldError('lastName', studentLastName)}</span>}
                  {serverFieldError(addStudentFieldErrors, 'lastName', 'err-add-lastName')}
                </div>
              </div>

              <label className="block font-bold text-slate-700 dark:text-slate-300">
                Suffix
                <input value={studentSuffix} readOnly={studentAutofilled} onChange={event => setStudentSuffix(filterPersonNameInput('suffix', event.target.value, (event.nativeEvent as InputEvent).isComposing))} onCompositionEnd={event => setStudentSuffix(filterPersonNameInput('suffix', event.currentTarget.value))} onKeyDown={event => preventInvalidPersonNameKey('suffix', event)} maxLength={50} placeholder="e.g. Jr., III"
                  className="mt-1 w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900 text-xs" />
              </label>
              <div className="p-2.5 bg-slate-100 dark:bg-slate-800/60 rounded-xl text-xs text-slate-600 dark:text-slate-300 flex items-center justify-between">
                <span className="font-semibold text-slate-500 dark:text-slate-400">Composed Name Preview:</span>
                <span className="font-bold font-mono text-slate-800 dark:text-slate-100">
                  {composedStudentName || '—'}
                </span>
              </div>

              <div>
                <label htmlFor="add-student-email" className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Official Bicol University Email</label>
                <div className="flex items-center gap-2">
                <input
                  id="add-student-email"
                  type="text"
                  inputMode="email"
                  required
                  value={studentEmailInput}
                    readOnly={studentAutofilled}
                  onChange={(e) => setStudentEmailInput(e.target.value)}
                  placeholder="username"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900 text-slate-800 dark:text-slate-100 font-medium"
                />
                {!studentEmailInput.includes('@') && <span className="text-xs font-bold text-clinical-600 dark:text-clinical-400 whitespace-nowrap">@bicol-u.edu.ph</span>}
                </div>
                {serverFieldError(addStudentFieldErrors, 'email', 'err-add-email')}
              </div>
              {studentEmailInput.includes('@') && !isOfficialBicolEmail(studentEmailInput) && <p role="alert" className="mt-1 text-xs font-medium text-rose-600 dark:text-rose-300">This Student cannot be added until the roster email is corrected to @bicol-u.edu.ph.</p>}

              <div>
                <label htmlFor="add-student-year" className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Year Level</label>
                <select
                  id="add-student-year"
                  value={studentYearInput}
                  disabled={studentAutofilled}
                  onChange={(e) => setStudentYearInput(Number(e.target.value))}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900 text-slate-800 dark:text-slate-100 font-medium cursor-pointer"
                >
                  <option value={1}>Year 1</option>
                  <option value={2}>Year 2</option>
                  <option value={3}>Year 3</option>
                  <option value={4}>Year 4</option>
                  <option value={5}>Year 5</option>
                  <option value={6}>Year 6</option>
                </select>
                {serverFieldError(addStudentFieldErrors, 'yearLevel', 'err-add-yearLevel')}
              </div>

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsAddStudentOpen(false)}
                  className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingNewStudent}
                  className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold shadow-md shadow-emerald-600/20 disabled:opacity-50 cursor-pointer"
                >
                  {isSubmittingNewStudent ? (existingStudentMatch ? 'Enrolling...' : 'Registering...') : (existingStudentMatch ? 'Enroll existing Student' : 'Register & enroll Student')}
                </button>
              </div>
            </form>
          </div>
        </Modal>
      )}

      {/* Modal: Create Class Manually via Authoritative API */}
      {isCreateClassOpen && (
        <Modal isOpen={isCreateClassOpen} onClose={() => setIsCreateClassOpen(false)} title="Create New Class Section">
          <form onSubmit={handleCreateClass} noValidate className="space-y-4 text-xs">
            {/* Academic School Year (Strictly current year only) */}
            <div className="rounded-xl border p-3 text-xs border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <CalendarDays className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span className="font-bold text-xs">
                  Academic Year: <span className="font-extrabold underline decoration-emerald-500">{newSchoolYear ? formatSchoolYear(newSchoolYear) : 'Loading...'}</span> (current active year)
                </span>
              </div>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-200/70 dark:bg-emerald-900/60 text-emerald-800 dark:text-emerald-200 whitespace-nowrap">
                Current year only
              </span>
            </div>

            {academicTerms.length === 0 && <p role="status" className="rounded-xl border p-3 text-xs border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">No open term. Ask the Superadmin to add the terms for {newSchoolYear}.</p>}
            {/* Course Code & Title */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="create-code" className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Course Code *</label>
                <input
                  id="create-code"
                  type="text"
                  required
                  maxLength={50}
                  {...fieldAria('code')}
                  list="course-catalog-codes"
                  value={newCourseCode}
                  onChange={(e) => {
                    const code = e.target.value.toUpperCase();
                    setNewCourseCode(code);
                    const found = courses.find(c => c.courseCode.toLowerCase() === code.trim().toLowerCase());
                    if (found) {
                      setNewCourseId(found.id);
                      setNewCourseName(found.name);
                      setNewYearLevel(Math.min(Math.max(found.yearLevel || 1, 1), 6));
                      const catalogComponents = componentsFromUnits(found.lectureUnits, found.labUnits);
                      if (catalogComponents) {
                        setNewComponents(catalogComponents);
                        setNewLectureUnits(String(found.lectureUnits ?? 0));
                        setNewLabUnits(String(found.labUnits ?? 0));
                      }
                    } else {
                      setNewCourseId(0);
                    }
                  }}
                  placeholder="e.g. DENT 301"
                  className={`w-full px-3.5 py-2.5 rounded-xl border text-slate-800 dark:text-slate-100 font-medium ${fieldCls('code', 'border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900')}`}
                />
                {fieldErr('code')}
                <datalist id="course-catalog-codes">
                  {courses.map(c => (
                    <option key={c.id} value={c.courseCode}>{c.name} ({c.units} Units, year {c.yearLevel})</option>
                  ))}
                </datalist>
              </div>

              <div>
                <label htmlFor="create-title" className="font-bold text-slate-700 dark:text-slate-300 block mb-1">
                  {selectedCatalogCourse ? 'Course Title for Your Class *' : 'Course Title *'}
                </label>
                <input
                  id="create-title"
                  type="text"
                  required
                  {...fieldAria('title')}
                  value={newCourseName}
                  onChange={(e) => setNewCourseName(e.target.value)}
                  placeholder="e.g. Restorative Dentistry I"
                  className={`w-full px-3.5 py-2.5 rounded-xl border text-slate-800 dark:text-slate-100 font-medium ${fieldCls('title', 'border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900')}`}
                />
                {fieldErr('title')}
                <p className="mt-1 text-[10px] text-slate-500 dark:text-slate-400">
                  {selectedCatalogCourse
                    ? `Catalog name: ${selectedCatalogCourse.name}. A different title here shows only for your class.`
                    : 'New course code: it will be added to the shared course catalog.'}
                </p>
              </div>
            </div>

            {/* Course components and units */}
            <div className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/50 space-y-3">
              <div>
                <span className="font-bold text-slate-700 dark:text-slate-300 block mb-1.5">Course Components *</span>
                <div role="radiogroup" aria-label="Course components" className="grid grid-cols-3 gap-2">
                  {([
                    ['both', 'Lecture & Lab'],
                    ['lecture', 'Lecture only'],
                    ['lab', 'Lab only'],
                  ] as const).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      role="radio"
                      aria-checked={newComponents === value}
                      disabled={catalogUnitsLocked}
                      onClick={() => setNewComponents(value)}
                      className={`px-2.5 py-2 rounded-xl border text-xs font-bold transition-all disabled:cursor-not-allowed ${
                        newComponents === value
                          ? 'border-emerald-500 bg-emerald-600 text-white shadow-xs'
                          : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-50'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                {newComponents !== 'lab' && (
                  <label className="font-bold text-slate-700 dark:text-slate-300 block">
                    Lecture Units *
                    <input
                      type="number"
                      min={0.5}
                      max={20}
                      step={0.5}
                      id="create-lecUnits"
                      required
                      {...fieldAria('lecUnits')}
                      readOnly={catalogUnitsLocked}
                      value={newLectureUnits}
                      onChange={(e) => setNewLectureUnits(e.target.value)}
                      className={`mt-1 w-full px-3.5 py-2.5 rounded-xl border text-slate-800 dark:text-slate-100 font-medium ${fieldCls('lecUnits', 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800')}`}
                    />
                    {fieldErr('lecUnits')}
                  </label>
                )}
                {newComponents !== 'lecture' && (
                  <label className="font-bold text-slate-700 dark:text-slate-300 block">
                    Laboratory Units *
                    <input
                      type="number"
                      min={0.5}
                      max={20}
                      step={0.5}
                      id="create-labUnits"
                      required
                      {...fieldAria('labUnits')}
                      readOnly={catalogUnitsLocked}
                      value={newLabUnits}
                      onChange={(e) => setNewLabUnits(e.target.value)}
                      className={`mt-1 w-full px-3.5 py-2.5 rounded-xl border text-slate-800 dark:text-slate-100 font-medium ${fieldCls('labUnits', 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800')}`}
                    />
                    {fieldErr('labUnits')}
                  </label>
                )}
              </div>
              <p className="text-[10px] text-slate-500 dark:text-slate-400">
                {catalogUnitsLocked
                  ? 'Components and units come from the shared course catalog for this code.'
                  : 'Lecture and laboratory each get their own schedule below.'}
              </p>
            </div>

            {/* Section / Block, Year Level & Semester */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="create-block" className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Section / Block *</label>
                <input
                  id="create-block"
                  type="text"
                  required
                  maxLength={50}
                  {...fieldAria('block')}
                  value={newBlock}
                  onChange={(e) => setNewBlock(e.target.value.toUpperCase())}
                  placeholder="e.g. 4B or Section 3-A"
                  className={`w-full px-3.5 py-2.5 rounded-xl border text-slate-800 dark:text-slate-100 font-medium ${fieldCls('block', 'border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900')}`}
                />
                {fieldErr('block')}
              </div>
              <div>
                <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Year Level *</label>
                <select
                  value={newYearLevel}
                  onChange={(e) => setNewYearLevel(Number(e.target.value))}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 font-medium cursor-pointer"
                >
                  <option value={1}>Year 1</option>
                  <option value={2}>Year 2</option>
                  <option value={3}>Year 3</option>
                  <option value={4}>Year 4</option>
                  <option value={5}>Year 5</option>
                  <option value={6}>Year 6</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="create-term" className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Academic Term *</label>
                <select id="create-term" required disabled={academicTerms.length === 0}
                  {...fieldAria('term')}
                  value={newTermId}
                  onChange={(e) => setNewTermId(e.target.value)}
                  className={`w-full px-3.5 py-2.5 rounded-xl border text-slate-800 dark:text-slate-100 font-medium cursor-pointer ${fieldCls('term', 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800')}`}
                >
                  <option value="">{academicTerms.length === 0 ? 'No open term available' : 'Choose a term'}</option>
                  {academicTerms.map(term => <option key={term.id} value={String(term.id)}>{semesterLabel(term.semester)} {formatSchoolYear(term.schoolYear)} ({termDate(term.startDate)} – {termDate(term.endDate, true)})</option>)}
                </select>
                {fieldErr('term')}
              </div>
            </div>

            {/* SESSION CONFIGURATION (CUSTOMIZABLE LECTURE / LAB & ROOM) */}
            <div className="space-y-3.5">
              <label className="font-bold text-slate-800 dark:text-slate-100 text-xs block">
                Schedules & Rooms
              </label>

              {sessionSlots.map((slot) => (
                <div
                  key={slot.id}
                  className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/50 space-y-3.5"
                >
                  <div className="flex items-center gap-2 border-b border-slate-200/80 dark:border-slate-800 pb-2.5">
                    <span className={`w-2 h-2 rounded-full ${slot.type === 'Lecture' ? 'bg-emerald-500' : 'bg-sky-500'}`}></span>
                    <span className="text-[11px] font-extrabold text-slate-500 dark:text-slate-300 uppercase tracking-wider">
                      {slot.type} Schedule
                    </span>
                  </div>

                  {/* Choose Room Venue with RoomSelector */}
                  <div className={problemMsg(`room-${slot.id}`) ? `p-1.5 rounded-xl border ${invalidCls}` : undefined}>
                    <RoomSelector
                      key={`${slot.id}-${slot.type}-room`}
                      id={`create-room-${slot.id}`}
                      label={`${slot.type} Room Venue *`}
                      value={slot.room}
                      onChange={(r) => handleUpdateSlot(slot.id, { room: r })}
                      placeholder={`Choose ${slot.type} Room`}
                    />
                    {fieldErr(`room-${slot.id}`)}
                  </div>

                  {/* Days Selection */}
                  <div>
                    <span className="font-semibold text-slate-600 dark:text-slate-400 block mb-1.5 text-[11px]">
                      {slot.type} Day(s) *
                    </span>
                    <div id={`create-days-${slot.id}`} tabIndex={-1} {...fieldAria(`days-${slot.id}`)}
                      className={`flex flex-wrap gap-1.5 ${problemMsg(`days-${slot.id}`) ? 'p-1.5 rounded-xl ring-1 ring-rose-300 dark:ring-rose-700 bg-rose-50/60 dark:bg-rose-950/30' : ''}`}>
                      {SCHEDULE_DAYS.map(day => {
                        const isDaySelected = slot.days.includes(day);
                        return (
                          <button
                            key={`${slot.id}-${day}`}
                            type="button"
                            onClick={() => {
                              const nextDays = isDaySelected
                                ? slot.days.filter(d => d !== day)
                                : [...slot.days, day];
                              handleUpdateSlot(slot.id, { days: nextDays });
                            }}
                            className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                              isDaySelected
                                ? 'bg-emerald-600 text-white shadow-xs'
                                : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:border-slate-400'
                            }`}
                          >
                            {day}
                          </button>
                        );
                      })}
                    </div>
                    {fieldErr(`days-${slot.id}`)}
                    <div className="flex items-center gap-2 mt-1.5 text-[10px]">
                      <span className="text-slate-500 dark:text-slate-400 font-semibold">Presets:</span>
                      {SCHEDULE_PRESETS.map(preset => (
                        <button
                          key={`${slot.id}-preset-${preset.label}`}
                          type="button"
                          onClick={() => handleUpdateSlot(slot.id, { days: preset.days })}
                          className="text-emerald-600 dark:text-emerald-400 font-bold hover:underline cursor-pointer"
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Time Range */}
                  <MeetingTimes component={slot.type} days={slot.days} value={slot.dayTimes ?? {}} defaultStart={slot.startTime} defaultEnd={slot.endTime}
                    onChange={dayTimes => handleUpdateSlot(slot.id, { dayTimes })} />
                </div>
              ))}
            </div>

            {/* Generated Schedule Preview */}
            <div className="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 text-xs space-y-1">
              <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider block">Class Schedule Preview</span>
              {sessionSlots.map((slot) => (
                <div key={`prev-${slot.id}`} className="font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                  <span className={`px-1.5 py-0.5 rounded font-bold text-[10px] ${
                    slot.type === 'Lecture'
                      ? 'bg-blue-100 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                      : 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                  }`}>
                    {slot.type}
                  </span>
                  <span>
                    {slot.room || 'Venue TBA'} &bull; {slot.days.length > 0 ? slot.days.map(day => `${day} ${displayMeetingTime(slot.dayTimes?.[day]?.startTime ?? slot.startTime)} - ${displayMeetingTime(slot.dayTimes?.[day]?.endTime ?? slot.endTime)}`).join('; ') : 'No days selected'}
                  </span>
                </div>
              ))}
            </div>

            {serverClash && (
              <p role="alert" className="text-xs font-semibold text-rose-600 dark:text-rose-400">{serverClash}</p>
            )}

            {/* Conflict Error Banner (its missing room/day text is already shown inline after Save) */}
            {scheduleConflict && (createAttempted || !/^(Choose|Select) /.test(scheduleConflict)) && !shownProblems.some(p => p.key.startsWith('room-') || p.key.startsWith('days-')) && (
              <div className="flex items-start gap-3 rounded-xl border p-3 text-xs border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200 animate-fade-in">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{scheduleConflict}</span>
              </div>
            )}

            {shownProblems.length > 0 && (
              <div role="alert" className="flex items-start gap-3 rounded-xl border p-3 text-xs border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200 animate-fade-in">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <p>{shownProblems.length === 1 ? '1 detail needs' : `${shownProblems.length} details need`} attention before saving:</p>
                  <ul className="mt-1 list-disc pl-4 font-medium">
                    {shownProblems.map(p => <li key={p.key}>{p.label}: {p.message}</li>)}
                  </ul>
                </div>
              </div>
            )}

            {/* Modal Actions */}
            <div className="pt-2 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsCreateClassOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold cursor-pointer hover:bg-slate-200"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSubmittingClass}
                className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] text-white font-bold shadow-md shadow-emerald-600/20 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer transition-all"
              >
                {isSubmittingClass ? 'Saving...' : 'Save class section'}
              </button>
            </div>
          </form>
        </Modal>
      )}



      {/* Modal: Edit Student roster profile */}
      {editingStudent && (
        <Modal
          isOpen={!!editingStudent}
          onClose={() => {
            setEditingStudent(null);
            setEditStudentError(null);
          }}
          title={`Edit Student: ${editingStudent.studentId}`}
        >
          <form onSubmit={handleUpdateStudent} className="space-y-4 text-xs">
            <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
              Update the canonical roster profile. Student number and class membership stay protected by the server.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <fieldset disabled={!!editingStudent.accountActivated} className="contents">
              <label className="space-y-1 font-bold text-slate-700 dark:text-slate-300">
                Prefix
                <input value={editStudentPrefix} onChange={event => setEditStudentPrefix(filterPersonNameInput('prefix', event.target.value, (event.nativeEvent as InputEvent).isComposing))} onCompositionEnd={event => setEditStudentPrefix(filterPersonNameInput('prefix', event.currentTarget.value))} onKeyDown={event => preventInvalidPersonNameKey('prefix', event)} maxLength={50}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900" />
              </label>
              <label className="space-y-1 font-bold text-slate-700 dark:text-slate-300">
                Suffix
                <input value={editStudentSuffix} onChange={event => setEditStudentSuffix(filterPersonNameInput('suffix', event.target.value, (event.nativeEvent as InputEvent).isComposing))} onCompositionEnd={event => setEditStudentSuffix(filterPersonNameInput('suffix', event.currentTarget.value))} onKeyDown={event => preventInvalidPersonNameKey('suffix', event)} maxLength={50}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900" />
              </label>
              <label className="space-y-1 font-bold text-slate-700 dark:text-slate-300">
                First Name *
                <input
                  required
                  value={editStudentFirstName}
                  onChange={event => setEditStudentFirstName(filterPersonNameInput('firstName', event.target.value, (event.nativeEvent as InputEvent).isComposing))} onCompositionEnd={event => setEditStudentFirstName(filterPersonNameInput('firstName', event.currentTarget.value))} onKeyDown={event => preventInvalidPersonNameKey('firstName', event)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900 text-slate-800 dark:text-slate-100 font-medium"
                />
                {nameFieldError('firstName', editStudentFirstName) && <span role="alert" className="block text-[10px] font-medium text-rose-600 dark:text-rose-300">{nameFieldError('firstName', editStudentFirstName)}</span>}
                {serverFieldError(editStudentFieldErrors, 'firstName', 'err-edit-firstName')}
              </label>
              <label className="space-y-1 font-bold text-slate-700 dark:text-slate-300">
                Last Name *
                <input
                  required
                  value={editStudentLastName}
                  onChange={event => setEditStudentLastName(filterPersonNameInput('lastName', event.target.value, (event.nativeEvent as InputEvent).isComposing))} onCompositionEnd={event => setEditStudentLastName(filterPersonNameInput('lastName', event.currentTarget.value))} onKeyDown={event => preventInvalidPersonNameKey('lastName', event)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900 text-slate-800 dark:text-slate-100 font-medium"
                />
                {nameFieldError('lastName', editStudentLastName) && <span role="alert" className="block text-[10px] font-medium text-rose-600 dark:text-rose-300">{nameFieldError('lastName', editStudentLastName)}</span>}
                {serverFieldError(editStudentFieldErrors, 'lastName', 'err-edit-lastName')}
              </label>
              <label className="space-y-1 font-bold text-slate-700 dark:text-slate-300 sm:col-span-2">
                Middle Name
                <input
                  value={editStudentMiddleName}
                  onChange={event => setEditStudentMiddleName(filterPersonNameInput('middleName', event.target.value, (event.nativeEvent as InputEvent).isComposing))} onCompositionEnd={event => setEditStudentMiddleName(filterPersonNameInput('middleName', event.currentTarget.value))} onKeyDown={event => preventInvalidPersonNameKey('middleName', event)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900 text-slate-800 dark:text-slate-100 font-medium"
                />
                {nameFieldError('middleName', editStudentMiddleName) && <span role="alert" className="block text-[10px] font-medium text-rose-600 dark:text-rose-300">{nameFieldError('middleName', editStudentMiddleName)}</span>}
                {serverFieldError(editStudentFieldErrors, 'middleName', 'err-edit-middleName')}
              </label>
              </fieldset>
              {editingStudent.accountActivated && (
                <p className="sm:col-span-2 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                  The Student changes their name from their own profile.
                </p>
              )}
              <label className="space-y-1 font-bold text-slate-700 dark:text-slate-300 sm:col-span-2">
                Institutional Email *
                <span className="flex items-center gap-2">
                <input
                  required
                  type="text"
                  inputMode="email"
                  value={editStudentEmail}
                  onChange={event => setEditStudentEmail(event.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900 text-slate-800 dark:text-slate-100 font-medium"
                />
                {!editStudentEmail.includes('@') && <span className="text-xs font-bold text-clinical-600 dark:text-clinical-400 whitespace-nowrap">@bicol-u.edu.ph</span>}
                </span>
                {serverFieldError(editStudentFieldErrors, 'email', 'err-edit-email')}
              </label>
              <label className="space-y-1 font-bold text-slate-700 dark:text-slate-300">
                Year Level *
                <select
                  value={editStudentYearLevel}
                  onChange={event => setEditStudentYearLevel(Number(event.target.value))}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900 text-slate-800 dark:text-slate-100 font-medium cursor-pointer"
                >
                  <option value={1}>Year 1</option>
                  <option value={2}>Year 2</option>
                  <option value={3}>Year 3</option>
                  <option value={4}>Year 4</option>
                  <option value={5}>Year 5</option>
                  <option value={6}>Year 6</option>
                </select>
                {serverFieldError(editStudentFieldErrors, 'yearLevel', 'err-edit-yearLevel')}
              </label>
            </div>

            {editStudentEmail.includes('@') && !isOfficialBicolEmail(editStudentEmail) && <p role="alert" className="text-xs font-medium text-rose-600 dark:text-rose-300">Use an official @bicol-u.edu.ph email address.</p>}
            {editStudentError && (
              <div role="alert" className="flex items-start gap-3 rounded-xl border p-3 text-xs border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{editStudentError}</span>
              </div>
            )}

            <div className="pt-2 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setEditingStudent(null);
                  setEditStudentError(null);
                }}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isUpdatingStudent}
                className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold shadow-md shadow-emerald-600/20 disabled:opacity-50 cursor-pointer"
              >
                {isUpdatingStudent ? 'Saving Student...' : 'Save Student'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* Modal: Edit Class Section Details */}
      {editingClass && (
        <Modal
          isOpen={!!editingClass}
          onClose={() => {
            setEditingClass(null);
            setEditError(null);
          }}
          title="Edit Class Section Details"
        >
          <form onSubmit={handleUpdateClass} className="space-y-4 text-xs">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Course Code *</label>
                <input
                  type="text"
                  required
                  list="course-catalog-codes-edit" maxLength={50}
                  readOnly={editTermLocked}
                  value={editCourseCode}
                  onChange={(e) => {
                    const code = e.target.value.toUpperCase();
                    setEditCourseCode(code);
                    const found = courses.find(c => c.courseCode.toLowerCase() === code.trim().toLowerCase());
                    const foundComponents = found ? componentsFromUnits(found.lectureUnits, found.labUnits) : null;
                    if (found && foundComponents) {
                      setEditComponents(foundComponents);
                      setEditLectureUnits(String(found.lectureUnits ?? 0));
                      setEditLabUnits(String(found.labUnits ?? 0));
                    }
                  }}
                  placeholder="e.g. 201"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900 text-slate-800 dark:text-slate-100 font-medium read-only:opacity-60"
                />
                <datalist id="course-catalog-codes-edit">
                  {courses.map(c => (
                    <option key={c.id} value={c.courseCode}>{c.name}</option>
                  ))}
                </datalist>
              </div>
              <div>
                <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Course Title (this class only) *</label>
                <input
                  type="text"
                  required
                  value={editCourseName}
                  onChange={(e) => setEditCourseName(e.target.value)} maxLength={255}
                  placeholder="e.g. Dental Subject 1"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900 text-slate-800 dark:text-slate-100 font-medium"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Section / Block *</label>
                <input
                  type="text"
                  required
                  maxLength={50} value={editBlock}
                  onChange={(e) => setEditBlock(e.target.value.toUpperCase())}
                  placeholder="Section 4-A"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900 text-slate-800 dark:text-slate-100 font-medium"
                />
              </div>
              <div>
                <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Year Level *</label>
                <select
                  value={editYearLevel}
                  onChange={(e) => setEditYearLevel(Number(e.target.value))}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900 text-slate-800 dark:text-slate-100 font-medium cursor-pointer"
                >
                  <option value={1}>Year 1</option>
                  <option value={2}>Year 2</option>
                  <option value={3}>Year 3</option>
                  <option value={4}>Year 4</option>
                  <option value={5}>Year 5</option>
                  <option value={6}>Year 6</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Semester *</label>
                <select
                  value={editSemester}
                  disabled
                  onChange={(e) => setEditSemester(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900 text-slate-800 dark:text-slate-100 font-medium cursor-pointer"
                >
                  <option value="1ST">1st Semester</option>
                  <option value="2ND">2nd Semester</option>
                  <option value="SUMMER">Summer</option>
                </select>
              </div>
              <div>
                <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">School Year</label>
                <input
                  type="text"
                  readOnly
                  value={formatSchoolYear(editSchoolYear)}
                  title="Classes can only be edited in the current school year."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 font-medium"
                />
              </div>
            </div>
            <p className="text-[10px] text-slate-500 dark:text-slate-400 -mt-2">
              Semester and school year stay fixed. The course title you enter shows only for your class.
            </p>

            {/* Course components and units: same choices as Create Class */}
            <div className={`rounded-xl border p-3 space-y-2.5 ${editCodeIsNew && editCodeChanged ? 'border-amber-200 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/30' : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/50'}`}>
              <span className="font-bold text-slate-700 dark:text-slate-300 block">Course Components *</span>
              <div role="radiogroup" aria-label="Course components" className="grid grid-cols-3 gap-2">
                {([
                  ['both', 'Lecture & Lab'],
                  ['lecture', 'Lecture only'],
                  ['lab', 'Lab only'],
                ] as const).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={editComponents === value}
                    disabled={editUnitsLocked}
                    onClick={() => setEditComponents(value)}
                    className={`px-2.5 py-2 rounded-xl border text-xs font-bold disabled:cursor-not-allowed ${editComponents === value ? 'border-emerald-500 bg-emerald-600 text-white' : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 disabled:opacity-50'}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-3">
                {editComponents !== 'lab' && (
                  <label className="font-bold text-slate-700 dark:text-slate-300 block">
                    Lecture Units *
                    <input type="number" min={0.5} max={20} step={0.5} readOnly={editUnitsLocked} value={editLectureUnits} onChange={(e) => setEditLectureUnits(e.target.value)}
                      className="mt-1 w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 font-medium read-only:opacity-60" />
                  </label>
                )}
                {editComponents !== 'lecture' && (
                  <label className="font-bold text-slate-700 dark:text-slate-300 block">
                    Laboratory Units *
                    <input type="number" min={0.5} max={20} step={0.5} readOnly={editUnitsLocked} value={editLabUnits} onChange={(e) => setEditLabUnits(e.target.value)}
                      className="mt-1 w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 font-medium read-only:opacity-60" />
                  </label>
                )}
              </div>
              <p className="text-[10px] text-slate-500 dark:text-slate-400">
                {editCodeIsNew && editCodeChanged
                  ? 'New course code: these components and units are saved to the shared course catalog.'
                  : editUnitsLocked
                    ? (editTermLocked
                      ? 'Scores or grades are recorded for this class, so its components and units can no longer change.'
                      : 'Components and units belong to the shared course and can be changed only by the Faculty member who created it.')
                    : 'Changing components or units updates the shared course for every class that uses this code.'}
              </p>
            </div>

            {editVisibleComponents !== 'lab' && (
            <>
            {/* Lecture Venue & Schedule */}
            <div className="p-3.5 bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 rounded-2xl space-y-3">
              <div className="flex items-center justify-between">
                <span className="font-bold text-slate-800 dark:text-slate-100 flex items-center gap-1.5 text-xs">
                  <span className="w-2 h-2 rounded-full bg-emerald-500"></span>
                  Lecture Venue & Schedule
                </span>
                {editLecDays.length > 0 && editLecRoom && (
                  <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5 rounded-md">
                    {editLecDays.length} lecture meeting(s)
                  </span>
                )}
              </div>

              <RoomSelector
                id="edit-lec-room"
                label="Lecture Room Venue"
                value={editLecRoom}
                onChange={(r) => {
                  setEditLecRoom(r);
                  setEditLecDayTimes(value => Object.fromEntries(Object.entries(value).map(([day, times]) => [day, { ...times, room: r }])));
                  setEditError(null);
                }}
                placeholder="Choose Lecture room"
              />
              <RetiredRoomWarning rooms={rooms} names={[editLecRoom, ...Object.values(editLecDayTimes).map(t => t.room)]} />

              <div>
                <span className="font-semibold text-slate-600 dark:text-slate-400 block mb-1 text-[11px]">
                  Lecture Day(s)
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {SCHEDULE_DAYS.map(day => {
                    const isSelected = editLecDays.includes(day);
                    return (
                      <button
                        key={`edit-lec-${day}`}
                        type="button"
                        onClick={() => {
                          setEditLecDays(prev =>
                            isSelected ? prev.filter(d => d !== day) : [...prev, day]
                          );
                        }}
                        className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                          isSelected
                            ? 'bg-emerald-600 text-white shadow-xs'
                            : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:border-slate-400'
                        }`}
                      >
                        {day}
                      </button>
                    );
                  })}
                </div>
                <div className="flex items-center gap-2 mt-1.5 text-[10px]">
                  <span className="text-slate-500 dark:text-slate-400 font-semibold">Presets:</span>
                  {SCHEDULE_PRESETS.map(preset => (
                    <button
                      key={`edit-lec-preset-${preset.label}`}
                      type="button"
                      onClick={() => setEditLecDays(preset.days)}
                      className="text-emerald-600 dark:text-emerald-400 font-bold hover:underline cursor-pointer"
                    >
                      {preset.label}
                    </button>
                  ))}
                  {editLecDays.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setEditLecDays([])}
                      className="text-slate-500 dark:text-slate-400 hover:text-rose-500 font-semibold ml-auto cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>

              <MeetingTimes component="Lecture" days={editLecDays} value={editLecDayTimes} defaultStart={editLecStartTime} defaultEnd={editLecEndTime} onChange={setEditLecDayTimes} />
            </div>
            </>
            )}

            {editVisibleComponents !== 'lecture' && (
            <>
            {/* Laboratory Venue & Schedule */}
            <div className="p-3.5 bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 rounded-2xl space-y-3">
              <div className="flex items-center justify-between">
                <span className="font-bold text-slate-800 dark:text-slate-100 flex items-center gap-1.5 text-xs">
                  <span className="w-2 h-2 rounded-full bg-blue-500"></span>
                  Laboratory Venue & Schedule (Optional)
                </span>
                {editLabDays.length > 0 && editLabRoom && (
                  <span className="text-[10px] font-semibold text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/40 px-2 py-0.5 rounded-md">
                    {editLabDays.length} laboratory meeting(s)
                  </span>
                )}
              </div>

              <RoomSelector
                id="edit-lab-room"
                label="Laboratory Room Venue"
                value={editLabRoom}
                onChange={(r) => {
                  setEditLabRoom(r);
                  setEditLabDayTimes(value => Object.fromEntries(Object.entries(value).map(([day, times]) => [day, { ...times, room: r }])));
                  setEditError(null);
                }}
                placeholder="Choose Laboratory room (optional)"
              />
              <RetiredRoomWarning rooms={rooms} names={[editLabRoom, ...Object.values(editLabDayTimes).map(t => t.room)]} />

              <div>
                <span className="font-semibold text-slate-600 dark:text-slate-400 block mb-1 text-[11px]">
                  Laboratory Day(s)
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {SCHEDULE_DAYS.map(day => {
                    const isSelected = editLabDays.includes(day);
                    return (
                      <button
                        key={`edit-lab-${day}`}
                        type="button"
                        onClick={() => {
                          setEditLabDays(prev =>
                            isSelected ? prev.filter(d => d !== day) : [...prev, day]
                          );
                        }}
                        className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                          isSelected
                            ? 'bg-blue-600 text-white shadow-xs'
                            : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:border-slate-400'
                        }`}
                      >
                        {day}
                      </button>
                    );
                  })}
                </div>
                <div className="flex items-center gap-2 mt-1.5 text-[10px]">
                  <span className="text-slate-500 dark:text-slate-400 font-semibold">Presets:</span>
                  {SCHEDULE_PRESETS.map(preset => (
                    <button
                      key={`edit-lab-preset-${preset.label}`}
                      type="button"
                      onClick={() => setEditLabDays(preset.days)}
                      className="text-blue-600 dark:text-blue-400 font-bold hover:underline cursor-pointer"
                    >
                      {preset.label}
                    </button>
                  ))}
                  {editLabDays.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setEditLabDays([])}
                      className="text-slate-500 dark:text-slate-400 hover:text-rose-500 font-semibold ml-auto cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>

              <MeetingTimes component="Laboratory" days={editLabDays} value={editLabDayTimes} defaultStart={editLabStartTime} defaultEnd={editLabEndTime} onChange={setEditLabDayTimes} />
            </div>
            </>
            )}

            {editingClass && !isViewOnlyClass(editingClass) && <AutoSessionsPanel csId={editingClass.csId} />}

            {editError && (
              <div className="flex items-start gap-3 rounded-xl border p-3 text-xs border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200 animate-fade-in">
                <Info className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{editError}</span>
              </div>
            )}

            <div className="pt-2 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setEditingClass(null);
                  setEditError(null);
                }}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isUpdatingClass}
                className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold shadow-md shadow-emerald-600/20 disabled:opacity-50 cursor-pointer"
              >
                {isUpdatingClass ? 'Saving changes...' : 'Save changes'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      <OverlapConfirmModal
        forClass
        overlaps={classOverlap?.overlaps ?? null}
        busy={isSubmittingClass || isUpdatingClass}
        onCancel={() => setClassOverlap(null)}
        onConfirm={() => void (classOverlap?.mode === 'edit' ? handleUpdateClass(null, true) : handleCreateClass(null, true))}
      />

      {/* ATT-008: copies OverlapConfirmModal (Go back focused, accent Save). */}
      <Modal isOpen={autoChange !== null} onClose={() => setAutoChange(null)} title="Change upcoming sessions?" size="sm">
        {autoChange && (
          <div className="space-y-4" data-testid="auto-sessions-change">
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">This changes {autoChange.count} upcoming sessions.</p>
            <div className="flex justify-end gap-2">
              <button type="button" ref={autoGoBackRef} autoFocus disabled={isUpdatingClass} onClick={() => setAutoChange(null)} className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-bold text-slate-700 disabled:opacity-50 dark:bg-slate-800 dark:text-slate-200">Go back</button>
              <button type="button" disabled={isUpdatingClass} onClick={() => void handleUpdateClass(null, autoChange.confirmOverlap, true)} className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white shadow-md shadow-emerald-600/20 disabled:opacity-50">Save</button>
            </div>
          </div>
        )}
      </Modal>

      {/* Modal: Import a class and its roster from a file */}
      {isClassRosterImportOpen && (
        <RosterImportModal
          key="class-roster-import"
          isOpen={isClassRosterImportOpen}
          onClose={() => setIsClassRosterImportOpen(false)}
          classes={classes}
          defaultClassId={selectedClassFilterId !== 'all' ? Number(selectedClassFilterId) : (classes.find(c => !isHistoricalClass(c))?.csId || 0)}
          currentSchoolYear={newSchoolYear}
          existingStudents={studentsList}
          courses={courses}
          academicTerms={academicTerms}
          onSuccess={fetchData}
        />
      )}

      {/* Modal: Import student rows into the selected class */}
      {isStudentsImportOpen && (
        <RosterImportModal
          key="students-only-import"
          isOpen={isStudentsImportOpen}
          onClose={() => setIsStudentsImportOpen(false)}
          classes={classes}
          defaultClassId={selectedClass?.csId || targetEnrollCsId || 0}
          studentsOnly
          currentSchoolYear={newSchoolYear}
          existingStudents={studentsList}
          courses={courses}
          academicTerms={academicTerms}
          onSuccess={fetchData}
        />
      )}

    </div>
  );
};
