import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { requestConfirmation } from '../../components/FeedbackCenter';
import {
  Camera,
  MapPin,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  Clock,
  Building,
  User,
  ArrowRight,
  ShieldCheck,
  Loader2,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { useAuth } from '../../context/AuthContext';
import { useRuntimeConfig } from '../../context/RuntimeConfigContext';
import { canAccessAuthoritativeStudentBiometrics } from './studentGates';
import { StudentUnavailable } from './RealStudentSurfaces';
import {
  getStudentBiometricProfile,
  getStudentActiveAttendanceSessions,
  getStudentUpcomingAttendanceSessions,
  type StudentUpcomingSession,
  getStudentAttendanceLogs,
  createBiometricLivenessChallenge,
  requestBiometricLivenessGuidance,
  submitBiometricAttendance,
  checkStudentAttendanceLocation,
  isTransportOrBiometricUnavailable,
} from '../../services/apiClient';
import {
  type StudentBiometricProfile,
  type StudentActiveSession,
  type LivenessChallengeResponse,
  type LivenessAction,
  type BiometricAttendanceResponse,
  isAuthoritativeActiveEnrolled,
} from '../../types';
import { DEVELOPMENT_LOCATION_FIXTURES, developmentBiometricOutcome } from '../../services/developmentProviders';
import {
  describeCameraError,
  listCameraDevices,
  startCameraStream,
  type CameraDevice,
  fitFrameSize,
} from '../../utils/camera';
import { isRequestTimeout, UPLOAD_TIMEOUT_MESSAGE_PREFIX } from '../../utils/biometricErrors';
import {
  runGuidedCapture,
  type GuidanceIssue,
  type GuidedCapturePhase,
} from '../../utils/guidedCapture';
import { GuidedCaptureStatus } from '../../components/GuidedCaptureStatus';
import { playGuidanceSuccessTone, primeGuidanceAudio } from '../../utils/guidanceAudio';
import { isNextDay } from '../../utils/sessionTimes';
import { formatVisibleTime } from '../../utils/timeDisplay';
import { captureWindowNotice } from '../../services/attendanceNormalization';

// Mock Geofence center for simulation only
const BU_DENTAL_CLINIC_COORDS = {
  lat: 13.1436,
  lng: 123.7438,
  maxDistanceKm: 0.2,
};

interface ClassSessionInfo {
  code: string;
  name: string;
  room: string;
  schedule: string;
  instructor: string;
  status: 'active' | 'no_session' | 'ended';
  statusMessage: string;
}

const MOCK_CLASS_SESSIONS: Record<string, ClassSessionInfo> = {
  CLIN401: {
    code: 'CLIN401',
    name: 'Restorative Dentistry Lab',
    room: 'BU Dental Clinic — Room 101',
    schedule: '8:00 AM - 12:00 PM (Today)',
    instructor: 'Dr. Roberto Santos, DMD',
    status: 'active',
    statusMessage: 'Session is currently ACTIVE and open for attendance check-in.',
  },
  PROS402: {
    code: 'PROS402',
    name: 'Prosthodontics Clinical Practicum',
    room: 'BU Dental Clinic — Lab Room 204',
    schedule: '1:00 PM - 5:00 PM (Today)',
    instructor: 'Dr. Fernando Cruz, DMD',
    status: 'no_session',
    statusMessage: 'No active session right now. Scheduled for 1:00 PM today.',
  },
  ORAL301: {
    code: 'ORAL301',
    name: 'Oral Surgery Clinic',
    room: 'BU Dental Clinic — Operating Room B',
    schedule: '7:00 AM - 9:00 AM (Today)',
    instructor: 'Dr. Angela Reyes, DMD',
    status: 'ended',
    statusMessage: 'Session ENDED at 9:00 AM. Check-in window is now closed.',
  },
};

const MANILA_PARTS = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Manila',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function manilaNow(ms: number): { date: string; minutes: number } {
  const parts: Record<string, string> = {};
  MANILA_PARTS.formatToParts(new Date(ms)).forEach(part => { parts[part.type] = part.value; });
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

function timeToMinutes(value: string | null | undefined): number | null {
  const match = /^(\d{2}):(\d{2})/.exec(value ?? '');
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function formatUpcomingDate(isoDate: string): string {
  const [year, month, day] = isoDate.split('-').map(Number);
  if (!year || !month || !day) return isoDate;
  const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const weekday = weekdays[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
  return `${weekday}, ${months[month - 1]} ${day}`;
}

/** A time earlier than the Opening time is on the next day (ATT-001); the server flag wins when present. */
function withNextDay(session: StudentUpcomingSession, field: 'classEnd' | 'presentCutoff' | 'lateCutoff'): string {
  const time = field === 'classEnd' ? session.classEndTime : session[field];
  if (!time) return '--:--';
  const flag = session[`${field}NextDay` as 'classEndNextDay'];
  const display = formatVisibleTime(time);
  return (flag ?? isNextDay(session.openingTime ?? '', time)) ? `${display} (next day)` : display;
}

function upcomingPill(session: StudentUpcomingSession, nowMinutes: number): { label: string; tone: 'open' | 'late' | 'soon' | 'done' | 'idle' } {
  if (session.alreadyRecordedStatus) return { label: `Recorded: ${session.alreadyRecordedStatus}`, tone: 'done' };
  if (session.isOpen) {
    if (session.captureStatus === 'late') return { label: `Open · Late until ${withNextDay(session, 'lateCutoff')}`, tone: 'late' };
    return { label: `Open · Present until ${withNextDay(session, 'presentCutoff')}`, tone: 'open' };
  }
  const opening = timeToMinutes(session.openingTime);
  if (opening !== null && opening > nowMinutes) {
    const wait = opening - nowMinutes;
    const hours = Math.floor(wait / 60);
    return { label: `Opens in ${hours > 0 ? `${hours}h ` : ''}${wait % 60}m`, tone: 'soon' };
  }
  return { label: 'Not open', tone: 'idle' };
}

const UPCOMING_PILL_CLASSES: Record<'open' | 'late' | 'soon' | 'done' | 'idle', string> = {
  open: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300',
  late: 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300',
  soon: 'bg-blue-100 text-blue-800 dark:bg-blue-950/50 dark:text-blue-300',
  done: 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  idle: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400',
};

const LOCATION_REQUIRED_MESSAGE = 'Location is required for this session. Allow location for this site, or ask your Class Secretary or Faculty to record your attendance.';

type LocationReading = { latitude: number; longitude: number; accuracy: number };

function formatMeters(value: number): string {
  return Math.round(value).toLocaleString('en-US');
}

/**
 * Watches GPS for up to 20 s and keeps the most accurate reading (ATT-002).
 * Stops early at <= 30 m, or at 5 s when every reading is worse than 1,000 m.
 * Resolves null when no reading arrived (denied/unsupported/cancelled); `registerCancel` lets the caller abort.
 */
function acquireBestPosition(
  onProgress: (accuracy: number) => void,
  registerCancel: (cancel: (() => void) | null) => void,
): Promise<LocationReading | null> {
  return new Promise(resolve => {
    if (!('geolocation' in navigator)) {
      resolve(null);
      return;
    }
    let best: LocationReading | null = null;
    let watchId = -1;
    let finished = false;
    const finish = (value: LocationReading | null): void => {
      if (finished) return;
      finished = true;
      window.clearTimeout(maxTimer);
      window.clearTimeout(coarseTimer);
      if (watchId >= 0) navigator.geolocation.clearWatch(watchId);
      registerCancel(null);
      resolve(value);
    };
    const maxTimer = window.setTimeout(() => finish(best), 20000);
    const coarseTimer = window.setTimeout(() => {
      if (best && best.accuracy > 1000) finish(best);
    }, 5000);
    registerCancel(() => finish(null));
    watchId = navigator.geolocation.watchPosition(
      position => {
        const { latitude, longitude, accuracy } = position.coords;
        if (!best || accuracy < best.accuracy) best = { latitude, longitude, accuracy };
        onProgress(best.accuracy);
        if (best.accuracy <= 30) finish(best);
      },
      () => finish(best),
      { enableHighAccuracy: true, maximumAge: 0 },
    );
    if (finished) navigator.geolocation.clearWatch(watchId);
  });
}

function formatAction(action: LivenessAction): { title: string; instruction: string } {
  switch (action) {
    case 'blink':
      return { title: 'Blink Naturally', instruction: 'Blink your eyes naturally looking at the camera.' };
    case 'turn_left':
      return { title: 'Turn Head Left', instruction: 'Slowly turn your head slightly to the left, then return.' };
    case 'turn_right':
      return { title: 'Turn Head Right', instruction: 'Slowly turn your head slightly to the right, then return.' };
    default:
      return { title: 'Look Directly', instruction: 'Look directly into the camera frame.' };
  }
}

export const Attendance: React.FC = () => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { students, addAttendanceRecord } = useApp();
  const runtimeConfig = useRuntimeConfig();

  const isAuthoritative = canAccessAuthoritativeStudentBiometrics(user);
  const simulationEnabled = !isAuthoritative
    && user?.authentication_source === 'development_mock'
    && runtimeConfig.providers.identity.development_mock.enabled
    && runtimeConfig.providers.biometrics.active === 'development-mock'
    && runtimeConfig.providers.location.active === 'development-mock'
    && runtimeConfig.features.browser_attendance_prototype;

  const currentStudent = students.find(
    s => s.email.toLowerCase() === user?.login_email.toLowerCase() || s.id === '1'
  ) || students[0];


  // --- AUTHORITATIVE STATE ---
  const [initialLoading, setInitialLoading] = useState(isAuthoritative);
  const [profile, setProfile] = useState<StudentBiometricProfile | null>(null);
  const [activeSessions, setActiveSessions] = useState<StudentActiveSession[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<number | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  // Check-in Process State
  const [checkInStage, setCheckInStage] = useState<'idle' | 'location' | 'camera' | 'verifying' | 'result'>('idle');
  const [locationCoords, setLocationCoords] = useState<{ latitude: number; longitude: number; accuracy: number } | null>(null);
  const [locationStatus, setLocationStatus] = useState<string | null>(null);
  const [locationProblem, setLocationProblem] = useState<string | null>(null);
  const locateRunRef = useRef(0);
  const locateCancelRef = useRef<(() => void) | null>(null);
  const impreciseRef = useRef<{ sessionId: number | null; count: number }>({ sessionId: null, count: 0 });
  const [livenessChallenge, setLivenessChallenge] = useState<LivenessChallengeResponse | null>(null);
  const [verificationResult, setVerificationResult] = useState<BiometricAttendanceResponse | null>(null);
  const [failureNotice, setFailureNotice] = useState<string | null>(null);
  const [cameraLoading, setCameraLoading] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraErrorIsChallenge, setCameraErrorIsChallenge] = useState(false);
  const [cameraDevices, setCameraDevices] = useState<CameraDevice[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState('');

  // Guided Multi-Phase Capture & Retry State
  const [capturePhase, setCapturePhase] = useState<GuidedCapturePhase>('idle');
  const [capturedFrameCount, setCapturedFrameCount] = useState<number>(0);
  const [phaseInstruction, setPhaseInstruction] = useState<string>('');
  const [lastActionSuccess, setLastActionSuccess] = useState<string | null>(null);
  const [captureIssue, setCaptureIssue] = useState<GuidanceIssue | null>(null);
  const [pendingAttendancePayload, setPendingAttendancePayload] = useState<{
    attendanceSessionId: number;
    challengeId: string;
    challengeToken: string;
    idempotencyKey: string;
    frames: Blob[];
    latitude?: number;
    longitude?: number;
    accuracy?: number;
  } | null>(null);
  const [canRetryUpload, setCanRetryUpload] = useState<boolean>(false);

  // Camera & Abort Refs
  const stagePanelRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const cameraAbortRef = useRef<AbortController | null>(null);
  const guidanceAbortRef = useRef<AbortController | null>(null);
  const captureRunRef = useRef(0);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const abortCaptureRef = useRef<boolean>(false);
  const selectedCameraIdRef = useRef('');

  // Stop camera helper
  const stopCamera = useCallback(() => {
    cameraAbortRef.current?.abort();
    cameraAbortRef.current = null;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(track => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  // Teardown camera and abort in-flight operations on unmount
  useEffect(() => {
    return () => {
      locateRunRef.current += 1;
      locateCancelRef.current?.();
      abortCaptureRef.current = true;
      captureRunRef.current += 1;
      guidanceAbortRef.current?.abort();
      guidanceAbortRef.current = null;
      uploadAbortRef.current?.abort();
      uploadAbortRef.current = null;
      stopCamera();
    };
  }, [stopCamera]);

  useEffect(() => {
    if (checkInStage !== 'camera') {
      stopCamera();
    }
  }, [checkInStage, stopCamera]);

  // Release the hardware camera when this screen is backgrounded or closed.
  useEffect(() => {
    const releaseCameraWhenHidden = (): void => {
      if (document.visibilityState === 'hidden') {
        abortCaptureRef.current = true;
        captureRunRef.current += 1;
        guidanceAbortRef.current?.abort();
        guidanceAbortRef.current = null;
        uploadAbortRef.current?.abort();
        uploadAbortRef.current = null;
        stopCamera();
        setCapturePhase('idle');
        // Keep a captured operation in memory while the server may still
        // commit after a browser abort. The idempotency key is never written
        // to persistent storage and can be retried or reconciled on return.
        setCanRetryUpload(Boolean(pendingAttendancePayload));
        setLivenessChallenge(null);
        setCameraLoading(false);
        if (checkInStage === 'camera' || checkInStage === 'verifying') {
          setCheckInStage('idle');
          setFailureNotice('Attendance capture was paused because this tab is no longer active.');
        }
      }
    };

    document.addEventListener('visibilitychange', releaseCameraWhenHidden);
    window.addEventListener('pagehide', releaseCameraWhenHidden);
    return () => {
      document.removeEventListener('visibilitychange', releaseCameraWhenHidden);
      window.removeEventListener('pagehide', releaseCameraWhenHidden);
    };
  }, [checkInStage, pendingAttendancePayload, stopCamera]);

  // Upcoming sessions (ATT-007): display-only; countdowns use the server clock offset.
  const [upcomingSessions, setUpcomingSessions] = useState<StudentUpcomingSession[]>([]);
  const [upcomingRange, setUpcomingRange] = useState<'week' | 'all'>('week');
  const [upcomingError, setUpcomingError] = useState(false);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [clockLocalNow, setClockLocalNow] = useState(() => Date.now());
  const upcomingRangeRef = useRef<'week' | 'all'>('week');

  const loadUpcoming = useCallback(async (range: 'week' | 'all'): Promise<void> => {
    try {
      const response = await getStudentUpcomingAttendanceSessions(range);
      const serverMs = Date.parse(response.serverNow);
      setClockOffsetMs(Number.isFinite(serverMs) ? serverMs - Date.now() : 0);
      setClockLocalNow(Date.now());
      setUpcomingSessions(response.sessions);
      setUpcomingError(false);
    } catch {
      setUpcomingSessions([]);
      setUpcomingError(true);
    }
  }, []);

  useEffect(() => {
    if (!isAuthoritative) return undefined;
    const timer = window.setInterval(() => setClockLocalNow(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, [isAuthoritative]);

  const handleToggleUpcomingRange = () => {
    const next = upcomingRange === 'week' ? 'all' : 'week';
    upcomingRangeRef.current = next;
    setUpcomingRange(next);
    void loadUpcoming(next);
  };

  // Load Authoritative Sessions and Profile
  const loadAuthoritativeData = useCallback(async () => {
    if (!isAuthoritative) return;
    setInitialLoading(true);
    setAuthError(null);
    const [profileResult, sessionsResult] = await Promise.allSettled([
      getStudentBiometricProfile(),
      getStudentActiveAttendanceSessions(),
      loadUpcoming(upcomingRangeRef.current),
    ]);
    const errors: string[] = [];
    if (profileResult.status === 'fulfilled') {
      setProfile(profileResult.value);
    } else {
      setProfile(null);
      errors.push(profileResult.reason instanceof Error ? profileResult.reason.message : 'Biometric profile is unavailable.');
    }
    if (sessionsResult.status === 'fulfilled') {
      const sessions = sessionsResult.value.sessions;
      setActiveSessions(sessions);
      setSelectedSessionId(sessions[0]?.id ?? null);
    } else {
      setActiveSessions([]);
      setSelectedSessionId(null);
      errors.push(sessionsResult.reason instanceof Error ? sessionsResult.reason.message : 'Attendance sessions are unavailable.');
    }
    setAuthError(errors.length > 0
      ? `${errors.join(' ')} Automated attendance is unavailable until the data can be loaded. Use the authorized Secretary or Faculty manual attendance path.`
      : null);
    setInitialLoading(false);
  }, [isAuthoritative, loadUpcoming]);

  useEffect(() => {
    if (isAuthoritative) {
      void loadAuthoritativeData();
    }
  }, [isAuthoritative, loadAuthoritativeData]);

  const serverNowParts = manilaNow(clockLocalNow + clockOffsetMs);
  // An overnight session still running after midnight stays listed under Today (ATT-007), even after the Late cutoff.
  const upcomingToday = upcomingSessions.filter(s => s.sessionDate === serverNowParts.date || (s.sessionDate < serverNowParts.date && (s.isOpen || s.status === 'active')));
  const upcomingLater = upcomingSessions.filter(s => s.sessionDate > serverNowParts.date);

  // Selected Authoritative Session Object
  const currentSelectedSession = activeSessions.find(s => s.id === selectedSessionId) || activeSessions[0] || null;
  // ATT-003: once the Late cutoff passes the session stays active until its class
  // end, but capture is closed. The server reports that through captureOpen=false.
  const currentCaptureClosed = currentSelectedSession?.isOpen === false;
  const currentCaptureClosedNotice = currentCaptureClosed && currentSelectedSession
    ? captureWindowNotice(currentSelectedSession.captureStatus ?? 'attendance_capture_closed', currentSelectedSession)
    : null;

  // --- AUTHORITATIVE ATTENDANCE PROCESS ---
  const scrollStagePanelIntoView = () => {
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    stagePanelRef.current?.scrollIntoView({ block: 'start', behavior: reduceMotion ? 'auto' : 'smooth' });
  };

  useEffect(() => {
    if (checkInStage === 'location' || checkInStage === 'camera') scrollStagePanelIntoView();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkInStage]);

  const handleStartAuthoritativeCheckIn = async (session = currentSelectedSession) => {
    if (!session) return;
    // ATT-003: capture that already closed cannot start, even from an older render.
    const captureNotice = session.isOpen === false
      ? captureWindowNotice(session.captureStatus ?? 'attendance_capture_closed', session)
      : null;
    if (captureNotice !== null) {
      setFailureNotice(captureNotice);
      return;
    }
    setFailureNotice(null);
    setAuthError(null);
    setLocationStatus(null);
    setVerificationResult(null);

    setLocationProblem(null);

    const requiresGeofence = Boolean(session.geofenceRequired ?? session.geofenceEnabled);

    // 1. Location check (ATT-002) before the face capture, only if the session is geofenced.
    if (requiresGeofence) {
      if (impreciseRef.current.sessionId !== session.id) impreciseRef.current = { sessionId: session.id, count: 0 };
      setCheckInStage('location');
      setLocationStatus('Locating you…');
      const runId = ++locateRunRef.current;
      const reading = await acquireBestPosition(
        accuracy => setLocationStatus(`Locating you… ±${formatMeters(accuracy)} m`),
        cancel => { locateCancelRef.current = cancel; },
      );
      if (locateRunRef.current !== runId) return;
      if (!reading) {
        setLocationProblem(LOCATION_REQUIRED_MESSAGE);
        return;
      }
      setLocationStatus('Checking your location…');
      try {
        const check = await checkStudentAttendanceLocation({ sessionId: session.id, ...reading });
        if (locateRunRef.current !== runId) return;
        if (check.result === 'outside') {
          const distance = check.distanceMeters ?? 0;
          const radius = check.radiusMeters ?? 0;
          setLocationProblem(`You are about ${formatMeters(distance)} m from the session location. Allowed: within ${formatMeters(radius)} m (about ${formatMeters(Math.max(0, distance - radius))} m too far). GPS accuracy ±${formatMeters(reading.accuracy)} m.`);
          return;
        }
        if (check.result === 'imprecise') {
          impreciseRef.current.count += 1;
          setLocationProblem(impreciseRef.current.count >= 2
            ? "Your phone cannot get a precise enough location here. Ask your Class Secretary or Faculty to record your attendance."
            : reading.accuracy > 1000
              ? 'Precise location seems to be off. Turn on Precise Location for your browser (iPhone: Settings > Privacy > Location Services; Android: Location > Google Location Accuracy), then retry.'
              : `Your location is too imprecise (±${formatMeters(reading.accuracy)} m). Turn on Wi-Fi (connecting is not required), move near a window or doorway, then retry.`);
          return;
        }
      } catch {
        if (locateRunRef.current !== runId) return;
        setLocationProblem('Your location could not be checked right now. Retry.');
        return;
      }
      setLocationCoords(reading);
    } else {
      setLocationCoords(null);
    }

    // 2. Render the camera stage. The effect below starts the camera only after
    // the video element exists; starting it in this function races the render.
    setLivenessChallenge(null);
    setCameraError(null);
    setCameraLoading(false);
    setCheckInStage('camera');
  };

  const startCameraAndChallenge = useCallback(async (requestedCameraId?: string) => {
    if (!currentSelectedSession) return;
    setCameraLoading(true);
    setCameraError(null);
    setCameraErrorIsChallenge(false);
    setFailureNotice(null);
    stopCamera();
    const abortController = new AbortController();
    let cameraOpened = false;

    try {
      cameraAbortRef.current = abortController;
      const video = videoRef.current;
      if (!video) {
        throw new Error('The camera preview is not ready. Choose Retry camera access.');
      }

      const stream = await startCameraStream(
        video,
        requestedCameraId || selectedCameraIdRef.current || undefined,
        abortController.signal,
      );
      if (abortController.signal.aborted || cameraAbortRef.current !== abortController) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      streamRef.current = stream;
      cameraOpened = true;
      const devices = await listCameraDevices();
      setCameraDevices(devices);
      const activeDeviceId = stream.getVideoTracks()[0]?.getSettings().deviceId || '';
      if (activeDeviceId && !selectedCameraIdRef.current) {
        selectedCameraIdRef.current = activeDeviceId;
        setSelectedCameraId(activeDeviceId);
      }

      const challenge = await createBiometricLivenessChallenge({
        purpose: 'attendance',
        attendanceSessionId: currentSelectedSession.id,
      });
      if (abortController.signal.aborted || cameraAbortRef.current !== abortController) {
        return;
      }
      setLivenessChallenge(challenge);
    } catch (err) {
      if (cameraAbortRef.current === abortController && !abortController.signal.aborted) {
        stopCamera();
        const rejectCode = err && typeof err === 'object' && 'code' in err ? (err as { code?: unknown }).code : null;
        const captureNotice = currentSelectedSession
          ? captureWindowNotice(typeof rejectCode === 'string' ? rejectCode : null, currentSelectedSession)
          : null;
        if (captureNotice !== null) {
          // ATT-003: a closed capture window is a session-timing outcome, not a
          // camera or biometric-service failure. Leave the camera stage and
          // direct the Student to Secretary/Faculty manual attendance.
          setCameraError(null);
          setCameraErrorIsChallenge(false);
          setFailureNotice(captureNotice);
          setCheckInStage('idle');
          void loadAuthoritativeData();
        } else if (cameraOpened) {
          setCameraErrorIsChallenge(true);
          setCameraError(err instanceof Error && err.message ? err.message : 'The liveness check could not be started. Choose Retry.');
        } else {
          setCameraErrorIsChallenge(false);
          setCameraError(describeCameraError(err));
        }
        setCameraLoading(false);
      }
    } finally {
      if (cameraAbortRef.current === abortController) {
        setCameraLoading(false);
      }
    }
  }, [currentSelectedSession, loadAuthoritativeData, stopCamera]);

  useEffect(() => {
    if (
      isAuthoritative
      && checkInStage === 'camera'
      && currentSelectedSession
      && !livenessChallenge
      && !cameraLoading
      && !cameraError
    ) {
      void startCameraAndChallenge();
    }
  }, [cameraError, cameraLoading, checkInStage, currentSelectedSession, isAuthoritative, livenessChallenge, startCameraAndChallenge]);

  // Capture single frame from video element
  const captureSingleFrame = async (): Promise<Blob | null> => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) return null;

    const canvas = document.createElement('canvas');
    const size = fitFrameSize(video.videoWidth, video.videoHeight);
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    return new Promise<Blob | null>(resolve => {
      canvas.toBlob(resolve, 'image/jpeg', 0.85);
    });
  };

  // Submit Biometric Attendance to Server with Retry Preservation
  const uploadAttendance = async (payload: {
    attendanceSessionId: number;
    challengeId: string;
    challengeToken: string;
    idempotencyKey: string;
    frames: Blob[];
    latitude?: number;
    longitude?: number;
    accuracy?: number;
  }) => {
    setCheckInStage('verifying');
    setFailureNotice(null);
    setAuthError(null);

    const abortController = new AbortController();
    uploadAbortRef.current = abortController;
    setPendingAttendancePayload(payload);

    try {
      const formData = new FormData();
      formData.append('attendanceSessionId', String(payload.attendanceSessionId));
      formData.append('attendance_session_id', String(payload.attendanceSessionId));
      formData.append('challengeId', payload.challengeId);
      formData.append('challenge_id', payload.challengeId);
      formData.append('challengeToken', payload.challengeToken);
      formData.append('challenge_token', payload.challengeToken);
      formData.append('idempotencyKey', payload.idempotencyKey);
      formData.append('idempotency_key', payload.idempotencyKey);

      if (payload.latitude !== undefined && payload.longitude !== undefined) {
        formData.append('latitude', String(payload.latitude));
        formData.append('longitude', String(payload.longitude));
        if (payload.accuracy !== undefined) {
          formData.append('accuracy', String(payload.accuracy));
        }
      }

      payload.frames.forEach((blob, idx) => {
        formData.append('frames[]', blob, `frame_${idx}.jpg`);
      });

      const result = await submitBiometricAttendance(formData, abortController.signal);
      stopCamera();
      setPendingAttendancePayload(null);
      setCanRetryUpload(false);
      setVerificationResult(result);
      impreciseRef.current = { sessionId: null, count: 0 };
      setCheckInStage('result');
      void loadAuthoritativeData();
    } catch (err) {
      if (abortController.signal.aborted) {
        setCanRetryUpload(true);
        setFailureNotice('The browser stopped waiting, but the server may still be completing attendance. Retry with the same operation key after reconciling the attendance log.');
        return;
      }
      if (isTransportOrBiometricUnavailable(err)) {
        // Transport/network/503: preserve challenge, idempotencyKey, and candidate frames
        setPendingAttendancePayload(payload);
        setCanRetryUpload(true);
        const msg = err instanceof Error ? err.message : 'Biometric service or network connection is temporarily unavailable.';
        setFailureNotice(isRequestTimeout(err)
          ? `${UPLOAD_TIMEOUT_MESSAGE_PREFIX}select Retry submission.`
          : `${msg} Your verification frames and server challenge have been preserved. You can click "Retry submission" to resubmit with the existing idempotency key, or report to your Class Secretary or Faculty for authorized manual check-in.`);
        setCheckInStage('camera');
      } else {
        // Semantic rejection: consume challenge and return to idle
        stopCamera();
        setPendingAttendancePayload(null);
        setCanRetryUpload(false);
        const msg = err instanceof Error ? err.message : 'Biometric verification failed.';
        setFailureNotice(`${msg} Your attendance was not recorded. Report to your Class Secretary or Faculty for authorized manual check-in.`);
        setCheckInStage('idle');
      }
    } finally {
      uploadAbortRef.current = null;
      setCapturePhase('idle');
    }
  };

  // Guided check-in: prompts advance only after the sidecar observes each action.
  const handleStartGuidedCheckIn = async () => {
    if (!currentSelectedSession || !livenessChallenge || capturePhase !== 'idle') return;

    if (livenessChallenge.expiresAt) {
      const expiryMs = new Date(livenessChallenge.expiresAt).getTime();
      if (Number.isFinite(expiryMs) && Date.now() >= expiryMs) {
        setFailureNotice('Liveness challenge has expired. Requesting a fresh challenge…');
        void startCameraAndChallenge();
        return;
      }
    }

    setPendingAttendancePayload(null);
    setCanRetryUpload(false);
    setFailureNotice(null);
    abortCaptureRef.current = false;
    const runId = captureRunRef.current + 1;
    captureRunRef.current = runId;
    guidanceAbortRef.current?.abort();
    const guidanceAbortController = new AbortController();
    guidanceAbortRef.current = guidanceAbortController;
    primeGuidanceAudio();
    setCapturedFrameCount(0);
    setLastActionSuccess(null);
    const isRunActive = (): boolean => captureRunRef.current === runId && !abortCaptureRef.current;
    try {
      setCaptureIssue(null);
      const result = await runGuidedCapture({
        actions: livenessChallenge.actions,
        targetFrames: 9,
        successPauseMs: 300,
        deadlineMs: livenessChallenge.expiresAt
          ? new Date(livenessChallenge.expiresAt).getTime() - 5000
          : undefined,
        onIssue: (issue) => {
          if (!isRunActive()) return;
          setCaptureIssue(issue);
        },
        captureFrame: captureSingleFrame,
        analyzeFrame: async (frame) => {
          const formData = new FormData();
          formData.append('purpose', 'attendance');
          formData.append('attendanceSessionId', String(currentSelectedSession.id));
          formData.append('challengeId', livenessChallenge.challengeId);
          formData.append('challengeToken', livenessChallenge.challengeToken);
          formData.append('frames[]', frame, 'guidance.jpg');
          return requestBiometricLivenessGuidance(formData, guidanceAbortController.signal);
        },
        isCancelled: () => !isRunActive(),
        onPhase: (phase: GuidedCapturePhase, instruction: string) => {
          if (!isRunActive()) return;
          setCapturePhase(phase);
          setPhaseInstruction(instruction);
          if (phase === 'phase1_neutral') setLastActionSuccess(null);
        },
        onFrameCount: setCapturedFrameCount,
        onActionSuccess: (index, action) => {
          if (!isRunActive()) return;
          setLastActionSuccess(formatAction(action).title);
          playGuidanceSuccessTone();
        },
      });

      if (!isRunActive()) return;
      setCaptureIssue(null);
      if (result.status === 'cancelled') return;
      if (result.status === 'timeout') {
        if (result.reason === 'challenge_expired') {
          setFailureNotice('The time limit for this attempt was reached. A new attempt is ready — press Start when you are set.');
          setCapturePhase('idle');
          setPhaseInstruction('');
          void startCameraAndChallenge();
          return;
        }
        setFailureNotice(result.reason === 'face_not_detected'
          ? 'Your face was not detected in the camera frames. Center your face in the guide and retry the guided check-in.'
          : result.reason === 'camera_frame_unavailable'
            ? 'The camera did not provide usable frames. Check camera access and retry the guided check-in.'
            : result.reason === 'frames_not_usable'
              ? 'The camera image was too blurry or dark to use. Face a light source and retry the guided check-in.'
              : `No ${formatAction(result.expectedAction).title.toLowerCase()} was observed. Follow the prompt and retry the guided check-in.`);
        setCapturePhase('idle');
        setPhaseInstruction('');
        return;
      }

      await uploadAttendance({
        attendanceSessionId: currentSelectedSession.id,
        challengeId: livenessChallenge.challengeId,
        challengeToken: livenessChallenge.challengeToken,
        idempotencyKey: crypto.randomUUID(),
        frames: result.frames,
        latitude: locationCoords?.latitude,
        longitude: locationCoords?.longitude,
        accuracy: locationCoords?.accuracy,
      });
    } catch (err) {
      if (!isRunActive()) return;
      const msg = err instanceof Error ? err.message : 'Live camera guidance is temporarily unavailable.';
      setFailureNotice(`${msg} Retry the guided check-in or use authorized manual attendance.`);
      setCapturePhase('idle');
      setPhaseInstruction('');
    } finally {
      if (captureRunRef.current === runId) {
        guidanceAbortRef.current = null;
      }
    }
  };

  const handleCancelAttendance = () => {
    locateRunRef.current += 1;
    locateCancelRef.current?.();
    setLocationProblem(null);
    impreciseRef.current = { sessionId: null, count: 0 };
    const submissionInFlight = Boolean(uploadAbortRef.current || pendingAttendancePayload);
    abortCaptureRef.current = true;
    captureRunRef.current += 1;
    guidanceAbortRef.current?.abort();
    guidanceAbortRef.current = null;
    uploadAbortRef.current?.abort();
    uploadAbortRef.current = null;
    stopCamera();
    setCapturePhase('idle');
    setCapturedFrameCount(0);
    setLastActionSuccess(null);
    setCaptureIssue(null);
    setLivenessChallenge(null);
    setCheckInStage('idle');
    if (submissionInFlight) {
      // An abort can race with a committed server write. Keep the same
      // in-memory operation available for retry/reconciliation.
      setCanRetryUpload(true);
      setFailureNotice('Submission cancelled locally. The server may still be processing it; retry with the existing operation or return to reconcile it.');
      return;
    }
    setPendingAttendancePayload(null);
    setCanRetryUpload(false);
    setFailureNotice(null);
  };

  const handleRetryAttendanceUpload = () => {
    if (!pendingAttendancePayload) return;
    void uploadAttendance(pendingAttendancePayload);
  };

  const reconcilePendingAttendance = useCallback(async (): Promise<boolean> => {
    const payload = pendingAttendancePayload;
    if (!payload) return false;
    try {
      const logs = await getStudentAttendanceLogs();
      const existing = logs.records.find(record => record.sessionId === payload.attendanceSessionId);
      if (!existing) return false;
      setPendingAttendancePayload(null);
      setCanRetryUpload(false);
      setVerificationResult({
        status: 'already_recorded',
        message: 'Attendance was already recorded for this session.',
        recordedAt: undefined,
      });
      setCheckInStage('result');
      void loadAuthoritativeData();
      return true;
    } catch {
      return false;
    }
  }, [loadAuthoritativeData, pendingAttendancePayload]);

  useEffect(() => {
    const reconcileOnReturn = (): void => {
      if (document.visibilityState === 'visible' && pendingAttendancePayload) {
        void reconcilePendingAttendance();
      }
    };
    document.addEventListener('visibilitychange', reconcileOnReturn);
    return () => document.removeEventListener('visibilitychange', reconcileOnReturn);
  }, [pendingAttendancePayload, reconcilePendingAttendance]);

  const handleDiscardAndRestart = async () => {
    if (await reconcilePendingAttendance()) return;
    setPendingAttendancePayload(null);
    setCanRetryUpload(false);
    setCapturedFrameCount(0);
    setFailureNotice(null);
    stopCamera();
    setLivenessChallenge(null);
    setCameraError(null);
    setCameraLoading(false);
    setCapturePhase('idle');
    setCheckInStage('camera');
  };

  // --- MOCK SIMULATION STATE ---
  const [selectedMockCourseCode, setSelectedMockCourseCode] = useState<string>('CLIN401');
  const activeMockSessionInfo: ClassSessionInfo = MOCK_CLASS_SESSIONS[selectedMockCourseCode] || {
    code: selectedMockCourseCode,
    name: 'Clinical Dentistry',
    room: 'BU Dental Clinic',
    schedule: '8:00 AM - 12:00 PM',
    instructor: 'Clinical Faculty',
    status: 'active',
    statusMessage: 'Session open for attendance.',
  };
  const mockStorageKey = `dentisys_face_registered_${currentStudent?.id || '1'}`;
  const isMockFaceRegistered = localStorage.getItem(mockStorageKey) === 'true';
  const [overrideGeofence, setOverrideGeofence] = useState(false);
  const [mockGpsData, setMockGpsData] = useState({
    lat: 13.1436,
    lng: 123.7438,
    distanceMeters: 12,
    inGeofence: true,
    locationName: 'BU Dental Clinic (Zone A)',
  });
  const [mockVerifying, setMockVerifying] = useState(false);
  const [mockOutcome, setMockOutcome] = useState<{
    success: boolean;
    message: string;
    time?: string;
    status?: 'present' | 'late';
  } | null>(null);

  const refreshMockGps = useCallback(() => {
    if (runtimeConfig.providers.location.active === 'development-mock') {
      const fixture = DEVELOPMENT_LOCATION_FIXTURES.inside;
      setMockGpsData({
        lat: fixture.latitude ?? BU_DENTAL_CLINIC_COORDS.lat,
        lng: fixture.longitude ?? BU_DENTAL_CLINIC_COORDS.lng,
        distanceMeters: 12,
        inGeofence: true,
        locationName: 'Development location fixture: BU Dental Clinic (not authoritative)',
      });
    }
  }, [runtimeConfig.providers.location.active]);

  useEffect(() => {
    if (simulationEnabled) {
      refreshMockGps();
    }
  }, [simulationEnabled, overrideGeofence, refreshMockGps]);

  const handleMockTakeAttendance = () => {
    if (!simulationEnabled || !isMockFaceRegistered || activeMockSessionInfo.status !== 'active') return;
    setMockVerifying(true);
    setMockOutcome(null);

    setTimeout(() => {
      setMockVerifying(false);
      const biometricOutcome = developmentBiometricOutcome('matched');
      if (!mockGpsData.inGeofence && !overrideGeofence) {
        setMockOutcome({
          success: false,
          message: `Step 3 Geofence Failed: Outside clinic area (${mockGpsData.distanceMeters}m away).`,
        });
        return;
      }

      const now = new Date();
      const timeStr = formatVisibleTime(now.toISOString());
      const isLate = now.getHours() > 8 || (now.getHours() === 8 && now.getMinutes() > 30);
      const statusVal = isLate ? 'late' : 'present';

      addAttendanceRecord({
        studentId: currentStudent?.id || '1',
        date: new Date().toISOString().split('T')[0],
        subjectCode: selectedMockCourseCode,
        status: statusVal,
        verificationType: 'facial_geofence',
        faceVerified: true,
        locationVerified: true,
        verifiedLocationName: mockGpsData.locationName,
        verifiedAt: `${new Date().toISOString().split('T')[0]} ${timeStr}`,
      });
      void biometricOutcome;

      setMockOutcome({
        success: true,
        message: `Attendance recorded successfully for ${selectedMockCourseCode}!`,
        time: timeStr,
        status: statusVal,
      });
    }, 1500);
  };

  // --- ACCESS GATING CHECK ---
  if (!isAuthoritative && !simulationEnabled) {
    return <StudentUnavailable title="Daily Attendance unavailable" />;
  }

  // --- LOADING STATE ---
  if (isAuthoritative && initialLoading) {
    return (
      <div role="status" className="rounded-3xl border border-slate-200/80 bg-white p-12 text-center text-sm font-semibold text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">Loading active attendance sessions…</div>
    );
  }

  return (
    <div className="space-y-6 max-w-4xl mx-auto pb-12 animate-fade-in">

      {/* FACE REGISTRATION WARNING / ENROLLMENT CHECK */}
      {isAuthoritative ? (
        !isAuthoritativeActiveEnrolled(profile?.enrollmentStatus) && (
          <div className="flex items-start justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
            <div className="flex items-start gap-3">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                {profile?.enrollmentStatus === 'expired'
                  ? 'Your biometric enrollment expired for this semester. Face re-registration is required.'
                  : profile?.enrollmentStatus === 'revoked'
                  ? 'Your biometric profile was revoked. Consent and re-register.'
                  : 'Face registration required before taking automated session attendance.'}
              </span>
            </div>
            <button
              onClick={() => navigate('/student/face-registration')}
              className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl font-bold flex items-center gap-1.5 flex-shrink-0 cursor-pointer"
            >
              <span>{profile?.enrollmentStatus === 'expired' || profile?.enrollmentStatus === 'revoked' ? 'Re-Enroll' : 'Register face'}</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )
      ) : (
        !isMockFaceRegistered && (
          <div className="flex items-start justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
            <div className="flex items-start gap-3">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>Face registration required before taking session attendance.</span>
            </div>
            <button
              onClick={() => navigate('/student/face-registration')}
              className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl font-bold flex items-center gap-1.5 flex-shrink-0 cursor-pointer"
            >
              <span>Register face</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )
      )}

      {/* General Error */}
      {authError && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200 animate-fade-in">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="space-y-2">
            <p className="leading-relaxed">{authError}</p>
            <button
              type="button"
              onClick={() => { void loadAuthoritativeData(); }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Retry data load
            </button>
          </div>
        </div>
      )}

      {isAuthoritative && (
        <div className="grid grid-cols-3 gap-3" aria-label="Attendance check-in progress">
          {[
            { number: '1', label: 'Select Session', active: checkInStage === 'idle' && !currentSelectedSession?.alreadyRecordedStatus },
            { number: '2', label: 'Location Check', active: checkInStage === 'location' },
            { number: '3', label: 'Liveness & Submit', active: checkInStage === 'camera' || checkInStage === 'verifying' || checkInStage === 'result' },
          ].map((step) => (
            <div
              key={step.number}
              className={`p-3 rounded-2xl border text-center transition-all ${step.active
                ? 'bg-blue-600 text-white border-blue-600 shadow-md shadow-blue-600/20'
                : 'bg-white dark:bg-slate-900 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-800'
                }`}
            >
              <span className="text-[10px] font-bold uppercase tracking-wider block">Step {step.number}</span>
              <span className="text-xs font-extrabold block mt-0.5">{step.label}</span>
            </div>
          ))}
        </div>
      )}

      {/* ========================================================================= */}
      {/* AUTHORITATIVE FLOW */}
      {/* ========================================================================= */}
      {isAuthoritative && (
        <div className="space-y-6">

          {canRetryUpload && pendingAttendancePayload && checkInStage !== 'result' && (
            <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
              <div className="flex items-start gap-3">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <strong className="block font-bold">Network or biometric service interruption</strong>
                  <p className="mt-0.5 leading-relaxed">
                    Your captured frames and attendance challenge have been preserved. You can retry submission with the same idempotency key without re-capturing.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                <button
                  onClick={handleDiscardAndRestart}
                  className="px-3.5 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold text-xs cursor-pointer"
                >
                  Discard & fresh challenge
                </button>
                <button
                  onClick={handleRetryAttendanceUpload}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs shadow-md shadow-blue-600/20 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Retry submission</span>
                </button>
              </div>
            </div>
          )}

          {/* SUCCESS RESULT VIEW */}
          {checkInStage === 'result' && verificationResult && (
            <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 sm:p-8 border border-emerald-200 dark:border-emerald-800 shadow-sm space-y-6 animate-fade-in">
              <div className="flex items-center gap-4 border-b border-slate-100 dark:border-slate-800 pb-5">
                <div className="w-12 h-12 rounded-2xl bg-emerald-50 text-emerald-600 dark:bg-emerald-950/50 dark:text-emerald-400 flex items-center justify-center flex-shrink-0">
                  <CheckCircle2 className="w-7 h-7" />
                </div>
                <div>
                  <span className="text-[10px] font-extrabold text-emerald-600 dark:text-emerald-400 uppercase tracking-widest block">
                    Attendance recorded
                  </span>
                  <h2 className="text-xl font-extrabold text-slate-800 dark:text-slate-100">
                    {verificationResult.message || 'Attendance verified successfully!'}
                  </h2>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 space-y-1">
                  <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider block">Course</span>
                  <span className="text-sm font-bold text-slate-800 dark:text-slate-100 block">
                    {currentSelectedSession?.courseCode} — {currentSelectedSession?.courseName}
                  </span>
                </div>

                <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 space-y-1">
                  <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider block">Recorded Status</span>
                  <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold uppercase ${verificationResult.status === 'present'
                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
                    : verificationResult.status === 'late'
                      ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                      : 'bg-blue-100 text-blue-800 dark:bg-blue-950/50 dark:text-blue-300'
                    }`}>
                    {verificationResult.status}
                  </span>
                </div>

                <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 space-y-1">
                  <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider block">Verification Method</span>
                  <span className="text-sm font-bold text-slate-800 dark:text-slate-100 block flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-blue-600" />
                    Biometric 1:1 verification
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 pt-2">
                <button
                  onClick={() => setCheckInStage('idle')}
                  className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 font-bold text-xs hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Check in another session
                </button>
                <button
                  onClick={() => navigate('/student/attendance-logs')}
                  className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs shadow-md shadow-blue-600/20 transition-all flex items-center gap-1.5 cursor-pointer"
                >
                  <span>View all Attendance Logs</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* ACTIVE SESSIONS & CHECK-IN FORM */}
          {checkInStage !== 'result' && (
            <>
              {/* Upcoming sessions (ATT-007): informational only, never authoritative */}
              <div className="bg-white dark:bg-slate-900 rounded-3xl p-4 sm:p-6 border border-slate-200/80 dark:border-slate-800 shadow-xs space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-2">
                    <Clock className="w-4 h-4 text-blue-600" />
                    Today &amp; upcoming sessions
                  </h3>
                  <button
                    type="button"
                    onClick={handleToggleUpcomingRange}
                    className="px-2 py-1.5 -my-1.5 -mr-2 rounded-lg text-xs text-blue-600 hover:text-blue-700 font-semibold cursor-pointer"
                  >
                    {upcomingRange === 'week' ? 'Show all upcoming' : 'Show next 7 days'}
                  </button>
                </div>

                {upcomingError && (
                  <p className="text-xs text-amber-700 dark:text-amber-300">Upcoming sessions could not be loaded.</p>
                )}

                {!upcomingError && upcomingSessions.length === 0 && (
                  <div className="px-6 py-14 text-center">
                    <Clock className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" />
                    <h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">
                      {upcomingRange === 'week'
                        ? 'No attendance sessions scheduled in the next 7 days.'
                        : 'No upcoming attendance sessions scheduled.'}
                    </h3>
                  </div>
                )}

                {upcomingToday.length > 0 && (
                  <div className="space-y-2">
                    <h4 className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Today</h4>
                    {upcomingToday.map(sess => {
                      const pill = upcomingPill(sess, serverNowParts.minutes);
                      const selectable = Boolean(sess.isOpen) && activeSessions.some(a => a.id === sess.id);
                      return (
                        <div
                          key={sess.id}
                          className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 rounded-2xl bg-slate-50/60 dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-800"
                        >
                          <div className="min-w-0">
                            <p className="text-sm font-bold text-slate-800 dark:text-slate-100 break-words">
                              <span className="font-mono text-xs text-blue-600 dark:text-blue-400 mr-1.5">{sess.courseCode}</span>
                              {sess.courseName}
                            </p>
                            <p className="text-xs text-slate-500 dark:text-slate-400">
                              {formatVisibleTime(sess.openingTime)}–{withNextDay(sess, 'classEnd')}
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${UPCOMING_PILL_CLASSES[pill.tone]}`}>
                              {pill.label}
                            </span>
                            {selectable && !sess.alreadyRecordedStatus && (
                              <button
                                type="button"
                                onClick={() => {
                                  if (checkInStage !== 'idle') return;
                                  setSelectedSessionId(sess.id);
                                  const target = activeSessions.find(s => s.id === sess.id);
                                  if (!target) return;
                                  if (isAuthoritativeActiveEnrolled(profile?.enrollmentStatus)) {
                                    void handleStartAuthoritativeCheckIn(target);
                                  } else {
                                    const reEnroll = profile?.enrollmentStatus === 'expired' || profile?.enrollmentStatus === 'revoked';
                                    void requestConfirmation(
                                      `${profile?.enrollmentStatus === 'expired'
                                        ? 'Your biometric enrollment expired for this semester. Face re-registration is required.'
                                        : profile?.enrollmentStatus === 'revoked'
                                        ? 'Your biometric profile was revoked. Consent and re-register.'
                                        : 'Face registration required before taking automated session attendance.'} ${reEnroll ? 'Re-enroll now?' : 'Register now?'}`,
                                      'Face registration required',
                                      reEnroll ? 'Re-Enroll' : 'Register Face',
                                    ).then(confirmed => { if (confirmed) navigate('/student/face-registration'); });
                                  }
                                }}
                                className="px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold cursor-pointer"
                              >
                                Take attendance
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {upcomingLater.length > 0 && (
                  <div className="space-y-2">
                    <h4 className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      {upcomingRange === 'week' ? 'Next 7 Days' : 'Later'}
                    </h4>
                    {upcomingLater.map(sess => (
                      <div
                        key={sess.id}
                        className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 p-3 rounded-2xl bg-slate-50/60 dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-800"
                      >
                        <p className="text-sm font-bold text-slate-800 dark:text-slate-100 break-words">
                          <span className="font-mono text-xs text-blue-600 dark:text-blue-400 mr-1.5">{sess.courseCode}</span>
                          {sess.courseName}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          {formatUpcomingDate(sess.sessionDate)} · {formatVisibleTime(sess.openingTime)}–{withNextDay(sess, 'classEnd')}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Active Sessions List or Dropdown */}
              <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-200/80 dark:border-slate-800 shadow-xs space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-2">
                    <Building className="w-4 h-4 shrink-0 text-blue-600" />
                    Select Active Class Session
                  </h3>
                  <button
                    onClick={() => { void loadAuthoritativeData(); }}
                    className="px-2 py-1.5 -my-1.5 -mr-2 rounded-lg text-xs text-blue-600 hover:text-blue-700 font-semibold flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Refresh sessions</span>
                  </button>
                </div>

                {activeSessions.length === 0 ? (
                  <div className="p-8 text-center rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-dashed border-slate-200 dark:border-slate-800 space-y-2">
                    <Clock className="w-8 h-8 text-slate-400 mx-auto" />
                    <p className="text-sm font-bold text-slate-700 dark:text-slate-200">
                      No active attendance sessions open
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                      There are no active attendance sessions open for your enrolled courses right now. Your Faculty or Class Secretary must open a session before check-in begins.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {activeSessions.map((sess) => {
                        const isSelected = sess.id === selectedSessionId;
                        const requiresGeofence = Boolean(sess.geofenceRequired ?? sess.geofenceEnabled);
                        const captureClosed = sess.isOpen === false;
                        const captureClosedNotice = captureClosed
                          ? captureWindowNotice(sess.captureStatus ?? 'attendance_capture_closed', sess)
                          : null;
                        return (
                          <div
                            key={sess.id}
                            onClick={() => {
                              if (checkInStage === 'idle') {
                                setSelectedSessionId(sess.id);
                              }
                            }}
                            className={`p-4 rounded-2xl border transition-all cursor-pointer ${isSelected
                              ? 'bg-blue-50/70 dark:bg-blue-950/40 border-blue-500 shadow-sm ring-1 ring-blue-500/20'
                              : 'bg-slate-50/60 dark:bg-slate-800/40 border-slate-200/80 dark:border-slate-800 hover:border-slate-300'
                              }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <span className="font-mono text-xs font-extrabold text-blue-600 dark:text-blue-400">
                                {sess.courseCode}
                              </span>
                              <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${captureClosed
                                ? 'bg-rose-100 text-rose-800 dark:bg-rose-950/50 dark:text-rose-300'
                                : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'}`}>
                                {captureClosed ? 'Capture closed' : 'Session active'}
                              </span>
                            </div>
                            <h4 className="text-sm font-bold text-slate-800 dark:text-slate-100 mt-1">
                              {sess.courseName}
                            </h4>
                            <div className="mt-2 space-y-1 text-xs text-slate-500 dark:text-slate-400">
                              {sess.instructorName && (
                                <p className="flex items-center gap-1.5">
                                  <User className="w-3.5 h-3.5" />
                                  <span>{sess.instructorName}</span>
                                </p>
                              )}
                              {sess.room && (
                                <p className="flex items-center gap-1.5">
                                  <Building className="w-3.5 h-3.5" />
                                  <span>{sess.room}</span>
                                </p>
                              )}
                              <p className="flex items-center gap-1.5">
                                <MapPin className="w-3.5 h-3.5 text-blue-500" />
                                <span>{requiresGeofence ? 'Geofence verification required' : 'No geofence required'}</span>
                              </p>
                              {sess.alreadyRecordedStatus && (
                                <p className="text-emerald-600 dark:text-emerald-400 font-semibold pt-1">
                                  ✓ Already recorded as {sess.alreadyRecordedStatus}
                                </p>
                              )}
                              {captureClosedNotice && !sess.alreadyRecordedStatus && (
                                <p className="text-rose-600 dark:text-rose-400 font-semibold pt-1">
                                  {captureClosedNotice}
                                </p>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* CAMERA / LIVENESS SCANNER STAGE */}
              {checkInStage === 'camera' && currentSelectedSession && (
                <div ref={stagePanelRef} className="bg-white dark:bg-slate-900 rounded-3xl p-6 sm:p-8 border border-slate-200/80 dark:border-slate-800 shadow-xs space-y-5 animate-fade-in">
                  <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-4">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-2xl bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400 flex items-center justify-center flex-shrink-0">
                        <Camera className="w-5 h-5" />
                      </div>
                      <div>
                        <span className="text-[10px] font-extrabold text-blue-600 dark:text-blue-400 uppercase tracking-widest block">
                          Step 2 of 2
                        </span>
                        <h2 className="text-lg font-extrabold text-slate-800 dark:text-slate-100">
                          Active Liveness & Face Verification
                        </h2>
                      </div>
                    </div>

                    <button
                      onClick={handleCancelAttendance}
                      className="text-xs font-bold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>

                  {/* Video Viewport */}
                  <div className="relative w-full max-w-md mx-auto aspect-[4/3] bg-slate-900 rounded-2xl overflow-hidden shadow-inner border border-slate-800">
                    <video
                      ref={videoRef}
                      autoPlay
                      playsInline
                      muted
                      className="w-full h-full object-cover scale-x-[-1]"
                    />

                    {cameraLoading && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-950/75 text-white">
                        <Loader2 className="w-8 h-8 text-blue-400 animate-spin" />
                        <span className="text-xs font-semibold">Starting camera…</span>
                      </div>
                    )}

                    {/* Target Frame Oval Overlay */}
                    <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                      <div className={`w-52 h-64 max-sm:h-[80%] max-sm:w-auto max-sm:aspect-[13/16] rounded-[50%] border-2 transition-all ${capturePhase !== 'idle'
                        ? 'border-blue-400 shadow-[0_0_25px_rgba(59,130,246,0.5)]'
                        : 'border-white/60 border-dashed'
                        }`} />
                    </div>
                  </div>

                  {/* Capture progress and warnings sit below the preview so the face stays visible. */}
                  <GuidedCaptureStatus
                    phase={capturePhase}
                    actions={livenessChallenge?.actions ?? null}
                    nextActionLabel={
                      capturePhase === 'phase2_action1' && livenessChallenge?.actions[1]
                        ? formatAction(livenessChallenge.actions[1]).title
                        : undefined
                    }
                    instruction={phaseInstruction}
                    lastActionSuccess={lastActionSuccess}
                    issue={captureIssue}
                    capturedCount={capturedFrameCount}
                    totalCount={9}
                    uploadingLabel="Sending verification"
                  />

                  {cameraError && (
                    <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      <div>
                        <strong className="block font-bold">{cameraErrorIsChallenge ? 'Liveness check unavailable' : 'Camera access required'}</strong>
                        <p className="mt-0.5 leading-relaxed">{cameraError}</p>
                        <button
                          onClick={() => { void startCameraAndChallenge(selectedCameraIdRef.current || undefined); }}
                          className="mt-2.5 px-3 py-1.5 bg-amber-600 text-white rounded-lg font-bold text-[11px] hover:bg-amber-700 cursor-pointer"
                        >
                          {cameraErrorIsChallenge ? 'Retry' : 'Retry camera access'}
                        </button>
                      </div>
                    </div>
                  )}

                  {cameraDevices.length > 1 && (
                    <label className="flex flex-col gap-1 max-w-md mx-auto text-xs font-semibold text-slate-600 dark:text-slate-300">
                      <span>Camera Source</span>
                      <select
                        value={selectedCameraId}
                        onChange={event => {
                          const deviceId = event.target.value;
                          selectedCameraIdRef.current = deviceId;
                          setSelectedCameraId(deviceId);
                          void startCameraAndChallenge(deviceId);
                        }}
                        disabled={cameraLoading || capturePhase !== 'idle'}
                        className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
                      >
                        {cameraDevices.map(device => (
                          <option key={device.deviceId} value={device.deviceId}>
                            {device.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}

                  <div className="text-center space-y-3">
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Look directly into the camera, follow the paced liveness actions, and complete verification.
                    </p>

                    {failureNotice && (
                      <div role="alert" className="flex items-start gap-3 text-left rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200 animate-fade-in">
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                        <div className="space-y-1">
                          <strong className="block font-bold">Biometric Attendance Notice</strong>
                          <p className="leading-relaxed">{failureNotice}</p>
                        </div>
                      </div>
                    )}

                    <div className="flex items-center justify-center gap-3">
                      {capturePhase !== 'idle' && (
                        <button
                          onClick={handleCancelAttendance}
                          className="px-5 py-3 rounded-xl font-bold text-xs border border-rose-300 dark:border-rose-800 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-all cursor-pointer"
                        >
                          Cancel capture
                        </button>
                      )}

                      {!canRetryUpload && (
                        <button
                          onClick={() => { void handleStartGuidedCheckIn(); }}
                          disabled={cameraLoading || Boolean(cameraError) || !livenessChallenge || capturePhase !== 'idle'}
                          className={`px-8 py-3 rounded-xl text-white font-bold text-xs shadow-md shadow-blue-600/20 transition-all flex items-center gap-2 mx-auto ${cameraLoading || cameraError || !livenessChallenge || capturePhase !== 'idle'
                            ? 'bg-slate-400 cursor-not-allowed'
                            : 'bg-blue-600 hover:bg-blue-700 active:scale-[0.99] cursor-pointer'
                            }`}
                        >
                          {capturePhase !== 'idle' ? (
                            <>
                              <Loader2 className="w-4 h-4 animate-spin" />
                              <span>Paced capture active…</span>
                            </>
                          ) : (
                            <>
                              <Camera className="w-4 h-4" />
                              <span>Start guided biometric check-in</span>
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* ACQUIRING LOCATION OVERLAY */}
              {checkInStage === 'location' && (
                <div ref={stagePanelRef} className="bg-white dark:bg-slate-900 rounded-3xl p-12 text-center border border-slate-200/80 dark:border-slate-800 shadow-xs space-y-4 animate-fade-in">
                  {locationProblem ? (
                    <>
                      <AlertCircle className="w-10 h-10 text-amber-600 mx-auto" />
                      <h3 className="text-base font-bold text-slate-800 dark:text-slate-100">Location Check</h3>
                      <p role="alert" className="text-xs text-slate-600 dark:text-slate-300 max-w-sm mx-auto leading-relaxed">{locationProblem}</p>
                      <div className="flex justify-center gap-2 pt-2">
                        <button
                          type="button"
                          onClick={handleCancelAttendance}
                          className="px-3.5 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold text-xs cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={() => { void handleStartAuthoritativeCheckIn(currentSelectedSession); }}
                          className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs cursor-pointer"
                        >
                          Retry
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <Loader2 className="w-10 h-10 text-blue-600 animate-spin mx-auto" />
                      <h3 className="text-base font-bold text-slate-800 dark:text-slate-100">
                        Acquiring Location…
                      </h3>
                      <p className="text-xs text-slate-500 max-w-sm mx-auto leading-relaxed">
                        {locationStatus || 'Locating you…'}
                      </p>
                      <button
                        type="button"
                        onClick={handleCancelAttendance}
                        className="px-3.5 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold text-xs cursor-pointer"
                      >
                        Cancel
                      </button>
                    </>
                  )}
                </div>
              )}

              {/* VERIFYING WITH SERVER OVERLAY */}
              {checkInStage === 'verifying' && (
                <div role="status" className="rounded-3xl border border-slate-200/80 bg-white p-12 text-center text-sm font-semibold text-slate-500 animate-fade-in dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
                  Authoritative Verification in Progress…
                  <p className="mx-auto mt-2 max-w-sm text-xs font-normal leading-relaxed">
                    Evaluating liveness challenge, 1:1 facial verification, and session parameters. Do not close the browser.
                  </p>
                </div>
              )}

              {/* A rejected or paused check-in returns here, so its notice must stay visible. */}
              {checkInStage === 'idle' && failureNotice && (
                <div role="alert" className="flex items-start gap-3 text-left rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200 animate-fade-in">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <div className="space-y-1">
                    <strong className="block font-bold">Biometric Attendance Notice</strong>
                    <p className="leading-relaxed">{failureNotice}</p>
                  </div>
                </div>
              )}

              {/* IDLE: ACTION BUTTON */}
              {checkInStage === 'idle' && currentSelectedSession && (
                <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 flex flex-col sm:flex-row items-center justify-between gap-4">
                  <div className="space-y-0.5 text-center sm:text-left">
                    <h4 className="text-xs font-bold text-slate-800 dark:text-slate-100">
                      {currentCaptureClosed
                        ? `Biometric capture is closed for ${currentSelectedSession.courseCode}`
                        : `Ready to check in for ${currentSelectedSession.courseCode}?`}
                    </h4>
                    <p className={`text-[11px] ${currentCaptureClosed ? 'text-rose-600 dark:text-rose-400 font-semibold' : 'text-slate-500 dark:text-slate-400'}`}>
                      {currentCaptureClosed && currentCaptureClosedNotice
                        ? currentCaptureClosedNotice
                        : 'Ensure your camera is enabled and you are within the designated area if geofencing is required.'}
                    </p>
                  </div>

                  <button
                    onClick={() => { void handleStartAuthoritativeCheckIn(); }}
                    disabled={currentCaptureClosed || !isAuthoritativeActiveEnrolled(profile?.enrollmentStatus) || Boolean(currentSelectedSession.alreadyRecordedStatus)}
                    className={`px-6 py-3 rounded-xl font-bold text-xs shadow-md transition-all flex items-center gap-2 flex-shrink-0 ${!currentCaptureClosed && isAuthoritativeActiveEnrolled(profile?.enrollmentStatus) && !currentSelectedSession.alreadyRecordedStatus
                      ? 'bg-blue-600 hover:bg-blue-700 text-white shadow-blue-600/20 active:scale-[0.99] cursor-pointer'
                      : 'bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-400 cursor-not-allowed'
                      }`}
                  >
                    <Camera className="w-4 h-4" />
                    <span>{currentCaptureClosed
                      ? 'Capture closed'
                      : currentSelectedSession.alreadyRecordedStatus ? 'Attendance already recorded' : 'Begin attendance check-in'}</span>
                  </button>
                </div>
              )}
            </>
          )}

        </div>
      )}

      {/* ========================================================================= */}
      {/* SIMULATION (DEVELOPMENT MOCK) FLOW */}
      {/* ========================================================================= */}
      {simulationEnabled && (
        <div className="space-y-6">
          <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 text-xs text-amber-900 dark:text-amber-200 font-mono">
            [DEVELOPMENT MOCK MODE: Using browser fixture attendance and simulated biometrics]
          </div>

          {/* Step 1: Dropdown Course Selection */}
          <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-200/80 dark:border-slate-800 shadow-xs space-y-4">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Step 1: Select Enrolled Subject
            </h3>
            <select
              value={selectedMockCourseCode}
              onChange={(e) => setSelectedMockCourseCode(e.target.value)}
              className="w-full p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/40 text-sm font-bold text-slate-800 dark:text-slate-100"
            >
              {Object.keys(MOCK_CLASS_SESSIONS).map((code) => (
                <option key={code} value={code}>
                  {code} — {MOCK_CLASS_SESSIONS[code].name}
                </option>
              ))}
            </select>
          </div>

          {/* Step 2: Geofence Live Location & Override */}
          <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-200/80 dark:border-slate-800 shadow-xs space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Step 2: Geofence Status</span>
              <label className="flex items-center gap-2 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={overrideGeofence}
                  onChange={(e) => setOverrideGeofence(e.target.checked)}
                  className="rounded text-blue-600"
                />
                <span>Override Geofence (Dev)</span>
              </label>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Location: {mockGpsData.locationName} ({mockGpsData.distanceMeters}m from clinic center).
            </p>
          </div>

          {/* Step 3: Simulation Outcome / Take Attendance */}
          {mockOutcome && (
            <div className={`p-4 rounded-2xl border text-xs ${mockOutcome.success
              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 text-emerald-900 dark:text-emerald-200'
              : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 text-rose-900 dark:text-rose-200'
              }`}>
              <strong>{mockOutcome.message}</strong>
              {mockOutcome.time && <p className="mt-1">Recorded at {mockOutcome.time} as {mockOutcome.status}.</p>}
            </div>
          )}

          <button
            onClick={handleMockTakeAttendance}
            disabled={mockVerifying || !isMockFaceRegistered}
            className={`w-full py-3.5 rounded-xl font-bold text-xs shadow-md transition-all flex items-center justify-center gap-2 ${mockVerifying || !isMockFaceRegistered
              ? 'bg-slate-300 dark:bg-slate-800 text-slate-500 cursor-not-allowed'
              : 'bg-blue-600 hover:bg-blue-700 text-white shadow-blue-600/20 cursor-pointer'
              }`}
          >
            <Camera className="w-4 h-4" />
            <span>{mockVerifying ? 'Verifying simulation…' : 'Take attendance (simulated)'}</span>
          </button>
        </div>
      )}

    </div>
  );
};
