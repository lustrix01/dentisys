import type { GradeSheetImportPlan } from '../utils/gradeSheetImport';
import type { AuditEntry, AuditListResponse, AuditQuery } from './auditService';
import { auditQueryString } from './auditService.ts';
import type { EmailAction } from '../components/email/emailHistory';
import type {
  LoginResponse,
  EnrollStartResponse,
  EnrollConfirmResponse,
  MfaSuccessResponse,
  SafeUser,
} from '../types/auth';
import type {
  StudentBiometricProfile,
  PendingBiometricRevokeRequest,
  BiometricConsentPayload,
  BiometricConsentResponse,
  LivenessChallengeRequest,
  LivenessChallengeResponse,
  LivenessGuidanceResponse,
  BiometricEnrollmentResponse,
  BiometricRevocationResponse,
  StudentActiveSession,
  StudentActiveSessionsResponse,
  BiometricAttendanceResponse,
  StudentAttendanceLogsResponse,
  PasswordChangePayload,
  PasswordChangeResponse,
  NotificationsResponse,
  StudentAcademicDashboardResponse,
  StudentAcademicProfileResponse,
  StudentAcademicClassesResponse,
  StudentAcademicRetentionResponse,
  FacultyInvitationUpdatePayload,
} from '../types';
import {
  normalizeStudentActiveSession,
  normalizeStudentAttendanceLogRecord,
} from './attendanceNormalization.ts';
export { normalizeStudentActiveSession, normalizeStudentAttendanceLogRecord } from './attendanceNormalization.ts';


const configuredBase = import.meta.env?.VITE_API_BASE_URL?.trim();
const API_BASE_URL = configuredBase
  ? configuredBase.replace(/\/+$/, '')
  : '/api';
const AUTH_EXPIRED_EVENT = 'dentisys:auth-expired';
const ACCESS_TOKEN_REFRESHED_EVENT = 'dentisys:access-token-refreshed';
const USER_ACTIVITY_SIGNAL_TTL_MS = 10 * 60 * 1000;

let accessToken: string | null = null;
let refreshInFlight: Promise<{ access_token: string; user: { user_id: number } }> | null = null;
let lastUserActivityAt = 0;

export function setAccessToken(token: string): void {
  accessToken = token;
}

export function clearAccessToken(): void {
  accessToken = null;
}

export function getAccessToken(): string | null {
  return accessToken;
}

export function setRecentUserActivity(timestamp = Date.now()): void {
  lastUserActivityAt = timestamp;
}

export class ApiError extends Error {
  status: number;
  errors?: unknown;
  code?: string;
  requestId?: string;
  details?: Record<string, unknown>;
  constructor(status: number, message: string, errors?: unknown, code?: string, requestId?: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.errors = errors;
    this.code = code;
    this.requestId = requestId;
    this.details = details;
  }
}

export function isTransportOrBiometricUnavailable(err: unknown): boolean {
  if (err instanceof ApiError) {
    if (err.status === 0 || err.status === 503) return true;
    if (err.code === 'biometric_service_unavailable') return true;
  }
  if (err && typeof err === 'object') {
    const obj = err as Record<string, unknown>;
    if (obj.status === 0 || obj.status === 503) return true;
    if (obj.code === 'biometric_service_unavailable') return true;
  }
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    if (
      msg.includes('unable to connect') ||
      msg.includes('network') ||
      msg.includes('connection') ||
      msg.includes('temporarily unavailable') ||
      msg.includes('service unavailable') ||
      msg.includes('timeout')
    ) {
      return true;
    }
  }
  return false;
}

const KNOWN_MESSAGES: Record<number, Record<string, string>> = {
  400: {
    'Validation failed.': 'Check your input and try again.',
    'Verification code required.': 'Enter a verification code.',
    'Invalid verification code.': 'Invalid verification code. Try again.',
    'Recovery code required.': 'Enter a recovery code.',
    'Consent required.': 'Biometric consent is required before proceeding.',
    'Biometric not enrolled.': 'Face registration is required before taking session attendance.',
    'Enrollment expired.': 'Your face registration has expired for this semester. Re-enroll.',
    'Session not active.': 'This attendance session is not currently open for check-in.',
    'Liveness failed.': 'Liveness check could not be verified. Follow the instructions and try again.',
    'Biometric verification failed.': 'Face could not be verified. Try again or seek manual attendance.',
    'Geofence failed.': 'You are outside the designated attendance area for this session.',
    'Already recorded.': 'Attendance has already been recorded for this session.',
    'Challenge expired.': 'Liveness challenge expired. Try again.',
    'Challenge invalid.': 'Liveness challenge is invalid. Try again.',
  },
  401: {
    'Invalid credentials.': 'The university email or password is incorrect.',
    'Incorrect ownership password.': 'Incorrect account password.',
    'Invalid Google identity.': 'Google identity could not be verified.',
    'Invalid enrollment stage.': 'Enrollment session expired. Sign in again.',
    'Authentication required.': 'Your session has expired. Sign in again.',
  },
  429: {
    'Too many requests.': 'Too many attempts. Wait and try again.',
  },
  404: {
    'No existing DentiSYS account was found.': 'No existing DentiSYS account was found.',
    'Biometric profile not found.': 'Face registration profile not found. Complete enrollment first.',
    'Attendance session not found.': 'Attendance session not found or has ended.',
  },
  409: {
    'This DentiSYS account is linked to another Google identity.': 'This account is already linked to another Google identity.',
    'Google identity does not match the invited Faculty email.': 'Google identity does not match the invited Faculty email.',
    'Google identity does not match the invited Student email.': 'Google identity does not match the invited Student email.',
    'Attendance already recorded.': 'Attendance has already been recorded for this session.',
    'Biometric enrollment already active.': 'Biometric profile is already enrolled.',
  },
  503: {
    'Biometric service unavailable.': 'Biometric service is temporarily unavailable. Request manual attendance.',
  },
};

function validationFieldLabel(field: string): string {
  const known: Record<string, string> = {
    firstName: 'First name', middleName: 'Middle name', lastName: 'Last name',
    studentId: 'Student Number', studentNumber: 'Student Number', yearLevel: 'Year level',
    email: 'University email', classId: 'Class section', csId: 'Class section',
    sessionDate: 'Session date', meetingDay: 'Class meeting', classEndTime: 'Class end time',
    openingTime: 'Opening time', presentCutoff: 'Present cutoff', lateCutoff: 'Late cutoff',
    geofenceRadius: 'Allowed radius', academicTermId: 'Academic term', general: 'Input',
    titleTemplate: 'Default Activity Title', gradingPeriod: 'Grading Period',
    categoryComponent: 'Category Component', categoryName: 'Category Name', maxScore: 'Maximum Score',
    transmutationEnabled: 'Transmutation', instructions: 'Instructions',
  };
  if (known[field]) return known[field];
  return field.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/^./, value => value.toUpperCase());
}

function formatValidationErrors(rawErrors: unknown): string | null {
  const entries: Array<{ field: string; message: string }> = [];
  const add = (field: string, value: unknown) => {
    if (typeof value === 'string' && value.trim()) {
      entries.push({ field, message: value.trim() });
    } else if (Array.isArray(value)) {
      for (const item of value) add(field, item);
    } else if (value && typeof value === 'object') {
      const item = value as Record<string, unknown>;
      if (typeof item.message === 'string' && item.message.trim()) {
        entries.push({ field: typeof item.field === 'string' ? item.field : field, message: item.message.trim() });
      }
    }
  };

  if (Array.isArray(rawErrors)) {
    for (const item of rawErrors) {
      if (typeof item === 'string') add('general', item);
      else if (item && typeof item === 'object') {
        const entry = item as Record<string, unknown>;
        add(typeof entry.field === 'string' ? entry.field : 'general', entry.message);
      }
    }
  } else if (rawErrors && typeof rawErrors === 'object') {
    for (const [field, value] of Object.entries(rawErrors as Record<string, unknown>)) add(field, value);
  } else if (typeof rawErrors === 'string') {
    add('general', rawErrors);
  }

  const unique = entries.filter((entry, index) => entries.findIndex(candidate => candidate.field === entry.field && candidate.message === entry.message) === index);
  if (unique.length === 0) return null;
  const visible = unique.slice(0, 5).map(({ field, message }) => {
    const label = validationFieldLabel(field);
    return message.toLowerCase().startsWith(label.toLowerCase()) ? message : `${label}: ${message}`;
  });
  const remaining = unique.length - visible.length;
  const more = remaining > 0 ? ` ${remaining} more field${remaining === 1 ? ' needs' : 's need'} attention.` : '';
  return `Correct these fields, then submit again: ${visible.join(' ')}${more}`;
}

function mapError(status: number, backendMessage: string, responseData?: unknown): string {
  // Login failures reuse the generic 401 code; the message is the precise signal.
  if (status === 401 && backendMessage === 'Invalid credentials.') {
    return 'The university email or password is incorrect.';
  }
  if (responseData && typeof responseData === 'object') {
    const dataObj = responseData as Record<string, unknown>;
    const code = typeof dataObj.code === 'string' ? dataObj.code : undefined;
    if (code) {
      const codeMessages: Record<string, string> = {
        GOOGLE_NOT_CONFIGURED: 'Google Sign-In is not configured in this environment.',
        GOOGLE_DOMAIN_NOT_ALLOWED: 'This Google account is outside the approved institutional domains.',
        GOOGLE_EMAIL_MISMATCH: 'Choose the Google account that uses this DentiSYS institutional email.',
        GOOGLE_LINK_CONFLICT: 'This DentiSYS account or Google identity is already linked elsewhere.',
        GOOGLE_LINK_PASSWORD_INVALID: 'Incorrect DentiSYS password.',
        INVALID_GOOGLE_IDENTITY: 'Google identity could not be verified. Choose Google again and retry.',
        GOOGLE_LINK_CHALLENGE_EXPIRED: 'The Google linking session expired. Choose Google again and retry.',
        INVALID_LINK_CHALLENGE: 'The Google linking session expired. Choose Google again and retry.',
        AUTHENTICATION_REQUIRED: 'Your session has expired. Sign in again.',
        consent_required: 'Biometric consent is required before proceeding.',
        biometric_not_enrolled: 'Face registration is required before taking session attendance.',
        not_enrolled: 'Face registration is required before taking session attendance.',
        enrollment_expired: 'Your face registration has expired for this semester. Re-enroll.',
        session_not_active: 'This attendance session is not currently open for check-in.',
        challenge_expired: 'Liveness challenge expired. Try again.',
        challenge_invalid: 'Liveness challenge is invalid. Try again.',
        challenge_used: 'Liveness challenge already used. Request a new challenge.',
        liveness_failed: 'Liveness check could not be verified. Follow the instructions and try again.',
        biometric_verification_failed: 'Face could not be verified. Try again or seek manual attendance.',
        geofence_failed: 'You are outside the designated attendance area for this session.',
        already_recorded: 'Attendance has already been recorded for this session.',
        biometric_service_unavailable: 'Biometric verification is temporarily unavailable. Request manual attendance.',
        PRESET_NAME_EXISTS: 'A preset with this name already exists. Choose another name.',
        PRESET_LIMIT_REACHED: 'Maximum of 30 presets reached. Delete one before saving a new preset.',
        PRESET_NOT_FOUND: 'Assessment preset not found.',
      };
      if (codeMessages[code]) {
        return codeMessages[code];
      }
    }
  }

  if ((status === 400 || status === 422) && responseData && typeof responseData === 'object') {
    const dataObj = responseData as Record<string, unknown>;
    if (dataObj.errors) {
      const summary = formatValidationErrors(dataObj.errors);
      if (summary) return summary;
    }
  }

  const statusMap = KNOWN_MESSAGES[status];
  if (statusMap && statusMap[backendMessage]) {
    return statusMap[backendMessage];
  }
  if (status === 400 && backendMessage && backendMessage !== 'Validation failed.') {
    return backendMessage;
  }
  if (status === 403) {
    return backendMessage;
  }
  if (status === 400) return 'Check your input and try again.';
  if (status === 422) return backendMessage && backendMessage !== 'Validation failed.'
    ? `${backendMessage} Review the information and try again.`
    : 'Some information needs correction. Review the fields and try again.';
  if (status === 404) return backendMessage || 'The requested record was not found.';
  if (status === 409) return backendMessage || 'This request conflicts with the current account state.';
  if (status === 401) return 'Authentication failed. Sign in again.';
  if (status === 403) return 'Access denied.';
  if (status === 429 && backendMessage) return backendMessage;
  if (status === 429) return 'Too many sign-in attempts. Wait before trying again.';
  if (status === 503) return 'Service is temporarily unavailable. Try again later.';
  if (status >= 500) return 'A server error occurred. Try again later.';
  return 'An unexpected error occurred. Try again.';
}

// Sign-in and MFA endpoints answer 401 for bad input (wrong password, wrong
// authenticator or recovery code, expired challenge). Those 401s must reach the
// form and never trigger a refresh or a sign-out.
const PUBLIC_AUTH_PREFIXES = [
  '/auth/login', '/auth/google', '/auth/refresh', '/auth/logout', '/auth/password',
  '/auth/student', '/auth/faculty', '/auth/secretary', '/auth/development', '/auth/mfa',
];

function isPublicAuthPath(path: string): boolean {
  return PUBLIC_AUTH_PREFIXES.some(prefix => path.startsWith(prefix));
}

function canRefreshAfterUnauthorized(path: string, tokenOverride: string | undefined, retryDepth: number): boolean {
  // The server is the authority on idle and absolute expiry, so always give the
  // session one silent renewal; a session that is truly dead is rejected there.
  // The activity header below stays freshness-gated, so a background refresh
  // does not extend the server's last_seen_at.
  if (!accessToken || tokenOverride !== undefined || retryDepth > 0) return false;
  return !isPublicAuthPath(path);
}

function emitWindowEvent(name: string, detail?: unknown): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(name, { detail }));
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  tokenOverride?: string,
  timeoutMs = 15000,
  signal?: AbortSignal,
  // keepalive lets a refresh finish even if the page reloads/closes after the server rotated the token
  keepalive = false,
  auditBatchId?: string,
  authRetryDepth = 0,
): Promise<T> {
  const headers: Record<string, string> = {
    accept: 'application/json',
  };
  // One id per bulk click: the backend stamps it on every audit row of the request.
  if (auditBatchId) headers['X-Audit-Batch-Id'] = auditBatchId;

  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;
  if (body !== undefined && !isFormData) {
    headers['Content-Type'] = 'application/json';
  }

  const token = tokenOverride ?? accessToken;
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  if (lastUserActivityAt > 0 && Date.now() - lastUserActivityAt <= USER_ACTIVITY_SIGNAL_TTL_MS) {
    headers['X-DentiSys-User-Activity'] = '1';
  }

  let response: Response;
  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timeoutId);
      throw new ApiError(0, 'Request cancelled.');
    }
    signal.addEventListener('abort', onExternalAbort);
  }
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      method,
      headers,
      credentials: 'include',
      body: body !== undefined ? (isFormData ? (body as BodyInit) : JSON.stringify(body)) : undefined,
      signal: controller.signal,
      ...(keepalive ? { keepalive: true } : {}),
    });
  } catch {
    if (signal?.aborted) {
      throw new ApiError(0, 'Request cancelled.');
    }
    if (timedOut) {
      throw new ApiError(0, 'The server did not answer in time. Check your connection and try again.', undefined, 'request_timeout');
    }
    throw new ApiError(0, 'Could not connect to the server. Check your connection.');
  } finally {
    clearTimeout(timeoutId);
    if (signal) {
      signal.removeEventListener('abort', onExternalAbort);
    }
  }

  let responseData: unknown;
  try {
    responseData = await response.json();
  } catch {
    throw new ApiError(response.status, mapError(response.status, ''));
  }

  const semanticError =
    responseData !== null &&
    typeof responseData === 'object' &&
    (responseData as Record<string, unknown>).status === 'error';

  if (!response.ok || semanticError) {
    const errorStatus = response.ok ? 500 : response.status;
    const backendMessage =
      responseData && typeof responseData === 'object' && 'message' in responseData
        ? String((responseData as Record<string, unknown>).message)
        : '';
    const errorsPayload =
      responseData && typeof responseData === 'object' && 'errors' in responseData
        ? (responseData as Record<string, unknown>).errors
        : undefined;
    const code =
      responseData && typeof responseData === 'object' && 'code' in responseData
        ? String((responseData as Record<string, unknown>).code)
        : undefined;
    const requestId =
      responseData && typeof responseData === 'object' && 'requestId' in responseData
        ? String((responseData as Record<string, unknown>).requestId)
        : undefined;
    const details =
      responseData && typeof responseData === 'object'
        ? (responseData as Record<string, unknown>)
        : undefined;
    const apiError = new ApiError(errorStatus, mapError(errorStatus, backendMessage, responseData), errorsPayload, code, requestId, details);
    if (errorStatus === 401 && canRefreshAfterUnauthorized(path, tokenOverride, authRetryDepth)) {
      try {
        const refreshed = await refreshSession();
        setAccessToken(refreshed.access_token);
        emitWindowEvent(ACCESS_TOKEN_REFRESHED_EVENT, refreshed.access_token);
        return await request<T>(method, path, body, refreshed.access_token, timeoutMs, signal, keepalive, auditBatchId, 1);
      } catch (refreshError) {
        if (refreshError instanceof ApiError && refreshError.status === 401) {
          clearAccessToken();
          emitWindowEvent(AUTH_EXPIRED_EVENT);
        }
        throw refreshError;
      }
    }
    if (errorStatus === 401 && authRetryDepth > 0) {
      clearAccessToken();
      emitWindowEvent(AUTH_EXPIRED_EVENT);
    } else if (errorStatus === 401 && token !== null && tokenOverride === undefined && !isPublicAuthPath(path)) {
      // The request carried a session access token but could not be refreshed
      // (the session is idle/dead): clear authentication immediately so
      // AuthContext signs out instead of leaving a stale token signed in.
      clearAccessToken();
      emitWindowEvent(AUTH_EXPIRED_EVENT);
    }
    throw apiError;
  }

  return responseData as T;
}

export function login(email: string, password: string, remember = false): Promise<LoginResponse> {
  return request<LoginResponse>('POST', '/auth/login', { email, password, remember });
}

export interface GoogleLoginResponse extends LoginResponse {
  type: 'direct_login' | 'two_factor_required' | 'two_factor_setup_required' | 'account_link_required' | 'google_linked';
  account_link_required?: boolean;
  email?: string;
  link_challenge_token?: string;
  linked?: boolean;
}

export function loginWithGoogle(credential: string, remember = false): Promise<GoogleLoginResponse> {
  return request<GoogleLoginResponse>('POST', '/auth/google', { credential, remember });
}

export function linkGoogleAccount(linkChallengeToken: string, password: string): Promise<GoogleLoginResponse> {
  return request<GoogleLoginResponse>('POST', '/auth/google/link', { password }, linkChallengeToken);
}

export interface GoogleLinkStatusResponse {
  status: 'ok';
  linked: boolean;
}

export function getGoogleLinkStatus(): Promise<GoogleLinkStatusResponse> {
  return request<GoogleLinkStatusResponse>('GET', '/auth/google/link/status');
}

export function linkCurrentGoogleAccount(credential: string, password: string): Promise<GoogleLoginResponse> {
  return request<GoogleLoginResponse>('POST', '/auth/google/link/profile', { credential, password });
}

export interface StudentInvitation {
  studentName: string;
  studentNumber: string;
  email: string;
  className: string | null;
  expiresAt: string;
}

export function getStudentInvitation(token: string): Promise<{ status: string; invitation: StudentInvitation }> {
  return request('GET', `/auth/student/invitation?token=${encodeURIComponent(token)}`);
}

export function createStudentInvitation(data: { studentId: string; classId: string; emailActionId?: string }): Promise<{
  status: string;
  invitation: { studentId: string; classId: string; email: string; expiresAt: string };
  delivery_status: string;
  message: string;
}> {
  return request('POST', '/faculty/student-invitations', data, undefined, 15000, undefined, false, data.emailActionId);
}

export function activateStudent(token: string, password: string): Promise<{ status: string; message: string }> {
  return request('POST', '/auth/student/activate', { token, password });
}

export function createDevelopmentMockStudentSession(): Promise<LoginResponse> {
  return request<LoginResponse>('POST', '/auth/development/mock-student-session', {});
}

export function startEnrollment(token?: string): Promise<EnrollStartResponse> {
  return request<EnrollStartResponse>('POST', '/auth/mfa/enroll/start', undefined, token);
}

export function confirmEnrollment(confirmationToken: string, code: string, token?: string): Promise<EnrollConfirmResponse> {
  return request<EnrollConfirmResponse>('POST', '/auth/mfa/enroll/confirm', { confirmation_token: confirmationToken, code }, token);
}

export function verifyMfa(mfaSessionToken: string, code: string, rememberDevice = false): Promise<MfaSuccessResponse> {
  return request<MfaSuccessResponse>('POST', '/auth/mfa/verify', { code, remember_device: rememberDevice }, mfaSessionToken);
}

export function recoverMfa(mfaSessionToken: string, code: string): Promise<MfaSuccessResponse> {
  return request<MfaSuccessResponse>('POST', '/auth/mfa/recover', { code }, mfaSessionToken);
}

export function getMfaSettingsApi(): Promise<{
  status: string;
  two_factor: {
    enabled: boolean;
    authenticator_enabled: boolean;
    recovery_code_count: number;
    trusted_device_count: number;
  };
}> {
  return request('GET', '/auth/mfa/settings');
}

export function forgetTrustedDevicesApi(): Promise<{ forgotten: number }> {
  return request('POST', '/auth/mfa/trusted-devices/forget');
}

export function regenerateMfaRecoveryCodesApi(code: string): Promise<{
  status: string;
  message: string;
  recovery_codes: string[];
}> {
  return request('POST', '/auth/mfa/settings/recovery-codes', { code });
}

export function revokeMfaApi(code: string): Promise<{ status: string; message: string }> {
  return request('POST', '/auth/mfa/settings/revoke', { code });
}

export function getMe(): Promise<SafeUser> {
  return request<SafeUser>('GET', '/auth/me');
}

export interface RuntimeConfigPayload {
  status: 'ok';
  environment: string;
  allowed_email_domains: string[];
  providers: {
    identity: {
      password: { enabled: boolean };
      google: { enabled: boolean; client_id: string | null };
      development_mock: { enabled: boolean };
    };
    email: {
      active: 'mailpit' | 'smtp';
    };
    biometrics: {
      active: 'disabled' | 'development-mock' | 'sidecar';
    };
    location: {
      active: 'disabled' | 'development-mock';
    };
  };
  features: {
    browser_attendance_prototype: boolean;
    student_auth_enabled: boolean;
  };
}

export function getRuntimeConfigApi(): Promise<RuntimeConfigPayload> {
  return request<RuntimeConfigPayload>('GET', '/runtime-config');
}

export function refreshSession(): Promise<{ access_token: string; user: { user_id: number } }> {
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      try {
        return await request<{ access_token: string; user: { user_id: number } }>('POST', '/auth/refresh', undefined, undefined, 15000, undefined, true);
      } catch (error) {
        if (error instanceof ApiError && error.status === 409 && error.code === 'REFRESH_IN_PROGRESS') {
          await new Promise(resolve => setTimeout(resolve, 150));
          return request<{ access_token: string; user: { user_id: number } }>('POST', '/auth/refresh', undefined, undefined, 15000, undefined, true);
        }
        throw error;
      }
    })()
      .finally(() => {
        refreshInFlight = null;
      });
  }
  return refreshInFlight;
}

export function logoutSession(): Promise<{ status: string; message: string }> {
  return request('POST', '/auth/logout');
}

export interface HealthPayload {
  status: string;
  app: string;
  php: string;
  database: string;
  timestamp: string;
}

export function healthCheck(): Promise<HealthPayload> {
  return request<HealthPayload>('GET', '/health');
}

export interface FacultyInvitation {
  id: string;
  email: string;
  name: string;
  prefix?: string | null;
  firstName?: string | null;
  middleName?: string | null;
  lastName?: string | null;
  suffix?: string | null;
  status: string;
  invitedAt: string | null;
  expiresAt: string | null;
}

export function getFacultyInvitations(): Promise<{ status: string; invitations: FacultyInvitation[] }> {
  return request('GET', '/admin/faculty-invitations');
}

export function createFacultyInvitation(data: {
  email: string;
  name?: string;
  prefix?: string;
  firstName?: string;
  middleName?: string;
  lastName?: string;
  suffix?: string;
}): Promise<{
  status: string;
  invitation: FacultyInvitation;
  invitation_link?: string | null;
  delivery_status: string;
  message: string;
}> {
  return request('POST', '/admin/faculty-invitations', data);
}

export function updateFacultyInvitation(data: FacultyInvitationUpdatePayload): Promise<{
  status: string;
  invitation: FacultyInvitation;
  invitation_link?: string | null;
  delivery_status: string;
}> {
  return request('POST', '/admin/faculty-invitations/update', data);
}

export function revokeFacultyInvitation(id: string | number): Promise<{
  status: string;
  message: string;
}> {
  return request('POST', '/admin/faculty-invitations/revoke', { id });
}

export function reissueFacultyInvitation(id: string): Promise<{
  status: string;
  invitation: FacultyInvitation;
  invitation_link?: string | null;
  delivery_status: string;
  message: string;
}> {
  return request('POST', '/admin/faculty-invitations/reissue', { id });
}

export function getFacultyInvitation(token: string): Promise<{
  status: string;
  invitation: {
    name: string;
    email: string;
    expiresAt: string;
    role?: 'faculty' | 'admin';
    prefix?: string | null;
    firstName?: string | null;
    middleName?: string | null;
    lastName?: string | null;
    suffix?: string | null;
  };
}> {
  return request('GET', `/auth/faculty/invitation?token=${encodeURIComponent(token)}`);
}

export function activateFacultyInvitation(token: string, password: string): Promise<{ status: string; message: string; sign_in_path?: string }> {
  return request('POST', '/auth/faculty/activate', { token, password });
}

export function inviteSecretaryApi(data: { student_name: string; student_number?: string; cs_id: number; email: string; emailActionId?: string }): Promise<{ status: string; invitationId: string | null; token: string | null; invitation_link: string | null; delivery_status: string; message: string }> {
  return request('POST', '/secretary/invite', data, undefined, 15000, undefined, false, data.emailActionId);
}

/** REG-006: remove a Class Secretary appointment; the account returns to Student access. */
export function removeSecretaryAppointmentApi(studentId: string, csId?: string): Promise<{ status: string; message: string }> {
  return request('POST', '/faculty/secretary-appointments/remove', { studentId, csId });
}

export function listSecretaryInvitationsApi(): Promise<{ status: string; invitations: Array<Record<string, unknown>> }> {
  return request('GET', '/secretary/invitations');
}

export function revokeSecretaryInvitationApi(invitationId: string): Promise<{ status: string; message: string }> {
  return request('POST', '/secretary/invitations/revoke', { invitationId });
}

export function getSecretaryInvitationApi(token: string): Promise<{
  status: string;
  invitation: {
    token: string;
    studentName: string;
    studentNumber: string;
    email: string;
    className: string;
    facultyName: string;
    expiresAt: string;
  };
}> {
  return request('GET', `/secretary/invitation?token=${encodeURIComponent(token)}`);
}

export function activateSecretaryApi(token: string, password: string): Promise<{ status: string; message: string }> {
  return request('POST', '/secretary/activate', { token, password });
}

export function requestPasswordResetApi(email: string): Promise<{ status: string; token?: string; reset_link?: string; message: string }> {
  return request('POST', '/auth/password/reset-request', { email });
}

export function confirmPasswordResetApi(token: string, password: string): Promise<{ status: string; message: string; sign_in_path?: string }> {
  return request('POST', '/auth/password/reset-confirm', { token, password });
}

// Dean Admin API Methods
export interface SchoolYearScope {
  currentSchoolYear?: string;
  schoolYearFilter?: string;
  availableSchoolYears?: string[];
}

function schoolYearQuery(schoolYear?: string): string {
  return schoolYear ? `?schoolYear=${encodeURIComponent(schoolYear)}` : '';
}

export function getAdminDashboardKpisApi(schoolYear?: string): Promise<SchoolYearScope & {
  status: string;
  kpis: {
    totalStudents: number;
    totalFaculty: number;
    goodStanding: number;
    atRisk: number;
    remedialCount: number;
    irregularReenrollmentCount: number;
    attendanceRate: number;
  };
  gwaBuckets: Array<{ range: string; count: number; color: string }>;
  statusCounts: { active: number; noGrade: number; remedial: number; irregular_reenrollment: number };
  classAttendance: Array<{ name: string; rate: number }>;
}> {
  return request('GET', `/admin/dashboard/kpis${schoolYearQuery(schoolYear)}`);
}

export function getRetentionCriteriaApi(): Promise<Array<{
  id: string;
  name: string;
  description: string;
  minGrade: number;
  minAttendance: number;
  maxRemedialSubjects: number;
  appliesToClinical: boolean;
  enabled: boolean;
  lastUpdated: string;
  updatedBy: string;
}>> {
  return request('GET', '/admin/retention/criteria');
}

export function saveRetentionCriteriaApi(criteria: any[]): Promise<{ status: string; message: string; criteria: any[] }> {
  return request('POST', '/admin/retention/criteria', criteria);
}

export function getAdminAuditLogsApi(params?: AuditQuery): Promise<AuditListResponse> {
  return request('GET', `/admin/audit-logs${auditQueryString(params)}`);
}

export function getAdminAuditStudentsApi(q: string): Promise<{ status: string; students: Array<{ id: number; label: string; studentNumber?: string; firstName?: string | null; middleName?: string | null; lastName?: string | null; suffix?: string | null }> }> {
  return request('GET', `/admin/audit-logs?lookup=students&q=${encodeURIComponent(q)}`);
}

export function getFacultyActivityApi(params?: AuditQuery): Promise<AuditListResponse> {
  return request('GET', `/faculty/activity${auditQueryString(params)}`);
}

export interface FacultyAttendanceActivityRow {
  id: string;
  occurredAt: string | null;
  studentName: string | null;
  studentNumber: string | null;
  classId: string | null;
  className: string | null;
  courseCode: string | null;
  sessionDate: string | null;
  sessionCode: string | null;
  previousStatus: string | null;
  newStatus: string;
  reason: string | null;
  actorRole: string;
  actorName: string | null;
}

export function getFacultyAttendanceActivityApi(limit = 100): Promise<{ status: string; activity: FacultyAttendanceActivityRow[] }> {
  const boundedLimit = Math.max(1, Math.min(200, Math.trunc(limit)));
  return request('GET', `/faculty/attendance-activity?limit=${boundedLimit}`);
}

export interface OwnProfileNameChangePayload {
  prefix: string;
  firstName: string;
  middleName: string;
  lastName: string;
  suffix: string;
  code?: string;
  /** Retained for older Dean/Faculty clients. */
  name?: string;
  /** Retained for older clients that echo the unchanged login email. */
  email?: string;
}

export interface OwnProfileNameChangeResponse {
  status: string;
  message: string;
  name: string;
  prefix: string | null;
  firstName: string;
  middleName: string | null;
  lastName: string;
  suffix: string | null;
}

function updateOwnProfileNameApi(path: string, data: OwnProfileNameChangePayload): Promise<OwnProfileNameChangeResponse> {
  return request('POST', path, data);
}

export function getAdminProfileApi(): Promise<{
  status: string;
  profile: {
    prefix?: string; firstName?: string; middleName?: string; lastName?: string; suffix?: string;
    id: string;
    name: string;
    email: string;
    title: string;
    office: string;
    theme: string;
  };
}> {
  return request('GET', '/admin/profile');
}

export function updateAdminProfileApi(data: OwnProfileNameChangePayload): Promise<OwnProfileNameChangeResponse> {
  return updateOwnProfileNameApi('/admin/profile', data);
}

export function getAdminSettingsApi(): Promise<{
  status: string;
  settings: {
    theme: 'light' | 'dark';
    retentionThreshold: number;
    weights: { practicum: number; exams: number; quizzes: number; attendance: number };
    transmutationDefaults: { minimumPercentage: number; maximumPercentage: number };
  };
}> {
  return request('GET', '/admin/settings');
}

/** BIO-002: the Dean revokes a Student's biometric enrollment; the Student must re-enroll. */
export function revokeStudentBiometricApi(studentId: string, reason: string): Promise<{ status: string; message: string }> {
  return request('POST', '/admin/biometrics/revoke', { studentId, reason });
}

export function updateAdminSettingsApi(settings: any): Promise<{ status: string; message: string }> {
  return request('POST', '/admin/settings', settings);
}

export function getAdminReportsSummaryApi(schoolYear = 'current'): Promise<{
  status: string;
  reports: {
    students: any[];
    attendance?: any[];
    totalCount: number;
  };
  schoolYear?: string | null;
  currentSchoolYear?: string;
  availableSchoolYears?: string[];
}> {
  return request('GET', `/admin/reports/summary?schoolYear=${encodeURIComponent(schoolYear)}`);
}

export function getFacultyReportsSummaryApi(): Promise<{
  status: string;
  currentSchoolYear?: string;
  reports: {
    currentSchoolYear?: string;
    students: any[];
    summary: {
      totalStudents: number;
      averageGWA: number;
      atRiskCount: number;
      retentionPassRate: number;
    };
  };
}> {
  return request('GET', '/faculty/reports/summary');
}

// Faculty Module API Methods
export function getFacultyDashboardKpisApi(schoolYear?: string): Promise<SchoolYearScope & {
  status: string;
  kpis: {
    assignedStudents: number;
    activeClasses: number;
    averageAttendance: number | null;
    retentionAlerts: number;
    goodStanding: number;
    remedialCount: number;
    irregularReenrollmentCount: number;
  };
  classes: Array<{
    id: string;
    name: string;
    courseCode: string;
    courseName: string;
    students: number;
    attendance: number | null;
  }>;
}> {
  return request('GET', `/faculty/dashboard/kpis${schoolYearQuery(schoolYear)}`);
}

export type FacultyRetentionState = 'active' | 'remedial' | 'cleared' | 'archived' | 'irregular_reenrollment';
export type FacultyRemedialProgressionStage =
  | 'none'
  | 'attempt_1_pending'
  | 'attempt_2_available'
  | 'attempt_2_pending'
  | 'passed'
  | 'cost_recovery_required'
  | 'cost_recovery_passed'
  | 'cost_recovery_failed'
  | 'legacy_unclassified';

export interface FacultyRemedialAttempt {
  attemptNumber: 1 | 2;
  scheduledDate: string | null;
  percentage: number | null;
  outcome: 'pending' | 'passed' | 'failed';
  actorUserId: string | null;
  createdAt: string;
  updatedAt: string;
  notes?: string | null;
}

export interface FacultyRemedialProgression {
  stage: FacultyRemedialProgressionStage;
  attempts: FacultyRemedialAttempt[];
  passedAttempt: 1 | 2 | null;
  legacyUnclassified: boolean;
  costRecovery?: { finalGrade: number; outcome: 'passed' | 'failed'; recordedAt: string } | null;
  /** Passed remedial attempt 1/2 or the cost recovery program. */
  cleared?: boolean;
}

export interface FacultyRetentionRecord {
  midtermComplete?: boolean;
  midtermPercentage?: number | null;
  midtermGwa?: number | null;
  midtermAdvisorySent?: boolean;
  remedialNoticeStatus?: 'Sent' | 'Failed' | 'Pending' | 'Suppressed' | null;
  /** Midterm value before the whole-percent rounding, for the grade hover steps. */
  midtermRawPercentage?: number | null;
  /** Server rule: complete Midterm, no final grade or remedial record, Midterm grade 2.5 or worse. */
  midtermAtRisk?: boolean;
  watchlistUnlocked?: boolean;
  unlockedAt?: string | null;
  schoolYear?: string;
  enrollmentId: string;
  studentId: string;
  studentNumber: string | null;
  studentName: string | null;
  firstName?: string | null;
  middleName?: string | null;
  lastName?: string | null;
  suffix?: string | null;
  email?: string;
  classId: string;
  className: string | null;
  subjectCode: string | null;
  percentage: number | null;
  gwa: number | null;
  state: FacultyRetentionState;
  remedial: Record<string, unknown> | null;
  remedialProgression?: FacultyRemedialProgression;
  /** Server-computed: grade at/above the trigger, current school year, not legacy. */
  remedialEligible?: boolean;
  /** GRD-004 / 12.12: whether the class grades are submitted and whether a grade change is open. */
  gradesSubmitted?: boolean;
  hasOpenGradeChange?: boolean;
}

export function getFacultyRetentionApi(): Promise<{
  status: string;
  currentSchoolYear?: string;
  retentionThreshold?: number;
  unpublishedMidtermClassCount?: number;
  unsubmittedFinalClassCount?: number;
  retention: FacultyRetentionRecord[];
}> {
  return request('GET', '/faculty/retention');
}

export function getFacultyStudentsApi(): Promise<Array<{
  id: string;
  prefix?: string | null;
  firstName?: string;
  middleName?: string | null;
  lastName?: string;
  suffix?: string | null;
  studentId: string;
  name: string;
  email: string;
  yearLevel: number;
  status: string;
  faceEnrolled: boolean;
  consentStatus: string;
  accountStatus?: 'none' | 'pending' | 'active' | 'secretary' | 'disabled';
  accountActivated?: boolean;
  classSections: Array<{ classId: string; className: string; enrollmentId: string; isSecretary?: boolean }>;
  overallGWA?: number;
  retentionThreshold?: number;
  enrolledSubjects?: Array<{
    code: string;
    name: string;
    units: number;
    isClinical: boolean;
    components: { quizzes: number; exams: number; practicum: number; attendance: number };
    grade: number;
    hasRemedial: boolean;
    classId: string;
    enrollmentId: string;
  }>;
}>> {
  return request('GET', '/faculty/students');
}

export function updateFacialEnrollmentApi(studentId: string, enrolled: boolean): Promise<{ status: string; message: string }> {
  return request('POST', '/faculty/students/facial-enroll', { studentId, enrolled });
}

export function getFacultyAssessmentsApi(): Promise<any[]> {
  return request('GET', '/faculty/assessments');
}

export function saveFacultyAssessmentsApi(assessments: any[]): Promise<{ status: string; message: string; assessments: Array<{ id: string; classId: string; title: string }> }> {
  const compatibleAssessments = assessments.map(assessment => Object.fromEntries(
    Object.entries(assessment).filter(([key]) => key !== 'transmutationMinimumPercentage' && key !== 'transmutationMaximumPercentage'),
  ));
  return request('POST', '/faculty/assessments', compatibleAssessments);
}

export function deleteFacultyAssessmentApi(assessmentId: string): Promise<{
  status: string;
  message: string;
  assessmentId: string;
  deletedScoreCount: number;
}> {
  return request('POST', '/faculty/assessments/delete', { assessmentId });
}

export interface AssessmentPreset {
  id: string;
  name: string;
  titleTemplate: string | null;
  gradingPeriod: 'Midterm' | 'Final' | null;
  categoryComponent: 'Lecture' | 'Laboratory' | null;
  categoryName: string | null;
  maxScore: number | null;
  transmutationEnabled: boolean | null;
  instructions: string | null;
  updatedAt: string;
}

export interface AssessmentPresetInput {
  name: string;
  titleTemplate: string | null;
  gradingPeriod: 'Midterm' | 'Final' | null;
  categoryComponent: 'Lecture' | 'Laboratory' | null;
  categoryName: string | null;
  maxScore: number | null;
  transmutationEnabled: boolean | null;
  instructions: string | null;
}

export function getFacultyAssessmentPresets(): Promise<{ status: string; presets: AssessmentPreset[] }> {
  return request('GET', '/faculty/assessment-presets');
}

export function createFacultyAssessmentPreset(input: AssessmentPresetInput): Promise<{ status: string; preset: AssessmentPreset }> {
  return request('POST', '/faculty/assessment-presets', input);
}

export function updateFacultyAssessmentPreset(id: string, input: AssessmentPresetInput): Promise<{ status: string; preset: AssessmentPreset }> {
  return request('POST', '/faculty/assessment-presets/update', { id, ...input });
}

export function deleteFacultyAssessmentPreset(id: string): Promise<{ status: string; presetId: string }> {
  return request('POST', '/faculty/assessment-presets/delete', { id });
}

export function getFacultyAttendanceApi(): Promise<{ status: string; records: Array<{
  id: string;
  studentId: string;
  date: string;
  classId: string;
  sessionCode: string | null;
  subjectCode: string;
  status: 'present' | 'absent' | 'late' | 'excused';
  overrideReason?: string;
  overrideAt?: string;
}> }> {
  return request('GET', '/faculty/attendance');
}

export interface FacultyAttendanceWorksheetRosterItem {
  id: string | null;
  enrollmentId: string;
  studentId: string;
  studentNumber: string;
  studentName: string;
  firstName?: string | null;
  middleName?: string | null;
  lastName?: string | null;
  suffix?: string | null;
  date: string;
  sessionCode: string | null;
  attendanceSessionId: string | null;
  status: 'present' | 'absent' | 'late' | 'excused' | null;
  verificationMethod: string | null;
  timeRecorded: string | null;
  overrideReason: string | null;
  overrideAt: string | null;
  yearLevel?: number | null;
}

export interface FacultyManagedAttendanceSession extends Record<string, unknown> {
  sessionId: string;
  sessionDate?: string;
  sessionCode: string;
  status: string;
  room?: string | null;
  openingTime?: string | null;
  presentCutoff?: string | null;
  lateCutoff?: string | null;
  classEndTime?: string | null;
  classEndNextDay?: boolean;
  presentCutoffNextDay?: boolean;
  lateCutoffNextDay?: boolean;
  biometricRequired?: boolean;
  geofenceEnabled?: boolean;
  geofenceLatitude?: number | null;
  geofenceLongitude?: number | null;
  geofenceRadiusMeters?: number | null;
  createdByRole?: string | null;
  /** ATT-008: created from the weekly schedule (shown as an Auto pill). */
  autoSession?: boolean;
  revocationReason?: string | null;
}

export interface FacultyAttendanceWorksheet {
  pendingSessions?: FacultyManagedAttendanceSession[];
  managedSessions?: FacultyManagedAttendanceSession[];
  classSection: {
    id: string;
    name: string;
    block: string;
    semester: string;
    schoolYear: string;
    status: string;
  };
  course: {
    id: number;
    code: string;
    name: string;
    units: number;
  };
  date: string;
  attendanceSession: {
    sessionId: string;
    classId?: string;
    sessionDate?: string;
    sessionCode: string;
    room?: string | null;
    status: 'active' | 'ended' | 'revoked' | string;
    startedAt?: string;
    endedAt?: string | null;
    geofenceLatitude?: number | null;
    geofenceLongitude?: number | null;
    createdByRole?: string | null;
    geofenceEnabled?: boolean;
    geofenceRadiusMeters?: number | null;
    biometricRequired?: boolean;
    openingTime?: string | null;
    presentCutoff?: string | null;
    lateCutoff?: string | null;
    classEndTime?: string | null;
    classEndNextDay?: boolean;
    presentCutoffNextDay?: boolean;
    lateCutoffNextDay?: boolean;
    timingConfigured?: boolean;
    revokedAt?: string | null;
    revocationReason?: string | null;
  } | null;
  attendanceSessions: FacultyManagedAttendanceSession[];
  roster: FacultyAttendanceWorksheetRosterItem[];
}

export interface FacultyAttendanceWorksheetResponse {
  status: string;
  worksheet: FacultyAttendanceWorksheet;
}

/** X31: a class's whole-term attendance for the sheet export. */
export interface AttendanceSheetData {
  class: {
    csId: string;
    courseCode: string;
    courseName: string;
    sectionName: string;
    block?: string | null;
    schoolYear: string | null;
    semester: string | null;
  };
  sessions: { id: string; date: string; openingTime: string | null }[];
  students: {
    enrollmentId: string;
    studentNumber: string;
    lastName: string;
    firstName: string;
    middleName: string | null;
    suffix?: string | null;
  }[];
  records: { enrollmentId: string; sessionId: string; status: string }[];
}

export function getFacultyAttendanceSheetApi(csId: number): Promise<{ status: string; sheet: AttendanceSheetData }> {
  return request('GET', `/faculty/attendance/sheet?csId=${encodeURIComponent(String(csId))}`);
}

export function getAdminAttendanceSheetApi(csId: number): Promise<{ status: string; sheet: AttendanceSheetData }> {
  return request('GET', `/admin/reports/attendance-sheet?csId=${encodeURIComponent(String(csId))}`);
}

export interface FacultyAttendanceInitialEntryPayload {
  sessionId?: number;
  csId: number;
  enrollmentId: number;
  sessionDate: string;
  status: 'present' | 'absent' | 'late' | 'excused';
  reason?: string;
}

export interface FacultyAttendanceCorrectionPayload {
  recordId: string | number;
  status: 'present' | 'absent' | 'late' | 'excused';
  reason: string;
}

export interface FacultyAttendanceMutationResponse {
  status: string;
  operation: 'created' | 'updated' | 'unchanged';
  changed?: boolean;
  message?: string;
  recordId?: string;
  attendanceSessionId?: string | null;
}

export function getFacultyAttendanceWorksheetApi(params: {
  csId: number;
  date: string;
  sessionId?: number;
}): Promise<FacultyAttendanceWorksheetResponse> {
  const query = new URLSearchParams({
    csId: String(params.csId),
    date: params.date,
  });
  if (params.sessionId) {
    query.set('sessionId', String(params.sessionId));
  }
  return request('GET', `/faculty/attendance?${query.toString()}`);
}

export function recordFacultyInitialAttendanceApi(
  data: FacultyAttendanceInitialEntryPayload,
  auditBatchId?: string
): Promise<FacultyAttendanceMutationResponse> {
  return request('POST', '/faculty/attendance/override', data, undefined, 15000, undefined, false, auditBatchId);
}

export function correctFacultyAttendanceApi(
  data: FacultyAttendanceCorrectionPayload
): Promise<FacultyAttendanceMutationResponse> {
  return request('POST', '/faculty/attendance/override', data);
}

export function overrideFacultyAttendanceApi(data: {
  recordId: string;
  status: 'present' | 'late' | 'absent' | 'excused';
  reason?: string;
}): Promise<{ status: string; message: string; recordId: string }> {
  return request('POST', '/faculty/attendance/override', data);
}

export interface FacultyAttendanceSessionOption {
  sessionId: string;
  classId: string;
  date: string;
  sessionCode: string;
  status: string;
  openingTime: string | null;
  classEndTime: string | null;
}

export function getFacultyAttendanceSessionsApi(csId: string | number): Promise<{
  status: string;
  sessions: FacultyAttendanceSessionOption[];
}> {
  return request('GET', `/faculty/attendance/sessions?csId=${encodeURIComponent(String(csId))}`);
}

export function createFacultyAttendanceSessionApi(data: {
  csId?: number;
  classSectionId?: number;
  subjectCode?: string;
  date?: string;
  sessionDate?: string;
  meetingDay?: string | null;
  topic?: string;
  room?: string;
  openingTime?: string;
  presentCutoff?: string;
  lateCutoff?: string;
  classEndTime: string;
  classEndNextDay?: boolean;
  presentCutoffNextDay?: boolean;
  lateCutoffNextDay?: boolean;
  biometricRequired?: boolean;
  geofenceEnabled?: boolean;
  geofenceRadiusMeters?: number;
  geofenceLatitude?: number;
  geofenceLongitude?: number;
  confirmOverlap?: boolean;
}): Promise<{ status: string; message?: string; sessionCode?: string; createdCount?: number; session: NonNullable<FacultyAttendanceWorksheet['attendanceSession']> }> {
  return request('POST', '/faculty/attendance/session', data);
}

export function updateFacultyAttendanceSessionApi(
  // An edit sends only the fields the user changed; the server keeps every field it is not sent.
  data: Partial<Omit<Parameters<typeof createFacultyAttendanceSessionApi>[0], 'csId' | 'classSectionId' | 'subjectCode' | 'topic' | 'meetingDay'>> & { sessionId: string | number }
): Promise<{ status: string; session: NonNullable<FacultyAttendanceWorksheet['attendanceSession']> }> {
  return request('POST', '/faculty/attendance/session/update', data);
}

export function endFacultyAttendanceSessionApi(data: {
  sessionId: string | number;
}): Promise<{ status: string; session: Record<string, unknown> }> {
  return request('POST', '/faculty/attendance/session/end', data);
}

/** Record the cost recovery program result after both remedial attempts failed. */
export function saveFacultyCostRecoveryApi(data: { enrollmentId: string; finalGrade: number }): Promise<{
  status: string;
  enrollmentId: string;
  outcome: 'passed' | 'failed';
  remedialProgression: FacultyRemedialProgression;
}> {
  return request('POST', '/faculty/retention/cost-recovery', data);
}

export function saveFacultyRemedialApi(data: {
  enrollmentId?: string;
  studentId?: string;
  classId?: string;
  attemptNumber?: 1 | 2;
  scheduledDate?: string | null;
  percentage?: number;
  notes?: string | null;
  remedial?: Record<string, unknown>;
}): Promise<{
  status: string;
  message: string;
  enrollmentId: string | null;
  progression?: FacultyRemedialProgression;
  notification?: { created: boolean } | null;
}> {
  return request('POST', '/faculty/retention/remedial', data);
}

export function getFacultyAllScoresApi(): Promise<{ status: string; scores: Array<{
  id: string;
  assessmentId: string;
  studentId: string;
  score: number;
  remarks?: string;
  submittedAt: string;
}> }> {
  return request('GET', '/faculty/scores');
}

export function getFacultyAssessmentScoresApi(assessmentId: string): Promise<{ status: string; assessmentId: string; scores: Array<{
  id: string;
  studentId: string;
  score: number;
  remarks?: string;
  submittedAt: string;
}> }> {
  return request('GET', `/faculty/scores?assessmentId=${encodeURIComponent(assessmentId)}`);
}

/** A null score clears that student's stored score. */
export type FacultyScoreEntry = { studentId: string; score: number | null; remarks?: string };

/** A score save also recomputes the class's grades; `results` are the compute results, empty when `recomputeFailed`. */
export interface FacultySaveScoresResponse {
  status: string;
  message: string;
  savedCount: number;
  clearedCount?: number;
  results?: FacultyGradeComputeResult[];
  recomputeFailed?: boolean;
}

export function saveFacultyAssessmentScoresApi(assessmentId: string, scores: FacultyScoreEntry[]): Promise<FacultySaveScoresResponse> {
  return request('POST', '/faculty/scores', { assessmentId, scores });
}

/** Saves several assessments' scores in one transaction (all or nothing). */
export function saveFacultyScoreBatchesApi(batches: Array<{ assessmentId: string; scores: FacultyScoreEntry[] }>): Promise<FacultySaveScoresResponse> {
  return request('POST', '/faculty/scores', { batches });
}

export interface GradeSheetImportResult {
  status: string;
  created: number;
  linked: number;
  removed: number;
  maxChanged: number;
  scoresSaved: number;
  scoresSkipped: number;
  recomputeFailed: boolean;
}

/** Saves an official grade sheet import (create, link, remove, max changes, scores) in one all-or-nothing request. */
export function importGradeSheet(plan: GradeSheetImportPlan): Promise<GradeSheetImportResult> {
  return request('POST', '/faculty/grade-sheet-import', plan);
}

export function computeFacultyGradesApi(classId?: string): Promise<FacultyComputeGradesResponse> {
  return request<FacultyComputeGradesResponse>('POST', '/faculty/grades/compute', classId ? { classId } : {});
}

/** The same server computation for one class, returned without saving anything. */
export function previewFacultyGradesApi(classId: string): Promise<FacultyComputeGradesResponse> {
  return request<FacultyComputeGradesResponse>('POST', '/faculty/grades/compute', { classId, preview: true });
}

export function getFacultyProfileApi(): Promise<{
  status: string;
  profile: {
    prefix?: string; firstName?: string; middleName?: string; lastName?: string; suffix?: string;
    id: string;
    name: string;
    email: string;
    title: string;
    department: string;
    theme: string;
  };
}> {
  return request('GET', '/faculty/profile');
}

export function updateFacultyProfileApi(data: OwnProfileNameChangePayload): Promise<OwnProfileNameChangeResponse> {
  return updateOwnProfileNameApi('/faculty/profile', data);
}

export function getFacultySettingsApi(): Promise<{
  status: string;
  settings: {
    theme: 'light' | 'dark';
    transmutationDefaults: { minimumPercentage: number; maximumPercentage: number };
  };
}> {
  return request('GET', '/faculty/settings');
}

export function updateFacultySettingsApi(settings: { theme: 'light' | 'dark' }): Promise<{ status: string; message: string }> {
  return request('POST', '/faculty/settings', settings);
}

// Class Secretary Module API Methods
export function getSecretaryDashboardKpisApi(schoolYear?: string): Promise<SchoolYearScope & {
  status: string;
  kpis: {
    assignedStudents: number;
    attendanceRate: number;
    todayRecords: number;
    overriddenCount: number;
    pendingRequests?: number;
  };
  recentActivity: AuditEntry[];
  assignedClasses?: Array<{ classId: string; className: string; classroomName: string | null; schoolYear?: string; semester?: string; courseCode?: string; courseName?: string; meetings?: ClassMeeting[]; enrolledCount?: number } & Partial<ClassSessionDefaults>>;
  assignedClass: {
    classId: string;
    className: string;
    classroomName: string;
  };
}> {
  return request('GET', `/secretary/dashboard/kpis${schoolYearQuery(schoolYear)}`);
}

export function getSecretaryAttendanceApi(params?: {
  date?: string;
  csId?: string | number;
  sessionId?: string | number;
}): Promise<{
  status: string;
  sessions?: Array<{
    sessionId: string;
    classId: string;
    className: string;
    subjectCode: string;
    date: string;
    sessionCode: string;
    room?: string;
    status: string;
    sessionDate?: string;
    presentCutoff?: string | null;
    lateCutoff?: string | null;
    biometricRequired?: boolean;
    geofenceEnabled?: boolean;
    geofenceLatitude?: number | null;
    geofenceLongitude?: number | null;
    geofenceRadiusMeters?: number | null;
    createdByRole?: string | null;
    autoSession?: boolean;
    createdByCurrentSecretary?: boolean | null;
    openingTime?: string | null;
    classEndTime?: string | null;
    classEndNextDay?: boolean;
    presentCutoffNextDay?: boolean;
    lateCutoffNextDay?: boolean;
    startedAt?: string;
    endedAt?: string;
    revokedAt?: string | null;
  }>;
  records: Array<{
    id: string;
    attendanceSessionId?: string | null;
    studentId: string;
    studentNumber: string;
    studentName: string;
    firstName?: string | null;
    middleName?: string | null;
    lastName?: string | null;
    suffix?: string | null;
    date: string;
    subjectCode: string;
    classId?: string;
    className?: string;
    status: string;
    overrideReason?: string | null;
    overrideAt?: string | null;
    excusedApprovedByFaculty?: boolean;
    yearLevel?: number | null;
    verificationMethod?: string | null;
    timeRecorded?: string | null;
  }>;
}> {
  const query = new URLSearchParams();
  if (params?.date) query.set('date', params.date);
  if (params?.csId) query.set('csId', String(params.csId));
  if (params?.sessionId) query.set('sessionId', String(params.sessionId));
  const qs = query.toString();
  return request('GET', `/secretary/attendance${qs ? `?${qs}` : ''}`);
}

export function overrideSecretaryAttendanceApi(data: {
  studentId: string;
  status: 'present' | 'late' | 'absent' | 'excused';
  reason?: string;
  recordId?: string | number;
  sessionId?: string | number;
  date?: string;
  subjectCode?: string;
}): Promise<{ status: string; message?: string; requestId: string; requestedStatus: string }> {
  return request('POST', '/secretary/attendance/override', data);
}

export function getSecretaryActivityApi(params?: AuditQuery): Promise<AuditListResponse> {
  return request('GET', `/secretary/activity${auditQueryString(params)}`);
}

export function getSecretaryProfileApi(): Promise<{
  status: string;
  profile: {
    prefix?: string; firstName?: string; middleName?: string; lastName?: string; suffix?: string;
    id: string;
    name: string;
    email: string;
    title: string;
    assignedClassName: string;
    classroomName: string;
    theme: string;
  };
}> {
  return request('GET', '/secretary/profile');
}

export function updateSecretaryProfileApi(data: OwnProfileNameChangePayload): Promise<OwnProfileNameChangeResponse> {
  return updateOwnProfileNameApi('/secretary/profile', data);
}

export function getSecretarySettingsApi(): Promise<{
  status: string;
  settings: {
    theme: 'light' | 'dark';
    assignedClassName: string;
  };
}> {
  return request('GET', '/secretary/settings');
}

export function updateSecretarySettingsApi(settings: { theme: 'light' | 'dark' }): Promise<{ status: string; message: string }> {
  return request('POST', '/secretary/settings', settings);
}

// Secretary Attendance Session API Methods & Types
export interface SecretaryAttendanceSession {
  createdByRole?: string | null;
  createdByCurrentSecretary?: boolean | null;
  sessionId: string;
  csId: number;
  classId?: string;
  className?: string;
  classSection?: {
    id: string;
    name?: string | null;
    block?: string | null;
  };
  course?: {
    id: number;
    code: string;
    name: string;
  };
  courseCode: string;
  instructorName?: string | null;
  sessionDate: string;
  sessionCode: string;
  room?: string | null;
  startedAt: string;
  endedAt?: string | null;
  status: 'active' | 'ended' | 'revoked' | string;
  openingTime?: string | null;
  presentCutoff?: string | null;
  lateCutoff?: string | null;
  classEndTime?: string | null;
  classEndNextDay?: boolean;
  presentCutoffNextDay?: boolean;
  lateCutoffNextDay?: boolean;
  timingConfigured?: boolean;
  geofenceEnabled: boolean;
  geofenceLatitude?: number | null;
  geofenceLongitude?: number | null;
  geofenceRadiusMeters?: number | null;
  biometricRequired: boolean;
  revokedAt?: string | null;
  revocationReason?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StartSecretaryAttendanceSessionPayload {
  csId: number;
  sessionDate?: string;
  meetingDay?: string | null;
  sessionCode?: string;
  room?: string;
  biometricRequired?: boolean;
  geofenceEnabled?: boolean;
  geofenceLatitude?: number;
  geofenceLongitude?: number;
  geofenceRadiusMeters?: number;
  latitude?: number;
  longitude?: number;
  openingTime?: string;
  presentCutoff?: string;
  lateCutoff?: string;
  classEndTime: string;
  classEndNextDay?: boolean;
  presentCutoffNextDay?: boolean;
  lateCutoffNextDay?: boolean;
  confirmOverlap?: boolean;
}

export function startSecretaryAttendanceSessionApi(
  data: StartSecretaryAttendanceSessionPayload
): Promise<{ status: string; session: SecretaryAttendanceSession }> {
  return request('POST', '/secretary/attendance/session', data);
}

export function updateSecretaryAttendanceSessionApi(
  data: Omit<StartSecretaryAttendanceSessionPayload, 'csId' | 'sessionCode' | 'latitude' | 'longitude' | 'meetingDay'> & { sessionId: string | number }
): Promise<{ status: string; session: SecretaryAttendanceSession }> {
  return request('POST', '/secretary/attendance/session/update', data);
}

export function getSecretaryActiveAttendanceSessionApi(
  csId?: number
): Promise<{ status: string; activeSession: SecretaryAttendanceSession | null }> {
  const query = csId ? `?csId=${csId}` : '';
  return request('GET', `/secretary/attendance/session/active${query}`);
}

export function endSecretaryAttendanceSessionApi(data: {
  sessionId: string;
}): Promise<{ status: string; session: SecretaryAttendanceSession }> {
  return request('POST', '/secretary/attendance/session/end', data);
}

export function revokeSecretaryAttendanceSessionApi(data: {
  sessionId: string | number;
  reason?: string | null;
}): Promise<{ status: string; session: SecretaryAttendanceSession }> {
  return request('POST', '/secretary/attendance/session/revoke', data);
}

/** ATT-006 Excused request (Secretary submits; Faculty approve or reject). */
export interface AttendanceExcusedRequest {
  id: string;
  status: 'pending' | 'approved' | 'rejected';
  studentId: string;
  studentNumber: string | null;
  studentName: string;
  classId: string;
  className: string;
  courseCode: string;
  sessionId: string | null;
  sessionDate: string;
  sessionCode: string | null;
  requestedStatus?: 'present' | 'late' | 'absent' | 'excused';
  currentStatus: string | null;
  currentMethod?: string | null;
  presentCutoff?: string | null;
  lateCutoff?: string | null;
  reason: string;
  requestedBy: string | null;
  requestedAt: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
}

export function createSecretaryExcusedRequestApi(data: {
  studentId: string;
  recordId?: string;
  sessionId?: number;
  reason: string;
}): Promise<{ status: string; message: string; request: AttendanceExcusedRequest | null }> {
  return request('POST', '/secretary/excused-requests', data);
}

export function getSecretaryExcusedRequestsApi(): Promise<{ status: string; requests: AttendanceExcusedRequest[] }> {
  return request('GET', '/secretary/excused-requests');
}

export function getFacultyExcusedRequestsApi(): Promise<{ status: string; requests: AttendanceExcusedRequest[] }> {
  return request('GET', '/faculty/excused-requests');
}

export function cancelSecretaryExcusedRequestApi(id: string): Promise<{ status: string; message?: string }> {
  return request('DELETE', `/secretary/excused-requests/${encodeURIComponent(id)}`);
}

export function decideFacultyExcusedRequestApi(data: {
  requestId?: string;
  requestIds?: string[];
  decision: 'approve' | 'reject';
  note?: string;
}): Promise<{ status: string; message: string; request: AttendanceExcusedRequest | null }> {
  return request('POST', '/faculty/excused-requests/decide', data);
}

export function revokeFacultyAttendanceSessionApi(data: {
  sessionId: string | number;
  reason?: string | null;
}): Promise<{ status: string; session: Record<string, unknown> }> {
  return request('POST', '/faculty/attendance/session/revoke', data);
}

export function sendFacultyEmailApi(data: {
  studentIds?: string[];
  enrollmentIds?: string[];
  emailType: string;
  subject?: string;
  message?: string;
}): Promise<{ status: string; message: string; sentCount: number; suppressedCount?: number; failedCount: number }> {
  return request('POST', '/faculty/send-email', data);
}

export function getFacultyEmailLogsApi(): Promise<{ status: string; actions: EmailAction[] }> {
  return request('GET', '/faculty/email-logs');
}

export function getAdminEmailLogsApi(): Promise<{ status: string; actions: EmailAction[] }> {
  return request('GET', '/admin/email-logs');
}

// Class Management API Services
export interface ClassMeeting {
  component: 'Lecture' | 'Laboratory';
  day: string;
  room: string;
  startTime: string;
  endTime: string;
}

/** ATT-001: what Start session fills from the class (migration 065). */
export interface ClassSessionDefaults {
  presentGraceMinutes: number;
  lateGraceMinutes: number;
  sessionBiometricRequired: boolean;
  sessionGeofenceEnabled: boolean;
  sessionGeofenceRadius: number;
}

export interface FacultyClassItem extends Partial<ClassSessionDefaults> {
  meetings?: ClassMeeting[];
  isHistorical?: boolean;
  isCurrentSchoolYear?: boolean;
  archiveReason?: 'finished' | 'cancelled' | 'mistake' | null;
  archivedAt?: string | null;
  isArchived?: boolean;
  scheduledSessionCount?: number;
  liveSession?: boolean;
  secretaryName?: string | null;
  /** CLS-004, Faculty only: "XXX-XXX", null when the class takes no joins. */
  joinCode?: string | null;
  joinCodeEnabled?: boolean;
  id: string;
  csId: number;
  csName: string;
  courseId: number;
  courseCode: string;
  courseName: string;
  /** Shared catalog name for the course code (courseName may be this class's own title). */
  catalogCourseName?: string | null;
  courseTitle?: string | null;
  units: number;
  lectureUnits?: number | null;
  labUnits?: number | null;
  /** Scores or grades exist: course and term can no longer change. */
  hasGrades?: boolean;
  /** GRD-004: grades submitted (in grace or after). */
  gradesSubmitted?: boolean;
  gradeDeadlineStatus?: GradeDeadlineStatus;
  /** The open grade change of the class, if any. */
  gradeChangeStatus?: 'draft' | 'pending' | null;
  /** GRD-004 / 12.13: pre-submission Midterm advisory publication state. */
  midtermPublished?: boolean;
  midtermPublishedAt?: string | null;
  midtermAdvisoryDirty?: boolean;
  midtermAtRiskCount?: number;
  /** This Faculty member may change the shared course's lecture/lab units. */
  courseUnitsEditable?: boolean;
  schoolYear: string;
  semester: string;
  yearLevel: number;
  block: string;
  schedule: string;
  labRoom?: string;
  lecRoom?: string;
  enrolledCount: number;
  instructorName: string;
  status: string;
}

export interface CourseCatalogItem {
  id: number;
  courseCode: string;
  name: string;
  units: number;
  lectureUnits?: number | null;
  labUnits?: number | null;
  yearLevel: number;
  semester: string;
  isClinical: boolean;
}

export function getFacultyClassesApi(): Promise<{ status: string; currentSchoolYear?: string; academicTerms?: AcademicTerm[]; classes: FacultyClassItem[] }> {
  return request('GET', '/faculty/classes');
}

export function getFacultyCoursesApi(): Promise<{ status: string; courses: CourseCatalogItem[] }> {
  return request('GET', '/faculty/courses');
}

export function updateFacultyClassApi(data: {
  meetings?: ClassMeeting[];
  csId: number;
  courseCode?: string;
  courseName?: string;
  csName?: string;
  block?: string;
  yearLevel?: number;
  semester?: string;
  schoolYear?: string;
  lecRoom?: string;
  labRoom?: string;
  lectureUnits?: number | null;
  labUnits?: number | null;
  confirmOverlap?: boolean;
  confirmAutoSessions?: boolean;
}): Promise<{ status: string; message: string }> {
  return request('POST', '/faculty/classes/update', data);
}

export function getAvailableStudentsForClassApi(csId?: number): Promise<{
  status: string;
  students: Array<{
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
  }>;
}> {
  const query = csId && csId > 0 ? `?csId=${csId}` : '';
  return request('GET', `/faculty/classes/available-students${query}`);
}

export function enrollStudentsInClassApi(data: {
  csId: number;
  studentIds: number[];
}, auditBatchId?: string): Promise<{ status: string; message: string; enrolledCount: number }> {
  return request('POST', '/faculty/classes/enroll', data, undefined, 15000, undefined, false, auditBatchId);
}

export function unenrollStudentFromClassApi(data: {
  csId: number;
  studentId: number;
}): Promise<{ status: string; message: string }> {
  return request('POST', '/faculty/classes/unenroll', data);
}

export function archiveClassApi(data: {
  csId: number;
  reason: 'finished' | 'cancelled' | 'mistake';
}): Promise<{ status: string; message: string; archiveReason: string; archivedAt: string }> {
  return request('POST', '/faculty/classes/archive', data);
}

// GRD-004 grade submission (docs/contracts/grade-submission.md and docs/contracts/grade-release-gates.md).
export type GradeDeadlineStatus = 'not_submitted' | 'late' | 'submitted' | 'submitted_late';
export interface GradeSubmissionRetentionImpact {
  enrollmentId: number;
  name: string;
  firstName?: string | null; middleName?: string | null; lastName?: string | null; suffix?: string | null;
  studentNumber: string;
  grade: number;
  outcome: 'remedial' | 'irregular_reenrollment';
}
export interface GradeSubmissionMidtermState {
  eligible: boolean;
  schemaMode: 'periods' | 'overall';
  published: boolean;
  publishedAt: string | null;
  dirty: boolean;
  readyCount: number;
  atRisk: Array<{ enrollmentId: number; name: string; studentNumber: string; grade: number; percentage: number; firstName?: string | null; middleName?: string | null; lastName?: string | null; suffix?: string | null }>;
  missing: Array<{ name: string; studentNumber: string; missingCount: number; firstName?: string | null; middleName?: string | null; lastName?: string | null; suffix?: string | null }>;
  diff: {
    added: Array<{ enrollmentId: number; name: string; studentNumber: string; grade: number; firstName?: string | null; middleName?: string | null; lastName?: string | null; suffix?: string | null }>;
    removed: Array<{ enrollmentId: number; name: string; studentNumber: string; grade: number | null; firstName?: string | null; middleName?: string | null; lastName?: string | null; suffix?: string | null }>;
  };
}
export interface GradeSubmissionState {
  status: 'not_submitted' | 'submitted';
  deadlineStatus: GradeDeadlineStatus;
  deadline: string | null;
  submittedAt: string | null;
  graceUntil: string | null;
  missing: { name: string; studentNumber: string; missingCount: number; firstName?: string | null; middleName?: string | null; lastName?: string | null; suffix?: string | null }[];
  batch: { batchId: number; status: 'draft' | 'pending' | 'approved' | 'rejected'; reason: string | null; sentAt: string | null; decidedAt: string | null; decisionReason: string | null } | null;
  retentionImpact?: GradeSubmissionRetentionImpact[];
  midterm?: GradeSubmissionMidtermState;
}
export function getGradeSubmissionApi(csId: number): Promise<GradeSubmissionState> {
  return request('GET', `/faculty/classes/grade-submission?csId=${csId}`);
}
export function publishMidtermAdvisoryApi(csId: number): Promise<GradeSubmissionState> {
  return request('POST', '/faculty/classes/midterm-advisory/publish', { csId });
}
export function unpublishMidtermAdvisoryApi(csId: number): Promise<GradeSubmissionState> {
  return request('POST', '/faculty/classes/midterm-advisory/unpublish', { csId });
}
export type GradeSubmissionAction = 'submit' | 'withdraw' | 'open' | 'send' | 'pull-back' | 'discard';
const GRADE_SUBMISSION_PATHS: Record<GradeSubmissionAction, string> = {
  submit: '/faculty/classes/grade-submission',
  withdraw: '/faculty/classes/grade-submission/withdraw',
  open: '/faculty/classes/grade-change',
  send: '/faculty/classes/grade-change/send',
  'pull-back': '/faculty/classes/grade-change/pull-back',
  discard: '/faculty/classes/grade-change/discard',
};
export function gradeSubmissionActionApi(action: GradeSubmissionAction, csId: number, reason?: string, identity?: { password?: string; code?: string }): Promise<GradeSubmissionState> {
  return request('POST', GRADE_SUBMISSION_PATHS[action], { csId, ...(reason === undefined ? {} : { reason }), ...identity });
}
/** 15.2: the "Confirm It Is You" check that lets a staff member show Student names. */
export function showNamesIdentityCheckApi(identity: { password?: string; code?: string }): Promise<{ status: 'ok' }> {
  return request('POST', '/auth/identity-check', { purpose: 'show_names', ...identity });
}
export interface DeanGradeSubmissionRow { csId: number; courseCode: string; section: string; faculty: string; deadline: string | null; deadlineStatus: GradeDeadlineStatus; submittedAt: string | null }
export function getDeanGradeSubmissionsApi(params: { termId?: number; courseId?: number; status?: GradeDeadlineStatus } = {}): Promise<{ term: { id: number; schoolYear: string; semester: string } | null; classes: DeanGradeSubmissionRow[]; lateFromEarlierTerms: number }> {
  const query = new URLSearchParams();
  if (params.termId) query.set('termId', String(params.termId));
  if (params.courseId) query.set('courseId', String(params.courseId));
  if (params.status) query.set('status', params.status);
  const qs = query.toString();
  return request('GET', `/admin/grade-submissions${qs ? `?${qs}` : ''}`);
}
export interface DeanGradeChangeRequest { batchId: number; csId: number; courseCode: string; section: string; faculty: string; reason: string | null; sentAt: string | null; status: 'pending' | 'approved' | 'rejected'; studentCount: number; decidedAt?: string | null; decisionReason?: string | null }
export function getDeanGradeChangeRequestsApi(state: 'pending' | 'decided'): Promise<{ requests: DeanGradeChangeRequest[]; pendingCount: number }> {
  return request('GET', `/admin/grade-change-requests?state=${state}`);
}
export interface DeanGradeChangeDetail {
  request: DeanGradeChangeRequest;
  students: { studentId: number; name: string; firstName?: string | null; middleName?: string | null; lastName?: string | null; suffix?: string | null; studentNumber: string; oldGrade: number | string | null; newGrade: number | string | null; changes: { kind: 'score' | 'attendance' | 'assessment'; label: string; old: string | null; new: string | null }[] }[];
}
export function getDeanGradeChangeDetailApi(batchId: number): Promise<DeanGradeChangeDetail> {
  return request('GET', `/admin/grade-change-requests/detail?batchId=${batchId}`);
}
export function decideDeanGradeChangeApi(decision: 'approve' | 'reject', batchId: number, reason?: string, identity?: { password?: string; code?: string }): Promise<{ status: string; message: string }> {
  return request('POST', `/admin/grade-change-requests/${decision}`, decision === 'reject' ? { batchId, reason } : { batchId, ...identity });
}

export function restoreClassApi(data: { csId: number }): Promise<{ status: string; message: string }> {
  return request('POST', '/faculty/classes/restore', data);
}

// ATT-008 sessions from the weekly schedule.
export interface AutoSessionsSettings { enabled: boolean; biometricRequired: boolean; geofenceEnabled: boolean; geofenceRadius: number; missingRoomLocations: string[] }
export function getAutoSessionsApi(csId: number): Promise<AutoSessionsSettings> {
  return request('GET', `/faculty/classes/auto-sessions?csId=${csId}`);
}
export function saveAutoSessionsApi(data: { csId: number; enabled?: boolean; biometricRequired?: boolean; geofenceEnabled?: boolean; geofenceRadius?: number; confirmOverlap?: boolean }): Promise<AutoSessionsSettings> {
  return request('POST', '/faculty/classes/auto-sessions', data);
}

// CLS-004 join a class by code.
export interface ClassJoinSettings { csId: number; code: string | null; link: string | null; enabled: boolean; open: boolean; autoApprove?: boolean }
export interface ClassJoinRequestItem { requestId: number; studentId: number; studentNumber: string; name: string; firstName?: string | null; middleName?: string | null; lastName?: string | null; suffix?: string | null; email: string | null; requestedAt: string }
export interface StudentJoinRequestItem { requestId: number; classCode: string; title: string; section: string; requestedAt: string }

export function getClassJoinSettingsApi(csId: number): Promise<ClassJoinSettings> {
  return request('GET', `/faculty/classes/join?csId=${csId}`);
}
export function newClassJoinCodeApi(csId: number): Promise<ClassJoinSettings> {
  return request('POST', '/faculty/classes/join/code', { csId });
}
export function updateClassJoinSettingsApi(data: { csId: number; enabled?: boolean; autoApprove?: boolean }): Promise<ClassJoinSettings> {
  return request('POST', '/faculty/classes/join/settings', data);
}
export function getClassJoinRequestsApi(csId: number): Promise<{ requests: ClassJoinRequestItem[] }> {
  return request('GET', `/faculty/classes/join/requests?csId=${csId}`);
}
export function decideClassJoinRequestApi(action: 'approve' | 'reject', data: { csId: number; requestId: number }): Promise<{ status: string }> {
  return request('POST', `/faculty/classes/join/requests/${action}`, data);
}
export function joinClassByCodeApi(code: string): Promise<{ status: string; result: 'joined' | 'pending'; className: string }> {
  return request('POST', '/student/classes/join', { code });
}
export interface JoinClassPreview { status: string; class: { courseCode: string; title: string; section: string; facultyName: string; semester: string; schoolYear: string }; alreadyEnrolled: boolean; pending: boolean }
export function previewJoinClassApi(code: string): Promise<JoinClassPreview> {
  return request('GET', `/student/classes/join/preview?code=${encodeURIComponent(code)}`);
}
export function getStudentJoinRequestsApi(): Promise<{ requests: StudentJoinRequestItem[] }> {
  return request('GET', '/student/join-requests');
}

// ---------------------------------------------------------------------------
// Authoritative Faculty Grade Weights / Grading Configuration
// ---------------------------------------------------------------------------

export const TOTAL_WEIGHT_UNITS = 1_000_000;
export const UNITS_PER_PERCENT = 10_000;

export function parseWeightUnits(value: string | number): number | null {
  const text = String(value).trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,4})?$/.test(text)) {
    return null;
  }
  const [whole, fraction = ''] = text.split('.');
  const units = parseInt(whole, 10) * UNITS_PER_PERCENT + parseInt(fraction.padEnd(4, '0'), 10);
  return units > 0 && units <= TOTAL_WEIGHT_UNITS ? units : null;
}

export function formatWeightUnitsToPercent(units: number): string {
  const percent = units / UNITS_PER_PERCENT;
  return Number.isInteger(percent) ? `${percent}%` : `${percent.toFixed(2).replace(/\.?0+$/, '')}%`;
}

export type GradingPeriodEnum = 'Midterm' | 'Final';
export type GradingSourceKindEnum = 'assessment' | 'attendance';
export type GradingComponentEnum = 'Lecture' | 'Laboratory';

export interface FacultyAttendanceDateRange {
  startDate: string | null;
  endDate: string | null;
}

export interface FacultyAttendanceDateRanges {
  midterm: FacultyAttendanceDateRange;
  final: FacultyAttendanceDateRange;
}

export interface FacultyTermRatio {
  midterm: number;
  final: number;
}

export interface FacultyGradingCategoryItem {
  id?: number | null;
  name: string;
  weight: number | string;
  sortOrder?: number;
  gradingPeriod?: GradingPeriodEnum | null;
  sourceKind?: GradingSourceKindEnum | null;
  component?: GradingComponentEnum | null;
  inUse?: boolean;
}

export interface FacultyGradingCourseSummary {
  id: number;
  code: string;
  name: string;
}

export interface FacultyGradingConfiguration {
  id: string;
  course: FacultyGradingCourseSummary;
  semester: string;
  schoolYear: string;
  version: number;
  schemaMode?: 'overall' | 'periods';
  componentMode?: 'combined' | 'lecture_laboratory' | 'lecture';
  componentWeights?: { lecture: number; laboratory: number };
  courseStructure?: FacultyCourseStructure;
  courseUnits?: { lecture: number | null; laboratory: number | null };
  termRatio?: FacultyTermRatio;
  attendanceDateRanges?: FacultyAttendanceDateRanges;
  categories: FacultyGradingCategoryItem[];
  midtermCategories?: FacultyGradingCategoryItem[];
  finalCategories?: FacultyGradingCategoryItem[];
}

export type FacultyCourseStructure = 'lecture' | 'lecture_laboratory' | 'unrecorded';

export interface FacultyGradingConfigDefaults {
  schemaMode: 'periods';
  componentMode: 'lecture_laboratory' | 'lecture';
  componentWeights?: { lecture: number; laboratory: number };
  courseStructure?: FacultyCourseStructure;
  courseUnits?: { lecture: number | null; laboratory: number | null };
  termRatio: { midterm: number; final: number };
  midtermCategories: Array<{ name: string; weight: number; sortOrder: number; sourceKind: GradingSourceKindEnum; component: GradingComponentEnum }>;
  finalCategories: Array<{ name: string; weight: number; sortOrder: number; sourceKind: GradingSourceKindEnum; component: GradingComponentEnum }>;
  attendanceDateRanges: FacultyAttendanceDateRanges;
}

export interface FacultyGradingConfigGetResponse {
  status: string;
  configuration: FacultyGradingConfiguration | null;
  defaults?: FacultyGradingConfigDefaults;
  courseStructure?: FacultyCourseStructure;
  courseUnits?: { lecture: number | null; laboratory: number | null };
}

export interface FacultyGradingCategoryAssignmentRequiredItem {
  assessmentId: number;
  title: string;
  legacyType: string;
  gradingPeriod?: 'Midterm' | 'Final' | null;
  categoryId?: number | null;
  component?: GradingComponentEnum | null;
}

export interface FacultyGradingComponentMappingRequiredItem {
  assessmentId: number;
  title: string;
  legacyType: string;
  gradingPeriod: 'Midterm' | 'Final';
  categoryId?: number | null;
  component?: GradingComponentEnum | null;
}

export interface FacultyGradingPeriodMappingRequiredItem {
  assessmentId: number;
  categoryId: number | null;
  gradingPeriod: string;
  status: string;
}
export type FacultyGradingCategoryPeriodMappingRequiredItem = FacultyGradingPeriodMappingRequiredItem;

export interface FacultyGradingConfigSavePayload {
  courseId: number;
  semester: string;
  schoolYear: string;
  version?: number;
  schemaMode?: 'overall' | 'periods';
  convertFromOverall?: boolean;
  /** Explicitly converts an existing combined period configuration to grouped grading. */
  convertToLectureLaboratory?: boolean;
  /** First save only: categories Faculty picked for existing assessments that could not be linked by name. */
  assessmentAssignments?: Array<{
    assessmentId: number;
    categoryId?: number;
    categoryName?: string;
    gradingPeriod?: GradingPeriodEnum;
    component?: GradingComponentEnum;
  }>;
  componentMode?: 'lecture_laboratory' | 'lecture';
  componentWeights?: { lecture: number | string; laboratory: number | string };
  termRatio?: { midterm: number | string; final: number | string };
  attendanceDateRanges?: {
    midterm?: { startDate?: string | null; endDate?: string | null };
    final?: { startDate?: string | null; endDate?: string | null };
  };
  midtermCategories?: Array<{
    id?: number | null;
    name: string;
    weight: number | string;
    sortOrder?: number;
    sourceKind?: GradingSourceKindEnum;
    component?: GradingComponentEnum;
  }>;
  finalCategories?: Array<{
    id?: number | null;
    name: string;
    weight: number | string;
    sortOrder?: number;
    sourceKind?: GradingSourceKindEnum;
    component?: GradingComponentEnum;
  }>;
  categories?: Array<{
    id?: number | null;
    name: string;
    weight: number | string;
    sortOrder?: number;
  }>;
}

export interface FacultyGradingConfigSaveResponse {
  status: string;
  configuration: FacultyGradingConfiguration;
}

export type PeriodIncompleteReason =
  | 'missing_date_range'
  | 'no_sessions'
  | 'unresolved_attendance'
  | 'no_assessment_results'
  | 'missing_assessment_score'
  | 'unresolved_assessment_attendance'
  | 'duplicate_attendance_sources';

export interface FacultyPeriodIncompleteItem {
  categoryId?: number;
  name?: string;
  sourceKind?: GradingSourceKindEnum | string;
  reason: PeriodIncompleteReason;
  sessions?: Array<{
    sessionId: string;
    sessionDate: string;
    sessionCode: string;
    status?: string;
    sessionStatus?: string;
  }>;
  assessmentId?: string;
  categoryIds?: number[];
}

export interface FacultyPeriodCategoryDetail {
  categoryId: number;
  name: string;
  sourceKind: GradingSourceKindEnum;
  earnedPoints: number;
  possiblePoints: number;
  ratio: number;
  weight: number;
  contribution: number;
  sessions?: Array<{
    sessionId: string;
    sessionDate: string;
    sessionCode: string;
    status: string;
    sessionStatus: string;
  }>;
}

/** One assessment's computation steps for the Full Matrix "Show computation" columns. */
export interface FacultyAssessmentStep {
  assessmentId: string;
  categoryId: number;
  rawPercentage: number | null;
  transmuted: boolean;
  effectivePercentage: number | null;
  attendanceStatus: 'present' | 'late' | 'excused' | 'absent' | 'unresolved' | null;
}

export interface FacultyPeriodBreakdown {
  period: GradingPeriodEnum;
  /** Absent on results saved before this field existed. */
  assessmentSteps?: FacultyAssessmentStep[];
  status: 'computed' | 'incomplete';
  percentage: number | null;
  /** Value before the whole-percent rounding, for the grade hover steps. */
  rawPercentage?: number | null;
  categories: FacultyPeriodCategoryDetail[];
  incomplete: FacultyPeriodIncompleteItem[];
  attendanceDateRange: FacultyAttendanceDateRange;
  components?: {
    lecture: FacultyPeriodComponentBreakdown;
    laboratory: FacultyPeriodComponentBreakdown;
  };
}

export interface FacultyPeriodComponentBreakdown {
  component: GradingComponentEnum;
  status: 'computed' | 'incomplete';
  percentage: number | null;
  categories: FacultyPeriodCategoryDetail[];
  incomplete: FacultyPeriodIncompleteItem[];
}

export interface FacultyPeriodModeComputedResult {
  status: 'computed';
  enrollmentId: string;
  studentId: string;
  percentage: number;
  gwa: number;
  retentionState: string;
  periods: {
    midterm: FacultyPeriodBreakdown;
    final: FacultyPeriodBreakdown;
  };
  breakdown: {
    calculationMode: 'authoritative_periods';
    termRatio: FacultyTermRatio;
    periods: {
      midterm: FacultyPeriodBreakdown;
      final: FacultyPeriodBreakdown;
    };
    retentionThreshold: number;
    percentage?: number;
    gwa?: number;
    retentionState?: string;
  };
}

export interface FacultyPeriodModeIncompleteResult {
  status: 'incomplete_period';
  enrollmentId: string;
  studentId: string;
  periods: {
    midterm: FacultyPeriodBreakdown;
    final: FacultyPeriodBreakdown;
  };
  breakdown: {
    calculationMode: 'authoritative_periods';
    termRatio: FacultyTermRatio;
    periods: {
      midterm: FacultyPeriodBreakdown;
      final: FacultyPeriodBreakdown;
    };
    retentionThreshold: number;
  };
  previouslyPersisted: boolean;
  previousPercentage: number | null;
  previousGwa: number | null;
}

export interface FacultyLegacyComputedResult {
  status: 'computed';
  enrollmentId: string;
  studentId: string;
  percentage: number;
  gwa: number;
  retentionState: string;
  breakdown: {
    calculationMode: 'authoritative_categories' | 'raw_points';
    categories?: Array<{
      categoryId: number;
      name: string;
      earnedPoints: number;
      possiblePoints: number;
      ratio: number;
      weight: number;
      contribution: number;
    }>;
    retentionThreshold: number;
  };
}

export interface FacultyLegacyIncompleteAttendanceResult {
  status: 'incomplete_attendance';
  enrollmentId: string;
  studentId: string;
  missingAssessments: Array<{
    assessmentId: string;
    attendanceSessionDate: string;
    attendanceSessionCode: string;
  }>;
}

/** The course has no saved grade weights, so the class cannot be graded yet. */
export interface FacultyWeightsRequiredResult {
  status: 'weights_required';
  enrollmentId: string | number;
  studentId?: string | number;
  message: string;
  periods?: undefined;
}

export type FacultyGradeComputeResult =
  | FacultyPeriodModeComputedResult
  | FacultyPeriodModeIncompleteResult
  | FacultyLegacyComputedResult
  | FacultyLegacyIncompleteAttendanceResult
  | FacultyWeightsRequiredResult;

export interface FacultyComputeGradesResponse {
  status: string;
  message: string;
  results: FacultyGradeComputeResult[];
}

export function isPeriodComputeResult(
  result: FacultyGradeComputeResult
): result is FacultyPeriodModeComputedResult | FacultyPeriodModeIncompleteResult {
  return result.status === 'incomplete_period' || (result.status === 'computed' && 'periods' in result);
}

export function getFacultyGradingConfigApi(params: {
  courseId: number | string;
  semester: string;
  schoolYear: string;
}): Promise<FacultyGradingConfigGetResponse> {
  const query = new URLSearchParams({
    courseId: String(params.courseId),
    semester: params.semester,
    schoolYear: params.schoolYear,
  });
  return request<FacultyGradingConfigGetResponse>('GET', `/faculty/grading-config?${query.toString()}`);
}

export function saveFacultyGradingConfigApi(
  payload: FacultyGradingConfigSavePayload
): Promise<FacultyGradingConfigSaveResponse> {
  return request<FacultyGradingConfigSaveResponse>('PUT', '/faculty/grading-config', payload);
}

// RFC 6238 TOTP Helpers & Per-User Secret Generation
export { base32Decode, generateBase32Secret, computeTotpCode, verifyTotpCode } from '../utils/totp.ts';

// --- Authoritative Student Biometric & Attendance APIs ---

export function getStudentBiometricProfile(): Promise<StudentBiometricProfile> {
  return request<StudentBiometricProfile>('GET', '/student/biometric/profile');
}

export function updateStudentBiometricConsent(payload: BiometricConsentPayload): Promise<BiometricConsentResponse> {
  return request<BiometricConsentResponse>('PUT', '/student/biometric/consent', payload);
}

export function createBiometricLivenessChallenge(payload: LivenessChallengeRequest): Promise<LivenessChallengeResponse> {
  return request<LivenessChallengeResponse>('POST', '/student/biometric/liveness/challenge', payload);
}

export function requestBiometricLivenessGuidance(formData: FormData, signal?: AbortSignal): Promise<LivenessGuidanceResponse> {
  return request<LivenessGuidanceResponse>('POST', '/student/biometric/liveness/guidance', formData, undefined, 5000, signal);
}

export function submitBiometricEnrollment(formData: FormData, signal?: AbortSignal): Promise<BiometricEnrollmentResponse> {
  return request<BiometricEnrollmentResponse>('POST', '/student/biometric/enrollment', formData, undefined, 120000, signal);
}

export function revokeStudentBiometricProfile(): Promise<BiometricRevocationResponse> {
  return request<BiometricRevocationResponse>('DELETE', '/student/biometric/profile');
}

export function submitStudentBiometricRevokeRequest(
  reason: string
): Promise<{ status: string; request: PendingBiometricRevokeRequest; biometric: StudentBiometricProfile }> {
  return request<{ status: string; request: PendingBiometricRevokeRequest; biometric: StudentBiometricProfile }>(
    'POST',
    '/student/biometrics/revoke-request',
    { reason }
  );
}

export function cancelStudentBiometricRevokeRequest(): Promise<{ status: string; biometric: StudentBiometricProfile }> {
  return request<{ status: string; biometric: StudentBiometricProfile }>(
    'DELETE',
    '/student/biometrics/revoke-request'
  );
}

export async function getStudentActiveAttendanceSessions(): Promise<StudentActiveSessionsResponse> {
  const raw = await request<unknown>('GET', '/student/attendance/sessions/active');
  if (Array.isArray(raw)) {
    return { sessions: raw.map(normalizeStudentActiveSession) };
  }
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj.sessions)) {
      return { sessions: obj.sessions.map(normalizeStudentActiveSession) };
    }
    if (Array.isArray(obj.data)) {
      return { sessions: obj.data.map(normalizeStudentActiveSession) };
    }
  }
  return { sessions: [] };
}

export interface StudentUpcomingSession extends StudentActiveSession {
  sessionDate: string;
  classEndTime: string | null;
  captureStatus: string | null;
  classEndNextDay?: boolean;
  presentCutoffNextDay?: boolean;
  lateCutoffNextDay?: boolean;
}

export interface StudentUpcomingSessionsResponse {
  sessions: StudentUpcomingSession[];
  serverNow: string;
  timezone: string;
  range: 'week' | 'all';
}

export async function getStudentUpcomingAttendanceSessions(
  range: 'week' | 'all' = 'week'
): Promise<StudentUpcomingSessionsResponse> {
  const raw = await request<unknown>('GET', `/student/attendance/sessions/upcoming?range=${range}`);
  const obj = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const rows = Array.isArray(obj.sessions) ? obj.sessions : [];
  return {
    sessions: rows.map((value): StudentUpcomingSession => {
      const row = value && typeof value === 'object' ? value as Record<string, unknown> : {};
      return {
        ...normalizeStudentActiveSession(value),
        sessionDate: typeof row.sessionDate === 'string' ? row.sessionDate : '',
        classEndTime: typeof row.classEndTime === 'string' ? row.classEndTime : null,
        captureStatus: typeof row.captureStatus === 'string' ? row.captureStatus : null,
        classEndNextDay: typeof row.classEndNextDay === 'boolean' ? row.classEndNextDay : undefined,
        presentCutoffNextDay: typeof row.presentCutoffNextDay === 'boolean' ? row.presentCutoffNextDay : undefined,
        lateCutoffNextDay: typeof row.lateCutoffNextDay === 'boolean' ? row.lateCutoffNextDay : undefined,
      };
    }),
    serverNow: typeof obj.serverNow === 'string' ? obj.serverNow : new Date().toISOString(),
    timezone: typeof obj.timezone === 'string' ? obj.timezone : 'Asia/Manila',
    range: obj.range === 'all' ? 'all' : 'week',
  };
}

export function submitBiometricAttendance(formData: FormData, signal?: AbortSignal): Promise<BiometricAttendanceResponse> {
  return request<BiometricAttendanceResponse>('POST', '/student/attendance/biometric', formData, undefined, 120000, signal);
}

export interface StudentLocationCheckResponse {
  status: 'ok';
  geofenceEnabled: boolean;
  result: 'not_required' | 'inside' | 'outside' | 'imprecise';
  distanceMeters: number | null;
  radiusMeters: number | null;
  accuracyMeters: number | null;
  accuracyLimitMeters: number | null;
}

/** Pre-capture location check (ATT-002); the server stores nothing. */
export function checkStudentAttendanceLocation(
  payload: { sessionId: number; latitude: number; longitude: number; accuracy: number },
  signal?: AbortSignal,
): Promise<StudentLocationCheckResponse> {
  return request<StudentLocationCheckResponse>('POST', '/student/attendance/location-check', payload, undefined, 15000, signal);
}

export async function getStudentAttendanceLogs(params?: {
  courseCode?: string;
  status?: string;
  page?: number;
  limit?: number;
}): Promise<StudentAttendanceLogsResponse> {
  const query = new URLSearchParams();
  if (params?.courseCode && params.courseCode !== 'all') query.set('courseCode', params.courseCode);
  if (params?.status && params.status !== 'all') query.set('status', params.status);
  if (params?.page) query.set('page', String(params.page));
  if (params?.limit) query.set('limit', String(params.limit));
  const qs = query.toString() ? `?${query.toString()}` : '';
  const raw = await request<unknown>('GET', `/student/attendance/logs${qs}`);
  if (Array.isArray(raw)) {
    const records = raw.map(normalizeStudentAttendanceLogRecord);
    return { records, total: records.length };
  }
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    const source = Array.isArray(obj.records)
      ? obj.records
      : Array.isArray(obj.logs)
        ? obj.logs
        : Array.isArray(obj.data)
          ? obj.data
          : null;
    if (source) {
      const records = source.map(normalizeStudentAttendanceLogRecord);
      return {
        records,
        total: typeof obj.total === 'number' ? obj.total : records.length,
      };
    }
  }
  return { records: [], total: 0 };
}

/** Save the signed-in user's own appearance preference (any role). */
export function updateThemePreferenceApi(theme: 'light' | 'dark'): Promise<{ status: string; theme: 'light' | 'dark' }> {
  return request('POST', '/auth/theme', { theme });
}

export function changePasswordApi(data: PasswordChangePayload): Promise<PasswordChangeResponse> {
  return request<PasswordChangeResponse>('POST', '/auth/password/change', {
    current_password: data.currentPassword,
    new_password: data.newPassword,
    confirm_password: data.confirmPassword,
  });
}

// --- Authoritative Student Academic APIs ---
export function getStudentAcademicDashboardApi(schoolYear?: string): Promise<StudentAcademicDashboardResponse & SchoolYearScope> {
  return request<StudentAcademicDashboardResponse & SchoolYearScope>('GET', `/student/dashboard${schoolYearQuery(schoolYear)}`);
}

export function getStudentAcademicProfileApi(): Promise<StudentAcademicProfileResponse> {
  return request<StudentAcademicProfileResponse>('GET', '/student/profile');
}

export function updateStudentProfileApi(data: OwnProfileNameChangePayload): Promise<OwnProfileNameChangeResponse> {
  return updateOwnProfileNameApi('/student/profile', data);
}

export function getStudentAcademicClassesApi(): Promise<StudentAcademicClassesResponse> {
  return request<StudentAcademicClassesResponse>('GET', '/student/classes');
}

export function getStudentAcademicRetentionApi(): Promise<StudentAcademicRetentionResponse> {
  return request<StudentAcademicRetentionResponse>('GET', '/student/retention');
}

// --- Authoritative Notifications APIs ---
export function getNotificationsApi(params?: {
  limit?: number;
  unreadOnly?: boolean;
}): Promise<NotificationsResponse> {
  const query = new URLSearchParams();
  if (params?.limit) query.set('limit', String(params.limit));
  if (params?.unreadOnly !== undefined) query.set('unreadOnly', String(params.unreadOnly));
  const qs = query.toString();
  return request<NotificationsResponse>('GET', `/notifications${qs ? `?${qs}` : ''}`);
}

export function markNotificationReadApi(notificationId: number | string): Promise<{ status: string }> {
  return request<{ status: string }>('POST', `/notifications/${encodeURIComponent(String(notificationId))}/read`);
}

export function markAllNotificationsReadApi(): Promise<{ status: string; updatedCount: number }> {
  return request<{ status: string; updatedCount: number }>('POST', '/notifications/read-all');
}

export type AcademicTerm = {
  id: number | null;
  schoolYear: string;
  semester: '1ST' | '2ND' | 'Summer';
  startDate: string | null;
  endDate: string | null;
  /** GRD-004: null means the end date + 14 days. */
  gradeDeadline?: string | null;
  classCount: number;
};
export type AcademicTermInput = {
  id?: number;
  schoolYear: string;
  semester: AcademicTerm['semester'];
  startDate: string;
  endDate: string;
  gradeDeadline?: string | null;
  confirmedExpiringEnrollments?: number;
};
export type AcademicTermSaveResult = { status: string; confirmationRequired: boolean; expiringEnrollments?: number; id?: number };
export function getAcademicTermsApi(): Promise<{ status: string; currentSchoolYear: string; today: string; terms: AcademicTerm[] }> {
  return request('GET', '/admin/academic-terms');
}
export function saveAcademicTermApi(data: AcademicTermInput, preview = false): Promise<AcademicTermSaveResult> {
  return request('POST', preview ? '/admin/academic-terms/preview' : '/admin/academic-terms', data);
}
export function deleteAcademicTermApi(id: number): Promise<{ status: string }> {
  return request('POST', '/admin/academic-terms/delete', { id });
}
export function copyAcademicTermsApi(): Promise<{ status: string; schoolYear: string; created: number }> {
  return request('POST', '/admin/academic-terms/copy', {});
}

// ROOM-001 Dean-managed rooms.
export type RoomUsage = { classes: number; meetings: number; scheduledSessions: number };
export type RoomRecord = {
  roomId: number;
  name: string;
  categoryId: number;
  group: string; // category name
  latitude: number | null;
  longitude: number | null;
  radiusMeters: number | null;
  status: 'active' | 'retired';
  usage: RoomUsage;
  inUse: boolean;
  deletable: boolean;
};
export type RoomCategory = { categoryId: number; name: string; status: 'active' | 'retired'; roomCount: number; activeRoomCount: number };
export type RoomInput = { name: string; categoryId: number; latitude?: number | null; longitude?: number | null; radiusMeters?: number | null };
export type RoomOption = Pick<RoomRecord, 'name' | 'group' | 'status' | 'latitude' | 'longitude' | 'radiusMeters'>;
export function getAdminRoomsApi(): Promise<{ status: string; rooms: RoomRecord[]; categories: RoomCategory[] }> {
  return request('GET', '/admin/rooms');
}
export function createRoomApi(data: RoomInput): Promise<{ room: RoomRecord }> {
  return request('POST', '/admin/rooms', data);
}
export function updateRoomApi(data: Partial<RoomInput> & { roomId: number; confirmRename?: boolean }): Promise<{ room: RoomRecord; renamed?: RoomUsage }> {
  return request('POST', '/admin/rooms/update', data);
}
export function retireRoomApi(roomId: number): Promise<{ room: RoomRecord }> {
  return request('POST', '/admin/rooms/retire', { roomId });
}
export function restoreRoomApi(roomId: number): Promise<{ room: RoomRecord }> {
  return request('POST', '/admin/rooms/restore', { roomId });
}
export function deleteRoomApi(roomId: number): Promise<{ status: string }> {
  return request('POST', '/admin/rooms/delete', { roomId });
}
export function createRoomCategoryApi(name: string): Promise<{ category: RoomCategory }> {
  return request('POST', '/admin/room-categories', { name });
}
export function renameRoomCategoryApi(categoryId: number, name: string): Promise<{ category: RoomCategory }> {
  return request('POST', '/admin/room-categories/update', { categoryId, name });
}
export function retireRoomCategoryApi(categoryId: number): Promise<{ category: RoomCategory }> {
  return request('POST', '/admin/room-categories/retire', { categoryId });
}
export function restoreRoomCategoryApi(categoryId: number): Promise<{ category: RoomCategory }> {
  return request('POST', '/admin/room-categories/restore', { categoryId });
}
export function deleteRoomCategoryApi(categoryId: number): Promise<{ status: string }> {
  return request('POST', '/admin/room-categories/delete', { categoryId });
}
// ADM-001 Superadmin mode: Course Catalog and People & Accounts (Dean only).
export type CatalogCourse = {
  id: number; courseCode: string; name: string; units: number; lectureUnits: number | null; labUnits: number | null;
  status: 'active' | 'retired'; retiredAt: string | null; classCount: number; currentClassCount: number;
};
export type CourseUpdateInput = { id: number; courseCode: string; name: string; lectureUnits: number; labUnits: number; reason?: string };
export function getAdminCoursesApi(status: 'active' | 'retired' | 'all' = 'all', q = ''): Promise<{ status: string; courses: CatalogCourse[] }> {
  return request('GET', `/admin/courses?status=${status}${q ? `&q=${encodeURIComponent(q)}` : ''}`);
}
export function updateCourseApi(data: CourseUpdateInput): Promise<{ course: CatalogCourse }> {
  return request('POST', '/admin/courses/update', data);
}
export function retireCourseApi(id: number, reason?: string): Promise<{ course: CatalogCourse }> {
  return request('POST', '/admin/courses/retire', { id, reason });
}
export function restoreCourseApi(id: number): Promise<{ course: CatalogCourse }> {
  return request('POST', '/admin/courses/restore', { id });
}
export type PersonClass = { csId: number; label: string; schoolYear: string; current: boolean };
export type AdminPerson = {
  userId: number | null; name: string; email: string; kind: 'faculty' | 'student'; status: 'active' | 'deactivated' | 'invited' | 'not_invited'; isDean?: boolean;
  invitation?: { sentAt: string | null; expiresAt: string | null; expired: boolean }; faceEnrolled?: boolean; studentId?: number;
  disabledAt: string | null; twoFactor: boolean; lastActivityAt: string | null;
  classes?: PersonClass[]; studentNo?: string; yearLevel?: number | null; enrolledClasses?: PersonClass[];
  nameParts?: { prefix: string | null; firstName: string | null; middleName: string | null; lastName: string | null; suffix: string | null };
};
// Filters run on the server so the total and every page agree. classes is Faculty-only; secretary and face are Student-only.
export type AdminPeopleFilters = {
  courseId?: number; classId?: number; twoFactor?: 'on' | 'off'; activity?: 'never' | 'inactive30'; classes?: 'current' | 'none'; secretary?: boolean; face?: 'enrolled' | 'not_enrolled';
  yearLevel?: number; invitation?: 'expired'; sort?: 'name' | 'studentNo' | 'lastActivity' | 'classes'; dir?: 'asc' | 'desc';
};
/** 13.9 DS (contract 4.3): the Superadmin hands the Dean role to an active Faculty member. */
export function transferDeanApi(toUserId: number, oldDean: 'faculty' | 'deactivate', reason: string): Promise<{ status: string }> {
  return request('POST', '/admin/people/transfer-dean', { toUserId, oldDean, reason });
}
export type AssociateDeanHandoverState = {
  associateDean: { userId: number; name: string; email: string; status: 'active' | 'deactivated' | 'invited' } | null;
  candidates: Array<{ userId: number; name: string; firstName: string | null; middleName: string | null; lastName: string | null; suffix: string | null }>;
  termInProgress: boolean;
  activeTermLabel: string | null;
};
export function getAssociateDeanHandoverStateApi(): Promise<AssociateDeanHandoverState> {
  return request('GET', '/admin/associate-dean');
}
export function transferAssociateDeanApi(toUserId: number, oldAssociateDean: 'faculty' | 'deactivate', reason: string): Promise<{ status: string; message: string; associateDean: { userId: number; name: string; email: string; status: string } }> {
  return request('POST', '/admin/associate-dean/handover', { toUserId, oldAssociateDean, reason });
}

export function getAdminPeopleApi(params: { kind: 'faculty' | 'student'; status?: 'active' | 'deactivated' | 'invited' | 'not_invited' | 'all'; q?: string; page?: number } & AdminPeopleFilters): Promise<{ status: string; people: AdminPerson[]; total: number; page: number; pageSize: number }> {
  const search = new URLSearchParams({ kind: params.kind, status: params.status ?? 'all', page: String(params.page ?? 1) });
  if (params.q) search.set('q', params.q);
  for (const key of ['twoFactor', 'activity', 'classes', 'face'] as const) if (params[key]) search.set(key, params[key] as string);
  if (params.secretary) search.set('secretary', '1');
  for (const key of ['courseId', 'classId', 'yearLevel'] as const) if (params[key]) search.set(key, String(params[key]));
  for (const key of ['invitation', 'sort', 'dir'] as const) if (params[key]) search.set(key, params[key] as string);
  return request('GET', `/admin/people?${search.toString()}`);
}
export function deactivatePersonApi(userId: number, reason?: string): Promise<{ person: AdminPerson }> {
  return request('POST', '/admin/people/deactivate', { userId, reason });
}
export function reactivatePersonApi(userId: number): Promise<{ person: AdminPerson }> {
  return request('POST', '/admin/people/reactivate', { userId });
}
export type PeopleFilterOptions = { status?: string; yearLevels?: number[]; courses: Array<{ id: number; courseCode: string; name: string }>; classes: Array<{ csId: number; label: string; courseId: number }> };
export function getAdminPeopleFiltersApi(): Promise<PeopleFilterOptions> {
  return request('GET', '/admin/people/filters');
}
// Superadmin Classes (docs/contracts/superadmin-classes.md): every Faculty member's classes, read-only, plus Change Faculty.
export type AdminClassRow = {
  csId: number; courseId?: number; courseCode: string; courseTitle: string; section: string; block?: string | null; schoolYear: string; semester: string; yearLevel: number;
  lectureUnits?: number | null; labUnits?: number | null;
  faculty: { userId: number; name: string }; schedule: Array<{ day: string; start: string; end: string }>; meetings?: ClassMeeting[]; rooms: { lecture: string | null; laboratory: string | null };
  studentCount: number; secretary: { name: string } | null; archiveReason: 'finished' | 'cancelled' | 'mistake' | 'completed' | null; archivedAt: string | null;
  gradesSubmitted?: boolean;
  current: boolean; canChangeFaculty: boolean;
};
export type AdminClassRosterStudent = { studentNo: string; name: string; firstName?: string | null; middleName?: string | null; lastName?: string | null; suffix?: string | null; email: string; yearLevel: number; status: string };
export type AdminCatalogCourse = {
  courseId: number;
  courseCode: string;
  title: string;
  lectureUnits: number | null;
  labUnits: number | null;
  yearLevel: number;
  semester: string;
};
export type AdminClassFilters = {
  schoolYears: string[]; currentSchoolYear: string; courses: Array<{ courseId: number; courseCode: string; title: string }>;
  catalogCourses?: AdminCatalogCourse[];
  academicTerms?: AcademicTerm[];
  faculty: Array<{ userId: number; name: string; status: string; firstName?: string | null; middleName?: string | null; lastName?: string | null; suffix?: string | null }>;
};
export function getAdminClassesApi(params: { view?: 'active' | 'archived'; schoolYear?: string; semester?: string; courseId?: number; facultyId?: number; q?: string; page?: number }): Promise<{ classes: AdminClassRow[]; total: number; page: number; pageSize: number; counts: { active: number; archived: number } }> {
  const search = new URLSearchParams({ view: params.view ?? 'active', page: String(params.page ?? 1) });
  if (params.q) search.set('q', params.q);
  for (const key of ['schoolYear', 'semester'] as const) if (params[key]) search.set(key, params[key] as string);
  for (const key of ['courseId', 'facultyId'] as const) if (params[key]) search.set(key, String(params[key]));
  return request('GET', `/admin/classes?${search.toString()}`);
}
export function getAdminClassFiltersApi(): Promise<AdminClassFilters> {
  return request('GET', '/admin/classes/filters');
}
export type AdminClassNewStudentInput = {
  studentNumber: string;
  prefix?: string;
  firstName: string;
  middleName?: string;
  lastName: string;
  suffix?: string;
  email: string;
  yearLevel: number;
  contact?: string;
  sex?: 'M' | 'F' | 'Other';
};
export function createAdminClassApi(data: {
  facultyUserId: number;
  csName: string;
  courseId?: number;
  courseCode?: string;
  courseName?: string;
  academicTermId: number;
  yearLevel: number;
  block?: string;
  lecRoom?: string;
  labRoom?: string;
  lectureUnits?: number | null;
  labUnits?: number | null;
  meetings?: ClassMeeting[];
  studentIds?: number[];
  newStudents?: AdminClassNewStudentInput[];
  sendInvitations?: boolean;
  confirmOverlap?: boolean;
  confirmScheduleOverlap?: boolean;
}): Promise<{ status: string; message: string; csId: number; enrolledCount: number; createdStudentsCount: number; invitedCount: number; class: AdminClassRow }> {
  return request('POST', '/admin/classes', data);
}
export function getAdminClassDetailApi(csId: number): Promise<{ class: AdminClassRow; roster: AdminClassRosterStudent[] }> {
  return request('GET', `/admin/classes/detail?csId=${csId}`);
}
export function changeClassFacultyApi(csId: number, toUserId: number, reason: string): Promise<{ status: string; message: string; class: AdminClassRow }> {
  return request('POST', '/admin/classes/change-faculty', { csId, toUserId, reason });
}
export function updateAdminClassApi(data: {
  csId: number;
  csName?: string;
  courseId?: number;
  courseCode?: string;
  courseName?: string;
  block?: string;
  yearLevel?: number;
  lecRoom?: string;
  labRoom?: string;
  lectureUnits?: number | null;
  labUnits?: number | null;
  meetings?: ClassMeeting[];
  confirmOverlap?: boolean;
  confirmAutoSessions?: boolean;
}): Promise<{ status: string; message: string; csId: number; class: AdminClassRow }> {
  return request('POST', '/admin/classes/update', data);
}
export function archiveAdminClassApi(csId: number, reason: 'finished' | 'cancelled' | 'mistake'): Promise<{ status: string; message: string; archiveReason: string; archivedAt: string; class: AdminClassRow }> {
  return request('POST', '/admin/classes/archive', { csId, reason });
}
export function restoreAdminClassApi(csId: number): Promise<{ status: string; message: string; class: AdminClassRow }> {
  return request('POST', '/admin/classes/restore', { csId });
}
export type FaceFlag = {
  flagId: number; kind: 'F1' | 'F2' | 'F3'; status: 'open' | 'dismissed' | 'revoked';
  student: { studentId: number; userId: number; name: string; studentNo: string };
  classes: Array<{ csId: number; label: string; current: boolean }>;
  detail: {
    withdrawnAt?: string;
    enrolledAt?: string;
    attemptedAt?: string;
    approvedCount?: number;
    schoolYear?: string;
    semester?: string;
    latestApprovedAt?: string;
  };
  createdAt: string; updatedAt: string; closedAt: string | null; closedBy: { name: string } | null; closedNote: string | null;
};
export function getAdminFaceFlagsApi(params: { status?: 'open' | 'dismissed' | 'revoked' | 'all'; kind?: 'F1' | 'F2' | 'F3'; q?: string; courseId?: number; classId?: number; page?: number }): Promise<{ status: string; flags: FaceFlag[]; total: number; page: number; pageSize: number; openCount?: number }> {
  const search = new URLSearchParams({ status: params.status ?? 'open', page: String(params.page ?? 1) });
  if (params.kind) search.set('kind', params.kind);
  if (params.q) search.set('q', params.q);
  for (const key of ['courseId', 'classId'] as const) if (params[key]) search.set(key, String(params[key]));
  return request('GET', `/admin/face-flags?${search.toString()}`);
}
export function dismissFaceFlagApi(flagId: number, note: string): Promise<{ flag: FaceFlag }> {
  return request('POST', '/admin/face-flags/dismiss', { flagId, note });
}
export type FaceRevokeRequestStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';
export type FaceRevokeRequest = {
  requestId: number;
  status: FaceRevokeRequestStatus;
  reason: string;
  reviewNote: string | null;
  schoolYear: string;
  semester: string;
  createdAt: string;
  reviewedAt: string | null;
  cancelledAt: string | null;
  reviewedBy: { name: string } | null;
  student: { studentId: number; userId: number; name: string; studentNo: string };
  classes: Array<{ csId: number; label: string; current: boolean }>;
  approvedThisTermCount: number;
};
export function getAdminFaceRevokeRequestsApi(params: { status?: FaceRevokeRequestStatus | 'all'; q?: string; courseId?: number; classId?: number; page?: number }): Promise<{ status: string; requests: FaceRevokeRequest[]; total: number; page: number; pageSize: number; pendingCount: number }> {
  const search = new URLSearchParams({ status: params.status ?? 'pending', page: String(params.page ?? 1) });
  if (params.q) search.set('q', params.q);
  for (const key of ['courseId', 'classId'] as const) if (params[key]) search.set(key, String(params[key]));
  return request('GET', `/admin/face-revoke-requests?${search.toString()}`);
}
export function approveFaceRevokeRequestApi(requestId: number, note?: string): Promise<{ status: string; request: FaceRevokeRequest; flagged: boolean }> {
  const body: { requestId: number; note?: string } = { requestId };
  if (note !== undefined && note.trim() !== '') body.note = note.trim();
  return request('POST', '/admin/face-revoke-requests/approve', body);
}
export function rejectFaceRevokeRequestApi(requestId: number, note: string): Promise<{ status: string; request: FaceRevokeRequest }> {
  return request('POST', '/admin/face-revoke-requests/reject', { requestId, note });
}
export type AdminOverview = {
  attention: {
    expiredInvitations: { faculty: number; students: number };
    facultyWithoutClasses: number;
    inactive30: { faculty: number; students: number };
    nextTermMissing: boolean;
    faceRevokeRequestsPending?: number;
  };
  accounts: { faculty: { active: number; invited: number; deactivated: number }; students: { active: number; invited: number; deactivated: number } };
  signIns: Array<{ weekStart: string; faculty: number; students: number }>;
  security: { twoFactor: { faculty: { on: number; total: number }; students: { on: number; total: number } }; failedSignIns: Array<{ day: string; count: number }> };
  yearLevels: Array<{ yearLevel: number; students: number }>;
  sectionsByCourse: Array<{ courseCode: string; sections: number }>;
  faceFlagsOpen: number;
  faceRevokeRequestsPending?: number;
  setup: { currentTerm: { semester: string; schoolYear: string; endDate: string | null } | null; courses: { active: number; retired: number }; rooms: { active: number; retired: number } };
  recentAuditEvents: AuditEntry[];
};
export function getAdminOverviewApi(): Promise<AdminOverview> {
  return request('GET', '/admin/overview');
}
export function signOutPersonApi(userId: number, reason?: string): Promise<{ person: AdminPerson }> {
  return request('POST', '/admin/people/sign-out', { userId, reason });
}
export function resetPersonTwoFactorApi(userId: number, reason?: string): Promise<{ person: AdminPerson }> {
  return request('POST', '/admin/people/reset-2fa', { userId, reason });
}
export function editPersonNameApi(userId: number, name: { prefix: string; firstName: string; middleName: string; lastName: string; suffix: string }, reason: string): Promise<{ person: AdminPerson }> {
  return request('POST', '/admin/people/name', { userId, name, reason });
}
export function movePersonEmailApi(userId: number, newEmail: string, reason: string): Promise<{ person: AdminPerson }> {
  return request('POST', '/admin/people/move-email', { userId, newEmail, reason, idChecked: true });
}
export function resendInvitationApi(userId: number): Promise<{ person: AdminPerson; delivery: 'Sent' | 'Failed' }> {
  return request('POST', '/admin/people/invitation/resend', { userId });
}
export function revokeInvitationApi(userId: number): Promise<{ person: null }> {
  return request('POST', '/admin/people/invitation/revoke', { userId });
}
export function createAdminStudentApi(data: {
  studentNumber: string;
  prefix?: string;
  firstName: string;
  middleName?: string;
  lastName: string;
  suffix?: string;
  email: string;
  yearLevel: number;
  contact?: string;
  sex?: string;
  sendInvitation?: boolean;
}, auditBatchId?: string): Promise<{ status: string; person: AdminPerson; delivery?: 'Sent' | 'Failed' }> {
  return request('POST', '/admin/people/students', data, undefined, 15000, undefined, false, auditBatchId);
}
export function updateAdminStudentApi(data: {
  studentId: number;
  studentNumber?: string;
  prefix?: string;
  firstName?: string;
  middleName?: string;
  lastName?: string;
  suffix?: string;
  email?: string;
  yearLevel?: number;
  reason?: string;
  resendInvitation?: boolean;
}): Promise<{ status: string; person: AdminPerson; delivery?: 'Sent' | 'Failed' }> {
  return request('POST', '/admin/people/students/update', data);
}
export function inviteAdminStudentsApi(studentIds: number[]): Promise<{ status: string; people: AdminPerson[]; invited: number; sent: number; failed: number; delivery: 'Sent' | 'Failed' | 'Partial' }> {
  return request('POST', '/admin/people/students/invite', { studentIds });
}

export function getRoomsApi(): Promise<{ status: string; rooms: RoomOption[] }> {
  return request('GET', '/rooms');
}
