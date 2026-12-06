import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Ban,
  BookOpen,
  Calendar,
  CalendarDays,
  Camera,
  CheckCircle2,
  Clock,
  Clock3,
  History,
  Layers,
  MapPin,
  Pencil,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { Card } from '../../components/Card';
import { showFeedback } from '../../components/FeedbackCenter';
import { Modal } from '../../components/Modal';
import Tabs from '../../components/Tabs';
import { StartSessionModal, type StartSessionValues } from '../../components/StartSessionModal';
import { useRuntimeConfig } from '../../context/RuntimeConfigContext';
import { DEVELOPMENT_LOCATION_FIXTURES } from '../../services/developmentProviders';
import { RevokedSessionsSwitch } from '../../components/RevokedSessionsSwitch';
import { meetingVenueLines } from '../../utils/scheduleHelper';
import { isNextDay, sessionEndOffsetMs } from '../../utils/sessionTimes';
import { formatVisibleTime } from '../../utils/timeDisplay';
import { apiFieldErrors } from '../../utils/apiFieldErrors';
import { formatSchoolYear } from '../../utils/schoolYear';
import { SortableHeader, ariaSort, comparePersonNames, compareValues, type SortState } from '../../components/SortableHeader';
import { sheetName } from '../../utils/officialGradeSheetExport';
import {
  REVOKED_SESSION_VIEW_ONLY_NOTE, countRevokedSessions, matchesRollCallFilters, revokedHiddenText, visibleSessions,
  type OverriddenFilter, type RecordedByFilter,
} from '../../utils/attendanceRollCall';
import {
  getSecretaryAttendanceApi,
  getSecretaryProfileApi,
  getSecretaryDashboardKpisApi,
  getSecretaryExcusedRequestsApi,
  getSecretaryActiveAttendanceSessionApi,
  startSecretaryAttendanceSessionApi,
  overrideSecretaryAttendanceApi,
  createSecretaryExcusedRequestApi,
  cancelSecretaryExcusedRequestApi,
  type AttendanceExcusedRequest,
  endSecretaryAttendanceSessionApi,
  revokeSecretaryAttendanceSessionApi,
  type ClassMeeting,
  type ClassSessionDefaults,
} from '../../services/apiClient';

type AttendanceItem = Awaited<ReturnType<typeof getSecretaryAttendanceApi>>['records'][number];
type SessionItem = NonNullable<Awaited<ReturnType<typeof getSecretaryAttendanceApi>>['sessions']>[number];

type Section = { classId: string; className: string; courseCode?: string; courseName?: string; semester?: string; schoolYear?: string; classroomName?: string | null; meetings?: ClassMeeting[]; enrolledCount?: number };

const semesterLabel = (value?: string | null) => {
  const v = (value ?? '').toLowerCase();
  return v.includes('1st') ? '1st Semester' : v.includes('2nd') ? '2nd Semester' : v.includes('summer') ? 'Summer' : (value ?? '');
};

// A row belongs to the section by class id, or by course code when the data carries no class id.
const inSection = (section: Section | undefined, item: { classId?: string; subjectCode?: string }) =>
  !section || (section.classId && item.classId ? item.classId === section.classId : !section.courseCode || item.subjectCode === section.courseCode);

const statusClass: Record<string, string> = {
  present: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  late: 'bg-amber-500/10 text-amber-700 dark:text-amber-400',
  absent: 'bg-rose-500/10 text-rose-700 dark:text-rose-400',
  excused: 'bg-sky-500/10 text-sky-700 dark:text-sky-400',
};

const sessionStatusClass: Record<string, string> = {
  active: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  scheduled: 'bg-blue-500/10 text-blue-700 dark:text-blue-400',
  ended: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
  revoked: 'bg-rose-500/10 text-rose-700 dark:text-rose-400',
};

const nextDayTag = (s: { openingTime?: string | null; classEndTime?: string | null; classEndNextDay?: boolean }) =>
  (s.classEndNextDay ?? isNextDay(s.openingTime ?? '', s.classEndTime)) ? ' (next day)' : '';

const formatSessionTime = (value?: string | null) => {
  return formatVisibleTime(value);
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

const statusWord = (status?: string | null): string => status ? status.charAt(0).toUpperCase() + status.slice(1) : 'Excused';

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
  return timeLabel ? `Starts in ${diffDays} days (${sessionDate} at ${timeLabel})` : `Starts in ${diffDays} days (${sessionDate})`;
};

export const AttendanceList: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const config = useRuntimeConfig();
  const simulationEnabled = config.providers.location.active === 'development-mock' && config.features.browser_attendance_prototype;

  // Navigation mode: 'classes' (Grid) or 'worksheet' (Detailed roll call worksheet)
  const [viewMode, setViewMode] = useState<'classes' | 'worksheet'>(() => {
    return searchParams.get('view') === 'worksheet' ? 'worksheet' : 'classes';
  });

  const [records, setRecords] = useState<AttendanceItem[]>([]);
  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const [className, setClassName] = useState('');
  const [classroomName, setClassroomName] = useState('');
  const [query, setQuery] = useState(() => searchParams.get('student') ?? '');
  const [date, setDate] = useState(() => searchParams.get('date') ?? manilaDateToday());
  const [selectedCardId, setSelectedCardId] = useState('');
  const [sections, setSections] = useState<Section[]>([]);
  const [currentSchoolYear, setCurrentSchoolYear] = useState('');
  // Latest Secretary request per "studentId:sessionId": the pending one, else the last decided one.
  const [requestsByRow, setRequestsByRow] = useState<Record<string, AttendanceExcusedRequest>>({});
  const [cancelTarget, setCancelTarget] = useState<AttendanceExcusedRequest | null>(null);
  const [isPhone, setIsPhone] = useState(() => window.matchMedia('(max-width: 767px)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)');
    const onChange = () => setIsPhone(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  const [sessionId, setSessionId] = useState(() => searchParams.get('sessionId') ?? searchParams.get('session') ?? '');
  const [sessionRecords, setSessionRecords] = useState<AttendanceItem[]>([]);
  const [sessionLoading, setSessionLoading] = useState(false);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const sessionRequest = useRef(0);
  const loadRequest = useRef(0);
  const saving = useRef(false);
  const [status, setStatus] = useState('all');
  const [rosterSort, setRosterSort] = useState<SortState<'none' | 'student' | 'status'>>({ key: 'student', dir: 'asc' });
  const [overriddenFilter, setOverriddenFilter] = useState<OverriddenFilter>('all');
  const [recordedByFilter, setRecordedByFilter] = useState<RecordedByFilter>('all');
  // Revoked sessions are hidden until asked for; not remembered between visits.
  const [showRevoked, setShowRevoked] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Manual Override modal state
  const [selectedRecord, setSelectedRecord] = useState<AttendanceItem | null>(null);
  const [overrideStatus, setOverrideStatus] = useState<'present' | 'late' | 'absent' | 'excused'>('present');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedbackState] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  // Also raise the corner notice: the banner is off-screen when the page is scrolled.
  const setFeedback = (f: { type: 'success' | 'error'; text: string } | null) => {
    setFeedbackState(f);
    if (f) showFeedback(f.text, f.type);
  };

  // Dedicated Session Management Modal (Current Session & Upcoming Sessions tabs)
  const [isSessionModalOpen, setIsSessionModalOpen] = useState(false);
  const [sessionModalTab, setSessionModalTab] = useState<'current' | 'upcoming'>('current');

  // End Session confirmation modal
  const [isEndModalOpen, setIsEndModalOpen] = useState(false);
  const [sessionTargetToEnd, setSessionTargetToEnd] = useState<SessionItem | null>(null);
  const [submittingEnd, setSubmittingEnd] = useState(false);
  const [endError, setEndError] = useState<string | null>(null);

  // Revoke Session modal
  const [isRevokeModalOpen, setIsRevokeModalOpen] = useState(false);
  const [sessionTargetToRevoke, setSessionTargetToRevoke] = useState<SessionItem | null>(null);
  const [revokeReason, setRevokeReason] = useState('');
  const [reasonError, setReasonError] = useState<string | null>(null); // shown under the Reason field
  const [submittingRevoke, setSubmittingRevoke] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  // Live timer tick (updates every 10s so sessions automatically transition when opening time arrives)
  const [currentTimeMs, setCurrentTimeMs] = useState<number>(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentTimeMs(Date.now());
    }, 10000);
    return () => clearInterval(timer);
  }, []);

  // Start Session pop-up: current-school-year sections only (REG-006); a past-year section can never start a session.
  const [isStartOpen, setIsStartOpen] = useState(false);
  const [startSections, setStartSections] = useState<Array<{ classId: string; className: string; classroomName: string; courseCode?: string; meetings?: ClassMeeting[]; classDefaults?: ClassSessionDefaults }>>([]);
  const [startCsId, setStartCsId] = useState('');
  const [otherLiveName, setOtherLiveName] = useState<string | null>(null);
  const startCsIdRef = useRef('');
  startCsIdRef.current = startCsId;
  const startLocation = useMemo(() => (simulationEnabled
    ? { latitude: DEVELOPMENT_LOCATION_FIXTURES.inside.latitude ?? 13.1436, longitude: DEVELOPMENT_LOCATION_FIXTURES.inside.longitude ?? 123.7438 }
    : null), [simulationEnabled]);

  const readOtherLive = async (csId: string, list: Array<{ classId: string; className: string }>) => {
    const others = await Promise.all(list.filter(sec => sec.classId !== csId).map(async sec => (
      (await getSecretaryActiveAttendanceSessionApi(Number(sec.classId)).catch(() => null))?.activeSession?.status === 'active' ? sec.className : null
    )));
    return others.find(name => name !== null) ?? null;
  };

  const openStartSession = async () => {
    setIsStartOpen(true);
    try {
      const kpis = await getSecretaryDashboardKpisApi('current');
      const fromServer = kpis?.assignedClasses?.length ? kpis.assignedClasses : kpis?.assignedClass?.classId ? [kpis.assignedClass] : [];
      const list = fromServer.map(sec => ({ classId: sec.classId, className: sec.className, classroomName: sec.classroomName ?? '', courseCode: 'courseCode' in sec ? (sec.courseCode as string) : undefined, meetings: 'meetings' in sec ? sec.meetings : undefined, classDefaults: 'presentGraceMinutes' in sec ? sec as ClassSessionDefaults : undefined }));
      const chosen = list.find(sec => sec.classId === (startCsIdRef.current || String(kpis?.assignedClass?.classId ?? ''))) ?? list[0] ?? null;
      setStartSections(list);
      setStartCsId(chosen?.classId ?? '');
      setOtherLiveName(chosen ? await readOtherLive(chosen.classId, list) : null);
    } catch { /* The pop-up reports a missing section when it is submitted. */ }
  };

  const selectStartSection = async (classId: string) => {
    setStartCsId(classId);
    setOtherLiveName(await readOtherLive(classId, startSections).catch(() => null));
  };

  const handleStartSession = async (values: StartSessionValues, confirmOverlap?: boolean) => {
    const csId = parseInt(startCsId, 10);
    const { location } = values;
    const res = await startSecretaryAttendanceSessionApi({
      csId,
      sessionDate: values.sessionDate,
      meetingDay: values.meetingDay,
      room: values.room || undefined,
      biometricRequired: values.biometricRequired,
      geofenceEnabled: values.geofenceEnabled,
      geofenceRadiusMeters: values.geofenceEnabled ? values.geofenceRadiusMeters : undefined,
      openingTime: values.openingTime,
      presentCutoff: values.presentCutoff,
      lateCutoff: values.lateCutoff,
      classEndTime: values.classEndTime,
      ...(values.geofenceEnabled && location
        ? { geofenceLatitude: location.latitude, geofenceLongitude: location.longitude, latitude: location.latitude, longitude: location.longitude }
        : {}),
      confirmOverlap: confirmOverlap || undefined,
    });
    setIsStartOpen(false);
    setSessionId(''); // reopen on the new live session once the list reloads
    setFeedback({
      type: 'success',
      text: res.session.status === 'scheduled'
        ? `Session scheduled for ${values.sessionDate} at ${formatVisibleTime(values.openingTime)} (Asia/Manila). Session code: ${res.session.sessionCode}`
        : `Attendance session started. The class roll call is now live. Session code: ${res.session.sessionCode}`,
    });
    setRefreshVersion(version => version + 1);
    void load();
  };

  useEffect(() => {
    if (searchParams.get('startSession') !== '1') return;
    void openStartSession();
    setSearchParams(prev => {
      const next = new URLSearchParams(prev);
      next.delete('startSession');
      return next;
    }, { replace: true });
  }, [searchParams]);

  const loadExcused = () => getSecretaryExcusedRequestsApi()
    .then(res => {
      const next: Record<string, AttendanceExcusedRequest> = {};
      for (const r of res.requests) {
        const key = `${r.studentId}:${r.sessionId ?? ''}`;
        const kept = next[key];
        if (r.status === 'pending' || !kept || (kept.status !== 'pending' && (r.decidedAt ?? '') > (kept.decidedAt ?? ''))) next[key] = r;
      }
      setRequestsByRow(next);
    })
    .catch(() => { /* Keep the last known requests. */ });

  // quiet = background refresh: no spinner, keeps the last good data on failure, and a later load/End/Revoke/override makes it stale.
  const load = async (quiet = false) => {
    if (saving.current) return;
    const requestId = quiet ? loadRequest.current : ++loadRequest.current;
    if (!quiet) {
      setLoading(true);
      setError('');
    }
    try {
      const [attendance, profile, dashboard] = await Promise.all([
        getSecretaryAttendanceApi(),
        getSecretaryProfileApi(),
        getSecretaryDashboardKpisApi().catch(() => null),
      ]);
      if (loadRequest.current !== requestId) return;
      setRecords(attendance.records || []);
      setSessions(attendance.sessions || []);
      setClassName(profile.profile.assignedClassName || dashboard?.assignedClass?.className || '');
      setClassroomName(profile.profile.classroomName || dashboard?.assignedClass?.classroomName || '');
      setSections((dashboard?.assignedClasses?.length ? dashboard.assignedClasses : dashboard?.assignedClass?.classId ? [dashboard.assignedClass] : []) as Section[]);
      setCurrentSchoolYear(dashboard?.currentSchoolYear ?? '');
      void loadExcused();
    } catch (requestError) {
      if (loadRequest.current !== requestId || quiet) return;
      setRecords([]);
      setSessions([]);
      setError(requestError instanceof Error ? requestError.message : 'Could not load attendance. Select Retry or reload the page.');
    } finally {
      if (!quiet && loadRequest.current === requestId) setLoading(false);
    }
  };

  const handleOpenOverride = (record: AttendanceItem) => {
    if (saving.current || loading || sessionLoading) return;
    setSelectedRecord(record);
    const validStatuses = ['present', 'late', 'absent', 'excused'];
    setOverrideStatus((validStatuses.includes(record.status) ? record.status : 'present') as 'present' | 'late' | 'absent' | 'excused');
    setReason('');
    setReasonError(null);
    setFeedback(null);
  };

  const reasonRequired = Boolean(selectedRecord && (overrideStatus === 'excused' || (selectedRecord.status && selectedRecord.status !== 'not_recorded')));

  const handleCancelRequest = async () => {
    if (!cancelTarget) return;
    setSubmitting(true);
    try {
      await cancelSecretaryExcusedRequestApi(cancelTarget.id);
      setFeedback({ type: 'success', text: 'Request cancelled.' });
      setCancelTarget(null);
      await loadExcused();
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Could not cancel the request. Try again.' });
      setCancelTarget(null);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveOverride = async () => {
    if (!selectedRecord || saving.current || loading || sessionLoading) return;
    const trimmedReason = reason.trim().replace(/\s+/g, ' ');
    if ((reasonRequired || trimmedReason) && (trimmedReason.length < 8 || trimmedReason.length > 500)) {
      setReasonError('Provide a reason of 8–500 characters.');
      return;
    }
    if (overrideStatus === selectedRecord.status) {
      setFeedback({ type: 'error', text: 'Choose a different attendance status.' });
      return;
    }

    saving.current = true;
    ++loadRequest.current;
    ++sessionRequest.current;
    setSubmitting(true);
    setFeedback(null);
    setReasonError(null);
    try {
      const targetSessionId = selectedRecord.attendanceSessionId ? Number(selectedRecord.attendanceSessionId) : undefined;
      if (overrideStatus === 'excused') {
        const response = await createSecretaryExcusedRequestApi({
          studentId: selectedRecord.studentId,
          recordId: selectedRecord.id || undefined,
          sessionId: targetSessionId,
          reason: trimmedReason,
        });
        setFeedback({ type: 'success', text: response.message || 'Excused request sent to Faculty for approval.' });
        void loadExcused();
        setSelectedRecord(null);
        setReason('');
        setRefreshVersion(version => version + 1);
        return;
      }

      await overrideSecretaryAttendanceApi({
        studentId: selectedRecord.studentId,
        recordId: selectedRecord.id,
        sessionId: targetSessionId,
        date: selectedRecord.date,
        status: overrideStatus,
        reason: trimmedReason || undefined,
      });
      setFeedback({ type: 'success', text: 'Request sent to your class Faculty for approval.' });
      void loadExcused();
      setSelectedRecord(null);
      setReason('');
      setRefreshVersion(version => version + 1);
    } catch (err) {
      const fieldError = apiFieldErrors(err).reason;
      if (fieldError) setReasonError(fieldError);
      else setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not send the request. Try again.',
      });
    } finally {
      saving.current = false;
      setSubmitting(false);
    }
  };

  const handleEndSession = async () => {
    if (!sessionTargetToEnd) return;
    ++loadRequest.current;
    ++sessionRequest.current;
    setSubmittingEnd(true);
    setEndError(null);
    try {
      await endSecretaryAttendanceSessionApi({ sessionId: sessionTargetToEnd.sessionId });
      setIsEndModalOpen(false);
      setSessionTargetToEnd(null);
      setIsSessionModalOpen(false);
      setFeedback({ type: 'success', text: `Session ${sessionTargetToEnd.sessionCode} ended successfully.` });
      setRefreshVersion(version => version + 1);
      void load();
    } catch (err) {
      setEndError(err instanceof Error ? err.message : 'Could not end the session. Try again.');
    } finally {
      setSubmittingEnd(false);
    }
  };

  const handleRevokeSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sessionTargetToRevoke) return;
    ++loadRequest.current;
    ++sessionRequest.current;
    setSubmittingRevoke(true);
    setRevokeError(null);
    try {
      await revokeSecretaryAttendanceSessionApi({
        sessionId: sessionTargetToRevoke.sessionId,
        reason: revokeReason.trim() || null,
      });
      setIsRevokeModalOpen(false);
      setSessionTargetToRevoke(null);
      setRevokeReason('');
      setIsSessionModalOpen(false);
      setFeedback({ type: 'success', text: `Session ${sessionTargetToRevoke.sessionCode} revoked successfully.` });
      setRefreshVersion(version => version + 1);
      void load();
    } catch (err) {
      setRevokeError(err instanceof Error ? err.message : 'Could not revoke the session. Try again.');
    } finally {
      setSubmittingRevoke(false);
    }
  };

  useEffect(() => {
    void load();
    return () => { ++loadRequest.current; };
  }, []);

  // Live refresh (as Faculty): while an active or scheduled session exists, reload every 30 s unless a write is in flight.
  const writeInFlight = useRef(false);
  writeInFlight.current = submitting || submittingEnd || submittingRevoke;
  const hasOpenSession = sessions.some(s => s.status === 'active' || s.status === 'scheduled');
  useEffect(() => {
    if (!hasOpenSession) return;
    const timer = setInterval(() => {
      if (saving.current || writeInFlight.current) return;
      void load(true);
      if (!sessionId) return;
      const requestId = sessionRequest.current;
      getSecretaryAttendanceApi({ sessionId })
        .then(response => { if (sessionRequest.current === requestId) setSessionRecords(response.records); })
        .catch(() => { /* Keep the last successful roster. */ });
    }, 30000);
    return () => clearInterval(timer);
  }, [hasOpenSession, sessionId]);

  useEffect(() => {
    const requestId = ++sessionRequest.current;
    setSessionRecords([]);
    setSelectedRecord(null);
    if (!sessionId) { setSessionLoading(false); return; }
    setSessionLoading(true);
    setError('');
    getSecretaryAttendanceApi({ sessionId })
      .then(response => { if (sessionRequest.current === requestId) setSessionRecords(response.records); })
      .catch(err => { if (sessionRequest.current === requestId) setError(err instanceof Error ? err.message : 'Could not load the session roster. Try again.'); })
      .finally(() => { if (sessionRequest.current === requestId) setSessionLoading(false); });
    return () => { ++sessionRequest.current; };
  }, [sessionId, refreshVersion]);

  // Dynamically classify Current Session (happening right now) vs Upcoming Sessions (scheduled in the future)
  const { liveCurrentSession, upcomingSessions } = useMemo(() => {
    let current: SessionItem | null = null;
    const upcoming: SessionItem[] = [];

    for (const session of sessions) {
      if (session.status === 'revoked' || session.status === 'ended') {
        continue;
      }

      const sDate = session.sessionDate || session.date;
      const startMs = parseSessionTimeMs(sDate, session.openingTime);
      const endBase = parseSessionTimeMs(sDate, session.classEndTime || '23:59');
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
      }
    }

    upcoming.sort((a, b) => {
      const aTime = parseSessionTimeMs(a.sessionDate || a.date, a.openingTime) ?? 0;
      const bTime = parseSessionTimeMs(b.sessionDate || b.date, b.openingTime) ?? 0;
      return aTime - bTime;
    });

    return { liveCurrentSession: current, upcomingSessions: upcoming };
  }, [sessions, currentTimeMs]);

  const dates = useMemo(() => Array.from(new Set([...records.map(record => record.date), ...sessions.map(session => session.date)])).sort().reverse(), [records, sessions]);
  const subjects = useMemo(() => Array.from(new Set([...records.map(record => record.subjectCode), ...sessions.map(session => session.subjectCode)].filter(Boolean))).sort(), [records, sessions]);

  // One card per section the Secretary holds (REG-006); unknown values are left out, never invented.
  const assignedClassCards = useMemo(() => {
    const base: Section[] = sections.length > 0 ? sections
      : subjects.length > 0 ? subjects.map(sub => ({ classId: '', className, courseCode: sub, classroomName }))
      : className ? [{ classId: '', className, classroomName }] : [];
    return base.map((sec) => {
      const scope = base.length > 1 ? sec : undefined;
      const subRecords = records.filter(r => inSection(scope, r));
      return {
        ...sec,
        id: sec.classId || sec.courseCode || sec.className,
        courseTitle: [sec.courseCode, sec.courseName].filter(Boolean).join(' — ') || sec.className,
        term: [semesterLabel(sec.semester), sec.schoolYear].filter(Boolean),
        venue: meetingVenueLines(sec.meetings, sec.classroomName),
        // Server count of active enrollments; attendance rows only as a fallback for older responses.
        enrolledCount: typeof sec.enrolledCount === 'number' ? sec.enrolledCount : new Set(subRecords.map(r => r.studentId)).size,
        hasLiveSession: Boolean(liveCurrentSession && inSection(scope, liveCurrentSession)),
        yearLevel: subRecords[0]?.yearLevel,
      };
    });
  }, [sections, subjects, records, className, classroomName, liveCurrentSession]);
  const activeCard = assignedClassCards.find(c => c.id === selectedCardId) ?? assignedClassCards[0];
  const scopedCard = assignedClassCards.length > 1 ? activeCard : undefined; // a single section needs no filtering

  // Filtered Roster for Worksheet View
  const filtersActive = query.trim() !== '' || status !== 'all' || overriddenFilter !== 'all' || recordedByFilter !== 'all';
  const clearFilters = () => { setQuery(''); setStatus('all'); setOverriddenFilter('all'); setRecordedByFilter('all'); };
  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return (sessionId ? sessionRecords : []).filter((record) => {
      if (date && record.date !== date) return false;
      if (!matchesRollCallFilters(record, overriddenFilter, recordedByFilter)) return false;
      if (!inSection(scopedCard, record)) return false;
      if (status !== 'all') {
        if (status === 'unrecorded') {
          if (record.status && record.status !== 'not_recorded') return false;
        } else if (record.status !== status) {
          return false;
        }
      }
      if (!needle) return true;
      return record.studentName.toLocaleLowerCase().includes(needle) || sheetName({ ...record, name: record.studentName }).toLocaleLowerCase().includes(needle) || record.studentNumber.toLocaleLowerCase().includes(needle) || record.subjectCode.toLocaleLowerCase().includes(needle);
    });
  }, [date, query, sessionRecords, sessionId, status, scopedCard, overriddenFilter, recordedByFilter]);
  const sortedRecords = useMemo(() => rosterSort.key === 'none' ? filtered : [...filtered].sort((a, b) => (
    rosterSort.key === 'student'
      ? comparePersonNames(a, b, rosterSort.dir)
      : compareValues(a.status, b.status, rosterSort.dir)
  )), [filtered, rosterSort]);

  const dateSessions = useMemo(() => sessions.filter(s => inSection(scopedCard, s) && (!date || (s.sessionDate || s.date) === date)), [sessions, date, scopedCard]);
  const revokedSessionCount = countRevokedSessions(dateSessions);
  const shownSessions = visibleSessions(dateSessions, showRevoked);
  // A session queued for the selected date, shown while it is not running yet.
  const scheduledSession = dateSessions.find(session => session.status === 'scheduled') ?? null;
  const allSessionsHidden = dateSessions.length > 0 && shownSessions.length === 0;
  // The roll call opens on the live session, else the most recent one for the date.
  const autoSessionId = (shownSessions.find(s => s.sessionId === liveCurrentSession?.sessionId)
    ?? [...shownSessions].sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''))[0])?.sessionId ?? '';
  // Auto-pick once per opened worksheet/date/session list, so a deliberate "Choose a session" stays chosen.
  const autoPickKey = useRef('');
  useEffect(() => {
    if (viewMode !== 'worksheet' || loading || !autoSessionId) return;
    const key = `${date}|${dateSessions.map(s => s.sessionId).join(',')}`;
    if (key === autoPickKey.current) return;
    autoPickKey.current = key;
    if (!sessionId) setSessionId(autoSessionId);
  }, [viewMode, loading, sessionId, autoSessionId, date, dateSessions]);
  useEffect(() => { if (viewMode !== 'worksheet') autoPickKey.current = ''; }, [viewMode]);
  const openSession = sessions.find(s => s.sessionId === sessionId);
  const revokedSessionOpen = openSession?.status === 'revoked';
  const handleRevokedSwitch = (show: boolean) => {
    setShowRevoked(show);
    // Hiding the revoked session being viewed clears it; the auto-pick then reopens the session the roll call opens on.
    if (!show && revokedSessionOpen) { setSessionId(''); autoPickKey.current = ''; }
  };

  // Attendance rate & straightforward counts (strictly adheres to backend contract tests)
  const present = filtered.filter((record) => record.status === 'present').length;
  const late = filtered.filter((record) => record.status === 'late').length;
  const absent = filtered.filter((record) => record.status === 'absent').length;
  const excused = filtered.filter((record) => record.status === 'excused').length;
  const recorded = filtered.filter((record) => record.status && record.status !== 'not_recorded').length;

  const isRecorded = (record: AttendanceItem) => Boolean(record.status && record.status !== 'not_recorded');

  const methodChip = (record: AttendanceItem) => isRecorded(record) ? (
    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border border-blue-200/80 dark:border-blue-800 bg-blue-50/60 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300">
      {record.verificationMethod === 'biometric' && !record.overrideReason
        ? <Camera className="w-3.5 h-3.5 stroke-[2.2]" />
        : <UserCheck className="w-3.5 h-3.5 stroke-[2.2]" />}
      <span>{attendanceMethodLabel(record.verificationMethod, record.overrideReason)}</span>
    </span>
  ) : <span className="text-slate-500 dark:text-slate-400 text-xs">—</span>;

  const statusChip = (record: AttendanceItem) => (
    <>
      <span
        className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border ${
          record.status === 'present'
            ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
            : record.status === 'late'
            ? 'border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300'
            : record.status === 'absent'
            ? 'border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300'
            : record.status === 'excused'
            ? 'border-sky-300 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300'
            : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
        }`}
      >
        <span className="text-sm leading-none">•</span>
        <span className="capitalize">{isRecorded(record) ? record.status : 'Not recorded'}</span>
      </span>
      {(() => {
        const req = requestsByRow[`${record.studentId}:${record.attendanceSessionId ?? ''}`];
        if (!req || (req.status !== 'pending' && record.excusedApprovedByFaculty)) return null;
        const label = req.status === 'pending' ? `${statusWord(req.requestedStatus)} requested` : req.status === 'approved' ? 'Approved' : 'Rejected';
        return (
          <div className="mt-1">
            <span title={req.decisionNote || undefined} className="inline-flex items-center rounded-full border border-dashed border-sky-300 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/40 px-2.5 py-0.5 text-[11px] font-bold text-sky-700 dark:text-sky-300">{label}</span>
            {req.status !== 'pending' && req.decisionNote && <span className="block text-[11px] text-slate-500 dark:text-slate-400">{req.decisionNote}</span>}
          </div>
        );
      })()}
    </>
  );

  const actionControl = (record: AttendanceItem) => revokedSessionOpen ? (
    <span className="text-xs font-bold text-slate-500 dark:text-slate-400">View-only</span>
  ) : record.excusedApprovedByFaculty ? (
    <span className="text-xs font-bold text-slate-500 dark:text-slate-400">Approved by Faculty</span>
  ) : requestsByRow[`${record.studentId}:${record.attendanceSessionId ?? ''}`]?.status === 'pending' ? (
    <button
      type="button"
      onClick={() => setCancelTarget(requestsByRow[`${record.studentId}:${record.attendanceSessionId ?? ''}`])}
      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-200 dark:border-rose-800 bg-white dark:bg-slate-800 text-rose-700 dark:text-rose-300 text-xs font-bold shadow-2xs transition-all cursor-pointer"
    >
      <span>Cancel request</span>
    </button>
  ) : (
    <button
      type="button"
      onClick={() => handleOpenOverride(record)}
      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700/60 text-slate-700 dark:text-slate-200 text-xs font-bold shadow-2xs transition-all cursor-pointer"
    >
      <Pencil className="w-3.5 h-3.5 text-slate-500" />
      <span>{isRecorded(record) ? 'Override' : 'Mark'}</span>
    </button>
  );

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-12 animate-fade-in">

      {/* Global Error Banner */}
      {error && (
        <div role="alert" className="flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="flex-1">{error}</span>
          <button
            type="button"
            disabled={submitting}
            onClick={() => {
              setRefreshVersion(version => version + 1);
              void load();
            }}
            className="font-bold underline cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Global Feedback Banner */}
      {feedback && (
        <div
          role="status"
          className={`flex items-start justify-between gap-3 rounded-xl border p-3 text-xs animate-fade-in ${
            feedback.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200'
              : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200'
          }`}
        >
          <div className="flex items-start gap-3">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            ) : (
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            )}
            <span>{feedback.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-slate-500 dark:text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 text-xs cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* ========================================================================= */}
      {/* VIEW 1: ASSIGNED CLASSES GRID (100% Mirrors Faculty Layout & Interactions) */}
      {/* ========================================================================= */}
      {viewMode === 'classes' && (
        <div className="space-y-6 animate-fade-in">
          <div className="space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-extrabold text-slate-800 dark:text-slate-100 flex items-center gap-2">
                  <span>My Assigned Classes</span>
                  <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400">
                    {assignedClassCards.length}
                  </span>
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Click a card to view its live attendance roll call, session controls, and student roster.
                </p>
              </div>

              {/* Term Selector */}
              {currentSchoolYear && (
                <div className="flex items-center gap-2 shrink-0">
                  <div className="px-3 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl text-xs font-bold text-slate-700 dark:text-slate-200 shadow-xs">
                    {formatSchoolYear(currentSchoolYear)} (Current)
                  </div>
                </div>
              )}
            </div>

            {loading ? (
              <div role="status" className="rounded-3xl border border-slate-200/80 bg-white p-12 text-center text-sm font-semibold text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">Loading classes…</div>
            ) : assignedClassCards.length === 0 ? (
              <div className="rounded-3xl border border-slate-200 bg-white px-6 py-14 text-center dark:border-slate-800 dark:bg-slate-900">
                <BookOpen className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" />
                <h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">No classes assigned to this workspace.</h3>
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-4 sm:gap-5">
                {assignedClassCards.map((c) => {
                  return (
                    <div
                      key={c.id}
                      onClick={() => {
                        setSelectedCardId(c.id);
                        setViewMode('worksheet');
                      }}
                      className="group relative rounded-2xl p-4 sm:p-5 border border-slate-200/80 dark:border-slate-800 hover:border-blue-300 dark:hover:border-blue-800/50 hover:shadow-md transition-all duration-200 cursor-pointer flex flex-col justify-between space-y-3.5 bg-white dark:bg-slate-900 shadow-xs"
                    >
                      <div className="space-y-2.5">
                        {/* Top Row: Secretary Blue Badge, Section Label & Live Dot */}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="whitespace-nowrap px-2.5 py-1 rounded-lg bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 text-[10px] font-extrabold tracking-wider">
                            {[c.courseCode, c.yearLevel ? `Year ${c.yearLevel}` : ''].filter(Boolean).join(' • ')}
                          </span>

                          <div className="flex items-center gap-2">
                            <span className="whitespace-nowrap text-xs font-bold text-blue-600 dark:text-blue-400">
                              {c.className}
                            </span>

                            {/* Live Session Dot Indicator */}
                            {c.hasLiveSession ? (
                              <span className="inline-flex whitespace-nowrap items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 animate-pulse">
                                <span className="relative flex h-2 w-2">
                                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                                  <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
                                </span>
                                Live
                              </span>
                            ) : (
                              <span className="inline-flex whitespace-nowrap items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-medium text-slate-500 dark:text-slate-500 bg-slate-50 dark:bg-slate-800/60 border border-slate-200/50 dark:border-slate-700/50">
                                <span className="w-1.5 h-1.5 rounded-full bg-slate-300 dark:bg-slate-600" />
                                Idle
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Course Title */}
                        <h3 className="text-sm sm:text-base font-extrabold font-heading text-slate-900 dark:text-slate-100 group-hover:text-blue-700 dark:group-hover:text-blue-300 transition-colors line-clamp-2">
                          {c.courseTitle}
                        </h3>

                        {/* Class Details: Blue Calendar & MapPin Icons */}
                        <div className="space-y-1.5 text-xs text-slate-500 dark:text-slate-400">
                          {c.term.length > 0 && (
                            <div className="flex items-center gap-2">
                              <Calendar className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                              <span>{c.term.join(' • ')}</span>
                            </div>
                          )}
                          {c.venue.length > 0 && (
                            <div className="flex items-start gap-2">
                              <MapPin className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                              <div className="min-w-0 break-words">
                                {c.venue.map(line => (
                                  <div key={line.label}><strong className="text-slate-700 dark:text-slate-200">{line.label}:</strong> {line.value}</div>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Card Bottom Row: Students Count & Actions */}
                      <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700 dark:text-slate-200">
                          <Users className="w-4 h-4 text-slate-400" />
                          <span>{c.enrolledCount} Students</span>
                        </div>

                        <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
                          {/* Sessions button */}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSessionModalTab(c.hasLiveSession ? 'current' : 'upcoming');
                              setIsSessionModalOpen(true);
                            }}
                            className="inline-flex items-center justify-center gap-1.5 text-xs font-bold px-3 xl:max-[1439px]:px-2 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 dark:bg-blue-950/40 dark:hover:bg-blue-900/50 text-blue-700 dark:text-blue-300 border border-blue-200/60 dark:border-blue-800/50 transition-all cursor-pointer whitespace-nowrap"
                          >
                            <Clock className="w-3.5 h-3.5 text-blue-600 dark:text-blue-300" />
                            <span>Sessions</span>
                          </button>

                          {/* View Attendance button */}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedCardId(c.id);
                              setViewMode('worksheet');
                            }}
                            className="inline-flex items-center justify-center text-xs font-bold px-3 xl:max-[1439px]:px-2 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white shadow-sm shadow-blue-600/20 transition-all cursor-pointer whitespace-nowrap"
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
      {/* VIEW 2: DEDICATED ATTENDANCE WORKSHEET VIEW (100% Mirrors Faculty Layout)  */}
      {/* ========================================================================= */}
      {viewMode === 'worksheet' && (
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
                <span className="px-2.5 py-0.5 rounded-lg text-xs font-mono font-extrabold bg-blue-100 dark:bg-blue-950/60 text-blue-800 dark:text-blue-300">
                  {activeCard?.courseCode || activeCard?.className || className || 'Section'}
                </span>
                <span className="text-xs font-bold text-slate-500 dark:text-slate-400">&bull;</span>
                <span className="text-xs font-bold text-slate-600 dark:text-slate-300">
                  {activeCard?.className || className || 'Class Section'}
                </span>
                {activeCard && activeCard.term.length > 0 && (
                  <>
                    <span className="text-xs font-bold text-slate-500 dark:text-slate-400">&bull;</span>
                    <span className="text-xs font-bold text-slate-500 dark:text-slate-400">
                      {activeCard.term.join(' ')}
                    </span>
                  </>
                )}
              </div>

              <h1 className="text-2xl sm:text-3xl font-extrabold font-heading text-slate-900 dark:text-slate-50 tracking-tight">
                {`${activeCard?.courseCode || activeCard?.className || className || 'Class'} Attendance Worksheet`}
              </h1>

              <div className="flex flex-wrap items-center gap-4 mt-3 text-xs text-slate-500 dark:text-slate-400">
                <div className="flex items-center gap-1.5">
                  <Users className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                  <span className="font-bold text-slate-700 dark:text-slate-200">{activeCard?.enrolledCount ?? filtered.length} Enrolled Students</span>
                </div>

                {activeCard && activeCard.venue.length > 0 && (
                  <div className="flex items-start gap-1.5">
                    <MapPin className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                    <div className="min-w-0 break-words">
                      {activeCard.venue.map(line => (
                        <div key={line.label}><strong>{line.label}:</strong> {line.value}</div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Session strip: read-only status on the left, actions on the right (phone: stacked) */}
            <div className="flex flex-col gap-3.5 rounded-2xl border border-slate-200/80 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-900/40 sm:flex-row sm:items-end sm:justify-between sm:gap-4 sm:p-4">
              <div role="status" aria-live="polite" className="min-w-0 flex-1">
                <span className="text-[10px] font-extrabold tracking-wider text-slate-500 dark:text-slate-400">Session status</span>
                <div className="mt-1.5">
                  {loading || sessionLoading ? (
                    <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-[10px] font-extrabold tracking-wider text-slate-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400">
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      Checking
                    </span>
                  ) : liveCurrentSession ? (
                    <span className="inline-flex max-w-full flex-col items-start gap-0.5 rounded-full border border-blue-300/80 bg-blue-50 px-3.5 py-1.5 text-blue-700 dark:border-blue-700/60 dark:bg-blue-950/50 dark:text-blue-200">
                      <span className="inline-flex items-center gap-1.5 text-[10px] font-extrabold tracking-wider">
                        <span className="relative flex h-2 w-2">
                          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                          <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
                        </span>
                        Live session
                      </span>
                      <span className="mt-0.5 flex max-w-full flex-wrap items-center gap-x-1.5 gap-y-0.5 pl-[14px] text-[11px] font-semibold">
                        {liveCurrentSession.sessionCode && (
                          <span className="break-words font-mono font-bold text-blue-800 dark:text-blue-200">{liveCurrentSession.sessionCode}</span>
                        )}
                        {liveCurrentSession.openingTime && (
                          <span className="text-blue-700/90 dark:text-blue-200/90">&middot; started {formatVisibleTime(liveCurrentSession.openingTime)}</span>
                        )}
                      </span>
                    </span>
                  ) : scheduledSession ? (
                    <span className="inline-flex max-w-full flex-col items-start gap-0.5 rounded-full border border-indigo-500/20 bg-indigo-500/10 px-3.5 py-1.5 text-indigo-700 dark:text-indigo-300">
                      <span className="text-[10px] font-extrabold tracking-wider">Scheduled session</span>
                      <span className="mt-0.5 flex max-w-full flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] font-semibold text-indigo-700/90 dark:text-indigo-200/90">
                        {scheduledSession.sessionDate && <span>{scheduledSession.sessionDate}</span>}
                        <span>{formatVisibleTime(scheduledSession.openingTime)}&ndash;{formatVisibleTime(scheduledSession.classEndTime)}</span>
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
                <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      setSessionModalTab(liveCurrentSession ? 'current' : 'upcoming');
                      setIsSessionModalOpen(true);
                    }}
                    className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-2xl bg-blue-50 px-3.5 py-2 text-xs font-bold text-blue-700 shadow-xs transition-all hover:bg-blue-100 dark:bg-blue-950/40 dark:text-blue-300 dark:hover:bg-blue-900/50 border border-blue-200/70 dark:border-blue-800/50 cursor-pointer sm:w-auto"
                  >
                    <Clock className="w-3.5 h-3.5 text-blue-600 dark:text-blue-300" />
                    <span>Sessions</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setRefreshVersion(version => version + 1);
                      void load();
                    }}
                    disabled={loading || submitting || sessionLoading}
                    aria-label="Refresh attendance worksheet"
                    className="inline-flex min-h-11 min-w-11 w-full items-center justify-center rounded-xl bg-slate-100 p-2 text-slate-600 transition-all hover:bg-slate-200 disabled:opacity-50 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700 cursor-pointer sm:w-auto"
                    title="Refresh worksheet"
                  >
                    <RefreshCw className={`w-4 h-4 ${loading || sessionLoading ? 'animate-spin' : ''}`} />
                  </button>

                  {!liveCurrentSession ? (
                    <button
                      type="button"
                      onClick={() => void openStartSession()}
                      className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-2xl bg-blue-600 px-4 py-2 text-xs font-bold text-white shadow-md shadow-blue-600/20 transition-all hover:bg-blue-700 cursor-pointer sm:w-auto"
                    >
                      <Play className="w-3.5 h-3.5 fill-white" />
                      <span>Start session</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void openStartSession()}
                      className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-2xl bg-blue-600 px-4 py-2 text-xs font-bold text-white shadow-md shadow-blue-600/20 transition-all hover:bg-blue-700 cursor-pointer sm:w-auto"
                    >
                      <Calendar className="w-3.5 h-3.5" />
                      <span>Schedule session</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* 2. Streamlined Worksheet Controls & Search Bar */}
          <Card className="p-4 border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs space-y-3">
            <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
              {/* Left: Worksheet Date with Quick 'Jump to Today' */}
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-2 bg-slate-50 dark:bg-slate-800/80 px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700">
                  <Calendar className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                  <span className="text-[10px] font-extrabold tracking-wider text-slate-500 dark:text-slate-400">Attendance Date:</span>
                  <input
                    type="date"
                    value={date}
                    disabled={submitting}
                    onChange={(e) => {
                      setDate(e.target.value);
                      setSessionId('');
                    }}
                    className="bg-transparent text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none cursor-pointer"
                  />
                </div>

                {date !== manilaDateToday() && (
                  <button
                    type="button"
                    onClick={() => {
                      setDate(manilaDateToday());
                      setSessionId('');
                    }}
                    className="px-3 py-2 rounded-xl text-xs font-bold bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition-colors cursor-pointer"
                  >
                    Jump to today
                  </button>
                )}

                {date && (
                  <button
                    type="button"
                    onClick={() => {
                      setDate('');
                      setSessionId('');
                    }}
                    className="px-3 py-2 rounded-xl text-xs font-bold text-slate-500 dark:text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 transition-colors cursor-pointer"
                  >
                    Clear date
                  </button>
                )}
              </div>

              {/* Right: Search Input & Attendance Status Filter */}
              <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2.5 flex-1 max-w-full xl:max-w-none">
                <div className="relative flex-1">
                  <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search student name or ID..."
                    className="w-full pl-9 pr-3 py-2 bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-800 dark:text-slate-100 focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div className="w-full sm:w-44 shrink-0">
                  <select
                    value={status}
                    onChange={(e) => setStatus(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:border-blue-500 cursor-pointer"
                  >
                    <option value="all">All statuses ({filtered.length})</option>
                    <option value="present">Present ({present})</option>
                    <option value="late">Late ({late})</option>
                    <option value="absent">Absent ({absent})</option>
                    <option value="excused">Excused ({excused})</option>
                    <option value="unrecorded">Not recorded ({filtered.length - recorded})</option>
                  </select>
                </div>

                <div className="w-full sm:w-44 shrink-0">
                  <select
                    aria-label="Changed"
                    value={overriddenFilter}
                    onChange={(e) => setOverriddenFilter(e.target.value as OverriddenFilter)}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:border-blue-500 cursor-pointer"
                  >
                    <option value="all">Changed: All</option>
                    <option value="overridden">Changed</option>
                    <option value="original">Unchanged</option>
                  </select>
                </div>

                <div className="w-full sm:w-44 shrink-0">
                  <select
                    aria-label="Recorded by"
                    value={recordedByFilter}
                    onChange={(e) => setRecordedByFilter(e.target.value as RecordedByFilter)}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:border-blue-500 cursor-pointer"
                  >
                    <option value="all">Recorded by: All</option>
                    <option value="biometric">Biometric</option>
                    <option value="faculty">Faculty manual</option>
                    <option value="secretary">Secretary manual</option>
                  </select>
                </div>
              </div>
            </div>

            {/* Optional Sessions Switcher */}
            {dateSessions.length > 0 && (
              <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-100 dark:border-slate-800/80 text-xs">
                {shownSessions.length > 0 && (
                <label className="flex min-w-0 max-w-full items-center gap-2 font-bold text-slate-600 dark:text-slate-300">
                  <span className="shrink-0 text-[10px] tracking-wider text-slate-500 dark:text-slate-400">Switch Session:</span>
                  <select
                    value={sessionId}
                    disabled={submitting}
                    onChange={(e) => setSessionId(e.target.value)}
                    className="min-w-0 max-w-full rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-bold text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                  >
                    <option value="">Choose a session</option>
                    {shownSessions.map((s) => (
                      <option key={s.sessionId} value={s.sessionId}>
                        {s.subjectCode} · {s.date} · {s.sessionCode} ({s.status})
                      </option>
                    ))}
                  </select>
                </label>
                )}
                {revokedSessionCount > 0 && (
                  <RevokedSessionsSwitch showRevoked={showRevoked} revokedCount={revokedSessionCount} disabled={submitting} onChange={handleRevokedSwitch} />
                )}
              </div>
            )}
          </Card>

          {revokedSessionOpen && openSession && (
            <div className="space-y-1 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
              <div className="flex items-center gap-2">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-rose-100 dark:bg-rose-900/60 text-rose-800 dark:text-rose-300 font-extrabold text-[10px] tracking-wider">
                  <Ban className="w-3 h-3 text-rose-600" />
                  Session revoked
                </span>
                <span className="inline-flex items-center px-2 py-0.5 rounded-full border border-rose-300 dark:border-rose-800 bg-white dark:bg-slate-900 text-rose-700 dark:text-rose-300 font-extrabold text-[10px] tracking-wider">
                  View-only
                </span>
                <span className="font-mono text-slate-500 font-bold">Code: {openSession.sessionCode}</span>
              </div>
              <p className="text-slate-600 dark:text-slate-300">
                Biometric capture is closed; further student submissions are blocked. All recorded attendance is preserved. {REVOKED_SESSION_VIEW_ONLY_NOTE}
              </p>
            </div>
          )}

          {/* 3. Summary Count Cards (Straightforward counts). They describe one session, so they wait for one. */}
          {sessionId && !allSessionsHidden && (<>
          <div className="flex flex-wrap items-center gap-2 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 px-4 py-3 shadow-xs">
            <span className="text-xs font-extrabold text-slate-800 dark:text-slate-100 mr-2">
              Class Roll Call ({filtered.length} students)
            </span>
            <span className="rounded-lg bg-emerald-500/10 px-2.5 py-1 text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
              Present: {present}
            </span>
            <span className="rounded-lg bg-amber-500/10 px-2.5 py-1 text-[10px] font-bold text-amber-700 dark:text-amber-300">
              Late: {late}
            </span>
            <span className="rounded-lg bg-rose-500/10 px-2.5 py-1 text-[10px] font-bold text-rose-700 dark:text-rose-300">
              Absent: {absent}
            </span>
            <span className="rounded-lg bg-sky-500/10 px-2.5 py-1 text-[10px] font-bold text-sky-700 dark:text-sky-300">
              Excused: {excused}
            </span>
            <span className="ml-auto text-[10px] font-bold text-slate-500 dark:text-slate-400">
              {recorded} of {filtered.length} recorded
            </span>
          </div>

          {/* One count line, as on the Faculty roll call: the six tiles repeated the same numbers. */}
          </>)}

          {/* 4. Main Worksheet Register */}
          {allSessionsHidden || !sessionId ? (
            <Card className="p-6 text-center space-y-3">
              <p role="status" className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                {allSessionsHidden
                  ? revokedHiddenText(revokedSessionCount)
                  : dateSessions.length === 0
                    ? (date
                      // Spelled out so it cannot be misread against the date box's own mm/dd format.
                      ? `No attendance session on ${new Date(`${date}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}.${liveCurrentSession ? '' : ' Use Start session above to begin one.'}`
                      : 'This class has no attendance sessions yet.')
                    : 'Choose a session to manage its attendance.'}
              </p>
              {!allSessionsHidden && dateSessions.length === 0 && date && sessions.some(s => inSection(scopedCard, s)) && (
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button type="button" onClick={() => { setDate(''); setSessionId(''); }}
                    className="px-4 py-2 rounded-2xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer">
                    Show earlier sessions
                  </button>
                </div>
              )}
            </Card>
          ) : (
          <Card className="p-0 overflow-hidden border border-slate-200/80 dark:border-slate-800 shadow-xs">
            {isPhone ? (
              // Phones: one stacked block per student instead of a sideways-scrolling table.
              <div className="max-h-[560px] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/60">
                {loading || sessionLoading ? (
                  <div role="status" className="p-12 text-center text-sm font-semibold text-slate-500 dark:text-slate-400">Loading persisted attendance…</div>
                ) : filtered.length === 0 ? (
                  <div className="px-6 py-14 text-center">
                    <Search className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" />
                    <h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">No attendance records match this filter.</h3>
                    {filtersActive && (
                      <button type="button" onClick={clearFilters} className="mt-3 inline-flex min-h-10 items-center gap-1.5 rounded-lg px-3 text-xs font-bold text-blue-700 hover:bg-blue-50 dark:text-blue-300 dark:hover:bg-blue-950/40">
                        <X className="h-3.5 w-3.5" />Clear filters
                      </button>
                    )}
                  </div>
                ) : (
                  sortedRecords.map((record) => (
                    <div key={record.id || `${record.studentId}-${record.attendanceSessionId}`} className="space-y-3 p-4 text-xs">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <span className="block break-words font-bold text-slate-800 dark:text-slate-100 text-sm">{sheetName({ ...record, name: record.studentName })}</span>
                          <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">{record.studentNumber} • Year {record.yearLevel || 1}</span>
                        </div>
                        <div className="shrink-0 text-right" data-testid="attendance-status"><span className="sr-only">Attendance Status: </span>{statusChip(record)}</div>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                        <div className="flex items-center gap-2 font-bold text-slate-700 dark:text-slate-200">
                          <Clock className="w-4 h-4 text-slate-400 stroke-[2.2]" />
                          <span><span className="sr-only">Check-In Time: </span>{formatCheckInTime(record.timeRecorded)}</span>
                        </div>
                        <div><span className="sr-only">Verification Method: </span>{methodChip(record)}</div>
                      </div>
                      <div className="flex justify-end">{actionControl(record)}</div>
                    </div>
                  ))
                )}
              </div>
            ) : (
              <div className="table-pin table-pin-first">
                <table className="w-full min-w-[640px] text-left text-xs border-collapse">
                  <thead className="sticky top-0 bg-slate-50 dark:bg-slate-900 border-b border-slate-100 dark:border-slate-800 text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 z-10">
                    <tr>
                      <th className="py-3 px-4 sm:py-4 sm:px-6" aria-sort={ariaSort(rosterSort, 'student')}><SortableHeader label="Student Details" sortKey="student" sort={rosterSort} onSort={setRosterSort} /></th>
                      <th className="py-3 px-4 sm:py-4 sm:px-6">Check-In Time</th>
                      <th className="py-3 px-4 sm:py-4 sm:px-6">Verification Method</th>
                      <th className="py-3 px-4 sm:py-4 sm:px-6" aria-sort={ariaSort(rosterSort, 'status')}><SortableHeader label="Attendance Status" sortKey="status" sort={rosterSort} onSort={setRosterSort} /></th>
                      <th className="py-3 px-4 sm:py-4 sm:px-6 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60 font-medium">
                    {loading || sessionLoading ? (
                      <tr>
                        <td colSpan={5} role="status" className="p-12 text-center text-sm font-semibold text-slate-500 dark:text-slate-400">Loading persisted attendance…</td>
                      </tr>
                    ) : filtered.length === 0 ? (
                      <tr>
                        <td colSpan={5}>
                          <div className="px-6 py-14 text-center">
                            <Search className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" />
                            <h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">No attendance records match this filter.</h3>
                            {filtersActive && (
                      <button type="button" onClick={clearFilters} className="mt-3 inline-flex min-h-10 items-center gap-1.5 rounded-lg px-3 text-xs font-bold text-blue-700 hover:bg-blue-50 dark:text-blue-300 dark:hover:bg-blue-950/40">
                        <X className="h-3.5 w-3.5" />Clear filters
                      </button>
                    )}
                          </div>
                        </td>
                      </tr>
                    ) : (
                      sortedRecords.map((record) => (
                        <tr
                          key={record.id || `${record.studentId}-${record.attendanceSessionId}`}
                          className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30 transition-colors"
                        >
                          {/* Column 1: STUDENT DETAILS */}
                          <td className="py-3 px-4 sm:py-4 sm:px-6">
                            <span className="font-bold text-slate-800 dark:text-slate-100 block text-xs sm:text-sm">
                              {sheetName({ ...record, name: record.studentName })}
                            </span>
                            <span className="text-[11px] text-slate-500 dark:text-slate-400 font-medium">
                              {record.studentNumber} • Year {record.yearLevel || 1}
                            </span>
                          </td>

                          {/* Column 2: CHECK-IN TIME */}
                          <td className="py-3 px-4 sm:py-4 sm:px-6">
                            <div className="flex items-center gap-2 text-slate-700 dark:text-slate-200 font-bold text-xs sm:text-sm">
                              <Clock className="w-4 h-4 text-slate-400 stroke-[2.2]" />
                              <span>{formatCheckInTime(record.timeRecorded)}</span>
                            </div>
                          </td>

                          {/* Column 3: VERIFICATION METHOD */}
                          <td className="py-3 px-4 sm:py-4 sm:px-6">
                            {methodChip(record)}
                          </td>

                          {/* Column 4: ATTENDANCE STATUS */}
                          <td className="py-3 px-4 sm:py-4 sm:px-6" data-testid="attendance-status">
                            {statusChip(record)}
                          </td>

                          {/* Column 5: ACTIONS */}
                          <td className="py-3 px-4 sm:py-4 sm:px-6 text-right">
                            {actionControl(record)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* 5. Dedicated Session Management Modal (Current Session & Upcoming)         */}
      {/* ========================================================================= */}
      {isSessionModalOpen && (
        <Modal
          isOpen={isSessionModalOpen}
          onClose={() => setIsSessionModalOpen(false)}
          title={<>Attendance Sessions — <span className="whitespace-nowrap">{activeCard?.className || className || 'Class Section'}</span></>}
        >
          <div className="space-y-4 text-xs">
            <Tabs
              variant="section"
              color="blue"
              label="Attendance sessions"
              value={sessionModalTab}
              onChange={setSessionModalTab}
              className="w-full [&>button]:flex-1"
              tabs={[
                {
                  id: 'current',
                  label: 'Current Session',
                  icon: liveCurrentSession ? <span className="h-2 w-2 rounded-full bg-emerald-400" title="Session in progress" /> : <Clock className="h-4 w-4" />,
                },
                { id: 'upcoming', label: 'Upcoming Sessions', icon: <CalendarDays className="h-4 w-4" />, count: upcomingSessions.length },
              ]}
            />

            {/* TAB 1: CURRENT SESSION */}
            {sessionModalTab === 'current' && (
              <div className="space-y-4">
                {liveCurrentSession ? (
                  <div className="space-y-3.5">
                    {/* Session Overview Card */}
                    <div className="p-4 rounded-2xl bg-blue-50/70 dark:bg-blue-950/30 border border-blue-200/80 dark:border-blue-900 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-sm font-extrabold text-blue-700 dark:text-blue-300">
                            {liveCurrentSession.sessionCode}
                          </span>
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold tracking-wider bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                            {liveCurrentSession.status}
                          </span>
                        </div>
                        <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                          {liveCurrentSession.sessionDate || liveCurrentSession.date}
                        </span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs pt-1 text-slate-700 dark:text-slate-300">
                        {liveCurrentSession.subjectCode && (
                          <div>
                            <span className="font-semibold text-slate-500 dark:text-slate-400">Subject: </span>
                            <span className="font-bold">{liveCurrentSession.subjectCode}</span>
                          </div>
                        )}
                        {liveCurrentSession.room && (
                          <div>
                            <span className="font-semibold text-slate-500 dark:text-slate-400">Room: </span>
                            <span className="font-bold">{liveCurrentSession.room}</span>
                          </div>
                        )}
                        <div>
                          <span className="font-semibold text-slate-500 dark:text-slate-400">Time Window: </span>
                          <span>
                            {liveCurrentSession.openingTime ? formatSessionTime(liveCurrentSession.openingTime) : '—'} – {liveCurrentSession.classEndTime ? formatSessionTime(liveCurrentSession.classEndTime) + nextDayTag(liveCurrentSession) : '—'}
                          </span>
                        </div>
                        {liveCurrentSession.presentCutoff && (
                          <div>
                            <span className="font-semibold text-slate-500 dark:text-slate-400">Present Cutoff: </span>
                            <span>{formatSessionTime(liveCurrentSession.presentCutoff)}</span>
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap gap-1.5 pt-1">
                        <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                          {liveCurrentSession.biometricRequired !== false ? 'Face biometric required' : 'Biometric optional'}
                        </span>
                        {liveCurrentSession.geofenceEnabled && (
                          <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                            Geofence: {liveCurrentSession.geofenceRadiusMeters ?? 100}m
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Quick Session Actions */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                      <button
                        type="button"
                        onClick={() => {
                          setSessionId(liveCurrentSession.sessionId);
                          setDate(liveCurrentSession.sessionDate || liveCurrentSession.date || '');
                          setViewMode('worksheet');
                          setIsSessionModalOpen(false);
                        }}
                        className="px-3.5 py-2 rounded-xl text-xs font-bold bg-blue-600 text-white hover:bg-blue-700 shadow-md shadow-blue-600/20 transition-all cursor-pointer"
                      >
                        View roll call for this session
                      </button>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setSessionTargetToEnd(liveCurrentSession);
                            setIsEndModalOpen(true);
                          }}
                          className="px-3 py-2 rounded-xl text-xs font-bold bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition-all cursor-pointer"
                        >
                          End session
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSessionTargetToRevoke(liveCurrentSession);
                            setRevokeReason('');
                            setRevokeError(null);
                            setIsRevokeModalOpen(true);
                          }}
                          className="px-3 py-2 rounded-xl text-xs font-bold bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/40 dark:hover:bg-rose-900/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-900 transition-all cursor-pointer"
                        >
                          Revoke session
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="px-6 py-14 text-center">
                    <Clock className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" />
                    <h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">No active attendance session is running right now.</h3>
                    <p className="mx-auto mt-1 max-w-sm text-xs text-slate-500 dark:text-slate-400">
                      When a scheduled session arrives at its opening time, it will automatically appear here.
                    </p>
                    <div className="pt-2">
                      <button
                        type="button"
                        onClick={() => { setIsSessionModalOpen(false); void openStartSession(); }}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 text-white font-bold text-xs shadow-md shadow-blue-600/20 hover:bg-blue-700 cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5 fill-white" />
                        <span>Start session</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* TAB 2: UPCOMING SESSIONS */}
            {sessionModalTab === 'upcoming' && (
              <div className="space-y-4">
                <div className="flex flex-col gap-3 border-b border-slate-100 pb-3 dark:border-slate-800 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <p className="text-sm font-bold text-slate-800 dark:text-slate-100">Scheduled sessions</p>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">Plan attendance for this class in advance.</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => { setIsSessionModalOpen(false); void openStartSession(); }}
                    className="inline-flex min-h-10 shrink-0 items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-bold text-white shadow-sm shadow-blue-600/20 transition-colors hover:bg-blue-700"
                  >
                    <CalendarDays className="h-4 w-4" />
                    <span>Schedule session</span>
                  </button>
                </div>
                {upcomingSessions.length === 0 ? (
                  <div className="px-6 py-14 text-center">
                    <Calendar className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" />
                    <h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">No sessions scheduled yet</h3>
                    <p className="mx-auto mt-1 max-w-sm text-xs text-slate-500 dark:text-slate-400">
                      Scheduled sessions for this class will appear here. Create one when you are ready to plan attendance.
                    </p>
                  </div>
                ) : (
                  upcomingSessions.map((s) => {
                    const sDate = s.sessionDate || s.date;
                    const startMs = parseSessionTimeMs(sDate, s.openingTime);
                    const countdown = startMs !== null ? formatStartsIn(startMs, currentTimeMs, sDate, s.openingTime) : 'Upcoming';

                    return (
                      <div
                        key={s.sessionId}
                        className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-2xs"
                      >
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-bold text-slate-800 dark:text-slate-100">{s.subjectCode || 'Class Session'}</span>
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold tracking-wider bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800">
                              {countdown}
                            </span>
                            <span className="font-mono text-xs text-slate-500 dark:text-slate-400">({s.sessionCode})</span>
                            {s.autoSession && <span className="inline-flex items-center rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-extrabold tracking-wider text-slate-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400">Auto</span>}
                          </div>
                          <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
                            <span>Date: {sDate}</span>
                            <span>Time: {formatSessionTime(s.openingTime)} – {formatSessionTime(s.classEndTime)}{nextDayTag(s)}</span>
                            {s.room && <span>Room: {s.room}</span>}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setSessionId(s.sessionId);
                              setDate(sDate);
                              setViewMode('worksheet');
                              setIsSessionModalOpen(false);
                            }}
                            className="px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 cursor-pointer"
                          >
                            View
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSessionTargetToRevoke(s);
                              setRevokeReason('');
                              setRevokeError(null);
                              setIsRevokeModalOpen(true);
                            }}
                            className="px-3 py-1.5 rounded-lg text-xs font-bold bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-900 cursor-pointer"
                          >
                            Revoke
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>
        </Modal>
      )}

      {/* 6. End Session Confirmation Modal */}
      {isEndModalOpen && sessionTargetToEnd && (
        <Modal
          isOpen={isEndModalOpen}
          onClose={() => {
            if (!submittingEnd) {
              setIsEndModalOpen(false);
              setSessionTargetToEnd(null);
              setEndError(null);
            }
          }}
          title="End Attendance Session"
        >
          <div className="space-y-4 text-xs">
            {endError && (
              <div role="alert" className="flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{endError}</span>
              </div>
            )}

            <p className="text-slate-600 dark:text-slate-300">
              Are you sure you want to end active attendance session <strong className="font-mono">{sessionTargetToEnd.sessionCode}</strong>?
            </p>
            <p className="text-slate-500 text-[11px]">
              Ending this session will finalize student check-ins and unrecorded students can be resolved as absent.
            </p>

            <div className="pt-2 flex justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => {
                  setIsEndModalOpen(false);
                  setSessionTargetToEnd(null);
                  setEndError(null);
                }}
                disabled={submittingEnd}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleEndSession()}
                disabled={submittingEnd}
                className="px-5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold cursor-pointer disabled:opacity-50 flex items-center gap-1.5 shadow-md"
              >
                {submittingEnd && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                <span>Confirm end session</span>
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* 7. Revoke Session Modal */}
      {isRevokeModalOpen && sessionTargetToRevoke && (
        <Modal
          isOpen={isRevokeModalOpen}
          onClose={() => {
            if (!submittingRevoke) {
              setIsRevokeModalOpen(false);
              setSessionTargetToRevoke(null);
              setRevokeReason('');
              setRevokeError(null);
            }
          }}
          title="Revoke Attendance Session"
        >
          <form onSubmit={(e) => void handleRevokeSession(e)} className="space-y-4 text-xs">
            {revokeError && (
              <div role="alert" className="flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{revokeError}</span>
              </div>
            )}

            <div className="space-y-1.5 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
              <p className="font-bold">Important Session Revocation Rules:</p>
              <ul className="list-disc list-inside space-y-1 text-[11px]">
                <li>Revoking immediately closes capture and blocks student check-ins.</li>
                <li><strong>All attendance already recorded is strictly preserved.</strong></li>
                <li>A revoked session does not count against attendance grades or absence counts.</li>
              </ul>
            </div>

            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1 text-slate-700 dark:text-slate-300">
              <div className="flex justify-between">
                <span className="font-semibold">Session Code:</span>
                <span className="font-mono font-bold">{sessionTargetToRevoke.sessionCode}</span>
              </div>
              {sessionTargetToRevoke.room && (
                <div className="flex justify-between">
                  <span className="font-semibold">Room:</span>
                  <span>{sessionTargetToRevoke.room}</span>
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
                placeholder="e.g. Schedule cancellation, room change, or incorrect session parameters..."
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
                disabled={submittingRevoke}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submittingRevoke}
                className="px-5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold shadow-md shadow-rose-600/20 cursor-pointer disabled:opacity-50 flex items-center gap-1.5"
              >
                {submittingRevoke && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                <Ban className="w-3.5 h-3.5" />
                <span>Confirm revoke session</span>
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* 8. Manual Override Modal */}
      {selectedRecord && (
        <Modal
          isOpen={Boolean(selectedRecord)}
          onClose={() => {
            if (!submitting) {
              setSelectedRecord(null);
              setFeedback(null);
            }
          }}
          title="Request Attendance Change"
        >
          <div className="space-y-5">
            {/* Student info header */}
            <div className="rounded-2xl border border-slate-200/80 bg-slate-50/80 p-4 dark:border-slate-800 dark:bg-slate-900/60">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <div>
                  <h4 className="text-sm font-extrabold text-slate-800 dark:text-slate-100">
                    {selectedRecord.studentName}
                  </h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {selectedRecord.studentNumber} · {selectedRecord.subjectCode} · {selectedRecord.date}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 tracking-wider">Current:</span>
                  <span className={`rounded-lg px-2.5 py-1 text-xs font-extrabold capitalize ${statusClass[selectedRecord.status] || 'bg-slate-100 text-slate-600'}`}>
                    {isRecorded(selectedRecord) ? selectedRecord.status : 'Not recorded'}
                  </span>
                </div>
              </div>
            </div>

            {/* Status selection */}
            <div>
              <label className="block text-xs font-bold tracking-wider text-slate-500 dark:text-slate-400 mb-2">
                Target Status
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {(
                  [
                    { key: 'present', label: 'Present' },
                    { key: 'late', label: 'Late' },
                    { key: 'absent', label: 'Absent' },
                    { key: 'excused', label: 'Excused' },
                  ] as const
                ).map((opt) => {
                  const isSelected = overrideStatus === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => setOverrideStatus(opt.key)}
                      className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-xs font-extrabold transition-all cursor-pointer ${
                        isSelected
                          ? opt.key === 'present'
                            ? 'border-emerald-500 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                            : opt.key === 'late'
                            ? 'border-amber-500 bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300'
                            : opt.key === 'absent'
                            ? 'border-rose-500 bg-rose-50 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300'
                            : 'border-sky-500 bg-sky-50 text-sky-700 dark:bg-sky-950/50 dark:text-sky-300'
                          : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                      }`}
                    >
                      {isSelected && <CheckCircle2 className="w-3.5 h-3.5" />}
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <p className="text-xs text-slate-600 dark:text-slate-300">Your class Faculty must approve this before it counts.</p>

            {/* Reason */}
            <div>
              <label className="block text-xs font-bold tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">
                {reasonRequired ? 'Reason (at least 8 characters)' : 'Reason (optional)'}
              </label>
              <textarea
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                {...(reasonError ? { 'aria-invalid': true, 'aria-describedby': 'err-override-reason' } : {})}
                placeholder="Why is this change needed? (e.g., medical certificate verified, technical camera delay, authorized official business)"
                rows={3}
                maxLength={500}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-800 outline-none focus:border-blue-500 focus:bg-white dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-100 dark:focus:bg-slate-800"
              />
              <span className="text-[10px] text-slate-500 dark:text-slate-400 block mt-1 text-right">
                {reason.length}/500
              </span>
              {reasonError && <p id="err-override-reason" role="alert" className="mt-1 text-[10px] font-semibold text-rose-600 dark:text-rose-400">{reasonError}</p>}
            </div>

            {/* Actions */}
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => {
                  setSelectedRecord(null);
                  setFeedback(null);
                }}
                disabled={submitting}
                className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleSaveOverride()}
                disabled={submitting || overrideStatus === selectedRecord.status}
                className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white shadow-md shadow-blue-600/20 hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
              >
                {submitting ? 'Sending…' : 'Send for approval'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {cancelTarget && (
        <Modal isOpen onClose={() => { if (!submitting) setCancelTarget(null); }} title="Cancel Request">
          <div className="space-y-4">
            <p className="text-sm text-slate-700 dark:text-slate-200">Cancel the {statusWord(cancelTarget.requestedStatus).toLowerCase()} request for {cancelTarget.studentName}?</p>
            <div className="flex justify-end gap-2">
              <button type="button" disabled={submitting} onClick={() => setCancelTarget(null)} className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-bold text-slate-600 dark:border-slate-700 dark:text-slate-300 cursor-pointer">Keep request</button>
              <button type="button" disabled={submitting} onClick={() => void handleCancelRequest()} className="rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white disabled:opacity-50 cursor-pointer">Yes, cancel</button>
            </div>
          </div>
        </Modal>
      )}

      <StartSessionModal
        isOpen={isStartOpen}
        onClose={() => setIsStartOpen(false)}
        accent="blue"
        summary={(() => { const sec = startSections.find(s => s.classId === startCsId); return sec ? [sec.courseCode, sec.className].filter(Boolean).join(' · ') : 'Class section'; })()}
        precheck={() => (parseInt(startCsId, 10) > 0 ? null : 'No assigned class section found for your Secretary account.')}
        onSubmit={handleStartSession}
        sections={startSections.map(sec => ({ id: sec.classId, name: sec.className }))}
        selectedSectionId={startCsId}
        onSelectSection={id => void selectStartSection(id)}
        initialRoom={startSections.find(sec => sec.classId === startCsId)?.classroomName ?? ''}
        initialLocation={startLocation}
        meetings={startSections.find(sec => sec.classId === startCsId)?.meetings}
        classDefaults={startSections.find(sec => sec.classId === startCsId)?.classDefaults}
        note={otherLiveName ? <p className="text-xs text-slate-500 dark:text-slate-500">{otherLiveName} has a live session.</p> : null}
      />
    </div>
  );
};
