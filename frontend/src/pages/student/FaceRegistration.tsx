import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Camera,
  CheckCircle2,
  RefreshCw,
  FileText,
  ArrowRight,
  AlertCircle,
  Trash2,
  Loader2,
  Clock,
  XCircle,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { useAuth } from '../../context/AuthContext';
import { useRuntimeConfig } from '../../context/RuntimeConfigContext';
import { canAccessAuthoritativeStudentBiometrics } from './studentGates';
import { StudentUnavailable } from './RealStudentSurfaces';
import {
  ApiError,
  getStudentBiometricProfile,
  updateStudentBiometricConsent,
  createBiometricLivenessChallenge,
  requestBiometricLivenessGuidance,
  submitBiometricEnrollment,
  submitStudentBiometricRevokeRequest,
  cancelStudentBiometricRevokeRequest,
  isTransportOrBiometricUnavailable,
} from '../../services/apiClient';
import { formatManilaWhen } from '../../services/auditService';
import {
  type StudentBiometricProfile,
  type LivenessChallengeResponse,
  type LivenessAction,
  isAuthoritativeActiveEnrolled,
} from '../../types';
import { developmentBiometricOutcome } from '../../services/developmentProviders';
import {
  describeCameraError,
  listCameraDevices,
  startCameraStream,
  type CameraDevice,
  fitFrameSize,
} from '../../utils/camera';
import { enrollmentFailureMessage, isRequestTimeout, UPLOAD_TIMEOUT_MESSAGE_PREFIX } from '../../utils/biometricErrors';
import {
  runGuidedCapture,
  type GuidanceIssue,
  type GuidedCapturePhase,
} from '../../utils/guidedCapture';
import { GuidedCaptureStatus } from '../../components/GuidedCaptureStatus';
import { Modal } from '../../components/Modal';
import { playGuidanceSuccessTone, primeGuidanceAudio } from '../../utils/guidanceAudio';

function formatAction(action: LivenessAction): { title: string; instruction: string } {
  switch (action) {
    case 'blink':
      return { title: 'Blink Naturally', instruction: 'Blink your eyes naturally while looking at the camera.' };
    case 'turn_left':
      return { title: 'Turn Head Left', instruction: 'Slowly turn your head slightly to the left, then back.' };
    case 'turn_right':
      return { title: 'Turn Head Right', instruction: 'Slowly turn your head slightly to the right, then back.' };
    default:
      return { title: 'Look Forward', instruction: 'Look directly into the camera frame.' };
  }
}

interface PendingEnrollmentPayload {
  challengeId: string;
  challengeToken: string;
  idempotencyKey: string;
  frames: Blob[];
}

export const FaceRegistration: React.FC = () => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { students } = useApp();
  const runtimeConfig = useRuntimeConfig();

  const isAuthoritative = canAccessAuthoritativeStudentBiometrics(user);
  const simulationEnabled = !isAuthoritative
    && user?.authentication_source === 'development_mock'
    && runtimeConfig.providers.identity.development_mock.enabled
    && runtimeConfig.providers.biometrics.active === 'development-mock';

  // Current display data
  const currentStudent = students.find(
    s => s.email.toLowerCase() === user?.login_email.toLowerCase() || s.id === '1'
  ) || students[0];

  const studentName = user?.display_name || currentStudent?.name || 'Dental Student';
  const studentIdNum = user?.student?.student_number || currentStudent?.studentId || '—';

  // --- AUTHORITATIVE STATE ---
  const [authLoading, setAuthLoading] = useState<boolean>(isAuthoritative);
  const [profile, setProfile] = useState<StudentBiometricProfile | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authStep, setAuthStep] = useState<1 | 2 | 3>(1);
  const step3Ref = useRef<HTMLDivElement>(null);
  const [scrollToStep3, setScrollToStep3] = useState(false);
  useEffect(() => {
    if (!scrollToStep3 || !step3Ref.current) return;
    step3Ref.current.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    setScrollToStep3(false);
  }, [scrollToStep3]);

  // Step 1: Consent
  const [hasAgreed, setHasAgreed] = useState(false);
  const [isSubmittingConsent, setIsSubmittingConsent] = useState(false);

  // Step 2: Liveness & Capture
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const cameraAbortRef = useRef<AbortController | null>(null);
  const guidanceAbortRef = useRef<AbortController | null>(null);
  const captureRunRef = useRef(0);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const abortCaptureRef = useRef<boolean>(false);
  const [cameraLoading, setCameraLoading] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraErrorIsChallenge, setCameraErrorIsChallenge] = useState(false);
  const [cameraDevices, setCameraDevices] = useState<CameraDevice[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState('');
  const selectedCameraIdRef = useRef('');
  const [livenessChallenge, setLivenessChallenge] = useState<LivenessChallengeResponse | null>(null);
  const [isProcessingEnrollment, setIsProcessingEnrollment] = useState(false);
  const [serverUsableCount, setServerUsableCount] = useState(0);

  // Guided Multi-Phase Capture & Retry State
  const [capturePhase, setCapturePhase] = useState<GuidedCapturePhase>('idle');
  const [capturedFrameCount, setCapturedFrameCount] = useState<number>(0);
  const [phaseInstruction, setPhaseInstruction] = useState<string>('');
  const [lastActionSuccess, setLastActionSuccess] = useState<string | null>(null);
  const [captureIssue, setCaptureIssue] = useState<GuidanceIssue | null>(null);
  const [pendingPayload, setPendingPayload] = useState<PendingEnrollmentPayload | null>(null);
  const [canRetryUpload, setCanRetryUpload] = useState<boolean>(false);

  // Revocation Request, Cancel & Update-Confirmation Modals
  const [showRevokeModal, setShowRevokeModal] = useState(false);
  const [revokeReason, setRevokeReason] = useState('');
  const [revokeReasonError, setRevokeReasonError] = useState('');
  const [isSubmittingRevoke, setIsSubmittingRevoke] = useState(false);
  const [showCancelRevokeModal, setShowCancelRevokeModal] = useState(false);
  const [isCancellingRevoke, setIsCancellingRevoke] = useState(false);
  const [showUpdateCancelsRevokeModal, setShowUpdateCancelsRevokeModal] = useState(false);
  const [isCancellingForUpdate, setIsCancellingForUpdate] = useState(false);
  // Update my face: capture again without the consent step (consent stands); the new face replaces the old one.
  const [isUpdating, setIsUpdating] = useState(false);
  const [updatedNotice, setUpdatedNotice] = useState(false);

  // --- SIMULATION (MOCK) STATE ---
  const storageKey = `dentisys_face_registered_${currentStudent?.id || '1'}`;
  const timestampKey = `dentisys_face_registered_at_${currentStudent?.id || '1'}`;
  const [, setMockIsRegistered] = useState<boolean>(() => {
    return localStorage.getItem(storageKey) === 'true';
  });
  const [mockRegisteredAt, setMockRegisteredAt] = useState<string>(() => {
    return localStorage.getItem(timestampKey) || '';
  });
  const [mockStep, setMockStep] = useState<1 | 2 | 3>(() => {
    return localStorage.getItem(storageKey) === 'true' ? 3 : 1;
  });
  const [mockScanning, setMockScanning] = useState(false);
  const [mockProgress, setMockProgress] = useState(0);

  // --- STOP CAMERA HELPER ---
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

  // Teardown camera and abort in-flight capture/upload on unmount
  useEffect(() => {
    return () => {
      abortCaptureRef.current = true;
      captureRunRef.current += 1;
      guidanceAbortRef.current?.abort();
      guidanceAbortRef.current = null;
      uploadAbortRef.current?.abort();
      uploadAbortRef.current = null;
      stopCamera();
    };
  }, [stopCamera]);

  // Release the hardware camera and abort capture when this screen is backgrounded or closed.
  useEffect(() => {
    const handleVisibilityOrPageHide = (): void => {
      if (document.visibilityState === 'hidden') {
        abortCaptureRef.current = true;
        captureRunRef.current += 1;
        guidanceAbortRef.current?.abort();
        guidanceAbortRef.current = null;
        uploadAbortRef.current?.abort();
        uploadAbortRef.current = null;
        stopCamera();
        setCapturePhase('idle');
        setIsProcessingEnrollment(false);
        // Keep the in-memory payload and idempotency key while PHP/sidecar
        // work may still commit after the browser aborts. Raw frames never
        // enter persistent browser storage.
        setCanRetryUpload(Boolean(pendingPayload));
        setLivenessChallenge(null);
        setCameraLoading(false);
        setCameraErrorIsChallenge(false);
        setCameraError('Camera access and capture were paused because this tab is no longer active. Choose Retry camera access when you return.');
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityOrPageHide);
    window.addEventListener('pagehide', handleVisibilityOrPageHide);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityOrPageHide);
      window.removeEventListener('pagehide', handleVisibilityOrPageHide);
    };
  }, [pendingPayload, stopCamera]);

  // --- LOAD AUTHORITATIVE PROFILE ---
  const loadAuthoritativeProfile = useCallback(async () => {
    if (!isAuthoritative) return;
    setAuthLoading(true);
    setAuthError(null);
    try {
      const data = await getStudentBiometricProfile();
      setProfile(data);
      if (isAuthoritativeActiveEnrolled(data.enrollmentStatus)) {
        setAuthStep(3);
        setServerUsableCount(data.usableSampleCount ?? data.requiredUsableSamples ?? 20);
      } else {
        setAuthStep(1);
        setHasAgreed(data.consentGranted);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load biometric profile.';
      setAuthError(msg);
    } finally {
      setAuthLoading(false);
    }
  }, [isAuthoritative]);

  useEffect(() => {
    if (isAuthoritative) {
      void loadAuthoritativeProfile();
    }
  }, [isAuthoritative, loadAuthoritativeProfile]);

  // --- START CAMERA & CHALLENGE FOR STEP 2 ---
  const startCameraAndChallenge = useCallback(async (requestedCameraId?: string, preserveMessage = false) => {
    setCameraLoading(true);
    setCameraError(null);
    setCameraErrorIsChallenge(false);
    if (!preserveMessage) {
      setAuthError(null);
    }
    setLivenessChallenge(null);
    stopCamera();
    const abortController = new AbortController();
    cameraAbortRef.current = abortController;
    let cameraOpened = false;
    try {
      // Keep the video element mounted while the asynchronous camera request runs.
      // This prevents a successful stream from being lost during the loading render.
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

      // Request the server challenge only after a usable video source is ready.
      const challenge = await createBiometricLivenessChallenge({ purpose: 'enrollment' });
      if (abortController.signal.aborted || cameraAbortRef.current !== abortController) {
        return;
      }
      setLivenessChallenge(challenge);
    } catch (err) {
      if (cameraAbortRef.current === abortController && !abortController.signal.aborted) {
        stopCamera();
        if (cameraOpened) {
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
  }, [stopCamera]);

  // Trigger camera setup when entering step 2 in authoritative mode
  useEffect(() => {
    if (isAuthoritative && authStep === 2) {
      void startCameraAndChallenge();
    } else {
      stopCamera();
    }
  }, [isAuthoritative, authStep, startCameraAndChallenge, stopCamera]);

  // --- STEP 1: CONSENT SUBMISSION ---
  const handleProceedToScanAuth = async () => {
    if (!hasAgreed) return;
    setIsSubmittingConsent(true);
    setAuthError(null);
    try {
      await updateStudentBiometricConsent({
        granted: true,
        disclosureVersion: 'v1.1-2026-09',
      });
      setAuthStep(2);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to record biometric consent.';
      setAuthError(msg);
    } finally {
      setIsSubmittingConsent(false);
    }
  };

  // --- STEP 2: GUIDED MULTI-PHASE FRAME CAPTURE & SERVER ENROLLMENT ---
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

  const buildEnrollmentFormData = (payload: PendingEnrollmentPayload): FormData => {
    const formData = new FormData();
    formData.append('challengeId', payload.challengeId);
    formData.append('challenge_id', payload.challengeId);
    formData.append('challengeToken', payload.challengeToken);
    formData.append('challenge_token', payload.challengeToken);
    formData.append('idempotencyKey', payload.idempotencyKey);
    formData.append('idempotency_key', payload.idempotencyKey);
    payload.frames.forEach((blob, idx) => {
      formData.append('frames[]', blob, `sample_${idx}.jpg`);
    });
    return formData;
  };

  const uploadEnrollment = async (payload: PendingEnrollmentPayload) => {
    setIsProcessingEnrollment(true);
    setCapturePhase('uploading');
    setPhaseInstruction('Submitting candidate frames to server for verification…');
    setAuthError(null);

    const abortController = new AbortController();
    uploadAbortRef.current = abortController;
    setPendingPayload(payload);

    try {
      const result = await submitBiometricEnrollment(buildEnrollmentFormData(payload), abortController.signal);

      setServerUsableCount(result.usableSampleCount);
      setPendingPayload(null);
      setCanRetryUpload(false);

      if (isAuthoritativeActiveEnrolled(result.enrollmentStatus)) {
        stopCamera();
        setProfile(prev => prev ? {
          ...prev,
          enrollmentStatus: 'active',
          enrolledAt: result.enrolledAt || new Date().toISOString(),
          expiresAt: result.expiresAt || null,
          usableSampleCount: result.usableSampleCount,
        } : null);
        if (isUpdating) setUpdatedNotice(true);
        setIsUpdating(false);
        setAuthStep(3); setScrollToStep3(true);
      } else {
        setAuthError(result.message || 'Verification could not accept sufficient usable frames. Adjust lighting and try again, or seek manual attendance check-in from your Secretary or Faculty.');
        setPendingPayload(null);
        setCanRetryUpload(false);
        void startCameraAndChallenge(undefined, true);
      }
    } catch (err) {
      if (abortController.signal.aborted) {
        setCanRetryUpload(true);
        setAuthError('The browser stopped waiting, but the server may still be completing enrollment. Reconcile the profile before starting a fresh capture.');
        return;
      }
      if (isTransportOrBiometricUnavailable(err)) {
        // Transport, network, or 503 error: preserve payload & idempotency key for retry
        setPendingPayload(payload);
        setCanRetryUpload(true);
        const msg = err instanceof Error ? err.message : 'Network or biometric service is temporarily unavailable.';
        setAuthError(isRequestTimeout(err)
          ? `${UPLOAD_TIMEOUT_MESSAGE_PREFIX}select Retry Upload.`
          : `${msg} Your captured frames and server challenge are preserved. Click "Retry Upload" to resubmit with the same idempotency key, or seek manual attendance from your Secretary or Faculty.`);
      } else {
        const errCode = err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
        if (errCode === 'face_update_mismatch') {
          setPendingPayload(null);
          setCanRetryUpload(false);
          stopCamera();
          setIsUpdating(false);
          setUpdatedNotice(false);
          setAuthStep(3);
          setScrollToStep3(true);
          setAuthError(
            err instanceof Error && err.message
              ? err.message
              : 'Your face could not be matched to your current registration. If this is you, please request a revocation instead.'
          );
        } else {
          // Semantic failure or quality rejection: discard and request fresh challenge
          setPendingPayload(null);
          setCanRetryUpload(false);
          setAuthError(enrollmentFailureMessage(err));
          void startCameraAndChallenge(undefined, true);
        }
      }
    } finally {
      uploadAbortRef.current = null;
      setIsProcessingEnrollment(false);
      setCapturePhase('idle');
    }
  };

  const handleStartGuidedCapture = async () => {
    if (!livenessChallenge || isProcessingEnrollment || capturePhase !== 'idle') return;

    if (livenessChallenge.expiresAt) {
      const expiryMs = new Date(livenessChallenge.expiresAt).getTime();
      if (Number.isFinite(expiryMs) && Date.now() >= expiryMs) {
        setAuthError('Liveness challenge has expired. Requesting a fresh challenge…');
        void startCameraAndChallenge(undefined, true);
        return;
      }
    }

    setPendingPayload(null);
    setCanRetryUpload(false);
    setAuthError(null);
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
        targetFrames: 30,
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
          formData.append('purpose', 'enrollment');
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
        onActionSuccess: (_index, action) => {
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
          setAuthError('The time limit for this attempt was reached. A new attempt is ready — press Start when you are set.');
          setCapturePhase('idle');
          setPhaseInstruction('');
          void startCameraAndChallenge(undefined, true);
          return;
        }
        setAuthError(result.reason === 'face_not_detected'
          ? 'Your face was not detected in the camera frames. Center your face in the guide and retry the guided capture.'
          : result.reason === 'camera_frame_unavailable'
            ? 'The camera did not provide usable frames. Check camera access and retry the guided capture.'
            : result.reason === 'frames_not_usable'
              ? 'The camera image was too blurry or dark to use. Face a light source and retry the guided capture.'
              : `No ${formatAction(result.expectedAction).title.toLowerCase()} was observed. Follow the prompt and retry the guided capture.`);
        setCapturePhase('idle');
        setPhaseInstruction('');
        return;
      }

      const idempotencyKey = crypto.randomUUID();
      await uploadEnrollment({
        challengeId: livenessChallenge.challengeId,
        challengeToken: livenessChallenge.challengeToken,
        idempotencyKey,
        frames: result.frames,
      });
    } catch (err) {
      if (!isRunActive()) return;
      const msg = err instanceof Error ? err.message : 'Live camera guidance is temporarily unavailable.';
      setAuthError(`${msg} Retry the guided capture or use manual attendance assistance.`);
      setCapturePhase('idle');
      setPhaseInstruction('');
    } finally {
      if (captureRunRef.current === runId) {
        guidanceAbortRef.current = null;
      }
    }
  };

  const handleCancelCapture = () => {
    const submissionInFlight = Boolean(uploadAbortRef.current || pendingPayload);
    abortCaptureRef.current = true;
    captureRunRef.current += 1;
    guidanceAbortRef.current?.abort();
    guidanceAbortRef.current = null;
    uploadAbortRef.current?.abort();
    uploadAbortRef.current = null;
    setIsProcessingEnrollment(false);
    setCapturePhase('idle');
    setCapturedFrameCount(0);
    setLastActionSuccess(null);
    setCaptureIssue(null);
    if (submissionInFlight) {
      // Preserve the same in-memory operation because the server may have
      // committed before the browser observed the abort.
      setCanRetryUpload(true);
      setAuthError('Submission cancelled locally. The server may still be processing it; retry with the existing operation or return to reconcile it.');
      return;
    }
    setPendingPayload(null);
    setCanRetryUpload(false);
    setAuthError('Capture cancelled.');
    void startCameraAndChallenge(undefined, true);
  };

  const handleRetryUpload = () => {
    if (!pendingPayload) return;
    void uploadEnrollment(pendingPayload);
  };

  const reconcilePendingEnrollment = useCallback(async (): Promise<boolean> => {
    if (!pendingPayload) return false;
    setIsProcessingEnrollment(true);
    setCapturePhase('uploading');
    setPhaseInstruction('Checking the server for the preserved enrollment operation…');
    try {
      // Re-submit the same operation so the server can return its idempotent
      // result. A separate profile read cannot distinguish this operation
      // from an older active enrollment that was already on the account.
      const result = await submitBiometricEnrollment(buildEnrollmentFormData(pendingPayload));
      setServerUsableCount(result.usableSampleCount);
      if (isAuthoritativeActiveEnrolled(result.enrollmentStatus)) {
        setPendingPayload(null);
        setCanRetryUpload(false);
        setProfile(prev => prev ? {
          ...prev,
          enrollmentStatus: 'active',
          enrolledAt: result.enrolledAt || prev.enrolledAt,
          expiresAt: result.expiresAt || prev.expiresAt,
          usableSampleCount: result.usableSampleCount,
        } : prev);
        if (isUpdating) setUpdatedNotice(true);
        setIsUpdating(false);
        setAuthStep(3); setScrollToStep3(true);
        stopCamera();
        return true;
      }
      setAuthError(result.message || 'The preserved enrollment operation did not complete. Retry the upload or start a fresh capture.');
    } catch (err) {
      const errCode = err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
      if (errCode === 'face_update_mismatch') {
        setPendingPayload(null);
        setCanRetryUpload(false);
        stopCamera();
        setIsUpdating(false);
        setUpdatedNotice(false);
        setAuthStep(3);
        setScrollToStep3(true);
        setAuthError(
          err instanceof Error && err.message
            ? err.message
            : 'Your face could not be matched to your current registration. If this is you, please request a revocation instead.'
        );
      }
      // Otherwise keep the operation payload so the user can retry with the same key.
    } finally {
      setIsProcessingEnrollment(false);
      setCapturePhase('idle');
    }
    return false;
  }, [pendingPayload, stopCamera, isUpdating]);

  useEffect(() => {
    const reconcileOnReturn = (): void => {
      if (document.visibilityState === 'visible' && pendingPayload) {
        void reconcilePendingEnrollment();
      }
    };
    document.addEventListener('visibilitychange', reconcileOnReturn);
    return () => document.removeEventListener('visibilitychange', reconcileOnReturn);
  }, [pendingPayload, reconcilePendingEnrollment]);

  const handleDiscardAndRecapture = async () => {
    if (await reconcilePendingEnrollment()) return;
    setPendingPayload(null);
    setCanRetryUpload(false);
    setCapturedFrameCount(0);
    setAuthError(null);
    void startCameraAndChallenge(undefined, true);
  };

  // --- REVOCATION REQUEST & CANCELLATION ---
  const validateRevokeReason = (value: string): string => {
    const len = value.trim().length;
    if (len < 8) return 'Enter a reason of 8 to 240 characters.';
    if (len > 240) return 'Reason must be at most 240 characters.';
    return '';
  };

  const openRevokeRequestModal = () => {
    setRevokeReason('');
    setRevokeReasonError('');
    setShowRevokeModal(true);
  };

  const handleSubmitRevokeRequest = async () => {
    const validationError = validateRevokeReason(revokeReason);
    if (validationError) {
      setRevokeReasonError(validationError);
      return;
    }
    setIsSubmittingRevoke(true);
    setAuthError(null);
    try {
      const res = await submitStudentBiometricRevokeRequest(revokeReason.trim());
      setProfile(prev => res.biometric ?? (prev ? { ...prev, pendingRevokeRequest: res.request } : null));
      setUpdatedNotice(false);
      setShowRevokeModal(false);
      setRevokeReason('');
      setRevokeReasonError('');
    } catch (err) {
      const list = err instanceof ApiError && Array.isArray(err.errors)
        ? (err.errors as Array<{ field?: string; message?: string }>)
        : [];
      if (err instanceof ApiError && err.status === 422 && list.length > 0 && list[0].message) {
        setRevokeReasonError(list[0].message);
      } else {
        setShowRevokeModal(false);
        setAuthError(err instanceof Error ? err.message : 'Failed to submit revocation request.');
        if (err instanceof ApiError && err.status === 409) {
          void loadAuthoritativeProfile();
        }
      }
    } finally {
      setIsSubmittingRevoke(false);
    }
  };

  const handleConfirmCancelRevokeRequest = async () => {
    setIsCancellingRevoke(true);
    setAuthError(null);
    try {
      const res = await cancelStudentBiometricRevokeRequest();
      setProfile(prev => res.biometric ?? (prev ? { ...prev, pendingRevokeRequest: null } : null));
      setShowCancelRevokeModal(false);
    } catch (err) {
      setShowCancelRevokeModal(false);
      setAuthError(err instanceof Error ? err.message : 'Failed to cancel revocation request.');
      if (err instanceof ApiError && (err.status === 404 || err.status === 409)) {
        void loadAuthoritativeProfile();
      }
    } finally {
      setIsCancellingRevoke(false);
    }
  };

  const beginFaceUpdateCapture = () => {
    setAuthError(null);
    setUpdatedNotice(false);
    setPendingPayload(null);
    setCanRetryUpload(false);
    setIsUpdating(true);
    setAuthStep(2);
  };

  const handleStartUpdate = () => {
    if (isAuthoritative && profile?.pendingRevokeRequest) {
      setShowUpdateCancelsRevokeModal(true);
      return;
    }
    beginFaceUpdateCapture();
  };

  const handleConfirmUpdateCancellingRevoke = async () => {
    setIsCancellingForUpdate(true);
    setAuthError(null);
    try {
      const res = await cancelStudentBiometricRevokeRequest();
      setProfile(prev => res.biometric ?? (prev ? { ...prev, pendingRevokeRequest: null } : null));
      setShowUpdateCancelsRevokeModal(false);
      beginFaceUpdateCapture();
    } catch (err) {
      setShowUpdateCancelsRevokeModal(false);
      setAuthError(err instanceof Error ? err.message : 'Failed to cancel pending revocation request.');
      if (err instanceof ApiError && (err.status === 404 || err.status === 409)) {
        void loadAuthoritativeProfile();
      }
    } finally {
      setIsCancellingForUpdate(false);
    }
  };

  // --- MOCK PROTOTYPE HANDLERS ---
  const handleMockProceedToScan = () => {
    if (!simulationEnabled || !hasAgreed) return;
    setMockStep(2);
  };

  const handleMockStartCapture = () => {
    if (!simulationEnabled) return;
    setMockScanning(true);
    setMockProgress(0);

    const interval = setInterval(() => {
      setMockProgress(prev => {
        if (prev >= 100) {
          clearInterval(interval);
          setMockScanning(false);
          const outcome = developmentBiometricOutcome('enrolled');
          const nowStr = 'Development fixture enrollment';
          localStorage.setItem(storageKey, 'true');
          localStorage.setItem(timestampKey, nowStr);
          setMockIsRegistered(true);
          setMockRegisteredAt(nowStr);
          setMockStep(3);
          void outcome;
          return 100;
        }
        return prev + 20;
      });
    }, 400);
  };

  const handleMockReRegister = () => {
    localStorage.removeItem(storageKey);
    localStorage.removeItem(timestampKey);
    setMockIsRegistered(false);
    setMockRegisteredAt('');
    setHasAgreed(false);
    setMockProgress(0);
    setMockStep(1);
  };

  // --- ACCESS GATING CHECK ---
  if (!isAuthoritative && !simulationEnabled) {
    return <StudentUnavailable title="Face Registration unavailable" />;
  }

  // --- LOADING SCREEN ---
  if (isAuthoritative && authLoading) {
    return (
      <div role="status" className="rounded-3xl border border-slate-200/80 bg-white p-12 text-center text-sm font-semibold text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">Loading biometric enrollment status…</div>
    );
  }

  // Active step for current mode
  const currentStep = isAuthoritative ? authStep : mockStep;
  const captureDisabled = isProcessingEnrollment
    || mockScanning
    || capturePhase !== 'idle'
    || (isAuthoritative && (cameraLoading || Boolean(cameraError) || !livenessChallenge));

  const errorBanner = authError && (
    <div role="alert" className="flex items-start gap-3 text-left rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200 animate-fade-in">
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
      <div>
        <strong className="block font-bold">Registration Message</strong>
        <p className="mt-0.5 leading-relaxed">{authError}</p>
      </div>
    </div>
  );

  return (
    <div className="space-y-6 max-w-5xl mx-auto pb-12 animate-fade-in">

      {/* Expired Status Banner */}
      {isAuthoritative && profile?.enrollmentStatus === 'expired' && currentStep === 1 && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <strong className="block font-bold">Enrollment expired for current semester</strong>
            <p className="mt-0.5 leading-relaxed">
              Biometric enrollment expires at the end of each semester per institutional policy. Complete consent and re-enroll your facial reference below.
            </p>
          </div>
        </div>
      )}

      {/* 3-Step Visual Progress Bar (hidden once registered) */}
      {currentStep !== 3 && !isUpdating && (
      <div className="sm:hidden flex items-center gap-3 text-xs font-bold text-slate-600 dark:text-slate-300">
        <span>Step {currentStep} of 3 · {currentStep === 1 ? 'Privacy Agreement' : 'Liveness & Capture'}</span>
        <span className="flex gap-1" aria-hidden="true">
          {[1, 2, 3].map(n => (
            <span key={n} className={`h-1.5 w-6 rounded-full ${n <= currentStep ? 'bg-blue-600' : 'bg-slate-200 dark:bg-slate-700'}`} />
          ))}
        </span>
      </div>
      )}
      {currentStep !== 3 && !isUpdating && (
      <div className="hidden sm:grid grid-cols-3 gap-3">
        <div className={`p-3 rounded-2xl border text-center transition-all ${currentStep === 1
          ? 'bg-blue-600 text-white border-blue-600 shadow-md shadow-blue-600/20'
          : currentStep > 1
            ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800'
            : 'bg-white dark:bg-slate-900 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-800'
          }`}>
          <span className="text-[10px] font-bold uppercase tracking-wider block">Step 1</span>
          <span className="text-xs font-extrabold block mt-0.5">Privacy Agreement</span>
        </div>

        <div className={`p-3 rounded-2xl border text-center transition-all ${currentStep === 2
          ? 'bg-blue-600 text-white border-blue-600 shadow-md shadow-blue-600/20'
          : currentStep > 2
            ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800'
            : 'bg-white dark:bg-slate-900 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-800'
          }`}>
          <span className="text-[10px] font-bold uppercase tracking-wider block">Step 2</span>
          <span className="text-xs font-extrabold block mt-0.5">Liveness & Capture</span>
        </div>

        <div className="p-3 rounded-2xl border text-center transition-all bg-white dark:bg-slate-900 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-800">
          <span className="text-[10px] font-bold uppercase tracking-wider block">Step 3</span>
          <span className="text-xs font-extrabold block mt-0.5">Registration Status</span>
        </div>
      </div>
      )}

      {/* STEP 1: PRIVACY & DATA CONSENT AGREEMENT */}
      {currentStep === 1 && (
        <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 sm:p-8 border border-slate-200/80 dark:border-slate-800 shadow-xs space-y-6">
          <div className="flex items-center gap-3 border-b border-slate-100 dark:border-slate-800 pb-4">
            <div className="w-10 h-10 rounded-2xl bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400 flex items-center justify-center flex-shrink-0">
              <FileText className="w-5 h-5" />
            </div>
            <div>
              <span className="text-[10px] font-extrabold text-blue-600 dark:text-blue-400 uppercase tracking-widest block">
                Step 1 of 3
              </span>
              <h2 className="text-lg font-extrabold text-slate-800 dark:text-slate-100">
                Data Privacy & Facial Biometrics Consent
              </h2>
            </div>
          </div>

          <div className="bg-slate-50 dark:bg-slate-800/40 rounded-2xl p-5 border border-slate-200/60 dark:border-slate-800 space-y-3 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
            <p>
              In accordance with the <strong className="text-slate-800 dark:text-slate-100">Data Privacy Act of 2012 (Republic Act No. 10173)</strong> and DentiSYS institutional policies, please review the statutory consent disclosure below:
            </p>
            <ul className="list-disc list-inside space-y-2 pl-1">
              <li>
                <strong>Attendance-only purpose:</strong> Your face is used only to confirm your own attendance in your enrolled classes (a one-to-one check against your own reference). It is never used for sign-in, identity checks, or searching for other people.
              </li>
              <li>
                <strong>What is processed:</strong> Short camera captures of your face taken during enrollment and attendance check-in, and the facial measurements derived from them.
              </li>
              <li>
                <strong>No raw images kept:</strong> Camera captures are processed temporarily and then discarded. Raw photos and video frames are never stored.
              </li>
              <li>
                <strong>Protected reference:</strong> An encrypted reference derived from your enrollment is kept so attendance can be checked. It expires every semester, and you must re-enroll to keep using face check-in.
              </li>
              <li>
                <strong>Revocation and deletion:</strong> Enrolled Students submit a revocation request with a reason on this page for Associate Dean review; approval permanently deletes your encrypted reference. Your reference is also deleted when the Associate Dean directly revokes your enrollment, when you update your face (the old reference is replaced), when it expires at the end of the semester, when your Student account becomes inactive, or when your account is deleted.
              </li>
              <li>
                <strong>Who can see your enrollment status:</strong> You, the Faculty of your classes, the Dean and the Associate Dean can see whether you are enrolled. No one can see your reference or camera captures.
              </li>
              <li>
                <strong>Manual attendance alternative:</strong> Face check-in is voluntary. If you refuse, revoke, or cannot use it, authorized manual attendance by your Class Secretary or Faculty remains available, and it never affects your standing.
              </li>
              <li>
                <strong>Your attendance history stays:</strong> Revoking or deleting your reference does not erase attendance already recorded.
              </li>
            </ul>
          </div>

          {/* Mandatory Agreement Checkbox */}
          <div className="flex items-start gap-3 rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
            <input
              type="checkbox"
              id="privacy-consent-checkbox"
              checked={hasAgreed}
              onChange={(e) => setHasAgreed(e.target.checked)}
              className="mt-1 w-4 h-4 shrink-0 text-blue-600 rounded focus:ring-blue-500 border-slate-300 dark:border-slate-700 cursor-pointer"
            />
            <label htmlFor="privacy-consent-checkbox" className="text-xs text-slate-700 dark:text-slate-200 font-medium cursor-pointer leading-snug">
              I have read, understood, and voluntarily agree to the <strong className="text-blue-700 dark:text-blue-300">Facial Recognition and Data Privacy Disclosure</strong>. I consent to enrolling my protected facial reference for automated session attendance check-in.
            </label>
          </div>

          {errorBanner}

          <div className="flex justify-end pt-2">
            <button
              onClick={isAuthoritative ? handleProceedToScanAuth : handleMockProceedToScan}
              disabled={!hasAgreed || isSubmittingConsent}
              className={`px-6 py-3 rounded-xl font-bold text-xs shadow-md transition-all flex items-center gap-2 ${hasAgreed && !isSubmittingConsent
                ? 'bg-blue-600 hover:bg-blue-700 text-white shadow-blue-600/20 active:scale-[0.99] cursor-pointer'
                : 'bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-400 cursor-not-allowed'
                }`}
            >
              {isSubmittingConsent ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Recording consent…</span>
                </>
              ) : (
                <>
                  <span>Continue to camera scan</span>
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* STEP 2: CAMERA CAPTURE & LIVENESS */}
      {currentStep === 2 && (
        <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 sm:p-8 border border-slate-200/80 dark:border-slate-800 shadow-xs space-y-6">
          <div className="flex items-center justify-between flex-wrap gap-x-3 gap-y-2 border-b border-slate-100 dark:border-slate-800 pb-4">
            <div className="flex items-center gap-3 flex-1 basis-56 min-w-0">
              <div className="w-10 h-10 rounded-2xl bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400 flex items-center justify-center flex-shrink-0">
                <Camera className="w-5 h-5" />
              </div>
              <div>
                <span className="text-[10px] font-extrabold text-blue-600 dark:text-blue-400 uppercase tracking-widest block">
                  {isUpdating ? 'Update my face' : 'Step 2 of 3'}
                </span>
                <h2 className="text-lg font-extrabold text-slate-800 dark:text-slate-100">
                  Facial Alignment & Active Liveness
                </h2>
              </div>
            </div>

            <button
              onClick={() => {
                stopCamera();
                if (isAuthoritative && isUpdating) { abortCaptureRef.current = true; captureRunRef.current += 1; guidanceAbortRef.current?.abort(); setCapturePhase('idle'); setIsUpdating(false); setAuthError(null); setAuthStep(3); }
                else if (isAuthoritative) setAuthStep(1);
                else setMockStep(1);
              }}
              className="shrink-0 whitespace-nowrap text-xs font-bold text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
            >
              {isUpdating ? 'Cancel update' : 'Back to terms'}
            </button>
          </div>

          <div className="space-y-4">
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

              {cameraLoading && (
                <div className="flex items-start gap-3 rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
                  <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-blue-600 dark:text-blue-400" />
                  <span>Requesting camera access and preparing the liveness challenge…</span>
                </div>
              )}

              {/* Video Element Viewport */}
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

                {/* Face Alignment Target Oval Overlay */}
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                  <div className={`w-52 h-64 max-sm:h-[80%] max-sm:w-auto max-sm:aspect-[13/16] rounded-[50%] border-2 transition-all ${isProcessingEnrollment || mockScanning || capturePhase !== 'idle'
                    ? 'border-blue-400 shadow-[0_0_25px_rgba(59,130,246,0.5)]'
                    : 'border-white/60 border-dashed'
                    }`} />
                </div>

                {/* Mock Scanning Overlay */}
                {!isAuthoritative && mockScanning && (
                  <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-slate-950/90 to-transparent p-4 text-center text-white space-y-1.5">
                    <p className="text-xs font-bold animate-pulse flex items-center justify-center gap-1.5">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Extracting facial feature vector... {mockProgress}%
                    </p>
                    <div className="w-full bg-slate-800 h-1.5 rounded-full overflow-hidden">
                      <div
                        className="bg-blue-500 h-full transition-all duration-300"
                        style={{ width: `${mockProgress}%` }}
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Capture progress and warnings sit below the preview so the face stays visible. */}
              {isAuthoritative && (
                <GuidedCaptureStatus
                  phase={capturePhase}
                  actions={livenessChallenge?.actions ?? null}
                  instruction={phaseInstruction}
                  lastActionSuccess={lastActionSuccess}
                  issue={captureIssue}
                  capturedCount={capturedFrameCount}
                  totalCount={30}
                  uploadingLabel="Submitting samples for verification"
                />
              )}

              {/* Server Usable Sample Progress Notice */}
              {isAuthoritative && serverUsableCount > 0 && (
                <div className="text-center text-xs font-semibold text-blue-600 dark:text-blue-400">
                  Server confirmed usable samples: {serverUsableCount} / 20
                </div>
              )}

              {isAuthoritative && cameraDevices.length > 1 && (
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
                    disabled={cameraLoading || isProcessingEnrollment || capturePhase !== 'idle'}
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

              {/* Preserved Retry Upload Card */}
              {isAuthoritative && canRetryUpload && pendingPayload && (
                <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                  <div className="flex items-start gap-3">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <div>
                      <strong className="block font-bold">Network or biometric service disruption</strong>
                      <p className="mt-0.5 leading-relaxed">
                        Your captured candidate frames and server challenge session have been preserved. You can retry submission with the same idempotency key without re-capturing.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                    <button
                      onClick={handleDiscardAndRecapture}
                      disabled={isProcessingEnrollment}
                      className="px-3.5 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold text-xs cursor-pointer"
                    >
                      Discard & fresh capture
                    </button>
                    <button
                      onClick={handleRetryUpload}
                      disabled={isProcessingEnrollment}
                      className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs shadow-md shadow-blue-600/20 cursor-pointer"
                    >
                      {isProcessingEnrollment ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Retrying upload…</span>
                        </>
                      ) : (
                        <>
                          <RefreshCw className="w-3.5 h-3.5" />
                          <span>Retry upload</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}

              <div className="text-center space-y-3">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Ensure good lighting, look directly into the camera, and follow the paced liveness instructions.
                </p>

                {errorBanner}

                <div className="flex items-center justify-center gap-3">
                  {isAuthoritative && capturePhase !== 'idle' && (
                    <button
                      onClick={handleCancelCapture}
                      className="px-5 py-3 rounded-xl font-bold text-xs border border-rose-300 dark:border-rose-800 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-all cursor-pointer"
                    >
                      Cancel capture
                    </button>
                  )}

                  {!canRetryUpload && (
                    <button
                      onClick={isAuthoritative ? handleStartGuidedCapture : handleMockStartCapture}
                      disabled={captureDisabled}
                      className={`px-8 py-3 rounded-xl font-bold text-xs shadow-md transition-all flex items-center gap-2 ${captureDisabled
                        ? 'bg-blue-400 text-white cursor-wait'
                        : 'bg-blue-600 hover:bg-blue-700 text-white shadow-blue-600/20 active:scale-[0.99] cursor-pointer'
                        }`}
                    >
                      {isProcessingEnrollment ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Verifying with server…</span>
                        </>
                      ) : capturePhase !== 'idle' ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Paced capture active…</span>
                        </>
                      ) : mockScanning ? (
                        <span>Scanning...</span>
                      ) : isAuthoritative ? (
                        <span>Start face capture</span>
                      ) : (
                        <span>Capture & submit enrollment</span>
                      )}
                    </button>
                  )}
                </div>
              </div>
          </div>
        </div>
      )}

      {/* STEP 3: SUCCESSFUL REGISTRATION NOTIFICATION & AUDIT */}
      {currentStep === 3 && (
        <div ref={step3Ref} className="bg-white dark:bg-slate-900 rounded-3xl p-6 sm:p-8 border border-slate-200/80 dark:border-slate-800 shadow-xs space-y-6">
          <div className="flex items-center gap-4 border-b border-slate-100 dark:border-slate-800 pb-5">
            <div className="w-12 h-12 rounded-2xl bg-emerald-50 text-emerald-600 dark:bg-emerald-950/50 dark:text-emerald-400 flex items-center justify-center flex-shrink-0">
              <CheckCircle2 className="w-7 h-7" />
            </div>
            <div>
              <span className="text-[10px] font-extrabold text-emerald-600 dark:text-emerald-400 uppercase tracking-widest block">
                Registered
              </span>
              <h2 className="text-xl font-extrabold text-slate-800 dark:text-slate-100">
                Your face is registered for attendance
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                No further action is needed.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 space-y-1">
              <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider block">Student Name</span>
              <span className="text-sm font-bold text-slate-800 dark:text-slate-100 block">{studentName}</span>
              <span className="text-xs text-slate-500 dark:text-slate-400 font-mono">ID: {studentIdNum}</span>
            </div>

            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 space-y-1">
              <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider block">Registration Date</span>
              <span className="text-sm font-bold text-slate-800 dark:text-slate-100 block">
                {isAuthoritative
                  ? (profile?.enrolledAt ? new Date(profile.enrolledAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'Asia/Manila' }) : 'Active')
                  : (mockRegisteredAt || 'Active session')}
              </span>
              <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-medium">Status: Active ✓</span>
            </div>

            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 space-y-1">
              <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider block">Semester Expiration</span>
              <span className="text-sm font-bold text-slate-800 dark:text-slate-100 block">
                {isAuthoritative
                  ? (profile?.expiresAt ? new Date(profile.expiresAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'Asia/Manila' }) : 'End of semester')
                  : 'End of semester'}
              </span>
              <span className="text-[10px] text-slate-500 dark:text-slate-400">Expires seasonally</span>
            </div>
          </div>

          {isAuthoritative && profile?.pendingRevokeRequest && (
            <div role="status" className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200 animate-fade-in">
              <div className="flex items-start gap-3 min-w-0">
                <Clock className="mt-0.5 h-4 w-4 shrink-0" />
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <strong className="font-bold">Revocation request pending</strong>
                    <span className="text-[11px] text-amber-700 dark:text-amber-300">
                      Submitted {formatManilaWhen(profile.pendingRevokeRequest.createdAt)}
                    </span>
                  </div>
                  <p className="break-words leading-relaxed">
                    <span className="font-semibold">Reason:</span> {profile.pendingRevokeRequest.reason}
                  </p>
                  <p className="leading-relaxed">
                    Your face registration stays active for attendance check-in until the Associate Dean approves this request.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowCancelRevokeModal(true)}
                className="shrink-0 self-start min-h-10 rounded-xl border border-amber-300 bg-white px-3.5 py-2 text-xs font-bold text-amber-800 hover:bg-amber-100/70 dark:border-amber-800 dark:bg-slate-900 dark:text-amber-200 dark:hover:bg-amber-950/60 cursor-pointer"
              >
                Cancel request
              </button>
            </div>
          )}

          {isAuthoritative && !profile?.pendingRevokeRequest && profile?.latestRejectedRevokeRequest && (
            <div role="status" className="flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-900 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200 animate-fade-in">
              <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <strong className="font-bold">Previous revocation request rejected</strong>
                  <span className="text-[11px] text-rose-700 dark:text-rose-300">
                    Reviewed {formatManilaWhen(profile.latestRejectedRevokeRequest.reviewedAt)}
                  </span>
                </div>
                <p className="break-words leading-relaxed">
                  <span className="font-semibold">Associate Dean reason:</span> {profile.latestRejectedRevokeRequest.reviewNote}
                </p>
                <p className="leading-relaxed text-rose-800 dark:text-rose-300">
                  Your face registration stays active. You may submit a new revocation request below.
                </p>
              </div>
            </div>
          )}

          {updatedNotice && (
            <div role="status" className="flex items-start gap-3 text-left rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200 animate-fade-in">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              <p className="font-bold">Your face was updated.</p>
            </div>
          )}

          {errorBanner}

          <div className="p-4 rounded-2xl bg-blue-50/50 dark:bg-blue-950/30 border border-blue-100 dark:border-blue-900/50 flex flex-col sm:flex-row sm:flex-wrap items-center justify-between gap-4">
            <div className="space-y-0.5 text-center sm:text-left sm:flex-1 sm:basis-64">
              <h4 className="text-xs font-bold text-slate-800 dark:text-slate-100">
                Ready for Daily Session Check-In
              </h4>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                You can now submit attendance for active clinical sessions using facial verification and location check.
              </p>
            </div>

            <div className="flex items-center gap-3 flex-wrap max-sm:justify-center">
              {isAuthoritative ? (
                <>
                  <button
                    onClick={handleStartUpdate}
                    className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 font-bold text-xs hover:bg-slate-50 dark:hover:bg-slate-800 transition-all cursor-pointer flex-shrink-0"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Update my face
                  </button>
                  {!profile?.pendingRevokeRequest && (
                    <button
                      onClick={openRevokeRequestModal}
                      className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-900/50 text-rose-700 dark:text-rose-300 font-bold text-xs transition-all cursor-pointer flex-shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Request revocation
                    </button>
                  )}
                  <button
                    onClick={() => navigate('/student/attendance')}
                    className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs shadow-md shadow-blue-600/20 transition-all flex items-center gap-1.5 cursor-pointer flex-shrink-0"
                  >
                    <span>Go to Daily Attendance</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </>
              ) : (
                <>
                  <button
                    onClick={handleMockReRegister}
                    className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-900/50 text-rose-700 dark:text-rose-300 font-bold text-xs transition-all cursor-pointer flex-shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Revoke registration
                  </button>
                  <button
                    onClick={() => navigate('/student/attendance')}
                    className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs shadow-md shadow-blue-600/20 transition-all flex items-center gap-1.5 cursor-pointer flex-shrink-0"
                  >
                    <span>Go to Daily Attendance</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* REQUEST REVOCATION MODAL */}
      <Modal
        isOpen={showRevokeModal}
        onClose={() => { if (!isSubmittingRevoke) setShowRevokeModal(false); }}
        size="sm"
        title={
          <span className="flex items-center gap-3">
            <span className="w-10 h-10 shrink-0 rounded-2xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 flex items-center justify-center">
              <Trash2 className="w-5 h-5" />
            </span>
            Request Face Revocation
          </span>
        }
      >
        <div className="space-y-4">
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            Submit a revocation request for Associate Dean review. Your face registration stays active for attendance check-in until the Associate Dean approves and permanently deletes your encrypted reference.
          </p>

          <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
            Past verified attendance records remain preserved. After approval, you can use Secretary or Faculty manual attendance for future sessions or enroll again.
          </p>

          <label className="block text-xs font-bold text-slate-700 dark:text-slate-200">
            Reason (at least 8 characters)
            <textarea
              rows={3}
              maxLength={240}
              value={revokeReason}
              onChange={(e) => {
                const next = e.target.value;
                setRevokeReason(next);
                setRevokeReasonError(validateRevokeReason(next));
              }}
              aria-invalid={revokeReasonError ? true : undefined}
              placeholder="Explain why you need to revoke your face registration…"
              className="mt-1.5 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm font-normal text-slate-800 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
            <span className="mt-1 flex items-center justify-between gap-2 text-[11px] font-normal">
              {revokeReasonError ? (
                <span role="alert" className="font-semibold text-rose-600 dark:text-rose-400">{revokeReasonError}</span>
              ) : (
                <span className="text-slate-500 dark:text-slate-400">8 to 240 characters required.</span>
              )}
              <span className="shrink-0 text-slate-400">{revokeReason.trim().length}/240</span>
            </span>
          </label>

          <div className="flex justify-end gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setShowRevokeModal(false)}
              disabled={isSubmittingRevoke}
              className="min-h-11 px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 font-bold text-xs hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => { void handleSubmitRevokeRequest(); }}
              disabled={isSubmittingRevoke}
              className="min-h-11 px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs transition-all shadow-md shadow-rose-600/20 flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {isSubmittingRevoke ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Submitting…</span>
                </>
              ) : (
                <span>Submit revocation request</span>
              )}
            </button>
          </div>
        </div>
      </Modal>

      {/* CANCEL PENDING REVOCATION REQUEST MODAL */}
      <Modal
        isOpen={showCancelRevokeModal}
        onClose={() => { if (!isCancellingRevoke) setShowCancelRevokeModal(false); }}
        size="sm"
        title="Cancel Revocation Request?"
      >
        <div className="space-y-4">
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            Cancelling withdraws your pending revocation request from the Associate Dean queue. Your current face registration stays active for attendance check-in.
          </p>
          <div className="flex justify-end gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setShowCancelRevokeModal(false)}
              disabled={isCancellingRevoke}
              className="min-h-11 px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 font-bold text-xs hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              Keep request
            </button>
            <button
              type="button"
              onClick={() => { void handleConfirmCancelRevokeRequest(); }}
              disabled={isCancellingRevoke}
              className="min-h-11 px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {isCancellingRevoke ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Cancelling…</span>
                </>
              ) : (
                <span>Cancel request</span>
              )}
            </button>
          </div>
        </div>
      </Modal>

      {/* UPDATE FACE CANCELS PENDING REVOCATION MODAL */}
      <Modal
        isOpen={showUpdateCancelsRevokeModal}
        onClose={() => { if (!isCancellingForUpdate) setShowUpdateCancelsRevokeModal(false); }}
        size="sm"
        title="Cancel Pending Revocation Request?"
      >
        <div className="space-y-4">
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            Updating your face will cancel your pending revocation request. Your current face stays registered until a matching update replaces it.
          </p>
          <div className="flex justify-end gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setShowUpdateCancelsRevokeModal(false)}
              disabled={isCancellingForUpdate}
              className="min-h-11 px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 font-bold text-xs hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => { void handleConfirmUpdateCancellingRevoke(); }}
              disabled={isCancellingForUpdate}
              className="min-h-11 px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {isCancellingForUpdate ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Starting update…</span>
                </>
              ) : (
                <span>Continue to update</span>
              )}
            </button>
          </div>
        </div>
      </Modal>

    </div>
  );
};
