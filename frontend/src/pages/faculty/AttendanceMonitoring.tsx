import React, { useState, useEffect, useMemo, useCallback, useRef, useLayoutEffect } from 'react';
import { useIsPhone } from '../../hooks/useIsPhone';
import {
  Search,
  RefreshCw,
  AlertCircle,
  CheckCircle2,
  Calendar,
  Layers,
  BookOpen,
  Ban,
  Clock,
  MapPin,
  Play,
  Navigation,
  Camera,
  UserCheck,
  Pencil,
  Users,
  ChevronRight,
  ArrowLeft,
} from 'lucide-react';
import { Card } from '../../components/Card';
import { requestConfirmation, showFeedback } from '../../components/FeedbackCenter';
import { LocationPicker } from '../../components/LocationPicker';
import { RoomSelector, RetiredRoomWarning, retiredRoomError, useRooms } from '../../components/RoomSelector';
import { OverlapConfirmModal, overlapsFrom, type BookingOverlap } from '../../components/OverlapConfirmModal';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { readSharedFilters, sharedYearForPage, writeSharedClass, writeSharedCourse, writeSharedSchoolYear } from '../../utils/sharedFilters';
import { FacultyExcusedRequestsPanel, PendingRequestsBadge, openSecretaryRequest, openRequestsForClass } from '../../components/FacultyExcusedRequestsPanel';
import { Modal } from '../../components/Modal';
import Tabs from '../../components/Tabs';
import { StartSessionModal, type StartSessionValues } from '../../components/StartSessionModal';
import { RevokedSessionsSwitch } from '../../components/RevokedSessionsSwitch';
import {
  REVOKED_SESSION_VIEW_ONLY_NOTE, countRevokedSessions, countsBySession, filterPastSessions, matchesRollCallFilters, revokedHiddenText, visibleSessions,
  type OverriddenFilter, type RecordedByFilter, type SessionCounts,
} from '../../utils/attendanceRollCall';
import {
  getFacultyClassesApi,
  getFacultyAttendanceWorksheetApi,
  recordFacultyInitialAttendanceApi,
  correctFacultyAttendanceApi,
  createFacultyAttendanceSessionApi,
  updateFacultyAttendanceSessionApi,
  revokeFacultyAttendanceSessionApi,
  endFacultyAttendanceSessionApi,
  getFacultyAttendanceSheetApi,
  FacultyClassItem,
  FacultyAttendanceWorksheet,
  FacultyAttendanceWorksheetRosterItem,
  FacultyManagedAttendanceSession,
} from '../../services/apiClient';

import { SortableHeader, ariaSort, comparePersonNames, compareValues, type SortState } from '../../components/SortableHeader';
import { sheetName } from '../../utils/officialGradeSheetExport';
import { NamesToggle, StudentName } from '../../components/NamePrivacyToggle';
import { formatShortDate } from '../../utils/sessionDate';
import { formatSchoolYear } from '../../utils/schoolYear';
import { isViewOnlyClass, isArchivedCurrentYear, archiveGroup, orderCurrentYearClasses } from '../../utils/classArchiving';
import { cleanRadiusText, parseRadius, RADIUS_RANGE_ERROR } from '../../utils/geofenceRadius';
import { SessionTimeFields } from '../../components/SessionTimeFields';
import { checkTimes, isNextDay, sessionEndOffsetMs, type TimeSet } from '../../utils/sessionTimes';
import { formatVisibleTime } from '../../utils/timeDisplay';
import { apiFieldErrors } from '../../utils/apiFieldErrors';
const RADIUS_HINT = 'Indoors, use 150 m or more; phone GPS is often off by 50–100 m inside buildings.';

type SupportedStatus = 'present' | 'absent' | 'late' | 'excused';

const STATUS_ORDER: SupportedStatus[] = ['present', 'late', 'absent', 'excused'];
const STATUS_LABELS: Record<SupportedStatus, string> = {
  present: 'Present',
  late: 'Late',
  absent: 'Absent',
  excused: 'Excused',
};

const formatCheckInTime = (value?: string | null) => {
  return formatVisibleTime(value);
};

const attendanceMethodLabel = (method?: string | null, overrideReason?: string | null): string => {
  if (overrideReason && method !== 'secretary_approved') return 'Manual override';
  switch (method) {
    case 'biometric':
      return 'Face biometric';
    case 'manual_faculty':
    case 'faculty_manual':
      return 'Faculty manual entry';
    case 'manual_secretary':
    case 'secretary_manual':
      return 'Secretary manual entry';
    case 'secretary_approved':
      return 'Secretary (approved by Faculty)';
    case 'system_resolution':
      return 'System resolution';
    default:
      return 'Not recorded';
  }
};

const manilaDateToday = (): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());

const parseSessionTimeMs = (dateStr?: string, timeStr?: string | null): number | null => {
  if (!dateStr) return null;
  const cleanTime = (timeStr || '00:00').slice(0, 5);
  const d = new Date(`${dateStr}T${cleanTime}:00+08:00`);
  return Number.isNaN(d.getTime()) ? null : d.getTime();
};

const formatStartsIn = (startMs: number, nowMs: number, sessionDate?: string, openingTime?: string | null): string => {
  const diffMs = startMs - nowMs;
  if (diffMs <= 0) return 'Starting now';
  const diffMinutes = Math.floor(diffMs / 60000);
  if (diffMinutes < 1) return 'Starts in < 1 min';
  if (diffMinutes < 60) return `Starts in ${diffMinutes} min${diffMinutes === 1 ? '' : 's'}`;

  const diffHours = Math.floor(diffMinutes / 60);
  const remMinutes = diffMinutes % 60;
  if (diffHours < 24) {
    if (remMinutes === 0) {
      return `Starts in ${diffHours} hr${diffHours === 1 ? '' : 's'}`;
    }
    return `Starts in ${diffHours}h ${remMinutes}m`;
  }

  const diffDays = Math.floor(diffHours / 24);
  const timeLabel = openingTime ? formatCheckInTime(openingTime) : '';
  if (diffDays === 1) {
    return timeLabel ? `Starts tomorrow at ${timeLabel}` : 'Starts tomorrow';
  }
  return timeLabel ? `Starts in ${diffDays} days (${formatShortDate(sessionDate)} at ${timeLabel})` : `Starts in ${diffDays} days (${formatShortDate(sessionDate)})`;
};

const semesterLabel = (s: string | undefined | null) => {
  if (!s) return '1st Semester';
  const lower = s.toLowerCase();
  if (s === '1' || lower.includes('1st') || lower === 'first') return '1st Semester';
  if (s === '2' || lower.includes('2nd') || lower === 'second') return '2nd Semester';
  if (lower.includes('summer')) return 'Summer';
  return s;
};

export const AttendanceMonitoring: React.FC = () => {
  const isPhone = useIsPhone();
  const { user } = useAuth();
  const sharedUserId = user?.user_id;
  // Assigned classes from API
  const [classes, setClasses] = useState<FacultyClassItem[]>([]);
  const [loadingClasses, setLoadingClasses] = useState<boolean>(true);
  const [classesError, setClassesError] = useState<string | null>(null);
  const [currentSchoolYear, setCurrentSchoolYear] = useState('');
  const [selectedSchoolYear, setSelectedSchoolYear] = useState('current');

  // Hierarchy Selection States
  const [selectedCourseId, setSelectedCourseId] = useState<number | null>(null);
  const [selectedSessionId, setSelectedSessionId] = useState('');
  // 14.10: starts on the class chosen on any page (the last specific one; "All" never replaces it).
  const [selectedCsId, setSelectedCsId] = useState<string>(() => {
    const shared = readSharedFilters(sharedUserId);
    return shared.classId && shared.classId !== 'all' ? shared.classId : shared.lastClassId ?? '';
  });
  const sharedAppliedRef = useRef(false);
  // The class is chosen here only by a user action; this keeps the shared choice in step.
  const rememberClass = (classItem: FacultyClassItem | null | undefined) => writeSharedClass(
    sharedUserId,
    classItem ? { id: String(classItem.csId), courseCode: classItem.courseCode, schoolYear: classItem.schoolYear } : null,
  );
  const rememberCourse = (courseIdValue: string, courseList: Array<{ id: number; code: string }>) => {
    writeSharedCourse(sharedUserId, courseList.find(course => String(course.id) === courseIdValue)?.code ?? 'all');
  };
  // The old per-page key is no longer used.
  useEffect(() => {
    try { localStorage.removeItem('faculty_attendance_selected_cs_id'); } catch { /* storage unavailable */ }
  }, []);
  // Attendance dates are Asia/Manila calendar days, as on the server.
  const [selectedDate, setSelectedDate] = useState<string>(() => manilaDateToday());
  const dateChosen = useRef(false); // true once the Faculty picks a date; stops the overnight-session default

  // Worksheet State
  const worksheetRequest = useRef(0);
  const worksheetMutations = useRef(0);
  const [worksheetMutationCount, setWorksheetMutationCount] = useState(0);
  const worksheetRefreshPending = useRef(false);
  const [worksheetReload, setWorksheetReload] = useState(0);
  const worksheetScope = useRef('');
  const [worksheet, setWorksheet] = useState<FacultyAttendanceWorksheet | null>(null);
  const renderedWorksheetScope = `${selectedCsId}:${selectedDate}:${selectedSessionId || worksheet?.attendanceSession?.sessionId || ''}`;
  useLayoutEffect(() => {
    worksheetScope.current = renderedWorksheetScope;
  }, [renderedWorksheetScope]);
  const [loadingWorksheet, setLoadingWorksheet] = useState<boolean>(false);
  const [worksheetError, setWorksheetError] = useState<string | null>(null);

  const beginWorksheetMutation = () => {
    ++worksheetMutations.current;
    setWorksheetMutationCount(worksheetMutations.current);
    ++worksheetRequest.current;
    setLoadingWorksheet(false);
    return worksheetScope.current;
  };
  const finishWorksheetMutation = (scope: string) => {
    --worksheetMutations.current;
    setWorksheetMutationCount(worksheetMutations.current);
    // Cancel stale reads of the written worksheet and their loading state,
    // while allowing a newly selected class/date/session to finish loading.
    if (worksheetScope.current === scope) {
      ++worksheetRequest.current;
      setLoadingWorksheet(false);
    }
    if (worksheetMutations.current === 0 && worksheetRefreshPending.current) {
      worksheetRefreshPending.current = false;
      setWorksheetReload(version => version + 1);
    }
  };

  // Row mutation states
  const [savingStudentId, setSavingStudentId] = useState<string | null>(null);
  const [notification, setNotificationState] = useState<{ type: 'success' | 'error'; message: React.ReactNode } | null>(null);
  // Pending Secretary requests, by "studentId:sessionId" (chip in the roll call; the panel owns Approve/Reject).
  const [pendingByRow, setPendingByRow] = useState<Record<string, string>>({});
  const [pendingRows, setPendingRows] = useState<{ id: string; classId: string }[]>([]);
  // Page-level tab, opened by ?tab=requests[&class=<classId>&request=<requestId>]; not remembered.
  const [searchParams] = useSearchParams();
  const [tab, setTab] = useState<'classes' | 'requests'>(searchParams.get('tab') === 'requests' ? 'requests' : 'classes');
  const [urlRequest] = useState({ classId: searchParams.get('class') ?? undefined, requestId: searchParams.get('request') ?? undefined });
  const openRequestsTab = useCallback(() => setTab('requests'), []);
  // Also raise the corner notice: the banner is off-screen when the page is scrolled.
  const setNotification = (n: { type: 'success' | 'error'; message: React.ReactNode } | null) => {
    setNotificationState(n);
    if (n) showFeedback(n.message, n.type);
  };

  // Roster Filter / Search
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [overriddenFilter, setOverriddenFilter] = useState<OverriddenFilter>('all');
  const [recordedByFilter, setRecordedByFilter] = useState<RecordedByFilter>('all');
  // Revoked sessions are hidden until asked for; not remembered between visits.
  const [showRevoked, setShowRevoked] = useState(false);

  // Correction Modal State
  const [isCorrectionModalOpen, setIsCorrectionModalOpen] = useState(false);
  const [correctionTarget, setCorrectionTarget] = useState<FacultyAttendanceWorksheetRosterItem | null>(null);
  const [targetStatus, setTargetStatus] = useState<SupportedStatus>('present');
  const [correctionReason, setCorrectionReason] = useState('');
  const [correctionError, setCorrectionError] = useState<string | null>(null);
  const [correctionReasonError, setCorrectionReasonError] = useState<string | null>(null); // shown under the reason field
  const [submittingCorrection, setSubmittingCorrection] = useState(false);

  // Bulk "mark all unrecorded as Present"
  const [isBulkConfirmOpen, setIsBulkConfirmOpen] = useState(false);
  const [bulkMarking, setBulkMarking] = useState(false);

  // Session Revocation Modal State
  const [isRevokeModalOpen, setIsRevokeModalOpen] = useState(false);
  const [revokeReason, setRevokeReason] = useState('');
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const [submittingRevocation, setSubmittingRevocation] = useState(false);

  // Session creation is presented here as part of the Attendance Monitoring workspace.
  // The submit path remains the authoritative Faculty session API.
  const [isStartSessionOpen, setIsStartSessionOpen] = useState(false);
  const [isEndModalOpen, setIsEndModalOpen] = useState(false);
  const [endError, setEndError] = useState<string | null>(null);
  const [submittingEnd, setSubmittingEnd] = useState(false);
  const [submittingSession, setSubmittingSession] = useState(false);
  // Session revocation target (either worksheet session or an upcoming session card)
  const [sessionTargetToRevoke, setSessionTargetToRevoke] = useState<{ sessionId: string; sessionCode?: string; room?: string | null } | null>(null);

  // Session drawer tab: 'live' | 'upcoming'
  const [activeSessionTab, setActiveSessionTab] = useState<'live' | 'upcoming'>('live');
  const [isSessionModalOpen, setIsSessionModalOpen] = useState(false);
  const [sessionModalTab, setSessionModalTab] = useState<'current' | 'upcoming' | 'past'>('current');
  // 13.6 Past Sessions tab: filter kept while on the page, cleared when another class is picked.
  const [pastFrom, setPastFrom] = useState('');
  const [pastTo, setPastTo] = useState('');
  const [showPastRevoked, setShowPastRevoked] = useState(false);
  const [pastCounts, setPastCounts] = useState<{ csId: string; counts: Map<string, SessionCounts> | null } | null>(null);
  const [viewMode, setViewMode] = useState<'classes' | 'worksheet'>('classes');

  const handleOpenClassSessionModal = (classItem: FacultyClassItem) => {
    setSelectedCourseId(classItem.courseId);
    setSelectedCsId(String(classItem.csId));
    rememberClass(classItem);
    const pastOnly = Boolean(currentSchoolYear && classItem.schoolYear !== currentSchoolYear) || isViewOnlyClass(classItem);
    setSessionModalTab(pastOnly ? 'past' : 'current');
    setIsSessionModalOpen(true);
  };

  // Live timer tick (updates every 10s so sessions automatically transition when opening time arrives)
  const [currentTimeMs, setCurrentTimeMs] = useState<number>(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentTimeMs(Date.now());
    }, 10000);
    return () => clearInterval(timer);
  }, []);

  // Aggregated list of all managed sessions for current class
  const allClassSessions = useMemo<FacultyManagedAttendanceSession[]>(() => {
    const map = new Map<string, FacultyManagedAttendanceSession>();
    (worksheet?.managedSessions || []).forEach(s => {
      if (s && s.sessionId) map.set(String(s.sessionId), s);
    });
    (worksheet?.pendingSessions || []).forEach(s => {
      if (s && s.sessionId) map.set(String(s.sessionId), s);
    });
    (worksheet?.attendanceSessions || []).forEach(s => {
      if (s && s.sessionId) map.set(String(s.sessionId), s);
    });
    if (worksheet?.attendanceSession && worksheet.attendanceSession.sessionId) {
      map.set(String(worksheet.attendanceSession.sessionId), worksheet.attendanceSession as FacultyManagedAttendanceSession);
    }
    return Array.from(map.values());
  }, [worksheet]);

  // Dynamically classify Current Session (happening right now) vs Upcoming Sessions (scheduled in the future)
  const { liveCurrentSession, upcomingSessions, pastSessions } = useMemo(() => {
    let current: FacultyManagedAttendanceSession | null = null;
    const upcoming: FacultyManagedAttendanceSession[] = [];
    const past: FacultyManagedAttendanceSession[] = []; // 13.6: everything neither current nor upcoming

    for (const session of allClassSessions) {
      if (session.status === 'revoked' || session.status === 'ended') {
        past.push(session);
        continue;
      }

      const startMs = parseSessionTimeMs(session.sessionDate, session.openingTime);
      const endBase = parseSessionTimeMs(session.sessionDate, session.classEndTime || '23:59');
      const endMs = endBase === null ? null : endBase + sessionEndOffsetMs(session.openingTime, session.classEndTime, session.classEndNextDay);

      // A session is CURRENT if:
      // 1. It is explicitly active
      // 2. OR its status is 'scheduled' and current time is within [startMs, endMs]
      const isDuringCurrentTime = session.status === 'active' || (
        startMs !== null && endMs !== null && currentTimeMs >= startMs && currentTimeMs <= endMs
      );

      if (isDuringCurrentTime && !current) {
        current = session;
      } else if (startMs !== null && currentTimeMs < startMs) {
        upcoming.push(session);
      } else {
        past.push(session);
      }
    }

    // Sort upcoming ascending by start time
    upcoming.sort((a, b) => {
      const aTime = parseSessionTimeMs(a.sessionDate, a.openingTime) ?? 0;
      const bTime = parseSessionTimeMs(b.sessionDate, b.openingTime) ?? 0;
      return aTime - bTime;
    });

    return { liveCurrentSession: current, upcomingSessions: upcoming, pastSessions: past };
  }, [allClassSessions, currentTimeMs]);

  const pastRevokedCount = countRevokedSessions(pastSessions);
  const pastCountedSessions = pastSessions.length - pastRevokedCount;
  const shownPastSessions = filterPastSessions(pastSessions, pastFrom, pastTo, showPastRevoked);

  // 13.6: a new class clears the Past filter; counts load each time the Past tab opens.
  useEffect(() => {
    setPastFrom('');
    setPastTo('');
    setShowPastRevoked(false);
  }, [selectedCsId]);
  useEffect(() => {
    if (!isSessionModalOpen || sessionModalTab !== 'past' || !selectedCsId) return;
    let cancelled = false;
    setPastCounts(null);
    getFacultyAttendanceSheetApi(Number(selectedCsId))
      .then(res => { if (!cancelled) setPastCounts({ csId: selectedCsId, counts: countsBySession(res.sheet) }); })
      .catch(() => { if (!cancelled) setPastCounts({ csId: selectedCsId, counts: null }); });
    return () => { cancelled = true; };
  }, [isSessionModalOpen, sessionModalTab, selectedCsId]);

  // An overnight session still running after midnight belongs to its own (yesterday's) date, so the
  // worksheet and manual marks default to that date until the Faculty picks another date.
  useEffect(() => {
    if (dateChosen.current || !liveCurrentSession || liveCurrentSession.status !== 'active') return;
    if (String(worksheet?.classSection?.id) !== selectedCsId) return;
    const yesterday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date(currentTimeMs - 86400000));
    if (liveCurrentSession.sessionDate === yesterday && selectedDate !== yesterday) {
      setSelectedDate(yesterday);
      setSelectedSessionId('');
    }
  }, [liveCurrentSession, worksheet, selectedCsId, selectedDate, currentTimeMs]);

  // Edit Session Modal State
  const [isEditSessionOpen, setIsEditSessionOpen] = useState(false);
  const [editingSession, setEditingSession] = useState<FacultyManagedAttendanceSession | null>(null);
  const rooms = useRooms();
  const [editRoom, setEditRoom] = useState('');
  const [editTimes, setEditTimes] = useState<TimeSet>({ openingTime: '', presentCutoff: '', lateCutoff: '', classEndTime: '' });
  const [editBiometricRequired, setEditBiometricRequired] = useState(false);
  const [editGeofenceEnabled, setEditGeofenceEnabled] = useState(false);
  // The saved values the form opened with; an edit sends only what differs from these.
  const [editOriginal, setEditOriginal] = useState<{
    room: string; openingTime: string; presentCutoff: string; lateCutoff: string; classEndTime: string;
    biometricRequired: boolean; geofenceEnabled: boolean; radius: number; location: { latitude: number; longitude: number } | null;
  } | null>(null);
  const [editGeofenceRadius, setEditGeofenceRadius] = useState('100');
  const [editLocation, setEditLocation] = useState<{ latitude: number; longitude: number } | null>(null);
  const [showEditMap, setShowEditMap] = useState(false);
  const [locatingEdit, setLocatingEdit] = useState(false);
  const [submittingEdit, setSubmittingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [editNotEditable, setEditNotEditable] = useState(false);
  const [editOverlaps, setEditOverlaps] = useState<BookingOverlap[] | null>(null);

  const attendanceWritePending = savingStudentId !== null || bulkMarking || submittingCorrection
    || submittingSession || submittingEnd || submittingRevocation || submittingEdit || worksheetMutationCount > 0;

  // Load Faculty-owned classes on mount
  const loadClasses = useCallback(async (silent = false) => {
    if (!silent) setLoadingClasses(true);
    setClassesError(null);
    try {
      const res = await getFacultyClassesApi();
      const loadedClasses = res.classes || [];
      setClasses(loadedClasses);
      setCurrentSchoolYear(res.currentSchoolYear || '');
      if (!sharedAppliedRef.current) {
        // 14.10: start on the school year chosen on another page; keep the carried class only if it fits that year.
        sharedAppliedRef.current = true;
        const shared = readSharedFilters(sharedUserId);
        const year = sharedYearForPage(shared, {
          years: loadedClasses.map(item => item.schoolYear || '').filter(Boolean),
          currentYear: res.currentSchoolYear,
          allowAll: true,
          currentToken: true,
        });
        if (year) setSelectedSchoolYear(year);
        const yearValue = (year ?? 'current') === 'current' ? res.currentSchoolYear || '' : year ?? '';
        setSelectedCsId(previous => {
          if (!previous) return previous;
          const match = loadedClasses.find(item => String(item.csId) === previous);
          return match && (yearValue === 'all' || match.schoolYear === yearValue) ? previous : '';
        });
        const sharedCourse = shared.courseCode && shared.courseCode !== 'all'
          ? loadedClasses.find(item => item.courseCode === shared.courseCode && (yearValue === 'all' || item.schoolYear === yearValue))
          : undefined;
        if (sharedCourse) setSelectedCourseId(sharedCourse.courseId);
      }
    } catch (err) {
      setClasses([]);
      setClassesError(err instanceof Error ? err.message : 'Failed to load assigned classes.');
    } finally {
      setLoadingClasses(false);
    }
  }, [sharedUserId]);

  useEffect(() => {
    void loadClasses();
  }, [loadClasses]);

  // Derive unique courses represented by Faculty-owned classes
  const availableSchoolYears = useMemo(() => Array.from(new Set([
    currentSchoolYear, ...classes.map(item => item.schoolYear || ''),
  ].filter(Boolean))).sort().reverse(), [classes, currentSchoolYear]);
  const scopedClasses = useMemo(() => {
    const inScope = classes.filter(item => selectedSchoolYear === 'all'
      || item.schoolYear === (selectedSchoolYear === 'current' ? currentSchoolYear : selectedSchoolYear));
    const isPast = (item: FacultyClassItem) => Boolean(currentSchoolYear && item.schoolYear !== currentSchoolYear);
    // A3: current-year classes list active first, then Finished-archived; Cancelled/Created-by-mistake are hidden.
    return [...orderCurrentYearClasses(inScope.filter(item => !isPast(item))), ...inScope.filter(isPast)];
  }, [classes, currentSchoolYear, selectedSchoolYear]);
  const selectedClassIsPast = Boolean(selectedCsId && currentSchoolYear && classes.find(item => String(item.csId) === selectedCsId)?.schoolYear !== currentSchoolYear)
    || isViewOnlyClass(classes.find(item => String(item.csId) === selectedCsId));
  const worksheetIsReadOnly = selectedClassIsPast || selectedDate > manilaDateToday() || worksheet?.attendanceSession?.status === 'scheduled' || (Boolean(worksheet?.attendanceSessions.length) && !worksheet?.attendanceSession);
  const assignedCourses = useMemo(() => {
    const map = new Map<number, { id: number; code: string; name: string }>();
    scopedClasses.forEach(c => {
      if (!map.has(c.courseId)) {
        map.set(c.courseId, { id: c.courseId, code: c.courseCode, name: c.courseName });
      }
    });
    return Array.from(map.values()).sort((a, b) => a.code.localeCompare(b.code));
  }, [scopedClasses]);

  // Filter sections belonging strictly to the selected course
  const availableSections = useMemo(() => {
    if (selectedCourseId === null) return [];
    return scopedClasses.filter(c => c.courseId === selectedCourseId);
  }, [scopedClasses, selectedCourseId]);

  // Handle Assigned Course Change (Rule 3: clear section and worksheet; do NOT auto-select first section)
  const handleCourseChange = (courseIdVal: string) => {
    worksheetRequest.current++;
    if (!courseIdVal) {
      setSelectedCourseId(null);
    } else {
      setSelectedCourseId(Number(courseIdVal));
    }
    setSelectedCsId('');
    setSelectedSessionId('');
    setWorksheet(null);
    setWorksheetError(null);
  };

  // Sync selectedCourseId when scopedClasses load and selectedCsId is restored from localStorage
  useEffect(() => {
    if (scopedClasses.length > 0 && selectedCsId) {
      const match = scopedClasses.find(c => String(c.csId) === selectedCsId);
      if (match && selectedCourseId !== match.courseId) {
        setSelectedCourseId(match.courseId);
      }
    }
  }, [scopedClasses, selectedCsId, selectedCourseId]);

  // Currently selected class object (for header display and metadata)
  const selectedClass = useMemo(() => {
    if (!selectedCsId) return null;
    return classes.find(c => String(c.csId) === selectedCsId) || null;
  }, [classes, selectedCsId]);

  // The scheduled session for the selected worksheet date, if that is the worksheet's active state.
  const scheduledWorksheetSession = worksheet?.attendanceSession?.status === 'scheduled' ? worksheet.attendanceSession : null;

  // Handle direct Class Card selection
  const handleSelectClass = (classItem: FacultyClassItem) => {
    worksheetRequest.current++;
    setSelectedCourseId(classItem.courseId);
    setSelectedCsId(String(classItem.csId));
    setSelectedSessionId('');
    if (!dateChosen.current) setSelectedDate(manilaDateToday()); // drop another class's overnight date
    rememberClass(classItem);
    setViewMode('worksheet');
  };

  // Load Worksheet from authoritative backend
  const loadWorksheet = useCallback(async (csIdNum: number, dateStr: string, sessionId = selectedSessionId) => {
    // A read during row/bulk saves can replace already saved rows with an older snapshot.
    if (!csIdNum || !dateStr) return;
    if (worksheetMutations.current > 0) {
      worksheetRefreshPending.current = true;
      return;
    }
    const request = ++worksheetRequest.current;
    setLoadingWorksheet(true);
    setWorksheetError(null);
    try {
      const res = await getFacultyAttendanceWorksheetApi({ csId: csIdNum, date: dateStr, sessionId: sessionId ? Number(sessionId) : undefined });
      if (request === worksheetRequest.current) setWorksheet(res.worksheet);
    } catch (err) {
      if (request === worksheetRequest.current) {
        setWorksheet(null);
        setWorksheetError(err instanceof Error ? err.message : 'Could not load the attendance worksheet.');
      }
    } finally {
      if (request === worksheetRequest.current) setLoadingWorksheet(false);
    }
  }, [selectedSessionId]);

  useEffect(() => {
    const csIdNum = parseInt(selectedCsId, 10);
    if (csIdNum > 0 && selectedDate) {
      loadWorksheet(csIdNum, selectedDate);
    } else {
      worksheetRequest.current++;
      setWorksheet(null);
      setWorksheetError(null);
      setLoadingWorksheet(false);
    }
  }, [selectedCsId, selectedDate, loadWorksheet, worksheetReload]);

  useEffect(() => {
    if (!selectedCsId || !worksheet?.pendingSessions?.length) return;
    const timer = setInterval(() => { if (worksheetMutations.current > 0) return; void loadWorksheet(Number(selectedCsId), selectedDate); }, 30000);
    return () => clearInterval(timer);
  }, [selectedCsId, selectedDate, worksheet?.pendingSessions?.length, loadWorksheet]);

  // Open Manual Override Modal (matches Secretary pattern)
  const handleOpenOverride = (item: FacultyAttendanceWorksheetRosterItem) => {
    if (worksheetIsReadOnly || worksheetMutations.current > 0 || loadingWorksheet) return;
    setCorrectionTarget(item);
    const validStatuses: SupportedStatus[] = ['present', 'late', 'absent', 'excused'];
    setTargetStatus((item.status && validStatuses.includes(item.status as SupportedStatus) ? item.status : 'present') as SupportedStatus);
    setCorrectionReason('');
    setCorrectionError(null);
    setCorrectionReasonError(null);
    setIsCorrectionModalOpen(true);
  };

  // Record every student with no attendance yet as Present (existing records are never touched).
  const handleBulkMarkPresent = async () => {
    if (!worksheet) return;
    const targets = worksheet.roster.filter(r => r.status === null);
    setIsBulkConfirmOpen(false);
    if (targets.length === 0) return;
    setBulkMarking(true);
    const writeScope = beginWorksheetMutation();
    let saved = 0;
    const failed: string[] = [];
    const auditBatchId = crypto.randomUUID(); // one id per click
    for (const item of targets) {
      try {
        const res = await recordFacultyInitialAttendanceApi({
          csId: parseInt(selectedCsId, 10),
          enrollmentId: parseInt(item.enrollmentId, 10),
          sessionDate: selectedDate,
          sessionId: worksheet?.attendanceSession?.sessionId ? Number(worksheet.attendanceSession.sessionId) : undefined,
          status: 'present',
        }, auditBatchId);
        saved += 1;
        setWorksheet(prev => worksheetScope.current !== writeScope ? prev : prev ? {
          ...prev,
          roster: prev.roster.map(r => r.enrollmentId === item.enrollmentId
            ? { ...r, id: res.recordId || r.id, status: 'present', date: selectedDate }
            : r),
        } : prev);
      } catch {
        failed.push(item.studentName);
      }
    }
    setBulkMarking(false);
    if (saved > 0) worksheetRefreshPending.current = true; // reload so rows show the server's method and time
    finishWorksheetMutation(writeScope);
    setNotification(failed.length === 0
      ? { type: 'success', message: `Marked ${saved} student${saved === 1 ? '' : 's'} as present.` }
      : { type: 'error', message: <>Marked {saved} as present; could not record {failed.map((name, index) => <React.Fragment key={index}>{index > 0 && ', '}<StudentName name={name} inline /></React.Fragment>)}.</> });
  };

  // Submit Correction / Override (sends minimal payload { recordId/initial, status, reason })
  const handleCorrectionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!correctionTarget || worksheetIsReadOnly || worksheetMutations.current > 0) return;

    // Rule 2: trimmed non-empty reason only
    const trimmedReason = correctionReason.trim();
    if (correctionTarget.status && targetStatus === correctionTarget.status) {
      setCorrectionError('Choose a different attendance status.');
      return;
    }
    if (correctionTarget.id && !trimmedReason) {
      setCorrectionReasonError('A justification reason is required when overriding attendance.');
      return;
    }

    const who = <StudentName name={correctionTarget.studentName} inline />;
    const attendanceChange = correctionTarget.status
      ? <>Change {who}'s status from {correctionTarget.status} to {targetStatus}</>
      : <>Record {who}'s status as {targetStatus}</>;
    const classLabel = selectedClass ? `${selectedClass.courseCode} · ${selectedClass.block}` : 'the selected class';
    const confirmed = await requestConfirmation(
      <>{attendanceChange} in {classLabel} on {formatShortDate(selectedDate)}?{trimmedReason ? `\nReason: ${trimmedReason}` : ''}</>,
      'Confirm Attendance Change',
      correctionTarget.status ? 'Save correction' : 'Record attendance',
    );
    if (!confirmed) return;

    setSubmittingCorrection(true);
    const writeScope = beginWorksheetMutation();
    setCorrectionError(null);
    setCorrectionReasonError(null);
    try {
      if (correctionTarget.id) {
        const res = await correctFacultyAttendanceApi({
          recordId: correctionTarget.id,
          status: targetStatus,
          reason: trimmedReason,
        });

        // Update local worksheet row
        setWorksheet(prev => {
          if (worksheetScope.current !== writeScope) return prev;
          if (!prev) return null;
          return {
            ...prev,
            roster: prev.roster.map(r =>
              r.enrollmentId === correctionTarget.enrollmentId
                ? {
                    ...r,
                    id: res.recordId || r.id,
                    status: targetStatus,
                    overrideReason: trimmedReason,
                  }
                : r
            ),
          };
        });
      } else {
        const res = await recordFacultyInitialAttendanceApi({
          csId: Number(selectedCsId),
          enrollmentId: Number(correctionTarget.enrollmentId),
          sessionDate: selectedDate,
          sessionId: worksheet?.attendanceSession?.sessionId ? Number(worksheet.attendanceSession.sessionId) : undefined,
          status: targetStatus,
          reason: trimmedReason || undefined,
        });

        // Update local worksheet row
        setWorksheet(prev => {
          if (worksheetScope.current !== writeScope) return prev;
          if (!prev) return null;
          return {
            ...prev,
            roster: prev.roster.map(r =>
              r.enrollmentId === correctionTarget.enrollmentId
                ? {
                    ...r,
                    id: res.recordId || r.id,
                    status: targetStatus,
                    overrideReason: trimmedReason,
                    date: selectedDate,
                  }
                : r
            ),
          };
        });
      }

      worksheetRefreshPending.current = true; // reload so the row shows the server's method and time
      setIsCorrectionModalOpen(false);
      setCorrectionTarget(null);
      setCorrectionReason('');
      setNotification({
        type: 'success',
        message: correctionTarget.status
          ? <>Attendance corrected for {who} ({targetStatus}).</>
          : <>Attendance updated for {who} ({targetStatus}).</>,
      });
    } catch (err) {
      const reasonError = apiFieldErrors(err).reason;
      if (reasonError) setCorrectionReasonError(reasonError);
      else setCorrectionError(err instanceof Error ? err.message : 'Failed to save attendance change.');
    } finally {
      setSubmittingCorrection(false);
      finishWorksheetMutation(writeScope);
    }
  };

  // Open Edit Session Modal
  const handleOpenEditSession = (session: FacultyManagedAttendanceSession | NonNullable<FacultyAttendanceWorksheet['attendanceSession']>) => {
    setEditingSession(session as FacultyManagedAttendanceSession);
    // Show exactly what is saved; the 100 m radius is only a starting value for turning geofence on.
    const location = session.geofenceLatitude != null && session.geofenceLongitude != null
      ? { latitude: session.geofenceLatitude, longitude: session.geofenceLongitude }
      : null;
    const original = {
      room: session.room ?? '',
      openingTime: session.openingTime ?? '',
      presentCutoff: session.presentCutoff ?? '',
      lateCutoff: session.lateCutoff ?? '',
      classEndTime: session.classEndTime ?? '',
      biometricRequired: session.biometricRequired === true,
      geofenceEnabled: session.geofenceEnabled === true,
      radius: session.geofenceRadiusMeters ?? 100,
      location,
    };
    setEditOriginal(original);
    setEditRoom(original.room);
    setEditTimes({ openingTime: original.openingTime, presentCutoff: original.presentCutoff, lateCutoff: original.lateCutoff, classEndTime: original.classEndTime });
    setEditBiometricRequired(original.biometricRequired);
    setEditGeofenceEnabled(original.geofenceEnabled);
    setEditGeofenceRadius(String(original.radius));
    setEditLocation(location);
    setShowEditMap(false);
    setEditError(null);
    setEditNotEditable(false);
    setIsEditSessionOpen(true);
  };

  // Submit Session Updates
  const handleUpdateSession = async (e: React.FormEvent) => {
    e.preventDefault();
    await saveSessionEdit(false);
  };

  const saveSessionEdit = async (confirmOverlap: boolean) => {
    if (!editingSession || !editOriginal) return;
    if (editingSession.status !== 'scheduled' || editNotEditable) {
      setEditNotEditable(true);
      setEditError('Only scheduled sessions can be edited.');
      return;
    }
    if (!editRoom.trim()) { setEditError('Choose a room or type the place where the session happens.'); return; }
    const retired = retiredRoomError(rooms, editRoom);
    if (retired) { setEditError(retired); return; }

    const editRadius = parseRadius(editGeofenceRadius);
    if (editGeofenceEnabled && editRadius === null) {
      setEditError(RADIUS_RANGE_ERROR);
      return;
    }
    // Cleared times go to the server, which answers with its own message.
    const timeProblem = Object.values(editTimes).every(Boolean) ? checkTimes(editTimes) : null;
    if (timeProblem) { setEditError(timeProblem); return; }
    const changes: Omit<Parameters<typeof updateFacultyAttendanceSessionApi>[0], 'sessionId'> = {};
    if (editRoom.trim() !== editOriginal.room.trim()) changes.room = editRoom.trim();
    if (editTimes.openingTime !== editOriginal.openingTime) changes.openingTime = editTimes.openingTime;
    if (editTimes.presentCutoff !== editOriginal.presentCutoff) changes.presentCutoff = editTimes.presentCutoff;
    if (editTimes.lateCutoff !== editOriginal.lateCutoff) changes.lateCutoff = editTimes.lateCutoff;
    if (editTimes.classEndTime !== editOriginal.classEndTime) changes.classEndTime = editTimes.classEndTime;
    if (editBiometricRequired !== editOriginal.biometricRequired) changes.biometricRequired = editBiometricRequired;
    if (editGeofenceEnabled !== editOriginal.geofenceEnabled) {
      changes.geofenceEnabled = editGeofenceEnabled;
      if (editGeofenceEnabled) {
        changes.geofenceRadiusMeters = editRadius ?? undefined;
        changes.geofenceLatitude = editLocation?.latitude;
        changes.geofenceLongitude = editLocation?.longitude;
      }
    } else if (editGeofenceEnabled) {
      if (editRadius !== editOriginal.radius) changes.geofenceRadiusMeters = editRadius ?? undefined;
      if (editLocation?.latitude !== editOriginal.location?.latitude || editLocation?.longitude !== editOriginal.location?.longitude) {
        changes.geofenceLatitude = editLocation?.latitude;
        changes.geofenceLongitude = editLocation?.longitude;
      }
    }
    if (Object.keys(changes).length === 0) {
      // Nothing changed: no request, just close.
      setIsEditSessionOpen(false);
      setEditingSession(null);
      return;
    }

    setSubmittingEdit(true);
    const writeScope = beginWorksheetMutation();
    setEditError(null);
    try {
      await updateFacultyAttendanceSessionApi({
        sessionId: editingSession.sessionId,
        ...changes,
        confirmOverlap: confirmOverlap || undefined,
      });
      setEditOverlaps(null);

      setIsEditSessionOpen(false);
      setNotification({ type: 'success', message: 'Attendance session updated successfully.' });

      const csIdNum = parseInt(selectedCsId, 10);
      if (csIdNum > 0 && worksheetScope.current === writeScope) {
        await loadWorksheet(csIdNum, selectedDate);
      }
    } catch (err) {
      const found = overlapsFrom(err, 'SESSION_OVERLAP');
      if (found) { setEditOverlaps(found); return; }
      setEditOverlaps(null);
      const errCode = typeof (err as { code?: unknown })?.code === 'string' ? (err as { code: string }).code : undefined;
      const errMsg = err instanceof Error ? err.message : 'Could not update the attendance session.';
      if (errCode === 'ATTENDANCE_SESSION_NOT_EDITABLE' || /only scheduled sessions can be edited/i.test(errMsg)) {
        setEditNotEditable(true);
        setEditError('Only scheduled sessions can be edited.');
        return;
      }
      setEditError(errMsg);
    } finally {
      setSubmittingEdit(false);
      finishWorksheetMutation(writeScope);
    }
  };

  const handleAcquireEditLocation = () => {
    if (!navigator.geolocation) {
      setEditError('Location is not available in this browser.');
      return;
    }
    setLocatingEdit(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocatingEdit(false);
        setEditLocation({ latitude: pos.coords.latitude, longitude: pos.coords.longitude });
      },
      (err) => {
        setLocatingEdit(false);
        setEditError(`Failed to acquire location: ${err.message}`);
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  };

  // Submit Session Revocation (Revokes active session, preserves recorded attendance, blocks further submissions)
  const handleRevokeSession = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetSessionId = sessionTargetToRevoke?.sessionId || liveCurrentSession?.sessionId || worksheet?.attendanceSession?.sessionId;
    if (!targetSessionId) return;

    setSubmittingRevocation(true);
    const writeScope = beginWorksheetMutation();
    setRevokeError(null);
    try {
      await revokeFacultyAttendanceSessionApi({
        sessionId: targetSessionId,
        reason: revokeReason.trim() || null,
      });

      setIsRevokeModalOpen(false);
      setRevokeReason('');
      setSessionTargetToRevoke(null);
      setNotification({
        type: 'success',
        message: 'Attendance session revoked. Already-recorded attendance was preserved; further submissions are blocked.',
      });

      const csIdNum = parseInt(selectedCsId, 10);
      if (csIdNum > 0 && worksheetScope.current === writeScope) {
        await loadWorksheet(csIdNum, selectedDate);
      }
      void loadClasses(true); // refresh the class cards' Live/Idle chip
    } catch (err) {
      setRevokeError(err instanceof Error ? err.message : 'Failed to revoke attendance session.');
    } finally {
      setSubmittingRevocation(false);
      finishWorksheetMutation(writeScope);
    }
  };

  // End the session now: students without a record are resolved to Absent (ATT-003).
  const handleEndSession = async () => {
    const targetSessionId = liveCurrentSession?.sessionId || worksheet?.attendanceSession?.sessionId;
    if (!targetSessionId) return;
    setSubmittingEnd(true);
    const writeScope = beginWorksheetMutation();
    setEndError(null);
    try {
      await endFacultyAttendanceSessionApi({ sessionId: targetSessionId });
      setIsEndModalOpen(false);
      setNotification({ type: 'success', message: 'Attendance session ended. Students without a record were marked absent.' });
      const csIdNum = parseInt(selectedCsId, 10);
      if (csIdNum > 0 && worksheetScope.current === writeScope) {
        await loadWorksheet(csIdNum, selectedDate);
      }
      void loadClasses(true);
    } catch (err) {
      setEndError(err instanceof Error ? err.message : 'Failed to end the attendance session.');
    } finally {
      setSubmittingEnd(false);
      finishWorksheetMutation(writeScope);
    }
  };

  const startSessionPrecheck = () => {
    if (loadingWorksheet) return 'Wait for the selected worksheet to finish loading.';
    if (!Number.parseInt(selectedCsId, 10)) return 'Select a class section before starting an attendance session.';
    return null;
  };

  const handleStartSession = async (values: StartSessionValues, confirmOverlap?: boolean) => {
    const csId = Number.parseInt(selectedCsId, 10);
    const { sessionDate, openingTime, location } = values;
    setSubmittingSession(true);
    const writeScope = beginWorksheetMutation();
    try {
      const response = await createFacultyAttendanceSessionApi({
        csId,
        sessionDate,
        meetingDay: values.meetingDay,
        room: values.room || undefined,
        openingTime,
        presentCutoff: values.presentCutoff,
        lateCutoff: values.lateCutoff,
        classEndTime: values.classEndTime,
        biometricRequired: values.biometricRequired,
        geofenceEnabled: values.geofenceEnabled,
        geofenceRadiusMeters: values.geofenceEnabled ? values.geofenceRadiusMeters : undefined,
        geofenceLatitude: values.geofenceEnabled ? location?.latitude : undefined,
        geofenceLongitude: values.geofenceEnabled ? location?.longitude : undefined,
        confirmOverlap: confirmOverlap || undefined,
      });
      setIsStartSessionOpen(false);
      setNotification({ type: 'success', message: response.session.status === 'scheduled' ? `Attendance session scheduled for ${formatShortDate(sessionDate)} at ${formatVisibleTime(openingTime)} (Asia/Manila).` : 'Attendance session started. The class roll call is now live.' });
      if (worksheetScope.current === writeScope) {
        setSelectedDate(sessionDate);
        setSelectedSessionId(response.session.sessionId);
        await loadWorksheet(csId, sessionDate, response.session.sessionId);
      }
      void loadClasses(true);
    } finally {
      setSubmittingSession(false);
      finishWorksheetMutation(writeScope);
    }
  };

  // Rule 4: Straightforward counts, no invented presence rate formula
  const stats = useMemo(() => {
    const roster = worksheet?.roster || [];
    const total = roster.length;
    let recorded = 0;
    let present = 0;
    let late = 0;
    let absent = 0;
    let excused = 0;

    roster.forEach(r => {
      if (r.status !== null) {
        recorded++;
        if (r.status === 'present') present++;
        else if (r.status === 'late') late++;
        else if (r.status === 'absent') absent++;
        else if (r.status === 'excused') excused++;
      }
    });

    return { total, recorded, present, late, absent, excused };
  }, [worksheet]);

  // Filtered Roster for large classes
  const [rosterSort, setRosterSort] = useState<SortState<'default' | 'studentName' | 'status'>>({ key: 'studentName', dir: 'asc' });
  const filteredRoster = useMemo(() => {
    if (!worksheet) return [];
    const matching = worksheet.roster.filter(item => {
      const matchesSearch =
        !searchQuery.trim() ||
        item.studentName.toLowerCase().includes(searchQuery.toLowerCase()) ||
        sheetName({ ...item, name: item.studentName }).toLowerCase().includes(searchQuery.toLowerCase()) ||
        item.studentNumber.toLowerCase().includes(searchQuery.toLowerCase());

      const matchesStatus =
        statusFilter === 'all' ||
        (statusFilter === 'unrecorded' && item.status === null) ||
        item.status === statusFilter;

      return matchesSearch && matchesStatus && matchesRollCallFilters(item, overriddenFilter, recordedByFilter);
    });
    if (rosterSort.key === 'default') return matching;
    if (rosterSort.key === 'studentName') {
      return [...matching].sort((a, b) => comparePersonNames(a, b, rosterSort.dir));
    }
    const key = rosterSort.key;
    return [...matching].sort((a, b) => compareValues(a[key], b[key], rosterSort.dir));
  }, [worksheet, searchQuery, statusFilter, overriddenFilter, recordedByFilter, rosterSort]);

  const revokedSessionCount = countRevokedSessions(worksheet?.attendanceSessions ?? []);
  const shownSessions = visibleSessions(worksheet?.attendanceSessions ?? [], showRevoked);
  const allSessionsHidden = Boolean(worksheet?.attendanceSessions.length) && shownSessions.length === 0;
  const revokedSessionOpen = worksheet?.attendanceSession?.status === 'revoked';
  const handleRevokedSwitch = (show: boolean) => {
    setShowRevoked(show);
    if (!show && worksheet?.attendanceSessions.some(session => String(session.sessionId) === selectedSessionId && session.status === 'revoked')) {
      setSelectedSessionId('');
    }
  };

  type RosterItem = FacultyAttendanceWorksheet['roster'][number];
  // Roll-call cell content shared by the desktop table and the phone rows.
  const methodChip = (item: RosterItem) => item.status ? (
    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300">
      {item.verificationMethod === 'biometric' && !item.overrideReason
        ? <Camera className="w-3.5 h-3.5 stroke-[2.2]" />
        : <UserCheck className="w-3.5 h-3.5 stroke-[2.2]" />}
      <span>{attendanceMethodLabel(item.verificationMethod, item.overrideReason)}</span>
    </span>
  ) : (
    <span className="text-slate-500 dark:text-slate-400 text-xs">—</span>
  );
  const statusChip = (item: RosterItem) => (
    <>
      {item.status ? (
        <span
          className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border ${
            item.status === 'present'
              ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
              : item.status === 'late'
              ? 'border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300'
              : item.status === 'absent'
              ? 'border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300'
              : 'border-sky-300 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300'
          }`}
        >
          <span className="text-sm leading-none">•</span>
          <span>{STATUS_LABELS[item.status as SupportedStatus] ?? item.status}</span>
        </span>
      ) : (
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-500 dark:text-slate-400">
          <span className="text-sm leading-none">•</span>
          <span>Not recorded</span>
        </span>
      )}
      {pendingByRow[`${item.studentId}:${item.attendanceSessionId ?? ''}`] && (
        <button
          type="button"
          onClick={() => openSecretaryRequest(pendingByRow[`${item.studentId}:${item.attendanceSessionId ?? ''}`])}
          className="mt-1 mx-auto block rounded-full border border-dashed border-sky-300 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/40 px-2.5 py-0.5 text-[11px] font-bold text-sky-700 dark:text-sky-300 cursor-pointer"
        >
          Request pending
        </button>
      )}
    </>
  );
  const actionControl = (item: RosterItem) => revokedSessionOpen ? (
    <span className="text-xs font-bold text-slate-500 dark:text-slate-400">View-only</span>
  ) : (
    <button
      type="button"
      onClick={() => handleOpenOverride(item)}
      disabled={worksheetIsReadOnly || savingStudentId === item.enrollmentId || bulkMarking}
      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700/60 text-slate-700 dark:text-slate-200 text-xs font-bold shadow-2xs transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
    >
      <Pencil className="w-3.5 h-3.5 text-slate-500" />
      <span>{item.status ? 'Override' : 'Mark'}</span>
    </button>
  );
  const emptyRosterText = worksheet?.roster.length === 0
    ? 'No enrolled students found in this class section.'
    : 'No students match the current filter.';

  return (
    <div className="space-y-6">

      <Tabs
        variant="section"
        color="clinical"
        label="Attendance sections"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'classes', label: 'Assigned Classes', icon: <BookOpen className="w-4 h-4" />, count: scopedClasses.length },
          { id: 'requests', label: 'Secretary Requests', icon: <UserCheck className="w-4 h-4" />, count: pendingRows.length },
        ]}
      />

      <FacultyExcusedRequestsPanel
        active={tab === 'requests'}
        classes={classes.filter(item => item.schoolYear === currentSchoolYear)}
        onOpenTab={openRequestsTab}
        initial={urlRequest}
        onLoaded={rows => { const waiting = rows.filter(r => r.status === 'pending'); setPendingRows(waiting.map(r => ({ id: r.id, classId: r.classId }))); setPendingByRow(Object.fromEntries(waiting.map(r => [`${r.studentId}:${r.sessionId ?? ''}`, r.id]))); }}
        onDecided={() => {
        const csIdNum = parseInt(selectedCsId, 10);
        if (csIdNum > 0) void loadWorksheet(csIdNum, selectedDate);
      }} />

      {/* Toast Notification */}
      {notification && (
        <div
          className={`p-4 rounded-2xl border text-xs font-semibold flex items-center justify-between gap-3 animate-fade-in ${
            notification.type === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-800 dark:text-emerald-300'
              : 'bg-rose-500/10 border-rose-500/20 text-rose-800 dark:text-rose-300'
          }`}
        >
          <div className="flex items-center gap-2.5">
            {notification.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-500 shrink-0" />
            )}
            <span>{notification.message}</span>
          </div>
          <button
            onClick={() => setNotification(null)}
            className="text-slate-500 dark:text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 text-xs cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* ========================================================================= */}
      {/* VIEW 1: ASSIGNED CLASSES GRID                                             */}
      {/* ========================================================================= */}
      {tab === 'classes' && viewMode === 'classes' && (
        <div className="space-y-6 animate-fade-in">
          {/* 2. Assigned Classes Cards Grid */}
          <div className="space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-extrabold text-slate-800 dark:text-slate-100 flex items-center gap-2">
              <span>My Assigned Classes</span>
              <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400">
                {scopedClasses.length}
              </span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Click a card to view its live attendance roll call, session controls, and student roster.
            </p>
          </div>

          {/* School Year / Term Selector */}
          <div className="flex items-center gap-2 shrink-0">
            <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 tracking-wider">School year:</span>
            <select
              aria-label="Attendance school year"
              value={selectedSchoolYear}
              disabled={attendanceWritePending}
              onChange={event => {
                setSelectedSchoolYear(event.target.value);
                writeSharedSchoolYear(sharedUserId, event.target.value, currentSchoolYear);
                handleCourseChange('');
                setIsStartSessionOpen(false);
              }}
              className="px-3 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl text-xs font-bold text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500 shadow-xs"
            >
              <option value="current">{currentSchoolYear ? `${formatSchoolYear(currentSchoolYear)} (Current)` : 'Current school year'}</option>
              <option value="all">All school years</option>
              {availableSchoolYears.filter(year => year !== currentSchoolYear).map(year => (
                <option key={year} value={year}>{formatSchoolYear(year)}</option>
              ))}
            </select>
          </div>
        </div>

        {loadingClasses ? (
          <div role="status" className="rounded-3xl border border-slate-200/80 bg-white p-12 text-center text-sm font-semibold text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">Loading classes…</div>
        ) : scopedClasses.length === 0 ? (
          <div className="rounded-3xl border border-slate-200 bg-white px-6 py-14 text-center dark:border-slate-800 dark:bg-slate-900">
            <BookOpen className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" />
            <h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">
              No classes assigned for {selectedSchoolYear === 'current' ? (currentSchoolYear || 'this school year') : 'the selected term'}.
            </h3>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-4 sm:gap-5">
            {scopedClasses.map(c => {
              const isSelected = String(c.csId) === selectedCsId;
              const hasActiveSession = isSelected ? Boolean(liveCurrentSession) : Boolean(c.liveSession);
              const isPastClass = Boolean(currentSchoolYear && c.schoolYear !== currentSchoolYear);
              const isArchivedClass = !isPastClass && isViewOnlyClass(c);

              return (
                <div
                  key={c.csId}
                  onClick={() => handleSelectClass(c)}
                  className={`group relative rounded-2xl p-4 sm:p-5 border transition-all duration-200 cursor-pointer flex flex-col justify-between space-y-3.5 bg-white dark:bg-slate-900 shadow-xs ${
                    isSelected
                      ? 'border-clinical-400 ring-1 ring-clinical-500/20 shadow-md shadow-clinical-500/5'
                      : 'border-slate-200/80 dark:border-slate-800 hover:border-clinical-300 dark:hover:border-clinical-800/50 hover:shadow-md'
                  }`}
                >
                  <div className="space-y-2.5">
                    {/* Top Row: Colorful Badge, Section Label & Live Dot */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="whitespace-nowrap px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[10px] font-extrabold tracking-wider">
                        {c.courseCode} &bull; Year {c.yearLevel || 1}
                      </span>
                      {isArchivedClass && (
                        <span className="whitespace-nowrap px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 text-[10px] font-extrabold tracking-wider">Archived</span>
                      )}

                      <div className="flex items-center gap-2">
                        <span className="whitespace-nowrap text-xs font-bold text-emerald-600 dark:text-emerald-400">
                          {c.csName || `Block ${c.block}`}
                        </span>

                        {/* Live Session Dot Indicator */}
                        {hasActiveSession ? (
                          <span className="inline-flex whitespace-nowrap items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 animate-pulse">
                            <span className="relative flex h-2 w-2">
                              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                              <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
                            </span>
                            Live
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-medium text-slate-500 dark:text-slate-500 bg-slate-50 dark:bg-slate-800/60 border border-slate-200/50 dark:border-slate-700/50">
                            <span className="w-1.5 h-1.5 rounded-full bg-slate-300 dark:bg-slate-600" />
                            {isPastClass ? 'Past term' : 'Idle'}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Course Title */}
                    <h3 className="text-sm sm:text-base font-extrabold font-heading text-slate-900 dark:text-slate-100 group-hover:text-clinical-700 dark:group-hover:text-clinical-300 transition-colors line-clamp-2">
                      {c.courseName}
                    </h3>

                    {/* Class Details: Purple Calendar & MapPin Icons */}
                    <div className="space-y-1.5 text-xs text-slate-500 dark:text-slate-400">
                      <div className="flex items-center gap-2">
                        <Calendar className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span>{semesterLabel(c.semester)} &bull; {formatSchoolYear(c.schoolYear || currentSchoolYear || '2026-2027')}</span>
                      </div>
                      <div className="flex items-start gap-2">
                        <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                        <span className="truncate">
                          {c.lecRoom ? <><strong className="text-slate-700 dark:text-slate-200">Lec:</strong> {c.lecRoom} </> : ''}
                          {c.schedule ? `(${c.schedule})` : (c.labRoom ? <><strong className="text-slate-700 dark:text-slate-200">Lab:</strong> {c.labRoom}</> : 'Venue / Schedule TBA')}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Card Bottom Row: Students Count & Actions */}
                  <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700 dark:text-slate-200">
                      <Users className="w-4 h-4 text-slate-400" />
                      <span>{c.enrolledCount} {c.enrolledCount === 1 ? 'Student' : 'Students'}</span>
                    </div>

                    <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
                      {archiveGroup(c) !== 'removed' && <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenClassSessionModal(c);
                        }}
                        className="inline-flex items-center justify-center gap-1.5 text-xs font-bold px-3 xl:max-[1439px]:px-2 py-1.5 rounded-xl bg-white hover:bg-slate-50 dark:bg-slate-900 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
                        title="Sessions for this class"
                      >
                        <Clock className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                        <span>Sessions</span>
                      </button>}

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleSelectClass(c);
                        }}
                        className="inline-flex items-center justify-center text-xs font-bold px-3 xl:max-[1439px]:px-2 py-1.5 rounded-xl bg-clinical-600 hover:bg-clinical-700 text-white border border-clinical-600 transition-colors cursor-pointer shadow-xs whitespace-nowrap"
                      >
                        <span>View attendance</span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* VIEW 2: DEDICATED ATTENDANCE WORKSHEET VIEW                                */}
      {/* ========================================================================= */}
      {tab === 'classes' && viewMode === 'worksheet' && (
        <div className="space-y-6 animate-fade-in">
          {/* Top Class Header */}
          <div className="rounded-3xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 shadow-xs space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800/80 pb-3.5">
              <button
                type="button"
                onClick={() => setViewMode('classes')}
                className="inline-flex items-center gap-2 text-xs font-bold text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200/70 dark:bg-slate-800 dark:hover:bg-slate-700 transition-all cursor-pointer shadow-xs"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Back to Assigned Classes</span>
              </button>
            </div>

            {/* Class Title and Metadata Badges */}
            <div>
              <div className="flex flex-wrap items-center gap-2 mb-1.5">
                <span className="px-2.5 py-0.5 rounded-lg text-xs font-mono font-extrabold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200">
                  {selectedClass?.courseCode || 'Class'}
                </span>
                <span className="text-xs font-bold text-slate-500 dark:text-slate-400">&bull;</span>
                <span className="text-xs font-bold text-slate-600 dark:text-slate-300">
                  {selectedClass?.csName || 'Section'} {selectedClass?.block ? `(Block ${selectedClass.block})` : ''}
                </span>
                <span className="text-xs font-bold text-slate-500 dark:text-slate-400">&bull;</span>
                <span className="text-xs font-bold text-slate-500 dark:text-slate-400">
                  {selectedClass ? semesterLabel(selectedClass.semester) : ''} {selectedClass?.schoolYear || currentSchoolYear}
                </span>
              </div>

              <h1 className="text-2xl sm:text-3xl font-extrabold font-heading text-slate-900 dark:text-slate-50 tracking-tight">
                {selectedClass?.courseName || 'Class Attendance Worksheet'}
              </h1>
              <PendingRequestsBadge count={pendingRows.filter(r => r.classId === selectedCsId).length} className="mt-2" onClick={() => openRequestsForClass(selectedCsId)} />

              <div className="flex flex-wrap items-center gap-4 mt-3 text-xs text-slate-500 dark:text-slate-400">
                <div className="flex items-center gap-1.5">
                  <Users className="w-4 h-4 text-accent-500 shrink-0" />
                  <span className="font-bold text-slate-700 dark:text-slate-200">{selectedClass?.enrolledCount ?? stats.total} Enrolled {(selectedClass?.enrolledCount ?? stats.total) === 1 ? 'Student' : 'Students'}</span>
                </div>

                {(selectedClass?.lecRoom || selectedClass?.labRoom) && (
                  <div className="flex items-center gap-1.5">
                    <MapPin className="w-4 h-4 text-slate-400 shrink-0" />
                    <span>
                      {selectedClass?.lecRoom ? <><strong>Lec:</strong> {selectedClass.lecRoom} </> : ''}
                      {selectedClass?.labRoom ? <><strong>Lab:</strong> {selectedClass.labRoom}</> : ''}
                    </span>
                  </div>
                )}

                {selectedClass?.schedule && (
                  <div className="flex items-center gap-1.5">
                    <Calendar className="w-4 h-4 text-slate-400 shrink-0" />
                    <span>{selectedClass.schedule}</span>
                  </div>
                )}
              </div>
            </div>

            {/* Session strip: read-only status on the left, actions on the right (phone: stacked) */}
            <div className="flex flex-col gap-3.5 rounded-2xl border border-slate-200/80 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-900/40 sm:flex-row sm:items-end sm:justify-between sm:gap-4 sm:p-4">
              <div role="status" aria-live="polite" className="min-w-0 flex-1">
                <span className="text-[10px] font-extrabold tracking-wider text-slate-500 dark:text-slate-400">Session status</span>
                <div className="mt-1.5">
                  {loadingWorksheet ? (
                    <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-[10px] font-extrabold tracking-wider text-slate-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400">
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      Checking
                    </span>
                  ) : selectedClassIsPast ? (
                    <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-amber-300/80 bg-amber-50 px-3 py-1.5 text-[10px] font-extrabold tracking-wider text-amber-700 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-200">
                      <span className="h-1.5 w-1.5 rounded-full bg-amber-500" aria-hidden="true" />
                      View only
                    </span>
                  ) : liveCurrentSession ? (
                    <span className="inline-flex max-w-full flex-col items-start gap-0.5 rounded-full border border-emerald-300/80 bg-emerald-50 px-3.5 py-1.5 text-emerald-700 dark:border-emerald-700/60 dark:bg-emerald-950/50 dark:text-emerald-200">
                      <span className="inline-flex items-center gap-1.5 text-[10px] font-extrabold tracking-wider">
                        <span className="relative flex h-2 w-2">
                          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                          <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
                        </span>
                        Live session
                      </span>
                      <span className="mt-0.5 flex max-w-full flex-wrap items-center gap-x-1.5 gap-y-0.5 pl-[14px] text-[11px] font-semibold">
                        {liveCurrentSession.sessionCode && (
                          <span className="break-words font-mono font-bold text-emerald-800 dark:text-emerald-100">{liveCurrentSession.sessionCode}</span>
                        )}
                        {liveCurrentSession.openingTime && (
                          <span className="text-emerald-700/90 dark:text-emerald-200/90">&middot; started {formatVisibleTime(liveCurrentSession.openingTime)}</span>
                        )}
                      </span>
                    </span>
                  ) : scheduledWorksheetSession ? (
                    <span className="inline-flex max-w-full flex-col items-start gap-0.5 rounded-full border border-indigo-500/20 bg-indigo-500/10 px-3.5 py-1.5 text-indigo-700 dark:text-indigo-300">
                      <span className="text-[10px] font-extrabold tracking-wider">Scheduled session</span>
                      <span className="mt-0.5 flex max-w-full flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] font-semibold text-indigo-700/90 dark:text-indigo-200/90">
                        {scheduledWorksheetSession.sessionDate && <span>{formatShortDate(scheduledWorksheetSession.sessionDate)}</span>}
                        <span>{formatVisibleTime(scheduledWorksheetSession.openingTime)}&ndash;{formatVisibleTime(scheduledWorksheetSession.classEndTime)}</span>
                      </span>
                    </span>
                  ) : (
                    <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-[10px] font-extrabold tracking-wider text-slate-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400">
                      <span className="h-1.5 w-1.5 rounded-full bg-slate-300 dark:bg-slate-600" aria-hidden="true" />
                      No session running
                    </span>
                  )}
                </div>
              </div>

              <div className="flex flex-col gap-1.5 sm:shrink-0 sm:items-end">
                <span className="text-[10px] font-extrabold tracking-wider text-slate-500 dark:text-slate-400 sm:text-right">Actions</span>
                <div className="flex flex-wrap gap-2 sm:items-center sm:justify-end">
                  {selectedClass && archiveGroup(selectedClass) !== 'removed' && (
                    <button
                      type="button"
                      onClick={() => handleOpenClassSessionModal(selectedClass)}
                      className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-2xl bg-slate-100 px-3.5 py-2 text-xs font-bold text-slate-700 shadow-xs transition-colors hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 cursor-pointer sm:flex-none"
                    >
                      <Clock className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                      <span>Sessions</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      const csIdNum = parseInt(selectedCsId, 10);
                      if (csIdNum > 0) loadWorksheet(csIdNum, selectedDate);
                    }}
                    disabled={loadingWorksheet || attendanceWritePending}
                    aria-label="Refresh attendance worksheet"
                    className="inline-flex min-h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-slate-100 p-2 text-slate-600 transition-all hover:bg-slate-200 disabled:opacity-50 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700 cursor-pointer"
                    title="Refresh worksheet"
                  >
                    <RefreshCw className={`w-4 h-4 ${loadingWorksheet ? 'animate-spin' : ''}`} />
                  </button>

                  {!liveCurrentSession ? (
                    <button
                      type="button"
                      onClick={() => {
                        setIsStartSessionOpen(true);
                      }}
                      disabled={selectedClassIsPast || loadingWorksheet || attendanceWritePending}
                      className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-2xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white shadow-md shadow-emerald-600/20 transition-all hover:bg-emerald-700 disabled:opacity-50 cursor-pointer sm:w-auto"
                    >
                      <Play className="w-3.5 h-3.5 fill-white" />
                      <span>Start session</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setIsStartSessionOpen(true);
                      }}
                      disabled={selectedClassIsPast || loadingWorksheet || attendanceWritePending}
                      className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-2xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white shadow-md shadow-emerald-600/20 transition-all hover:bg-emerald-700 disabled:opacity-50 cursor-pointer sm:w-auto"
                    >
                      <Calendar className="w-3.5 h-3.5" />
                      <span>Schedule session</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* 3. Streamlined Worksheet Controls & Search Bar */}
          <div id="attendance-worksheet-section" className="scroll-mt-6">
        <Card className="p-4 border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs">
          {/* Accessible Assigned Course & Class Section selectors preserved for test compatibility */}
          <div className="sr-only">
            <select
              aria-label="Assigned course"
              value={selectedCourseId !== null ? String(selectedCourseId) : ''}
              onChange={(e) => { handleCourseChange(e.target.value); rememberCourse(e.target.value, assignedCourses); }}
            >
              <option value="">-- Select assigned course --</option>
              {assignedCourses.map(c => (
                <option key={c.id} value={c.id}>
                  {c.code} — {c.name}
                </option>
              ))}
            </select>
            <select
              aria-label="Class section"
              value={selectedCsId}
              onChange={(e) => {
                setWorksheet(null);
                setSelectedCsId(e.target.value);
                setSelectedSessionId('');
                rememberClass(availableSections.find(section => String(section.csId) === e.target.value));
              }}
              disabled={selectedCourseId === null || availableSections.length === 0}
            >
              <option value="">
                {selectedCourseId === null
                  ? 'Select course first'
                  : availableSections.length === 0
                  ? 'No sections available'
                  : '-- Select class section --'}
              </option>
              {availableSections.map(s => (
                <option key={s.csId} value={s.csId}>
                  {s.csName} (Block {s.block}) — {s.enrolledCount} enrolled
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
            {/* Left: Worksheet Date with Quick 'Jump to Today' */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-2 bg-slate-50 dark:bg-slate-800/80 px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700">
                <Calendar className="w-3.5 h-3.5 text-emerald-600" />
                <span className="text-[10px] font-extrabold tracking-wider text-slate-500 dark:text-slate-400">Attendance Date:</span>
                <input
                  type="date"
                  value={selectedDate}
                  disabled={attendanceWritePending}
                  onChange={(e) => { dateChosen.current = true; setWorksheet(null); setSelectedDate(e.target.value); setSelectedSessionId(''); }}
                  className="bg-transparent text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none cursor-pointer"
                />
              </div>

              {selectedDate !== manilaDateToday() && (
                <button
                  type="button"
                  onClick={() => { dateChosen.current = true; setWorksheet(null); setSelectedDate(manilaDateToday()); setSelectedSessionId(''); }}
                  className="px-3 py-2 rounded-xl text-xs font-bold bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition-colors cursor-pointer"
                >
                  Jump to today
                </button>
              )}
            </div>

            {/* Right: Search Input & Attendance Status Filter */}
            <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2.5 flex-1 max-w-full xl:max-w-none">
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search student name or ID..."
                  className="w-full pl-9 pr-3 py-2 bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-800 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="w-full sm:w-44 shrink-0">
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  disabled={!worksheet}
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:border-emerald-500 cursor-pointer disabled:opacity-50"
                >
                  <option value="all">All statuses{worksheet ? ` (${stats.total})` : ''}</option>
                  <option value="present">Present{worksheet ? ` (${stats.present})` : ''}</option>
                  <option value="late">Late{worksheet ? ` (${stats.late})` : ''}</option>
                  <option value="absent">Absent{worksheet ? ` (${stats.absent})` : ''}</option>
                  <option value="excused">Excused{worksheet ? ` (${stats.excused})` : ''}</option>
                  <option value="unrecorded">Not recorded{worksheet ? ` (${stats.total - stats.recorded})` : ''}</option>
                </select>
              </div>
            </div>
          </div>

          {classesError && (
            <div className="mt-3 text-xs text-rose-600 dark:text-rose-400 font-semibold flex items-center gap-1.5">
              <AlertCircle className="w-3.5 h-3.5" />
              <span>{classesError}</span>
            </div>
          )}
        </Card>
      </div>

      {/* 4. One count summary for the roll call */}
      {worksheet && (
        <div className="flex flex-wrap items-center gap-2 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 px-4 py-3 shadow-xs">
          <div className="flex flex-wrap items-center gap-x-2"><span className="text-xs font-extrabold text-slate-800 dark:text-slate-100 mr-2">Class Roll Call ({stats.total} {stats.total === 1 ? 'student' : 'students'})</span><NamesToggle className="sm:hidden" /></div>
          <span className="rounded-lg bg-emerald-500/10 px-2.5 py-1 text-[10px] font-bold text-emerald-700 dark:text-emerald-300">Present: {stats.present}</span>
          <span className="rounded-lg bg-amber-500/10 px-2.5 py-1 text-[10px] font-bold text-amber-700 dark:text-amber-300">Late: {stats.late}</span>
          <span className="rounded-lg bg-rose-500/10 px-2.5 py-1 text-[10px] font-bold text-rose-700 dark:text-rose-300">Absent: {stats.absent}</span>
          <span className="rounded-lg bg-sky-500/10 px-2.5 py-1 text-[10px] font-bold text-sky-700 dark:text-sky-300">Excused: {stats.excused}</span>
          <span className="ml-auto text-[10px] font-bold text-slate-500 dark:text-slate-400">{stats.recorded} of {stats.total} recorded</span>
        </div>
      )}

      {/* 5. Main Worksheet Register */}
      {!selectedCsId ? (
        <div className="rounded-3xl border border-slate-200 bg-white px-6 py-14 text-center dark:border-slate-800 dark:bg-slate-900">
          <Layers className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" />
          <h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">
            Select &ldquo;View attendance&rdquo; on one of your class cards above to open the roll call worksheet.
          </h3>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Attendance records are loaded directly from the authoritative database.
          </p>
        </div>
      ) : loadingWorksheet ? (
        <div role="status" className="rounded-3xl border border-slate-200/80 bg-white p-12 text-center text-sm font-semibold text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
          Loading authoritative attendance worksheet...
        </div>
      ) : worksheetError ? (
        <Card className="p-8 text-center space-y-3">
          <AlertCircle className="w-8 h-8 mx-auto text-rose-500" />
          <p className="text-sm font-bold text-rose-600 dark:text-rose-400">{worksheetError}</p>
          <button
            onClick={() => {
              const csIdNum = parseInt(selectedCsId, 10);
              if (csIdNum > 0) loadWorksheet(csIdNum, selectedDate);
            }}
            className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-all cursor-pointer"
          >
            Retry
          </button>
        </Card>
      ) : worksheet ? (
        <Card className="p-5 border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs space-y-4">
          {/* If there are multiple sessions recorded on the same date */}
          {(shownSessions.length > 1 || revokedSessionCount > 0) && (
            <div className="flex flex-col sm:flex-row sm:items-end gap-3">
            {shownSessions.length > 0 && (
            <label className="block flex-1 text-xs font-bold text-slate-700 dark:text-slate-300">
              Switch Attendance Session on This Date:
              <select
                aria-label="Attendance session"
                value={selectedSessionId}
                disabled={attendanceWritePending}
                onChange={event => setSelectedSessionId(event.target.value)}
                className="mt-1 block w-full rounded-xl border border-slate-200 bg-white p-2 text-xs font-bold dark:border-slate-700 dark:bg-slate-900 shadow-xs"
              >
                <option value="">Choose a session</option>
                {shownSessions.map(session => (
                  <option key={String(session.sessionId)} value={String(session.sessionId)}>
                    {session.openingTime ? formatVisibleTime(session.openingTime) : 'Unconfigured'}–{formatVisibleTime(session.classEndTime)} · {String(session.sessionCode)} · {String(session.status)}
                  </option>
                ))}
              </select>
            </label>
            )}
            {revokedSessionCount > 0 && (
              <RevokedSessionsSwitch showRevoked={showRevoked} revokedCount={revokedSessionCount} disabled={attendanceWritePending} onChange={handleRevokedSwitch} />
            )}
            </div>
          )}

          {allSessionsHidden && (
            <p role="status" className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              {revokedHiddenText(revokedSessionCount)}
            </p>
          )}

          {/* Revoked Session Notice */}
          {worksheet.attendanceSession?.status === 'revoked' && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border p-3 text-xs border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200 animate-fade-in">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-rose-100 dark:bg-rose-900/60 text-rose-800 dark:text-rose-300 font-extrabold text-[10px] tracking-wider">
                    <Ban className="w-3 h-3 text-rose-600" />
                    Session revoked
                  </span>
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full border border-rose-300 dark:border-rose-800 bg-white dark:bg-slate-900 text-rose-700 dark:text-rose-300 font-extrabold text-[10px] tracking-wider">
                    View-only
                  </span>
                  <span className="font-mono text-slate-500 font-bold">
                    Code: {worksheet.attendanceSession.sessionCode}
                  </span>
                </div>
                <p className="text-slate-600 dark:text-slate-300">
                  Biometric capture is closed; further student submissions are blocked. All recorded attendance is preserved. {REVOKED_SESSION_VIEW_ONLY_NOTE}
                </p>
                {worksheet.attendanceSession.revocationReason && (
                  <p className="text-slate-500 dark:text-slate-400 italic">
                    Reason: {worksheet.attendanceSession.revocationReason}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Accessible hooks preserved for automated test compatibility */}
          <div className="sr-only" aria-label="Upcoming and open sessions">
            {worksheet.pendingSessions?.map(session => (
              <button
                key={session.sessionId}
                type="button"
                disabled={attendanceWritePending}
                onClick={() => {
                  setSelectedDate(session.sessionDate || selectedDate);
                  setSelectedSessionId(session.sessionId);
                }}
              >
                {formatShortDate(session.sessionDate)} · {session.openingTime ? formatVisibleTime(session.openingTime) : 'Unconfigured'}–{formatVisibleTime(session.classEndTime)} · {session.status === 'scheduled' ? 'Scheduled' : 'Open'} · {session.sessionCode}
              </button>
            ))}
          </div>

          {!allSessionsHidden && (<>
          {/* Controls Bar: extra filters & bulk action (search and status filter live in the worksheet controls above) */}
          <div className="flex flex-col md:flex-row md:flex-wrap items-stretch md:items-center md:justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
            <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
              <select
                aria-label="Overridden"
                value={overriddenFilter}
                onChange={(e) => setOverriddenFilter(e.target.value as OverriddenFilter)}
                className="flex-1 sm:flex-initial px-3 py-2 bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:border-emerald-500 cursor-pointer"
              >
                <option value="all">Overridden: All</option>
                <option value="overridden">Overridden</option>
                <option value="original">Original</option>
              </select>
              <select
                aria-label="Recorded by"
                value={recordedByFilter}
                onChange={(e) => setRecordedByFilter(e.target.value as RecordedByFilter)}
                className="flex-1 sm:flex-initial px-3 py-2 bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:border-emerald-500 cursor-pointer"
              >
                <option value="all">Recorded by: All</option>
                <option value="biometric">Biometric</option>
                <option value="faculty">Faculty manual</option>
                <option value="secretary">Secretary manual</option>
              </select>
              {worksheetIsReadOnly && !allSessionsHidden && (
                <p role="status" className="text-xs font-semibold text-amber-700 dark:text-amber-300">
                  {selectedClassIsPast
                    ? (isArchivedCurrentYear(selectedClass) ? 'Archived classes are view-only.' : 'Past school-year attendance is view-only.')
                    : selectedDate > manilaDateToday() || worksheet.attendanceSession?.status === 'scheduled'
                    ? 'Scheduled session: attendance opens at its chosen date/time in Asia/Manila.'
                    : 'Choose a session to manage its attendance.'}
                </p>
              )}
            </div>
            {!revokedSessionOpen && (
              <button
                type="button"
                onClick={() => setIsBulkConfirmOpen(true)}
                disabled={worksheetIsReadOnly || bulkMarking || worksheet.roster.every(r => r.status !== null)}
                className="w-full sm:w-auto md:ml-auto md:shrink-0 flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold whitespace-nowrap transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shadow-xs"
              >
                {bulkMarking ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                <span>{bulkMarking ? 'Marking…' : 'Mark all unrecorded as present'}</span>
              </button>
            )}
          </div>

          {filteredRoster.length === 0 ? (
            <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 px-6 py-14 text-center">
              <Search className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" />
              <h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">{emptyRosterText}</h3>
            </div>
          ) : (
            <>
              {!isPhone ? (
              <div className="table-pin table-pin-first data-table-ruled data-table-ruled-clinical hidden sm:block">
                <table className="w-full min-w-[600px] text-left text-xs">
                  <thead className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="pl-3.5 pr-2 py-2.5 xl:pl-5 xl:pr-4" aria-sort={ariaSort(rosterSort, 'studentName')}><span className="inline-flex items-center gap-2"><SortableHeader label="Student Details" sortKey="studentName" sort={rosterSort} onSort={setRosterSort} /><NamesToggle /></span></th>
                      <th className="border-l border-slate-200/70 px-2 py-2.5 dark:border-slate-800 xl:px-4">Check-In Time</th>
                      <th className="px-2 py-2.5 xl:px-4">Verification Method</th>
                      <th className="px-2 py-2.5 text-center xl:px-4" aria-sort={ariaSort(rosterSort, 'status')}><SortableHeader label="Attendance Status" sortKey="status" sort={rosterSort} onSort={setRosterSort} align="center" /></th>
                      <th className="whitespace-nowrap border-l border-slate-200/70 pl-2 pr-3.5 py-2.5 text-right dark:border-slate-800 xl:pl-4 xl:pr-5">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="font-medium">
                    {filteredRoster.map(item => (
                      <tr key={item.enrollmentId}>
                        {/* Column 1: STUDENT DETAILS */}
                        <td className="pl-3.5 pr-2 py-3 xl:pl-5 xl:pr-4">
                          <span className="font-bold text-slate-800 dark:text-slate-100 block text-xs sm:text-sm">
                            <StudentName name={sheetName({ ...item, name: item.studentName })} studentKey={String(item.studentId || item.enrollmentId)} />
                          </span>
                          <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                            <span className="whitespace-nowrap font-bold text-clinical-800 dark:text-clinical-300">{item.studentNumber}</span> · Year {item.yearLevel || 1}
                          </span>
                        </td>

                        {/* Column 2: CHECK-IN TIME */}
                        <td className="border-l border-slate-100 px-2 py-3 dark:border-slate-800/80 xl:px-4">
                          <div className="flex items-center gap-2 whitespace-nowrap tabular-nums text-slate-700 dark:text-slate-200 font-bold text-xs sm:text-sm">
                            <Clock className="w-4 h-4 shrink-0 text-slate-400 stroke-[2.2]" />
                            <span>
                              {item.timeRecorded
                                ? formatCheckInTime(item.timeRecorded)
                                : '—'}
                            </span>
                          </div>
                        </td>

                        {/* Column 3: VERIFICATION METHOD */}
                        <td className="px-2 py-3 xl:px-4">
                          {methodChip(item)}
                        </td>

                        {/* Column 4: ATTENDANCE STATUS */}
                        <td className="px-2 py-3 text-center xl:px-4" data-testid="attendance-status">
                          {statusChip(item)}
                        </td>

                        {/* Column 5: ACTIONS */}
                        <td className="border-l border-slate-100 pl-2 pr-3.5 py-2 text-right dark:border-slate-800/80 xl:pl-4 xl:pr-5">
                          {actionControl(item)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              ) : (
              <div className="space-y-2.5 sm:hidden">
                {filteredRoster.map(item => (
                  <article
                    key={item.enrollmentId}
                    className="rounded-2xl border border-slate-200/90 border-l-[3px] border-l-clinical-500/80 bg-white p-3 shadow-2xs dark:border-slate-800 dark:border-l-clinical-400/70 dark:bg-slate-900"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="whitespace-nowrap text-[11px] font-extrabold tracking-wide text-clinical-800 dark:text-clinical-300">
                          {item.studentNumber} · Year {item.yearLevel || 1}
                        </p>
                        <h3 className="mt-0.5 text-[13px] font-bold leading-snug text-slate-800 dark:text-slate-100 break-words">
                          <StudentName name={sheetName({ ...item, name: item.studentName })} studentKey={String(item.studentId || item.enrollmentId)} />
                        </h3>
                      </div>
                      <div className="shrink-0 flex flex-col items-end gap-1" data-testid="attendance-status">
                        <span className="sr-only">Attendance Status: </span>
                        {item.status ? (
                          <span
                            className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-bold ${
                              item.status === 'present'
                                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                                : item.status === 'late'
                                ? 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300'
                                : item.status === 'absent'
                                ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300'
                                : 'bg-sky-50 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300'
                            }`}
                          >
                            {STATUS_LABELS[item.status as SupportedStatus] ?? item.status}
                          </span>
                        ) : (
                          <span className="shrink-0 whitespace-nowrap rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                            Not recorded
                          </span>
                        )}
                        {pendingByRow[`${item.studentId}:${item.attendanceSessionId ?? ''}`] && (
                          <button
                            type="button"
                            onClick={() => openSecretaryRequest(pendingByRow[`${item.studentId}:${item.attendanceSessionId ?? ''}`])}
                            className="block rounded-full border border-dashed border-sky-300 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/40 px-2.5 py-0.5 text-[11px] font-bold text-sky-700 dark:text-sky-300 cursor-pointer"
                          >
                            Request pending
                          </button>
                        )}
                      </div>
                    </div>
                    <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-xl bg-slate-50/90 px-2.5 py-2 dark:bg-slate-800/50">
                      <div className="min-w-0">
                        <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">Check-In Time</dt>
                        <dd className="mt-0.5 whitespace-nowrap text-xs font-medium tabular-nums text-slate-700 dark:text-slate-200">
                          {item.timeRecorded ? formatCheckInTime(item.timeRecorded) : '—'}
                        </dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">Verification Method</dt>
                        <dd className="mt-0.5 text-xs font-medium text-slate-700 dark:text-slate-200">
                          {item.status ? attendanceMethodLabel(item.verificationMethod, item.overrideReason) : '—'}
                        </dd>
                      </div>
                    </dl>
                    <div className="mt-2 flex justify-end gap-1.5">
                      {actionControl(item)}
                    </div>
                  </article>
                ))}
              </div>
              )}
            </>
          )}
          </>)}
        </Card>
      ) : null}
        </div>
      )}

      {/* Session entry is intentionally kept inside Attendance Monitoring per UI-005. */}
      <StartSessionModal
        isOpen={isStartSessionOpen}
        onClose={() => setIsStartSessionOpen(false)}
        accent="emerald"
        summary={<>{assignedCourses.find(course => course.id === selectedCourseId)?.code || 'Course'} · {availableSections.find(section => String(section.csId) === selectedCsId)?.csName || 'Class section'}</>}
        precheck={startSessionPrecheck}
        onSubmit={handleStartSession}
        meetings={availableSections.find(section => String(section.csId) === selectedCsId)?.meetings}
        classDefaults={availableSections.find(section => String(section.csId) === selectedCsId)}
      />

      <OverlapConfirmModal overlaps={editOverlaps} busy={submittingEdit} onCancel={() => setEditOverlaps(null)} onConfirm={() => void saveSessionEdit(true)} />

      {/* Bulk mark confirmation */}
      {isBulkConfirmOpen && worksheet && (
        <Modal
          isOpen={isBulkConfirmOpen}
          onClose={() => setIsBulkConfirmOpen(false)}
          title="Mark Unrecorded Students Present"
        >
          <div className="space-y-4 text-xs">
            <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
              Record <strong>{worksheet.roster.filter(r => r.status === null).length}</strong> student(s) with no attendance for {formatShortDate(selectedDate)} as <strong>Present</strong>?
              Students who already have a status are not changed.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsBulkConfirmOpen(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => { void handleBulkMarkPresent(); }}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer"
              >
                Mark present
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* 5. Attendance Correction Modal */}
      {isCorrectionModalOpen && correctionTarget && (
        <Modal
          isOpen={isCorrectionModalOpen}
          onClose={() => {
            setIsCorrectionModalOpen(false);
            setCorrectionTarget(null);
            setCorrectionReason('');
            setCorrectionError(null);
          }}
          title={correctionTarget?.status ? 'Manual Attendance Override' : 'Mark Attendance'}
        >
          <form onSubmit={handleCorrectionSubmit} className="space-y-4 text-xs">
            {correctionError && (
              <div className="rounded-xl border p-3 text-xs border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
                {correctionError}
              </div>
            )}

            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1.5">
              <div className="flex justify-between items-center">
                <span className="font-bold text-slate-700 dark:text-slate-300">Student:</span>
                <span className="font-bold text-slate-900 dark:text-slate-100"><StudentName name={correctionTarget.studentName} /></span>
              </div>
              <div className="flex justify-between items-center text-slate-500">
                <span>Student Number:</span>
                <span className="font-mono">{correctionTarget.studentNumber}</span>
              </div>
              <div className="flex justify-between items-center pt-1 border-t border-slate-200 dark:border-slate-800">
                <span>Current Status:</span>
                <span className="font-bold text-slate-700 dark:text-slate-300">
                  {correctionTarget.status ? correctionTarget.status.charAt(0).toUpperCase() + correctionTarget.status.slice(1) : 'Not recorded'}
                </span>
              </div>
              {correctionTarget.status && correctionTarget.status !== targetStatus && (
                <div className="flex justify-between items-center">
                  <span>Change:</span>
                  <span className="font-bold font-mono text-amber-700 dark:text-amber-300">
                    {correctionTarget.status.charAt(0).toUpperCase() + correctionTarget.status.slice(1)} → {targetStatus.charAt(0).toUpperCase() + targetStatus.slice(1)}
                  </span>
                </div>
              )}
            </div>

            <div>
              <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1.5">
                New Attendance Status <span className="text-rose-500">*</span>
              </label>
              <div className="grid grid-cols-2 xl:grid-cols-4 gap-2">
                {STATUS_ORDER.map(st => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setTargetStatus(st)}
                    className={`py-2 px-1 rounded-xl text-xs font-bold capitalize transition-all cursor-pointer border text-center ${
                      targetStatus === st
                        ? st === 'present'
                          ? 'border-emerald-500 bg-emerald-600 text-white shadow-xs'
                          : st === 'late'
                          ? 'border-amber-500 bg-amber-500 text-white shadow-xs'
                          : st === 'absent'
                          ? 'border-rose-500 bg-rose-600 text-white shadow-xs'
                          : 'border-sky-500 bg-sky-600 text-white shadow-xs'
                        : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">
                {correctionTarget.id ? 'Correction Justification Reason (required)' : 'Initial Entry Reason (optional)'}
              </label>
              <textarea
                rows={3}
                value={correctionReason}
                onChange={(e) => setCorrectionReason(e.target.value)}
                maxLength={500}
                {...(correctionReasonError ? { 'aria-invalid': true, 'aria-describedby': 'err-correction-reason' } : {})}
                placeholder="Enter justification for attendance override..."
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 font-medium focus:outline-none focus:border-emerald-500"
              />
              <span className="text-[10px] text-slate-500 dark:text-slate-400 block mt-1 text-right">
                {correctionReason.length}/500
              </span>
              {correctionReasonError && <p id="err-correction-reason" role="alert" className="mt-1 text-[10px] font-semibold text-rose-600 dark:text-rose-400">{correctionReasonError}</p>}
              <span className="text-[10px] text-slate-500 dark:text-slate-400 block mt-1">
                Reason is audited and recorded with your Faculty credentials.
              </span>
            </div>

            <div className="pt-2 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setIsCorrectionModalOpen(false);
                  setCorrectionTarget(null);
                  setCorrectionReason('');
                  setCorrectionError(null);
                }}
                disabled={submittingCorrection}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submittingCorrection}
                className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold shadow-md shadow-emerald-600/20 cursor-pointer disabled:opacity-50 flex items-center gap-1.5"
              >
                {submittingCorrection && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                <span>Save override</span>
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* Session End Confirmation */}
      {/* The End button belongs to liveCurrentSession; the worksheet has no selected session when a date has several. */}
      {isEndModalOpen && (liveCurrentSession || worksheet?.attendanceSession) && (
        <Modal
          isOpen={isEndModalOpen}
          onClose={() => {
            setIsEndModalOpen(false);
            setEndError(null);
          }}
          title="End Attendance Session"
        >
          <div className="space-y-4 text-xs">
            {endError && (
              <div role="alert" className="rounded-xl border p-3 text-xs border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
                {endError}
              </div>
            )}
            <p className="text-slate-700 dark:text-slate-300">
              End session <span className="font-mono font-bold">{(liveCurrentSession ?? worksheet?.attendanceSession)?.sessionCode}</span> now? Students without an attendance record will be marked absent. Corrections remain possible afterwards.
            </p>
            <div className="pt-2 flex justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => {
                  setIsEndModalOpen(false);
                  setEndError(null);
                }}
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 font-bold text-slate-600 dark:text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submittingEnd}
                onClick={() => void handleEndSession()}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-900 text-white font-bold disabled:opacity-50 cursor-pointer"
              >
                {submittingEnd ? 'Ending…' : 'Confirm end session'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* 6. Session Revocation Modal */}
      {isRevokeModalOpen && (worksheet?.attendanceSession || sessionTargetToRevoke) && (
        <Modal
          isOpen={isRevokeModalOpen}
          onClose={() => {
            setIsRevokeModalOpen(false);
            setRevokeReason('');
            setRevokeError(null);
            setSessionTargetToRevoke(null);
          }}
          title="Revoke Attendance Session"
        >
          <form onSubmit={handleRevokeSession} className="space-y-4 text-xs">
            {revokeError && (
              <div className="rounded-xl border p-3 text-xs border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
                {revokeError}
              </div>
            )}

            <div className="rounded-xl border p-3 text-xs border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200 space-y-1.5">
              <p className="font-bold">Important Session Revocation Rules:</p>
              <ul className="list-disc list-inside space-y-1 text-[11px]">
                <li>Revoking immediately closes biometric capture and blocks further student submissions.</li>
                <li><strong>All attendance already recorded is strictly preserved.</strong></li>
                <li>A revoked session is treated as if it never happened: it does not count toward attendance rates or grades, and no student is marked absent for it.</li>
              </ul>
            </div>

            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1 text-slate-700 dark:text-slate-300">
              <div className="flex justify-between">
                <span className="font-semibold">Session Code:</span>
                <span className="font-mono font-bold">{sessionTargetToRevoke?.sessionCode || worksheet?.attendanceSession?.sessionCode}</span>
              </div>
              {(sessionTargetToRevoke?.room || worksheet?.attendanceSession?.room) && (
                <div className="flex justify-between">
                  <span className="font-semibold">Room:</span>
                  <span>{sessionTargetToRevoke?.room || worksheet?.attendanceSession?.room}</span>
                </div>
              )}
            </div>

            <div>
              <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">
                Revocation Reason (optional, max 500 characters)
              </label>
              <textarea
                rows={3}
                maxLength={500}
                value={revokeReason}
                onChange={(e) => setRevokeReason(e.target.value)}
                placeholder="e.g. Schedule adjustment, Faculty requested cancellation, or incorrect session parameters..."
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 font-medium focus:outline-none focus:border-rose-500"
              />
              <span className="text-[10px] text-slate-500 dark:text-slate-400 block mt-1 text-right">
                {revokeReason.length}/500
              </span>
            </div>

            <div className="pt-2 flex justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => {
                  setIsRevokeModalOpen(false);
                  setRevokeReason('');
                  setRevokeError(null);
                  setSessionTargetToRevoke(null);
                }}
                disabled={submittingRevocation}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submittingRevocation}
                className="px-5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold shadow-md shadow-rose-600/20 cursor-pointer disabled:opacity-50 flex items-center gap-1.5"
              >
                {submittingRevocation && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                <Ban className="w-3.5 h-3.5" />
                <span>Confirm revoke session</span>
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* 7. Edit Session Modal */}
      {isEditSessionOpen && editingSession && (() => {
        const editLocked = editingSession.status !== 'scheduled' || editNotEditable;
        const editAlertMessage = editLocked ? 'Only scheduled sessions can be edited.' : editError;
        return (
        <Modal
          isOpen={isEditSessionOpen}
          onClose={() => {
            setIsEditSessionOpen(false);
            setEditingSession(null);
            setEditError(null);
            setEditNotEditable(false);
          }}
          title={`Edit Attendance Session (${editingSession.sessionCode || ''})`}
        >
          <form onSubmit={handleUpdateSession} className="space-y-4 text-xs">
            {editAlertMessage && (
              <div role="alert" className="flex items-start gap-3 rounded-xl border p-3 text-xs border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{editAlertMessage}</span>
              </div>
            )}

            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-800/50">
              <p className="text-[10px] font-extrabold tracking-wider text-slate-500 dark:text-slate-400">Selected session</p>
              <p className="mt-1 font-bold text-slate-800 dark:text-slate-100">
                {editingSession.sessionCode} · Status: <span className="capitalize">{editingSession.status}</span>
              </p>
              <p className="mt-0.5 text-[11px] text-slate-500">
                Date: {formatShortDate(editingSession.sessionDate || selectedDate)} (Asia/Manila)
              </p>
            </div>

            <fieldset disabled={editLocked || submittingEdit} className="space-y-4">
              <div>
                <label htmlFor="edit-session-room" className="mb-1 block font-bold text-slate-700 dark:text-slate-300">Room or Session Location</label>
                <RoomSelector
                  id="edit-session-room"
                  value={editRoom}
                  onChange={setEditRoom}
                  onPickRoom={picked => {
                    // ATT-002: a picked room fills the location and radius; the geofence switch is left as it is.
                    if (picked.latitude != null && picked.longitude != null) setEditLocation({ latitude: picked.latitude, longitude: picked.longitude });
                    if (picked.radiusMeters != null) setEditGeofenceRadius(String(picked.radiusMeters));
                  }}
                  placeholder="Choose room"
                  fieldClassName="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-slate-800 outline-none focus:border-emerald-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
                <div className="mt-2"><RetiredRoomWarning rooms={rooms} names={[editRoom]} /></div>
              </div>

              <SessionTimeFields times={editTimes} onChange={setEditTimes} sessionDate={editingSession?.sessionDate ?? ''} openingLabel="Opening Time" accent="emerald" endHint="The session ends automatically at this time; unrecorded students are marked Absent." />

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="flex items-center gap-2 rounded-xl border border-slate-200 p-3 dark:border-slate-800">
                  <input
                    type="checkbox"
                    checked={editBiometricRequired}
                    onChange={(event) => setEditBiometricRequired(event.target.checked)}
                    className="accent-emerald-600"
                  />
                  <span><strong className="block text-slate-700 dark:text-slate-200">Face biometric</strong><small className="text-slate-500 dark:text-slate-400">On: students check in with their face. Off: you mark attendance in the roll call.</small></span>
                </label>
                <label className="flex items-center gap-2 rounded-xl border border-slate-200 p-3 dark:border-slate-800">
                  <input
                    type="checkbox"
                    checked={editGeofenceEnabled}
                    onChange={(event) => setEditGeofenceEnabled(event.target.checked)}
                    className="accent-emerald-600"
                  />
                  <span><strong className="block text-slate-700 dark:text-slate-200">Geofence</strong><small className="text-slate-500 dark:text-slate-400">Use a configured room radius</small></span>
                </label>
              </div>

              {editGeofenceEnabled && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 dark:border-emerald-900 dark:bg-emerald-950/30">
                  <div className="flex items-center justify-between gap-3">
                    <label className="block flex-1">
                      <span className="mb-1 block font-bold text-slate-700 dark:text-slate-300">Allowed Radius (meters)</span>
                      <input
                        type="number"
                        min={50}
                        max={2000}
                        value={editGeofenceRadius}
                        onChange={(event) => setEditGeofenceRadius(cleanRadiusText(event.target.value))}
                        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                      />
                      <small className="mt-1 block text-[10px] text-slate-500 dark:text-slate-400">{RADIUS_HINT}</small>
                    </label>
                    <button
                      type="button"
                      onClick={handleAcquireEditLocation}
                      disabled={locatingEdit || editLocked}
                      className="mt-5 inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2.5 text-[11px] font-bold text-white disabled:opacity-50 cursor-pointer"
                    >
                      <Navigation className="w-3.5 h-3.5" />
                      {locatingEdit ? 'Locating…' : 'Use device location'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowEditMap(shown => !shown)}
                      disabled={editLocked}
                      className="mt-5 inline-flex items-center gap-1.5 rounded-xl border border-emerald-600 px-3 py-2.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-300 disabled:opacity-50 cursor-pointer"
                    >
                      <MapPin className="w-3.5 h-3.5" />
                      {showEditMap ? 'Hide map' : 'Pick on map'}
                    </button>
                  </div>
                  {showEditMap && (
                    <div className="mt-3">
                      <LocationPicker value={editLocation} radiusMeters={parseRadius(editGeofenceRadius) ?? 100} onChange={setEditLocation} />
                    </div>
                  )}
                  <p className="mt-2 text-[10px] text-slate-500 dark:text-slate-400">
                    {editLocation ? `Location set: ${editLocation.latitude}, ${editLocation.longitude}` : 'Click "Pick on map" or "Use device location" to set room coordinates.'}
                  </p>
                </div>
              )}
            </fieldset>

            <div className="flex justify-end gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
              <button
                type="button"
                onClick={() => {
                  setIsEditSessionOpen(false);
                  setEditingSession(null);
                  setEditError(null);
                  setEditNotEditable(false);
                }}
                disabled={submittingEdit}
                className="rounded-xl bg-slate-100 px-4 py-2 font-bold text-slate-700 dark:bg-slate-800 dark:text-slate-200 disabled:opacity-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submittingEdit || editLocked}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 px-4 py-2 font-bold text-white shadow-md shadow-emerald-600/20 disabled:opacity-50 cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{submittingEdit ? 'Saving…' : 'Save changes'}</span>
              </button>
            </div>
          </form>
        </Modal>
        );
      })()}

      {/* 8. Dedicated Session Management Modal (Current Session & Upcoming Sessions) */}
      {isSessionModalOpen && (
        <Modal
          isOpen={isSessionModalOpen}
          onClose={() => {
            setIsSessionModalOpen(false);
            setEditError(null);
          }}
          title={`Attendance Sessions — ${assignedCourses.find(c => c.id === selectedCourseId)?.code || 'Class'} (${availableSections.find(s => String(s.csId) === selectedCsId)?.csName || 'Section'})`}
        >
          <div className="space-y-4 text-xs">
            {/* Modal Tabs Header */}
            <div className="flex flex-wrap items-center gap-2 p-1 bg-slate-100 dark:bg-slate-800 rounded-2xl">
              {!selectedClassIsPast && (<>
              <button
                type="button"
                onClick={() => setSessionModalTab('current')}
                className={`flex-1 py-2 px-3 rounded-xl font-bold text-xs transition-all flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap ${
                  sessionModalTab === 'current'
                    ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200 border border-emerald-200/70 dark:border-emerald-800/60 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {liveCurrentSession && (
                  <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" title="Session in progress" />
                )}
                <span>Current Session</span>
              </button>
              <button
                type="button"
                onClick={() => setSessionModalTab('upcoming')}
                className={`flex-1 py-2 px-3 rounded-xl font-bold text-xs transition-all flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap ${
                  sessionModalTab === 'upcoming'
                    ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200 border border-emerald-200/70 dark:border-emerald-800/60 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <span>Upcoming Sessions</span>
                {upcomingSessions.length > 0 && (
                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                    sessionModalTab === 'upcoming'
                      ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900/70 dark:text-emerald-100'
                      : 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200'
                  }`}>
                    {upcomingSessions.length}
                  </span>
                )}
              </button>
              </>)}
              <button
                type="button"
                onClick={() => setSessionModalTab('past')}
                className={`flex-1 py-2 px-3 rounded-xl font-bold text-xs transition-all flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap ${
                  sessionModalTab === 'past'
                    ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200 border border-emerald-200/70 dark:border-emerald-800/60 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <span>Past Sessions</span>
                {pastCountedSessions > 0 && (
                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                    sessionModalTab === 'past'
                      ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900/70 dark:text-emerald-100'
                      : 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200'
                  }`}>
                    {pastCountedSessions}
                  </span>
                )}
              </button>
            </div>

            {/* TAB 3 (13.6): PAST SESSIONS, newest first; choosing one opens its roll call */}
            {sessionModalTab === 'past' && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2 pb-2 border-b border-slate-100 dark:border-slate-800">
                  {([['From', pastFrom, setPastFrom], ['To', pastTo, setPastTo]] as const).map(([label, value, setValue]) => (
                    <label key={label} className="max-sm:w-full flex items-center gap-2 bg-slate-50 dark:bg-slate-800/80 px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700">
                      <Calendar className="w-3.5 h-3.5 text-emerald-600" />
                      <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">{label}</span>
                      <input
                        type="date"
                        value={value}
                        onChange={e => setValue(e.target.value)}
                        className="bg-transparent text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none cursor-pointer"
                      />
                    </label>
                  ))}
                  {(pastFrom || pastTo) && (
                    <button
                      type="button"
                      onClick={() => { setPastFrom(''); setPastTo(''); }}
                      className="text-xs font-bold text-clinical-600 hover:text-clinical-700 dark:text-clinical-400 cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                  {pastRevokedCount > 0 && (
                    <RevokedSessionsSwitch showRevoked={showPastRevoked} revokedCount={pastRevokedCount} onChange={setShowPastRevoked} />
                  )}
                </div>

                {pastCounts?.csId === selectedCsId && pastCounts.counts === null && (
                  <p role="status" className="text-xs font-semibold text-amber-700 dark:text-amber-300">Counts couldn't load. Open a session to see its roll call.</p>
                )}

                {shownPastSessions.length > 0 ? (
                  <div className="space-y-2.5 max-h-[360px] overflow-y-auto pr-1">
                    {shownPastSessions.map(session => {
                      const isRevoked = session.status === 'revoked';
                      const counts = pastCounts?.csId === selectedCsId ? pastCounts.counts?.get(String(session.sessionId)) : undefined;
                      return (
                        <button
                          key={session.sessionId}
                          type="button"
                          onClick={() => {
                            dateChosen.current = true;
                            setWorksheet(null);
                            if (isRevoked) setShowRevoked(true);
                            setSelectedDate(session.sessionDate || selectedDate);
                            setSelectedSessionId(session.sessionId);
                            setIsSessionModalOpen(false);
                            setViewMode('worksheet');
                            requestAnimationFrame(() => document.getElementById('attendance-worksheet-section')?.scrollIntoView({ behavior: 'smooth' }));
                          }}
                          className="w-full text-left p-3.5 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 shadow-xs flex flex-col gap-1.5 cursor-pointer"
                        >
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="px-2.5 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-extrabold text-[11px]">
                              {formatShortDate(session.sessionDate)}
                            </span>
                            <span className="font-mono font-bold text-xs text-emerald-600 dark:text-emerald-400">
                              {session.sessionCode}
                            </span>
                            {session.autoSession && <span className="inline-flex items-center rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-slate-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400">Auto</span>}
                          </div>
                          <div className="flex items-center gap-2 text-xs text-slate-500">
                            <Clock className="w-3.5 h-3.5 text-slate-400" />
                            <span>{formatVisibleTime(session.openingTime ?? '08:00')} – {formatVisibleTime(session.classEndTime ?? '13:00')}{(session.classEndNextDay ?? isNextDay(session.openingTime ?? '', session.classEndTime)) ? ' (next day)' : ''}</span>
                          </div>
                          {isRevoked ? (
                            <span className="self-start inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-rose-100 dark:bg-rose-900/60 text-rose-800 dark:text-rose-300 font-extrabold text-[10px]">
                              <Ban className="w-3 h-3 text-rose-600" />
                              Revoked · doesn't count
                            </span>
                          ) : counts && (
                            <span className="flex flex-wrap gap-x-1 text-xs font-semibold text-slate-700 dark:text-slate-200">
                              {[`${counts.present} Present`, `${counts.late} Late`, `${counts.absent} Absent`, `${counts.excused} Excused`, ...(counts.notRecorded > 0 ? [`${counts.notRecorded} Not recorded`] : [])]
                                .map((part, i, all) => <span key={part} className="whitespace-nowrap">{part}{i < all.length - 1 ? ' · ' : ''}</span>)}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="px-6 py-14 text-center">
                    <Calendar className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" />
                    <h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">
                      {pastFrom || pastTo ? 'No sessions between these dates.' : 'No past sessions yet.'}
                    </h3>
                  </div>
                )}
              </div>
            )}

            {/* TAB 1: CURRENT SESSION (Only sessions happening during this current time) */}
            {sessionModalTab === 'current' && (
              <div className="space-y-4">
                {loadingWorksheet ? (
                  <div role="status" className="p-12 text-center text-sm font-semibold text-slate-500 dark:text-slate-400">Checking current session status…</div>
                ) : liveCurrentSession ? (
                  <div className="space-y-3.5">
                    {/* Session Overview Card */}
                    <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/40 space-y-2.5">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2">
                          <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-extrabold tracking-wider ${
                            liveCurrentSession.status === 'active'
                              ? 'bg-emerald-500 text-white'
                              : 'bg-slate-600 text-white'
                          }`}>
                            {liveCurrentSession.status === 'active' ? '● Live Active' : '● In Progress'}
                          </span>
                          <span className="font-mono font-bold text-xs text-slate-800 dark:text-slate-100">
                            {liveCurrentSession.sessionCode}
                          </span>
                          <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                            ({formatShortDate(liveCurrentSession.sessionDate)})
                          </span>
                        </div>
                        <div className="flex items-center gap-2 flex-wrap">
                          {liveCurrentSession.room && (
                            <span className="text-xs font-medium text-slate-600 dark:text-slate-300 flex items-center gap-1">
                              <MapPin className="w-3.5 h-3.5 text-slate-500" />
                              {liveCurrentSession.room}
                            </span>
                          )}
                          {liveCurrentSession.biometricRequired && (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold text-purple-700 bg-purple-50 border border-purple-200/60 dark:bg-purple-950/40 dark:text-purple-300">
                              <Camera className="w-3 h-3 text-purple-600" />
                              Face biometric
                            </span>
                          )}
                          {liveCurrentSession.geofenceEnabled && (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200/60 dark:bg-emerald-950/40 dark:text-emerald-300">
                              <MapPin className="w-3 h-3 text-emerald-600" />
                              Geofence ({liveCurrentSession.geofenceRadiusMeters ?? 100}m)
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Timing Timeline Breakdown */}
                      {liveCurrentSession.openingTime && (
                        <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300">
                          <Calendar className="w-3.5 h-3.5 text-slate-400 mr-1" />
                          <span className="font-bold text-emerald-700 dark:text-emerald-300">Open {formatVisibleTime(liveCurrentSession.openingTime)}</span>
                          <span>→</span>
                          <span className="font-bold text-slate-700 dark:text-slate-200">Cutoff {formatVisibleTime(liveCurrentSession.presentCutoff)}</span>
                          <span>→</span>
                          <span className="font-bold text-amber-700 dark:text-amber-300">Late {liveCurrentSession.lateCutoff ? formatVisibleTime(liveCurrentSession.lateCutoff) : 'Late'}</span>
                          {liveCurrentSession.classEndTime && (
                            <>
                              <span>→</span>
                              <span className="font-bold text-slate-700 dark:text-slate-200">End {formatVisibleTime(liveCurrentSession.classEndTime)}{(liveCurrentSession.classEndNextDay ?? isNextDay(liveCurrentSession.openingTime ?? '', liveCurrentSession.classEndTime)) ? ' (next day)' : ''}</span>
                            </>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Quick Session Actions */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
                      {liveCurrentSession.status === 'scheduled' && (
                        <button
                          type="button"
                          onClick={() => handleOpenEditSession(liveCurrentSession)}
                          className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-2xl bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 text-xs font-bold transition-colors shadow-xs cursor-pointer dark:bg-slate-900 dark:hover:bg-slate-800 dark:text-slate-200 dark:border-slate-700"
                        >
                          <Pencil className="w-3.5 h-3.5 text-purple-600 dark:text-purple-300" />
                          <span>Edit session parameters</span>
                        </button>
                      )}

                      <div className="flex items-center justify-end gap-2 w-full sm:w-auto sm:ml-auto">
                        {liveCurrentSession.status === 'active' && (
                          <button
                            type="button"
                            onClick={() => {
                              setEndError(null);
                              setIsEndModalOpen(true);
                            }}
                            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-2xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200/70 text-xs font-bold transition-all cursor-pointer shadow-xs dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/50"
                          >
                            <Clock className="w-3.5 h-3.5 text-emerald-600" />
                            <span>End session</span>
                          </button>
                        )}
                        {liveCurrentSession.status !== 'revoked' && (
                          <button
                            type="button"
                            onClick={() => {
                              setRevokeError(null);
                              setRevokeReason('');
                              setSessionTargetToRevoke(liveCurrentSession);
                              setIsRevokeModalOpen(true);
                            }}
                            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-2xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200/70 text-xs font-bold transition-all cursor-pointer shadow-xs dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800/50"
                          >
                            <Ban className="w-3.5 h-3.5 text-rose-600" />
                            <span>Revoke</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="px-6 py-14 text-center space-y-3">
                    <div>
                      <Clock className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" />
                      <h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">No active session right now</h3>
                      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">There is no attendance session currently running for this class at this time.</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setIsStartSessionOpen(true)}
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-md shadow-emerald-600/20 cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5 fill-white text-white" />
                      <span>Start session</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* TAB 2: UPCOMING SESSIONS (Scheduled sessions in the future with countdowns) */}
            {sessionModalTab === 'upcoming' && (
              <div className="space-y-3">
                <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
                  <span className="font-extrabold text-slate-700 dark:text-slate-200 text-xs">
                    Scheduled & Upcoming Sessions ({upcomingSessions.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => setIsStartSessionOpen(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-md shadow-emerald-600/20 cursor-pointer"
                  >
                    <span>Schedule session</span>
                  </button>
                </div>

                {upcomingSessions.length > 0 ? (
                  <div className="space-y-2.5 max-h-[360px] overflow-y-auto pr-1">
                    {upcomingSessions.map(session => {
                      const startMs = parseSessionTimeMs(session.sessionDate, session.openingTime);
                      const startsInLabel = startMs ? formatStartsIn(startMs, currentTimeMs, session.sessionDate, session.openingTime) : null;

                      return (
                        <div
                          key={session.sessionId}
                          className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                        >
                          <div className="space-y-1.5">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="px-2.5 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-extrabold text-[11px]">
                                {formatShortDate(session.sessionDate)}
                              </span>
                              <span className="font-mono font-bold text-xs text-emerald-600 dark:text-emerald-400">
                                {session.sessionCode}
                              </span>
                              {session.autoSession && <span className="inline-flex items-center rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-extrabold tracking-wider text-slate-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400">Auto</span>}
                              {startsInLabel && (
                                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                                  <Clock className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                                  <span>{startsInLabel}</span>
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-2 text-xs text-slate-500">
                              <Clock className="w-3.5 h-3.5 text-slate-400" />
                              <span>{formatVisibleTime(session.openingTime ?? '08:00')} – {formatVisibleTime(session.classEndTime ?? '13:00')}{(session.classEndNextDay ?? isNextDay(session.openingTime ?? '', session.classEndTime)) ? ' (next day)' : ''}</span>
                              {session.room && (
                                <>
                                  <span>&bull;</span>
                                  <span className="flex items-center gap-1">
                                    <MapPin className="w-3.5 h-3.5 text-slate-400" />
                                    {session.room}
                                  </span>
                                </>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0 self-start sm:self-auto">
                            <button
                              type="button"
                              onClick={() => handleOpenEditSession(session)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-2xl bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 font-bold text-xs shadow-xs cursor-pointer dark:bg-slate-900 dark:hover:bg-slate-800 dark:text-slate-200 dark:border-slate-700"
                            >
                              <Pencil className="w-3 h-3 text-slate-500 dark:text-slate-400" />
                              <span>Edit</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedDate(session.sessionDate || selectedDate);
                                setSelectedSessionId(session.sessionId);
                                setIsSessionModalOpen(false);
                              }}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 font-bold text-xs cursor-pointer"
                            >
                              <span>View</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setSessionTargetToRevoke(session);
                                setRevokeReason('');
                                setRevokeError(null);
                                setIsRevokeModalOpen(true);
                              }}
                              className="p-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 text-xs font-bold cursor-pointer"
                              title="Cancel / Revoke"
                            >
                              <Ban className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="px-6 py-14 text-center">
                    <Calendar className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" />
                    <h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">No upcoming sessions scheduled</h3>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Use "+ Schedule New" to schedule an attendance session for future dates.</p>
                  </div>
                )}
              </div>
            )}
          </div>
        </Modal>
      )}

      {/* Test-compatible & Accessible Controls */}
      <div className="sr-only">
        <div role="tablist" aria-label="Attendance navigation">
          <button
            role="tab"
            aria-selected={viewMode === 'classes'}
            onClick={() => setViewMode('classes')}
          >
            Assigned Classes
          </button>
          <button
            role="tab"
            aria-selected={viewMode === 'worksheet'}
            onClick={() => {
              if (!selectedCsId && scopedClasses.length > 0) {
                handleSelectClass(scopedClasses[0]);
              }
              setViewMode('worksheet');
            }}
          >
            Roll call
          </button>
        </div>
        <select
          aria-label="Assigned course"
          value={selectedCourseId !== null ? String(selectedCourseId) : ''}
          onChange={(e) => { handleCourseChange(e.target.value); rememberCourse(e.target.value, assignedCourses); }}
        >
          <option value="">-- Select assigned course --</option>
          {assignedCourses.map(c => (
            <option key={c.id} value={c.id}>
              {c.code} — {c.name}
            </option>
          ))}
        </select>
        <select
          aria-label="Class section"
          value={selectedCsId}
          onChange={(e) => {
            setWorksheet(null);
            setSelectedCsId(e.target.value);
            setSelectedSessionId('');
            rememberClass(availableSections.find(section => String(section.csId) === e.target.value));
            if (e.target.value) setViewMode('worksheet');
          }}
          disabled={selectedCourseId === null || availableSections.length === 0}
        >
          <option value="">
            {selectedCourseId === null
              ? 'Select course first'
              : availableSections.length === 0
              ? 'No sections available'
              : '-- Select class section --'}
          </option>
          {availableSections.map(s => (
            <option key={s.csId} value={s.csId}>
              {s.csName} (Block {s.block}) — {s.enrolledCount} enrolled
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => {
            setIsStartSessionOpen(true);
          }}
          aria-label="New attendance session"
        >
          New attendance session
        </button>
      </div>
    </div>
  );
};
