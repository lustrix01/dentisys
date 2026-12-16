import { emptyNameParts, type PersonNameParts } from '../../components/PersonNameFields';
import React, { useEffect, useState } from 'react';
import { CheckCircle2, Mail, ShieldCheck, UserRound } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/Card';
import { MfaSettingsCard } from '../../components/MfaSettingsCard';
import { ChangeNameDialog, type NameChangeResponse } from '../../components/ChangeNameDialog';
import { GoogleLinkCard } from '../../components/GoogleLinkCard';
import { PasswordChangeCard } from '../../components/PasswordChangeCard';
import { useAuth } from '../../context/AuthContext';
import { getAdminProfileApi, updateAdminProfileApi } from '../../services/apiClient';
export const Profile: React.FC = () => {
  const [nameParts, setNameParts] = useState(emptyNameParts);
  const { user, setUser } = useAuth();
  const sa = user?.role === 'superadmin'; // 13.9 D5: the Superadmin's Profile is this page
  const [name, setName] = useState(user?.display_name || 'Academic Dean');
  const [email, setEmail] = useState(user?.login_email || '');
  const [authenticatorEnabled, setAuthenticatorEnabled] = useState(false);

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
  }, []);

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
        </div>
      </div>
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
