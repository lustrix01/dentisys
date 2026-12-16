import { emptyNameParts, type PersonNameParts } from '../../components/PersonNameFields';
import React, { useEffect, useState } from 'react';
import { AlertTriangle, ArrowRightLeft, CheckCircle2, Mail, ShieldCheck, UserRound } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/Card';
import { Modal } from '../../components/Modal';
import { showFeedback } from '../../components/FeedbackCenter';
import { MfaSettingsCard } from '../../components/MfaSettingsCard';
import { ChangeNameDialog, type NameChangeResponse } from '../../components/ChangeNameDialog';
import { GoogleLinkCard } from '../../components/GoogleLinkCard';
import { PasswordChangeCard } from '../../components/PasswordChangeCard';
import { useAuth } from '../../context/AuthContext';
import {
  getAdminProfileApi,
  getAssociateDeanHandoverStateApi,
  transferAssociateDeanApi,
  updateAdminProfileApi,
  type AssociateDeanHandoverState,
} from '../../services/apiClient';
import { sheetName } from '../../utils/officialGradeSheetExport';
export const Profile: React.FC = () => {
  const [nameParts, setNameParts] = useState(emptyNameParts);
  const { user, setUser } = useAuth();
  const sa = user?.role === 'superadmin'; // 13.9 D5: the Superadmin's Profile is this page
  const [name, setName] = useState(user?.display_name || 'Academic Dean');
  const [email, setEmail] = useState(user?.login_email || '');
  const [authenticatorEnabled, setAuthenticatorEnabled] = useState(false);
  const [handoverState, setHandoverState] = useState<AssociateDeanHandoverState | null>(null);
  const [handoverLoading, setHandoverLoading] = useState(false);
  const [handoverOpen, setHandoverOpen] = useState(false);
  const [toUserId, setToUserId] = useState('');
  const [oldAssociateDean, setOldAssociateDean] = useState<'faculty' | 'deactivate' | ''>('');
  const [handoverReason, setHandoverReason] = useState('');
  const [handoverSubmitting, setHandoverSubmitting] = useState(false);
  const [handoverError, setHandoverError] = useState('');
  const [blockingClasses, setBlockingClasses] = useState<Array<{ csId: number; label: string }>>([]);

  const loadHandoverState = () => {
    if (user?.role !== 'admin') return;
    setHandoverLoading(true);
    getAssociateDeanHandoverStateApi()
      .then((res) => setHandoverState(res))
      .catch(() => {})
      .finally(() => setHandoverLoading(false));
  };

  useEffect(() => {
    getAdminProfileApi()
      .then((res) => {
        if (res.profile) {
          setNameParts({ prefix: res.profile.prefix || '', firstName: res.profile.firstName || '', middleName: res.profile.middleName || '', lastName: res.profile.lastName || '', suffix: res.profile.suffix || '' });
          if (res.profile.name) setName(res.profile.name);
          if (res.profile.email) setEmail(res.profile.email);
        }
      })
      .catch(() => {});
    if (user?.role === 'admin') {
      loadHandoverState();
    }
  }, [user?.role]);

  const openHandoverModal = () => {
    setToUserId('');
    setOldAssociateDean('');
    setHandoverReason('');
    setHandoverError('');
    setBlockingClasses([]);
    setHandoverOpen(true);
  };

  const submitHandover = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!toUserId || !oldAssociateDean) return;
    const trimmedReason = handoverReason.trim();
    if (trimmedReason.length < 8 || trimmedReason.length > 240) {
      setHandoverError('Enter a reason of 8 to 240 characters.');
      return;
    }
    setHandoverSubmitting(true);
    setHandoverError('');
    setBlockingClasses([]);
    try {
      const res = await transferAssociateDeanApi(Number(toUserId), oldAssociateDean, trimmedReason);
      showFeedback(res.message || 'Associate Dean role handed over.', 'success');
      setHandoverOpen(false);
      loadHandoverState();
    } catch (err: any) {
      setHandoverError(err?.message || 'Unable to hand over the Associate Dean role.');
      if (Array.isArray(err?.data?.classes)) {
        setBlockingClasses(err.data.classes);
      }
    } finally {
      setHandoverSubmitting(false);
    }
  };

  const initials = name.replace(/^(Dr\.|Mr\.|Mrs\.|Ms\.|Miss)\s+/i, '').split(' ').filter(Boolean).slice(0, 2).map((part: string) => part[0]).join('').toUpperCase() || 'D';
  const saveName = (parts: PersonNameParts, code?: string) => updateAdminProfileApi({ ...parts, ...(code ? { code } : {}) });
  const applyName = (response: NameChangeResponse) => {
    const parts = {
      prefix: response.prefix || '',
      firstName: response.firstName || '',
      middleName: response.middleName || '',
      lastName: response.lastName || '',
      suffix: response.suffix || '',
    };
    setName(response.name);
    setNameParts(parts);
    if (user) setUser({ ...user, display_name: response.name });
  };
  return (
    <div className="space-y-6 animate-fade-in max-w-7xl mx-auto">
      <div className="flex justify-end pb-2">
        <div className="inline-flex items-center gap-2 text-[10px] font-bold uppercase tracking-wider text-accent-700 dark:text-accent-400 bg-accent-50 dark:bg-accent-950/30 px-3 py-2 rounded-xl">
          <CheckCircle2 className="w-3.5 h-3.5" />{sa ? 'Associate Dean access' : 'Dean access'}
        </div>
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-4 space-y-5">
          <Card className="p-0 overflow-hidden">
            <div className="h-20 bg-gradient-to-r from-accent-600 to-violet-500" />
            <CardContent className="relative pt-0 pb-5">
              <div className="-mt-10 w-20 h-20 rounded-2xl bg-white dark:bg-slate-900 p-1 shadow-lg">
                <div className="w-full h-full rounded-xl bg-gradient-to-tr from-accent-200 to-violet-200 dark:from-accent-800 dark:to-violet-900 flex items-center justify-center text-xl font-extrabold text-accent-700 dark:text-accent-300">{initials}</div>
              </div>
              <h2 className="mt-3 text-base font-bold text-slate-800 dark:text-slate-100">{name}</h2>
              <ChangeNameDialog currentParts={nameParts} authenticatorEnabled={authenticatorEnabled} onSave={saveName} onSuccess={applyName} />
              <p className="text-xs text-accent-600 dark:text-accent-400 font-semibold mt-0.5">{sa ? 'Associate Dean' : 'Academic Dean'}</p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-sm"><ShieldCheck className="w-4.5 h-4.5 text-accent-500" />Role Capabilities</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-xs text-slate-500 dark:text-slate-400">
              {sa ? <><p>Accounts, classes, courses, terms and rooms</p><p>Audit trail with class work</p></> : <><p>Analytics and reports</p><p>Faculty invitations</p></>}
            </CardContent>
          </Card>
        </div>
        <div className="lg:col-span-8 space-y-5">
          <Card className="p-0 overflow-hidden">
            <CardHeader className="border-b border-slate-100 dark:border-slate-800/80">
              <CardTitle className="flex items-center gap-2 text-sm"><UserRound className="w-4.5 h-4.5 text-accent-500" />{sa ? 'Contact Information' : 'Executive Contact Information'}</CardTitle>
            </CardHeader>
            <CardContent className="p-3 sm:p-5">
              <ReadOnlyEmail value={email} note={sa ? 'Your login email changes only on the server. Contact the server administrator if it is wrong.' : undefined} />
            </CardContent>
          </Card>
          <MfaSettingsCard userEmail={email || 'dean@bicol-u.edu.ph'} roleName={sa ? 'Associate Dean' : 'Dean'} required={sa} onAuthenticatorStatusChange={setAuthenticatorEnabled} />
          <GoogleLinkCard />
          <PasswordChangeCard />
          {!sa && user?.role === 'admin' && (
            <Card className="p-0 overflow-hidden">
              <CardHeader className="border-b border-slate-100 dark:border-slate-800/80">
                <CardTitle className="flex items-center gap-2 text-sm">
                  <ArrowRightLeft className="w-4.5 h-4.5 text-accent-500" />
                  Associate Dean Role
                </CardTitle>
              </CardHeader>
              <CardContent className="p-3 sm:p-5 space-y-4">
                {handoverLoading && !handoverState ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400">Loading Associate Dean details...</p>
                ) : handoverState?.associateDean ? (
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Current Associate Dean</p>
                      <p className="mt-1 text-sm font-bold text-slate-800 dark:text-slate-100">{handoverState.associateDean.name}</p>
                      <p className="text-xs text-slate-500 dark:text-slate-400 break-all">{handoverState.associateDean.email}</p>
                    </div>
                    <button
                      type="button"
                      onClick={openHandoverModal}
                      disabled={handoverState.termInProgress || handoverState.associateDean.status !== 'active' || handoverState.candidates.length === 0}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-accent-600 px-4 py-2 text-xs font-bold text-white shadow-sm transition-colors hover:bg-accent-700 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
                    >
                      <ArrowRightLeft className="w-3.5 h-3.5" />
                      Hand over Associate Dean role
                    </button>
                  </div>
                ) : (
                  <p className="text-xs text-slate-500 dark:text-slate-400">No Associate Dean account is currently assigned.</p>
                )}
                {handoverState?.termInProgress && (
                  <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>A term is in progress ({handoverState.activeTermLabel}). Hand over the Associate Dean role between terms.</span>
                  </div>
                )}
                {!handoverState?.termInProgress && handoverState && handoverState.candidates.length === 0 && (
                  <p className="text-xs text-slate-500 dark:text-slate-400">No active Faculty accounts are available to receive the Associate Dean role.</p>
                )}
              </CardContent>
            </Card>
          )}
        </div>
      </div>
      <Modal
        isOpen={handoverOpen}
        onClose={() => { if (!handoverSubmitting) setHandoverOpen(false); }}
        title="Hand Over Associate Dean Role"
        size="md"
      >
        <form onSubmit={submitHandover} className="space-y-4 text-sm">
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-5">
            Move the Associate Dean role from <strong>{handoverState?.associateDean?.name}</strong> to an active Faculty member who has no active current-term classes. Both accounts will be signed out everywhere and notified by email.
          </p>
          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
            New Associate Dean (Active Faculty) *
            <select
              value={toUserId}
              onChange={(e) => setToUserId(e.target.value)}
              required
              disabled={handoverSubmitting}
              className="mt-1.5 w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2.5 text-xs font-medium text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-accent-500"
            >
              <option value="">Choose an active Faculty member</option>
              {(handoverState?.candidates ?? []).map((candidate) => (
                <option key={candidate.userId} value={String(candidate.userId)}>
                  {sheetName(candidate)}
                </option>
              ))}
            </select>
          </label>
          <fieldset className="space-y-2">
            <legend className="text-xs font-semibold text-slate-700 dark:text-slate-200">
              Outgoing Associate Dean ({handoverState?.associateDean?.name}) *
            </legend>
            <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="radio"
                name="oldAssociateDean"
                value="faculty"
                checked={oldAssociateDean === 'faculty'}
                onChange={() => setOldAssociateDean('faculty')}
                disabled={handoverSubmitting}
                className="accent-accent-600"
              />
              Return to Faculty
            </label>
            <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="radio"
                name="oldAssociateDean"
                value="deactivate"
                checked={oldAssociateDean === 'deactivate'}
                onChange={() => setOldAssociateDean('deactivate')}
                disabled={handoverSubmitting}
                className="accent-accent-600"
              />
              Deactivate account
            </label>
          </fieldset>
          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
            Reason (8 to 240 characters) *
            <textarea
              rows={3}
              minLength={8}
              maxLength={240}
              required
              value={handoverReason}
              onChange={(e) => setHandoverReason(e.target.value)}
              disabled={handoverSubmitting}
              placeholder="e.g., End of Associate Dean term and appointment of successor"
              className="mt-1.5 w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-accent-500"
            />
          </label>
          {handoverError && (
            <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-200 space-y-1.5">
              <p className="font-semibold">{handoverError}</p>
              {blockingClasses.length > 0 && (
                <ul className="list-disc pl-5 space-y-0.5">
                  {blockingClasses.map((cls) => (
                    <li key={cls.csId}>{cls.label}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setHandoverOpen(false)}
              disabled={handoverSubmitting}
              className="rounded-xl border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={handoverSubmitting || !toUserId || !oldAssociateDean || handoverReason.trim().length < 8}
              className="rounded-xl bg-accent-600 px-4 py-2 text-xs font-bold text-white hover:bg-accent-700 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              {handoverSubmitting ? 'Handing over...' : 'Confirm handover'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
/** The login email is permanent after activation (REG-009), so it is shown, not edited. */
const ReadOnlyEmail = ({ value, note }: { value: string; note?: string }) => (
  <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
    Email Address
    <span className="relative block">
      <span className="absolute left-2.5 sm:left-3.5 top-3.5 sm:top-4 z-10 text-slate-500 dark:text-slate-400"><Mail className="w-4 h-4" /></span>
      <input type="text" value={value} readOnly aria-readonly="true" className="mt-1.5 w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 pl-8 pr-2 sm:pl-10 sm:pr-3.5 py-2.5 text-[11px] sm:text-sm font-medium tracking-normal text-slate-600 dark:text-slate-300 outline-none cursor-not-allowed" />
    </span>
    <span className="mt-1 block normal-case tracking-normal font-medium">{note ?? 'Your login email cannot be changed.'}</span>
  </div>
);
