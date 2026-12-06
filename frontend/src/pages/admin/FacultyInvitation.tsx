import { filterPersonNameInput, personNameFieldError, preventInvalidPersonNameKey, type PersonNamePartKey } from '../../utils/personNameValidation';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Edit3,
  Eye,
  Mail,
  RefreshCw,
  Search,
  Send,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import { Card, CardHeader, CardTitle } from '../../components/Card';
import { Modal } from '../../components/Modal';
import { showFeedback } from '../../components/FeedbackCenter';
import { formatManilaWhen } from '../../services/auditService';
import { sheetName } from '../../utils/officialGradeSheetExport';
import { SortableHeader, ariaSort, comparePersonNames, compareValues } from '../../components/SortableHeader';
import type { SortState } from '../../components/SortableHeader';
import { EmailHistoryTable } from '../../components/email/EmailHistoryTable';
import { actionsForInvitation, type EmailAction } from '../../components/email/emailHistory';
import { useRuntimeConfig } from '../../context/RuntimeConfigContext';
import { validateBicolUEmail } from '../../services/authService';
import {
  createFacultyInvitation,
  type FacultyInvitation as FacultyInvitationRecord,
  getAdminEmailLogsApi,
  getFacultyInvitations,
  reissueFacultyInvitation,
  updateFacultyInvitation,
  revokeFacultyInvitation,
} from '../../services/apiClient';

const PREFIX_OPTIONS = ['', 'Dr.', 'Prof.', 'DMD', 'Mr.', 'Ms.', 'Mrs.'];
const DEFAULT_EMAIL_DOMAIN = 'bicol-u.edu.ph';
const emailDomainError = (value: string): string => value.includes('@')
  ? validateBicolUEmail(value, [DEFAULT_EMAIL_DOMAIN]).message
  : '';
const nameFieldError = (key: PersonNamePartKey, value: string): string | null => value.trim() ? personNameFieldError(key, value) : null;

function completeInstitutionalEmail(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes('@')) return trimmed;
  return `${trimmed}@${DEFAULT_EMAIL_DOMAIN}`;
}

export const FacultyInvitation: React.FC = () => {
  const config = useRuntimeConfig();
  const allowedDomains = useMemo(() => {
    return config.allowed_email_domains;
  }, [config.allowed_email_domains]);

  const [invitations, setInvitations] = useState<FacultyInvitationRecord[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [emailActions, setEmailActions] = useState<EmailAction[]>([]);
  const [emailSearch, setEmailSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [sort, setSort] = useState<SortState<'name' | 'invited' | 'status'>>({ key: 'name', dir: 'asc' }); // surname order (spec UI-001 "Names in lists")
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  // Results show once, as a corner notice; the page banner is only for load and validation errors.
  const setNotice = (m: string) => {
    if (m) showFeedback(m, 'success');
  };

  // Creation state
  const [prefix, setPrefix] = useState('');
  const [firstName, setFirstName] = useState('');
  const [middleName, setMiddleName] = useState('');
  const [lastName, setLastName] = useState('');
  const [suffix, setSuffix] = useState('');
  const [email, setEmail] = useState('');

  // Edit modal state
  const [editingInvitation, setEditingInvitation] = useState<FacultyInvitationRecord | null>(null);
  const [editPrefix, setEditPrefix] = useState('');
  const [editFirstName, setEditFirstName] = useState('');
  const [editMiddleName, setEditMiddleName] = useState('');
  const [editLastName, setEditLastName] = useState('');
  const [editSuffix, setEditSuffix] = useState('');
  const [editFullName, setEditFullName] = useState('');
  const [editStructuredName, setEditStructuredName] = useState(false);
  const [editEmail, setEditEmail] = useState('');
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState('');

  // View modal state (read-only)
  const [viewingInvitation, setViewingInvitation] = useState<FacultyInvitationRecord | null>(null);
  const [viewSearch, setViewSearch] = useState('');

  // Revoke modal state
  const [revokingInvitation, setRevokingInvitation] = useState<FacultyInvitationRecord | null>(null);
  const [revoking, setRevoking] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await getFacultyInvitations();
      setInvitations(Array.isArray(response?.invitations) ? response.invitations : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load Faculty invitations. Reload the page.');
    } finally {
      setLoading(false);
    }
    try {
      const history = await getAdminEmailLogsApi();
      setEmailActions(Array.isArray(history?.actions) ? history.actions : []);
    } catch {
      // The invitation result stays visible if the history refresh fails.
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const filteredInvitations = useMemo(() => invitations.filter(invitation =>
    (statusFilter === 'all' || invitation.status === statusFilter)
    && (invitation.name.toLowerCase().includes(searchQuery.toLowerCase())
      || sheetName(invitation).toLowerCase().includes(searchQuery.toLowerCase())
      || invitation.email.toLowerCase().includes(searchQuery.toLowerCase()))
  ).sort((a, b) => sort.key === 'name'
    ? comparePersonNames(a, b, sort.dir)
    : compareValues(sort.key === 'status' ? a.status : a.invitedAt, sort.key === 'status' ? b.status : b.invitedAt, sort.dir)),
  [invitations, searchQuery, statusFilter, sort]);

  const emailLocalPart = email.includes('@') ? email.split('@')[0] : email;
  const editEmailLocalPart = editEmail.includes('@') ? editEmail.split('@')[0] : editEmail;

  const handleCreateInvitation = async (event: React.FormEvent) => {
    event.preventDefault();
    // The UI presents the institutional suffix by default while still
    // allowing every configured domain and complete email address.
    const cleanEmail = completeInstitutionalEmail(email);

    const cleanFirst = firstName.trim();
    const cleanLast = lastName.trim();
    if (!cleanFirst || !cleanLast) {
      setError('Enter at least a first name and a last name.');
      return;
    }

    const emailCheck = validateBicolUEmail(cleanEmail, allowedDomains);
    if (!emailCheck.isValid) {
      setError(emailCheck.message);
      return;
    }

    setSending(true);
    setError('');
    setNotice('');
    try {
      const payload = {
        prefix: prefix.trim() || undefined,
        firstName: cleanFirst,
        middleName: middleName.trim() || undefined,
        lastName: cleanLast,
        suffix: suffix.trim() || undefined,
        email: cleanEmail,
      };

      const response = await createFacultyInvitation(payload);

      setNotice(response.delivery_status === 'Sent'
        ? `Invitation sent to ${cleanEmail}.`
        : `Invitation created for ${cleanEmail}, but email delivery failed. Verify Mailpit or email settings.`);

      setPrefix('');
      setFirstName('');
      setMiddleName('');
      setLastName('');
      setSuffix('');
      setEmail('');
      await refresh();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not issue the Faculty invitation. Try again.';
      showFeedback(message, 'error');
    } finally {
      setSending(false);
    }
  };

  const openEditModal = (invitation: FacultyInvitationRecord) => {
    setEditingInvitation(invitation);
    setEditError('');
    setEditEmail(invitation.email);

    const hasStructuredName = Boolean(invitation.firstName && invitation.lastName);
    setEditStructuredName(hasStructuredName);
    setEditFullName(hasStructuredName ? '' : invitation.name);
    setEditPrefix(invitation.prefix || '');
    setEditFirstName(invitation.firstName || '');
    setEditMiddleName(invitation.middleName || '');
    setEditLastName(invitation.lastName || '');
    setEditSuffix(invitation.suffix || '');
  };

  const handleSaveEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editingInvitation) return;

    const cleanEmail = completeInstitutionalEmail(editEmail);

    const cleanFullName = editFullName.trim();
    const cleanFirst = editFirstName.trim();
    const cleanLast = editLastName.trim();
    if (editStructuredName && (!cleanFirst || !cleanLast)) {
      setEditError('Enter at least a first name and a last name.');
      return;
    }
    if (!editStructuredName && !cleanFullName) {
      setEditError('Enter the Faculty member\'s full name.');
      return;
    }

    const emailCheck = validateBicolUEmail(cleanEmail, allowedDomains);
    if (!emailCheck.isValid) {
      setEditError(emailCheck.message);
      return;
    }

    setEditSaving(true);
    setEditError('');
    try {
      const response = await updateFacultyInvitation(editStructuredName
        ? {
            id: editingInvitation.id,
            prefix: editPrefix.trim() || undefined,
            firstName: cleanFirst,
            middleName: editMiddleName.trim() || undefined,
            lastName: cleanLast,
            suffix: editSuffix.trim() || undefined,
            email: cleanEmail,
          }
        : { id: editingInvitation.id, name: cleanFullName, email: cleanEmail });

      setNotice(response.delivery_status === 'Sent'
        ? `Updated invitation sent to ${cleanEmail}. Previous tokens were revoked.`
        : `Invitation updated for ${cleanEmail}, but email delivery failed.`);
      setEditingInvitation(null);
      await refresh();
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Could not update the Faculty invitation. Try again.');
    } finally {
      setEditSaving(false);
    }
  };

  const handleConfirmRevoke = async () => {
    if (!revokingInvitation) return;
    setRevoking(true);
    setError('');
    setNotice('');
    try {
      await revokeFacultyInvitation(revokingInvitation.id);
      setNotice(`Invitation for ${revokingInvitation.name} (${revokingInvitation.email}) was revoked.`);
      setRevokingInvitation(null);
      await refresh();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not revoke the Faculty invitation. Try again.';
      showFeedback(message, 'error');
    } finally {
      setRevoking(false);
    }
  };

  const handleReissue = async (invitation: FacultyInvitationRecord) => {
    setSending(true);
    setError('');
    setNotice('');
    try {
      const response = await reissueFacultyInvitation(invitation.id);
      setNotice(response.delivery_status === 'Sent'
        ? `Invitation sent to ${invitation.email}. The Faculty invitation was reissued.`
        : `Invitation reissued for ${invitation.email}, but email delivery failed.`);
      await refresh();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not reissue the Faculty invitation. Try again.';
      showFeedback(message, 'error');
    } finally {
      setSending(false);
    }
  };

  const statusBadge = (status: string) => {
    const accepted = status === 'Accepted' || status === 'Active';
    const pending = status === 'Pending';
    const revoked = status === 'Revoked';
    const expired = status === 'Expired';
    const Icon = accepted ? CheckCircle2 : pending ? Clock : revoked ? AlertCircle : Clock;
    const style = accepted
      ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
      : pending
        ? 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300'
        : revoked
          ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300'
          : expired
            ? 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
            : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300';
    return (
      <span className={`inline-flex whitespace-nowrap items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-bold ${style}`}>
        <Icon className="h-3 w-3" />
        {status}
      </span>
    );
  };

  const invitationActions = (invitation: FacultyInvitationRecord) => (
  <div className="flex items-center justify-end gap-1.5">
    <button
      type="button"
      onClick={() => { setViewSearch(''); setViewingInvitation(invitation); }}
      className="inline-flex h-10 w-10 items-center justify-center rounded-lg bg-blue-50 text-blue-700 hover:bg-blue-100 disabled:opacity-40 dark:bg-blue-950/40 dark:text-blue-300 dark:hover:bg-blue-900/40"
      aria-label={`View invitation for ${invitation.name}`}
      title={`View invitation for ${invitation.name}`}
    >
      <Eye className="h-4 w-4" />
    </button>
    {invitation.status !== 'Accepted' && invitation.status !== 'Active' && (
      <>
        <button
          type="button"
          onClick={() => openEditModal(invitation)}
          disabled={sending}
          className="inline-flex h-10 w-10 items-center justify-center rounded-lg bg-blue-50 text-blue-700 hover:bg-blue-100 disabled:opacity-40 dark:bg-blue-950/40 dark:text-blue-300 dark:hover:bg-blue-900/40"
          aria-label={`Edit invitation for ${invitation.name}`}
          title={`Edit invitation for ${invitation.name}`}
        >
          <Edit3 className="h-4 w-4" />
        </button>
        {invitation.status === 'Pending' && (
          <button
            type="button"
            onClick={() => setRevokingInvitation(invitation)}
            disabled={sending}
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg bg-rose-50 text-rose-700 hover:bg-rose-100 disabled:opacity-40 dark:bg-rose-950/40 dark:text-rose-300 dark:hover:bg-rose-900/40"
            aria-label={`Revoke invitation for ${invitation.name}`}
            title={`Revoke invitation for ${invitation.name}`}
          >
            <Trash2 className="h-4 w-4" />
          </button>
        )}
        <button
          type="button"
          disabled={sending}
          onClick={() => void handleReissue(invitation)}
          className="inline-flex h-10 w-10 items-center justify-center rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200 disabled:opacity-40 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          aria-label={`Reissue invitation for ${invitation.name}`}
          title={`Reissue invitation for ${invitation.name}`}
        >
          <Send className="h-4 w-4" />
        </button>
      </>
    )}
  </div>
  );

  return (
    <div className="mx-auto max-w-7xl space-y-6 pb-12 animate-fade-in">

      {error && (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-700 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-300"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Creation Card with Structured Names */}
      <Card className="p-6">
        <CardHeader className="mb-4 border-b border-slate-100 p-0 pb-4 dark:border-slate-800">
          <CardTitle className="flex items-center gap-2 text-base">
            <UserPlus className="h-5 w-5 text-accent-600" />
            <span>Issue New Faculty Invitation</span>
          </CardTitle>
        </CardHeader>
        <form onSubmit={handleCreateInvitation} className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
              <label htmlFor="admin-faculty-create-prefix" className="space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300 lg:col-span-2">
                Prefix
                <select
                  id="admin-faculty-create-prefix"
                  value={prefix}
                  onChange={event => setPrefix(filterPersonNameInput('prefix', event.target.value, (event.nativeEvent as InputEvent).isComposing))} onCompositionEnd={event => setPrefix(filterPersonNameInput('prefix', event.currentTarget.value))} onKeyDown={event => preventInvalidPersonNameKey('prefix', event)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/50 px-3 py-2 text-xs font-medium dark:border-slate-700 dark:bg-slate-900"
                >
                  {PREFIX_OPTIONS.map(p => (
                    <option key={p} value={p}>{p || 'None'}</option>
                  ))}
                </select>
              </label>

              <label htmlFor="admin-faculty-create-first" className="space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300 lg:col-span-3">
                First Name *
                <input
                  id="admin-faculty-create-first" maxLength={100}
                  required
                  value={firstName}
                  onChange={event => setFirstName(filterPersonNameInput('firstName', event.target.value, (event.nativeEvent as InputEvent).isComposing))} onCompositionEnd={event => setFirstName(filterPersonNameInput('firstName', event.currentTarget.value))} onKeyDown={event => preventInvalidPersonNameKey('firstName', event)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/50 px-3 py-2 text-xs font-medium dark:border-slate-700 dark:bg-slate-900"
                  placeholder="Maria"
                />
                {nameFieldError('firstName', firstName) && <span role="alert" className="block text-[10px] font-medium normal-case text-rose-600 dark:text-rose-300">{nameFieldError('firstName', firstName)}</span>}
              </label>

              <label htmlFor="admin-faculty-create-middle" className="space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300 lg:col-span-2">
                Middle Name
                <input
                  id="admin-faculty-create-middle" maxLength={100}
                  value={middleName}
                  onChange={event => setMiddleName(filterPersonNameInput('middleName', event.target.value, (event.nativeEvent as InputEvent).isComposing))} onCompositionEnd={event => setMiddleName(filterPersonNameInput('middleName', event.currentTarget.value))} onKeyDown={event => preventInvalidPersonNameKey('middleName', event)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/50 px-3 py-2 text-xs font-medium dark:border-slate-700 dark:bg-slate-900"
                  placeholder="Clara"
                />
                {nameFieldError('middleName', middleName) && <span role="alert" className="block text-[10px] font-medium normal-case text-rose-600 dark:text-rose-300">{nameFieldError('middleName', middleName)}</span>}
              </label>

              <label htmlFor="admin-faculty-create-last" className="space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300 lg:col-span-3">
                Last Name *
                <input
                  id="admin-faculty-create-last" maxLength={100}
                  required
                  value={lastName}
                  onChange={event => setLastName(filterPersonNameInput('lastName', event.target.value, (event.nativeEvent as InputEvent).isComposing))} onCompositionEnd={event => setLastName(filterPersonNameInput('lastName', event.currentTarget.value))} onKeyDown={event => preventInvalidPersonNameKey('lastName', event)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/50 px-3 py-2 text-xs font-medium dark:border-slate-700 dark:bg-slate-900"
                  placeholder="Santos"
                />
                {nameFieldError('lastName', lastName) && <span role="alert" className="block text-[10px] font-medium normal-case text-rose-600 dark:text-rose-300">{nameFieldError('lastName', lastName)}</span>}
              </label>

              <label htmlFor="admin-faculty-create-suffix" className="space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300 lg:col-span-2">
                Suffix
                <input
                  id="admin-faculty-create-suffix" maxLength={50}
                  value={suffix}
                  onChange={event => setSuffix(filterPersonNameInput('suffix', event.target.value, (event.nativeEvent as InputEvent).isComposing))} onCompositionEnd={event => setSuffix(filterPersonNameInput('suffix', event.currentTarget.value))} onKeyDown={event => preventInvalidPersonNameKey('suffix', event)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/50 px-3 py-2 text-xs font-medium dark:border-slate-700 dark:bg-slate-900"
                  placeholder="DMD, Jr."
                />
              </label>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-end">
            <div className="space-y-1 lg:col-span-9">
              <label htmlFor="admin-faculty-create-email" className="text-xs font-bold text-slate-700 dark:text-slate-300">
                Institutional Email *
              </label>
              <div className="flex">
                <input
                  id="admin-faculty-create-email" maxLength={254}
                  required
                  type="text"
                  inputMode="email"
                  list="admin-faculty-create-email-domains"
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                  className={`min-w-0 flex-1 border border-slate-200 bg-slate-50/50 px-4 py-2.5 text-xs font-medium dark:border-slate-700 dark:bg-slate-900 ${email.includes('@') ? 'rounded-xl' : 'rounded-l-xl'}`}
                  placeholder={email.includes('@') ? `faculty@${DEFAULT_EMAIL_DOMAIN}` : 'username'}
                />
                {!email.includes('@') && (
                  <span className="flex items-center rounded-r-xl border border-l-0 border-slate-200 bg-slate-100 px-3 text-xs font-bold text-accent-700 dark:border-slate-700 dark:bg-slate-800 dark:text-accent-300">
                    @{DEFAULT_EMAIL_DOMAIN}
                  </span>
                )}
              </div>
              {emailDomainError(email) && <p role="alert" className="mt-1 text-xs font-medium text-rose-600 dark:text-rose-300">{emailDomainError(email)}</p>}
              <span className="block text-[10px] font-medium text-slate-500 dark:text-slate-400">
                Enter a local part to use @{DEFAULT_EMAIL_DOMAIN}.
              </span>
              <datalist id="admin-faculty-create-email-domains">
                {allowedDomains.map(d => (
                  <option key={d} value={emailLocalPart ? `${emailLocalPart}@${d}` : `@${d}`} />
                ))}
              </datalist>
            </div>

            <div className="lg:col-span-3 self-end pb-[18px]">
              <button
                type="submit"
                disabled={sending}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-accent-600 px-4 py-2.5 text-xs font-bold text-white shadow-md hover:bg-accent-700 active:scale-[0.99] disabled:opacity-50 cursor-pointer"
              >
                {sending ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                Send invite
              </button>
            </div>
          </div>
        </form>
      </Card>

      {/* Invitation Table */}
      <Card className="p-6">
        <CardHeader className="mb-4 flex flex-col justify-between gap-3 border-b border-slate-100 p-0 pb-4 dark:border-slate-800 sm:flex-row sm:items-center">
          <CardTitle className="flex items-center gap-2 text-base">
            <Users className="h-5 w-5 text-accent-600" />
            <span>Invitation Status</span>
          </CardTitle>
          <div className="flex flex-wrap xl:flex-nowrap gap-2">
            <select
              aria-label="Filter Faculty invitations by status"
              value={statusFilter}
              onChange={e => setStatusFilter(e.target.value)}
              className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800"
            >
              <option value="all">All statuses</option>
              <option value="Pending">Pending</option>
              <option value="Expired">Expired</option>
              <option value="Revoked">Revoked</option>
              <option value="Accepted">Accepted</option>
              <option value="Active">Active</option>
              <option value="Not invited">Not invited</option>
            </select>
            <div className="relative min-w-[10rem] flex-1 sm:w-64 sm:flex-none">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
              <input
                aria-label="Search Faculty invitations"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="Search invitations"
                className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-xs dark:border-slate-700 dark:bg-slate-800"
              />
            </div>
            <button
              type="button"
              onClick={() => void refresh()}
              disabled={loading}
              className="inline-flex h-9 items-center justify-center rounded-xl border border-slate-200 px-3 py-2 text-slate-600 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 cursor-pointer"
              aria-label="Refresh invitations"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </CardHeader>
        <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800/60">
          {loading ? (
            <p className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">Loading invitations…</p>
          ) : filteredInvitations.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">No Faculty invitations found.</p>
          ) : (
            filteredInvitations.map(invitation => (
              <div key={invitation.id} className="space-y-2 py-3.5 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <span className="font-bold text-slate-800 dark:text-slate-100">{sheetName(invitation)}</span>
                  {statusBadge(invitation.status)}
                </div>
                <div className="break-all font-mono text-slate-600 dark:text-slate-300">{invitation.email}</div>
                <div className="text-slate-500">Invited {invitation.invitedAt ? formatManilaWhen(invitation.invitedAt) : '—'}</div>
                {invitationActions(invitation)}
              </div>
            ))
          )}
        </div>
        <div className="table-pin table-pin-first hidden md:block">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 font-bold uppercase tracking-wider text-[10px]">
                <th scope="col" aria-sort={ariaSort(sort, 'name')} className="px-4 py-3"><SortableHeader label="Faculty" sortKey="name" sort={sort} onSort={setSort} /></th>
                <th className="px-4 py-3">Institutional Email</th>
                <th scope="col" aria-sort={ariaSort(sort, 'invited')} className="px-4 py-3"><SortableHeader label="Invited" sortKey="invited" first="desc" sort={sort} onSort={setSort} /></th>
                <th scope="col" aria-sort={ariaSort(sort, 'status')} className="px-4 py-3"><SortableHeader label="Status" sortKey="status" sort={sort} onSort={setSort} /></th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
              {loading ? (
                <tr><td colSpan={5} className="px-4 py-8 text-center text-slate-500 dark:text-slate-400">Loading invitations…</td></tr>
              ) : filteredInvitations.length === 0 ? (
                <tr><td colSpan={5} className="px-4 py-8 text-center text-slate-500 dark:text-slate-400">No Faculty invitations found.</td></tr>
              ) : (
                filteredInvitations.map(invitation => (
                  <tr key={invitation.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40 transition-colors">
                    <td className="px-4 py-3.5 font-bold text-slate-800 dark:text-slate-100">{sheetName(invitation)}</td>
                    <td className="px-4 py-3.5 font-mono text-slate-600 dark:text-slate-300">{invitation.email}</td>
                    <td className="px-4 py-3.5 text-slate-500 whitespace-nowrap">{invitation.invitedAt ? formatManilaWhen(invitation.invitedAt) : '—'}</td>
                    <td className="px-4 py-3.5">{statusBadge(invitation.status)}</td>
                    <td className="px-4 py-3.5 text-right">
                      {invitationActions(invitation)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Email history (view-only) */}
      <Card className="p-6">
        <CardHeader className="mb-4 flex flex-col justify-between gap-1 border-b border-slate-100 p-0 pb-4 dark:border-slate-800">
          <CardTitle className="flex items-center gap-2 text-base">
            <Mail className="h-5 w-5 text-accent-600" />
            <span>Email History</span>
          </CardTitle>
          <p className="text-xs text-slate-500">Invitation emails you sent. View-only.</p>
        </CardHeader>
        <EmailHistoryTable actions={emailActions} search={emailSearch} onSearch={setEmailSearch} />
      </Card>

      {/* Edit Invitation Modal */}
      {editingInvitation && (
        <Modal
          isOpen={true}
          onClose={() => setEditingInvitation(null)}
          title={`Edit Faculty Invitation${editingInvitation.status !== 'Pending' ? ` (${editingInvitation.status})` : ''}`}
        >
          <form onSubmit={handleSaveEdit} className="space-y-4">
            {editError && (
              <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-700 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-300">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{editError}</span>
              </div>
            )}

            {!editStructuredName ? (
              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-700 dark:text-slate-300">
                  Faculty Name
                  <input
                    required
                    value={editFullName}
                    onChange={event => setEditFullName(filterPersonNameInput('firstName', event.target.value, (event.nativeEvent as InputEvent).isComposing))} onCompositionEnd={event => setEditFullName(filterPersonNameInput('firstName', event.currentTarget.value))} onKeyDown={event => preventInvalidPersonNameKey('firstName', event)}
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50/50 px-3 py-2 text-xs font-medium dark:border-slate-700 dark:bg-slate-900"
                  />
                  {nameFieldError('firstName', editFullName) && <span role="alert" className="block text-[10px] font-medium normal-case text-rose-600 dark:text-rose-300">{nameFieldError('firstName', editFullName)}</span>}
                </label>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">This legacy invitation has one stored display name. It is kept intact; name parts are not guessed.</p>
              </div>
            ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
              <label className="space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300 lg:col-span-3">
                Prefix
                <select
                  value={editPrefix}
                  onChange={event => setEditPrefix(filterPersonNameInput('prefix', event.target.value, (event.nativeEvent as InputEvent).isComposing))} onCompositionEnd={event => setEditPrefix(filterPersonNameInput('prefix', event.currentTarget.value))} onKeyDown={event => preventInvalidPersonNameKey('prefix', event)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/50 px-3 py-2 text-xs font-medium dark:border-slate-700 dark:bg-slate-900"
                >
                  {PREFIX_OPTIONS.map(p => (
                    <option key={p} value={p}>{p || 'None'}</option>
                  ))}
                </select>
              </label>

              <label className="space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300 lg:col-span-4">
                First Name *
                <input
                  required
                  maxLength={100} value={editFirstName}
                  onChange={event => setEditFirstName(filterPersonNameInput('firstName', event.target.value, (event.nativeEvent as InputEvent).isComposing))} onCompositionEnd={event => setEditFirstName(filterPersonNameInput('firstName', event.currentTarget.value))} onKeyDown={event => preventInvalidPersonNameKey('firstName', event)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/50 px-3 py-2 text-xs font-medium dark:border-slate-700 dark:bg-slate-900"
                />
                {nameFieldError('firstName', editFirstName) && <span role="alert" className="block text-[10px] font-medium normal-case text-rose-600 dark:text-rose-300">{nameFieldError('firstName', editFirstName)}</span>}
              </label>

              <label className="space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300 lg:col-span-5">
                Middle Name
                <input
                  maxLength={100} value={editMiddleName}
                  onChange={event => setEditMiddleName(filterPersonNameInput('middleName', event.target.value, (event.nativeEvent as InputEvent).isComposing))} onCompositionEnd={event => setEditMiddleName(filterPersonNameInput('middleName', event.currentTarget.value))} onKeyDown={event => preventInvalidPersonNameKey('middleName', event)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/50 px-3 py-2 text-xs font-medium dark:border-slate-700 dark:bg-slate-900"
                />
                {nameFieldError('middleName', editMiddleName) && <span role="alert" className="block text-[10px] font-medium normal-case text-rose-600 dark:text-rose-300">{nameFieldError('middleName', editMiddleName)}</span>}
              </label>

              <label className="space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300 lg:col-span-8">
                Last Name *
                <input
                  required
                  maxLength={100} value={editLastName}
                  onChange={event => setEditLastName(filterPersonNameInput('lastName', event.target.value, (event.nativeEvent as InputEvent).isComposing))} onCompositionEnd={event => setEditLastName(filterPersonNameInput('lastName', event.currentTarget.value))} onKeyDown={event => preventInvalidPersonNameKey('lastName', event)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/50 px-3 py-2 text-xs font-medium dark:border-slate-700 dark:bg-slate-900"
                />
                {nameFieldError('lastName', editLastName) && <span role="alert" className="block text-[10px] font-medium normal-case text-rose-600 dark:text-rose-300">{nameFieldError('lastName', editLastName)}</span>}
              </label>

              <label className="space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300 lg:col-span-4">
                Suffix
                <input
                  maxLength={50} value={editSuffix}
                  onChange={event => setEditSuffix(filterPersonNameInput('suffix', event.target.value, (event.nativeEvent as InputEvent).isComposing))} onCompositionEnd={event => setEditSuffix(filterPersonNameInput('suffix', event.currentTarget.value))} onKeyDown={event => preventInvalidPersonNameKey('suffix', event)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/50 px-3 py-2 text-xs font-medium dark:border-slate-700 dark:bg-slate-900"
                  placeholder="DMD, Jr."
                />
              </label>
            </div>
            )}

            <label className="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300">
              Institutional Email *
              <div className="flex">
                <input
                  required
                  type="text"
                  inputMode="email"
                  list="admin-faculty-edit-email-domains"
                  maxLength={254} value={editEmail}
                  onChange={e => setEditEmail(e.target.value)}
                  className={`min-w-0 flex-1 border border-slate-200 bg-slate-50/50 px-4 py-2.5 text-xs font-medium dark:border-slate-700 dark:bg-slate-900 ${editEmail.includes('@') ? 'rounded-xl' : 'rounded-l-xl'}`}
                  placeholder={editEmail.includes('@') ? `faculty@${DEFAULT_EMAIL_DOMAIN}` : 'username'}
                />
                {!editEmail.includes('@') && (
                  <span className="flex items-center rounded-r-xl border border-l-0 border-slate-200 bg-slate-100 px-3 text-xs font-bold text-accent-700 dark:border-slate-700 dark:bg-slate-800 dark:text-accent-300">
                    @{DEFAULT_EMAIL_DOMAIN}
                  </span>
                )}
              </div>
              {emailDomainError(editEmail) && <p role="alert" className="mt-1 text-xs font-medium text-rose-600 dark:text-rose-300">{emailDomainError(editEmail)}</p>}
              <datalist id="admin-faculty-edit-email-domains">
                {allowedDomains.map(d => (
                  <option key={d} value={editEmailLocalPart ? `${editEmailLocalPart}@${d}` : `@${d}`} />
                ))}
              </datalist>
            </label>

            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {editingInvitation?.status === 'Pending'
                ? 'Updating a pending invitation revokes all previous security tokens and dispatches an updated invitation link.'
                : 'Updating an expired or revoked invitation corrects the stored record. Use Reissue to send a new activation link.'}
            </p>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setEditingInvitation(null)}
                className="rounded-xl px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={editSaving}
                className="rounded-xl bg-accent-600 px-4 py-2 text-xs font-bold text-white shadow-md hover:bg-accent-700 disabled:opacity-50 flex items-center gap-1.5 cursor-pointer"
              >
                {editSaving ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                Save changes
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* View Invitation Modal (read-only; email history is matched by recipient email, the actions carry no invitation id) */}
      {viewingInvitation && (
        <Modal isOpen={true} onClose={() => setViewingInvitation(null)} title="Invitation Details">
          <div className="space-y-4">
            <dl className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
              <div>
                <dt className="font-bold uppercase tracking-wider text-[10px] text-slate-500 dark:text-slate-400">Name</dt>
                <dd className="mt-1 font-bold text-slate-800 dark:text-slate-100">{viewingInvitation.name}</dd>
              </div>
              <div>
                <dt className="font-bold uppercase tracking-wider text-[10px] text-slate-500 dark:text-slate-400">Status</dt>
                <dd className="mt-1">{statusBadge(viewingInvitation.status)}</dd>
              </div>
              <div>
                <dt className="font-bold uppercase tracking-wider text-[10px] text-slate-500 dark:text-slate-400">Institutional Email</dt>
                <dd className="mt-1 break-all font-mono text-slate-600 dark:text-slate-300">{viewingInvitation.email}</dd>
              </div>
              <div>
                <dt className="font-bold uppercase tracking-wider text-[10px] text-slate-500 dark:text-slate-400">Sent</dt>
                <dd className="mt-1 text-slate-600 dark:text-slate-300">{viewingInvitation.invitedAt ? formatManilaWhen(viewingInvitation.invitedAt) : '—'}</dd>
              </div>
              <div>
                <dt className="font-bold uppercase tracking-wider text-[10px] text-slate-500 dark:text-slate-400">Expires</dt>
                <dd className="mt-1 text-slate-600 dark:text-slate-300">{viewingInvitation.expiresAt ? formatManilaWhen(viewingInvitation.expiresAt) : '—'}</dd>
              </div>
            </dl>

            <div>
              <h3 className="mb-3 text-xs font-bold text-slate-800 dark:text-slate-100">Email history</h3>
              <EmailHistoryTable
                actions={actionsForInvitation(emailActions, viewingInvitation)}
                search={viewSearch}
                onSearch={setViewSearch}
              />
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setViewingInvitation(null)}
                className="rounded-xl px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800 cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Revoke Confirmation Modal */}
      {revokingInvitation && (
        <Modal
          isOpen={true}
          onClose={() => setRevokingInvitation(null)}
          title="Revoke Faculty Invitation"
        >
          <div className="space-y-4">
            <div className="flex items-start gap-3 rounded-xl border border-rose-500/20 bg-rose-500/10 p-4 text-xs text-rose-800 dark:text-rose-300">
              <AlertTriangle className="w-5 h-5 mt-0.5 flex-shrink-0" />
              <div>
                <p className="font-bold">Are you sure you want to revoke this invitation?</p>
                <p className="mt-1 leading-relaxed">
                  Revoking the invitation for <strong>{revokingInvitation.name}</strong> ({revokingInvitation.email}) will immediately invalidate their activation link. An audit entry will be recorded.
                </p>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setRevokingInvitation(null)}
                className="rounded-xl px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmRevoke()}
                disabled={revoking}
                className="rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white shadow-md hover:bg-rose-700 disabled:opacity-50 flex items-center gap-1.5 cursor-pointer"
              >
                {revoking ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                Revoke invitation
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
};
