import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertCircle, Archive, BookOpen, CalendarDays, Clock3, Eye, Plus, Upload, UserRoundCog, Users } from 'lucide-react';
import Tabs from '../../components/Tabs';
import { ListToolbar, SearchField } from '../../components/FilterBars';
import { Modal } from '../../components/Modal';
import { showFeedback } from '../../components/FeedbackCenter';
import { MeetingTimes } from '../../components/MeetingTimes';
import { RoomSelector, retiredRoomError, useRooms } from '../../components/RoomSelector';
import { OverlapConfirmModal, overlapsFrom, type BookingOverlap } from '../../components/OverlapConfirmModal';
import { AdminClassImportModal } from '../../components/AdminClassImportModal';
import {
  ApiError,
  changeClassFacultyApi,
  createAdminClassApi,
  getAdminClassDetailApi,
  getAdminClassFiltersApi,
  getAdminClassesApi,
} from '../../services/apiClient';
import type { AdminClassFilters, AdminClassRosterStudent, AdminClassRow } from '../../services/apiClient';
import { useAuth } from '../../context/AuthContext';
import { sheetName } from '../../utils/officialGradeSheetExport';
import { formatSchoolYear as schoolYearText } from '../../utils/schoolYear';
import { clearSharedFilters, readSharedFilters, sharedCourseForPage, sharedYearForPage, writeSharedCourse, writeSharedSchoolYear } from '../../utils/sharedFilters';
import {
  SCHEDULE_DAYS,
  SCHEDULE_PRESETS,
  checkScheduleConflicts,
  displayMeetingTime,
  formatSessionsForSubmission,
  type ClassSessionSlot,
} from '../../utils/scheduleHelper';

type ClassView = 'active' | 'archived';
type CourseComponents = 'both' | 'lecture' | 'lab';

const PAGE_SIZE = 50;
const inputClass = 'mt-1.5 min-h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 text-sm text-slate-800 outline-none transition focus:border-accent-500 focus:ring-2 focus:ring-accent-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100';
const filterClass = 'min-h-10 w-full min-w-36 cursor-pointer rounded-xl border border-slate-200 bg-white pl-3.5 pr-8 text-xs font-semibold text-slate-700 outline-none focus:border-accent-500 focus:ring-2 focus:ring-accent-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200';
const toReasonLabel = (reason?: AdminClassRow['archiveReason']) => reason === 'cancelled' ? 'Cancelled' : reason === 'mistake' ? 'Created by mistake' : reason === 'completed' ? 'Completed' : 'Finished';
const semesterLabel = (value: string) => ({ '1ST': '1st Semester', '2ND': '2nd Semester', SUMMER: 'Summer' } as Record<string, string>)[value.toUpperCase()] ?? value;
const scheduleText = (item: AdminClassRow) => item.schedule.map(m => `${m.day} \u00B7 ${displayMeetingTime(m.start)}-${displayMeetingTime(m.end)}`).join('; ') || 'Schedule TBA';
const roomText = (item: AdminClassRow) => [item.rooms.lecture && `Lec: ${item.rooms.lecture}`, item.rooms.laboratory && `Lab: ${item.rooms.laboratory}`].filter(Boolean).join(' \u00B7 ') || 'Room TBA';
const studentsText = (n: number) => `${n} ${n === 1 ? 'student' : 'students'}`;
const termDate = (iso: string | null, withYear = false): string => (
  iso ? new Date(`${iso}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(withYear ? { year: 'numeric' } : {}) }) : ''
);
const parseUnitsInput = (value: string): number | null => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 && parsed <= 20 ? Math.round(parsed * 10) / 10 : null;
};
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
    id: `admin-session-${type.toLowerCase()}`,
    type,
    ...config,
    ...(type === 'Lecture' ? { lectureData: config } : { labData: config }),
  };
};

export const Classes: React.FC = () => {
  const [params] = useSearchParams();
  const { user } = useAuth();
  const rooms = useRooms();
  const [classes, setClasses] = useState<AdminClassRow[]>([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState({ active: 0, archived: 0 });
  const [filters, setFilters] = useState<AdminClassFilters>({ schoolYears: [], currentSchoolYear: '', courses: [], catalogCourses: [], academicTerms: [], faculty: [] });
  const [view, setView] = useState<ClassView>('active');
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [schoolYear, setSchoolYear] = useState('all');
  const [semester, setSemester] = useState('all');
  const [courseId, setCourseId] = useState(0);
  const [facultyId, setFacultyId] = useState(() => Number(params.get('facultyId')) || 0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [rosterClass, setRosterClass] = useState<AdminClassRow | null>(null);
  const [roster, setRoster] = useState<AdminClassRosterStudent[] | null>(null);
  const [changeClass, setChangeClass] = useState<AdminClassRow | null>(null);
  const [toUserId, setToUserId] = useState('');
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState('');
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);

  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [createFacultyId, setCreateFacultyId] = useState('');
  const [createCourseId, setCreateCourseId] = useState(0);
  const [createCourseCode, setCreateCourseCode] = useState('');
  const [createCourseName, setCreateCourseName] = useState('');
  const [createBlock, setCreateBlock] = useState('');
  const [createYearLevel, setCreateYearLevel] = useState(4);
  const [createTermId, setCreateTermId] = useState('');
  const [createComponents, setCreateComponents] = useState<CourseComponents>('lecture');
  const [createLectureUnits, setCreateLectureUnits] = useState('3');
  const [createLabUnits, setCreateLabUnits] = useState('1');
  const [sessionSlots, setSessionSlots] = useState<ClassSessionSlot[]>([defaultSlotFor('Lecture')]);
  const [createAttempted, setCreateAttempted] = useState(false);
  const [createServerError, setCreateServerError] = useState<string | null>(null);
  const [createSubmitting, setCreateSubmitting] = useState(false);
  const [createOverlap, setCreateOverlap] = useState<BookingOverlap[] | null>(null);
  const latest = useRef(0);

  const activeFaculty = useMemo(
    () => filters.faculty.filter(member => member.status === 'active'),
    [filters.faculty]
  );
  const academicTerms = useMemo(
    () => (filters.academicTerms ?? []).filter(term => term.id !== null),
    [filters.academicTerms]
  );
  const catalogCourses = filters.catalogCourses ?? [];

  const reloadFilters = (applyShared = false) => {
    return getAdminClassFiltersApi().then(loaded => {
      setFilters(loaded);
      if (applyShared) {
        const shared = readSharedFilters(user?.user_id);
        const year = sharedYearForPage(shared, { years: loaded.schoolYears, currentYear: loaded.currentSchoolYear, allowAll: true });
        if (year) setSchoolYear(year);
        const code = sharedCourseForPage(shared, { codes: loaded.courses.map(course => course.courseCode), allowAll: true });
        const course = code && code !== 'all' ? loaded.courses.find(item => item.courseCode === code) : undefined;
        if (course) setCourseId(course.courseId);
      }
    }).catch(() => undefined);
  };

  useEffect(() => {
    const t = setTimeout(() => { setQ(search.trim()); setPage(1); }, 300);
    return () => clearTimeout(t);
  }, [search]);
  useEffect(() => {
    void reloadFilters(true);
  }, []);

  const load = () => {
    const ticket = ++latest.current;
    setLoading(true);
    setError('');
    getAdminClassesApi({ view, q, page, schoolYear: schoolYear === 'all' ? undefined : schoolYear, semester: semester === 'all' ? undefined : semester, courseId: courseId || undefined, facultyId: facultyId || undefined })
      .then(r => { if (ticket === latest.current) { setClasses(r.classes); setTotal(r.total); setCounts(r.counts); } })
      .catch(err => { if (ticket === latest.current) setError(err instanceof Error ? err.message : 'Could not load classes. Select Retry.'); })
      .finally(() => { if (ticket === latest.current) setLoading(false); });
  };
  useEffect(load, [view, q, page, schoolYear, semester, courseId, facultyId]);

  useEffect(() => {
    setSessionSlots(prev => slotTypesFor(createComponents).map(type => prev.find(slot => slot.type === type) ?? defaultSlotFor(type)));
  }, [createComponents]);

  useEffect(() => { setCreateServerError(null); }, [sessionSlots, createFacultyId, createTermId]);

  const selectedCatalogCourse = useMemo(
    () => catalogCourses.find(c => c.courseCode.toLowerCase() === createCourseCode.trim().toLowerCase()) ?? null,
    [catalogCourses, createCourseCode]
  );
  const catalogUnitsLocked = Boolean(
    selectedCatalogCourse && componentsFromUnits(selectedCatalogCourse.lectureUnits, selectedCatalogCourse.labUnits)
  );

  const scheduleConflict = useMemo<string | null>(() => {
    return checkScheduleConflicts(sessionSlots, [], filters.currentSchoolYear);
  }, [sessionSlots, filters.currentSchoolYear]);

  const createProblems = useMemo(() => {
    const out: { key: string; label: string; message: string }[] = [];
    const add = (key: string, label: string, message: string) => out.push({ key, label, message });
    const unitsMsg = 'Enter units between 0.5 and 20.';
    if (!createFacultyId) add('faculty', 'Assigned Faculty', 'Choose an active Faculty member.');
    if (!createCourseCode.trim()) add('code', 'Course Code', 'Enter a course code.');
    if (!createCourseName.trim()) add('title', 'Course Title', 'Enter the course title.');
    if (createComponents !== 'lab' && parseUnitsInput(createLectureUnits) === null) add('lecUnits', 'Lecture Units', unitsMsg);
    if (createComponents !== 'lecture' && parseUnitsInput(createLabUnits) === null) add('labUnits', 'Laboratory Units', unitsMsg);
    if (!createBlock.trim()) add('block', 'Section / Block', 'Enter the section or block.');
    if (academicTerms.length === 0) add('term', 'Academic Term', `No open term is available for ${filters.currentSchoolYear}. Add the term in Academic Terms first.`);
    else if (!createTermId || !academicTerms.some(term => String(term.id) === createTermId)) add('term', 'Academic Term', 'Choose an academic term.');
    sessionSlots.forEach(slot => {
      const kind = slot.type.toLowerCase();
      if (!slot.room.trim()) add(`room-${slot.id}`, `${slot.type} room`, `Choose a ${kind} room.`);
      else {
        const retired = retiredRoomError(rooms, slot.room);
        if (retired) add(`room-${slot.id}`, `${slot.type} room`, retired);
      }
      if (slot.days.length === 0) add(`days-${slot.id}`, `${slot.type} days`, `Pick at least one ${kind} day.`);
    });
    return out;
  }, [createFacultyId, createCourseCode, createCourseName, createComponents, createLectureUnits, createLabUnits, createBlock, createTermId, filters.currentSchoolYear, academicTerms, sessionSlots, rooms]);

  const shownProblems = createAttempted ? createProblems : [];
  const problemMsg = (key: string) => shownProblems.find(p => p.key === key)?.message;
  const invalidCls = 'border-rose-300 dark:border-rose-700 bg-rose-50/60 dark:bg-rose-950/30';
  const fieldCls = (key: string, base: string) => (problemMsg(key) ? invalidCls : base);
  const fieldErr = (key: string) => {
    const msg = problemMsg(key);
    return msg ? <p id={`admin-err-${key}`} className="mt-1 text-[10px] font-semibold text-rose-600 dark:text-rose-400">{msg}</p> : null;
  };
  const fieldAria = (key: string) => (problemMsg(key) ? { 'aria-invalid': true as const, 'aria-describedby': `admin-err-${key}` } : {});

  const handleOpenCreate = () => {
    if (!filters.currentSchoolYear) {
      showFeedback('Current active school year is unavailable. Reload the page.', 'error');
      return;
    }
    setCreateFacultyId(facultyId ? String(facultyId) : '');
    setCreateCourseId(0);
    setCreateCourseCode('');
    setCreateCourseName('');
    setCreateBlock('');
    setCreateYearLevel(4);
    setCreateTermId(String(academicTerms[0]?.id ?? ''));
    setCreateComponents('lecture');
    setCreateLectureUnits('3');
    setCreateLabUnits('1');
    setSessionSlots([defaultSlotFor('Lecture')]);
    setCreateAttempted(false);
    setCreateServerError(null);
    setIsCreateOpen(true);
  };

  const handleUpdateSlot = (id: string, updates: Partial<ClassSessionSlot>) => {
    setSessionSlots(prev => prev.map(s => (s.id === id ? { ...s, ...updates } : s)));
  };

  const handleCreateSubmit = async (e: React.FormEvent | null, confirmOverlap = false) => {
    e?.preventDefault();
    if (createProblems.length > 0) {
      setCreateAttempted(true);
      const el = document.getElementById(`admin-create-${createProblems[0].key}`);
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el?.focus({ preventScroll: true });
      return;
    }
    if (scheduleConflict) {
      setCreateServerError(scheduleConflict);
      showFeedback(scheduleConflict, 'error');
      return;
    }

    let targetCourseId = createCourseId;
    if (!targetCourseId || targetCourseId <= 0) {
      const found = catalogCourses.find(c => c.courseCode.toLowerCase() === createCourseCode.trim().toLowerCase());
      if (found) targetCourseId = found.courseId;
    }

    const csName = `${createCourseCode.trim()}-${createBlock.trim()}`;
    const includesLecture = createComponents !== 'lab';
    const includesLab = createComponents !== 'lecture';
    const lectureUnits = includesLecture ? parseUnitsInput(createLectureUnits) : null;
    const labUnits = includesLab ? parseUnitsInput(createLabUnits) : null;
    const { lecRoom, labRoom, meetings } = formatSessionsForSubmission(sessionSlots);

    setCreateSubmitting(true);
    setCreateServerError(null);
    try {
      const res = await createAdminClassApi({
        facultyUserId: Number(createFacultyId),
        csName,
        courseId: targetCourseId > 0 ? targetCourseId : undefined,
        courseCode: createCourseCode.trim(),
        courseName: createCourseName.trim(),
        academicTermId: Number(createTermId),
        yearLevel: createYearLevel,
        block: createBlock.trim(),
        lecRoom: includesLecture ? (lecRoom || undefined) : undefined,
        labRoom: includesLab ? (labRoom || undefined) : undefined,
        lectureUnits,
        labUnits,
        meetings,
        confirmOverlap: confirmOverlap || undefined,
      });
      setCreateOverlap(null);
      setIsCreateOpen(false);
      showFeedback(res.message || `Class section ${csName} created successfully.`, 'success');
      await reloadFilters(false);
      load();
    } catch (err: any) {
      const found = overlapsFrom(err, 'CLASS_SESSION_OVERLAP');
      if (found) {
        setCreateOverlap(found);
        return;
      }
      setCreateOverlap(null);
      const message = err?.message || 'Failed to create class section.';
      setCreateServerError(message);
      showFeedback(message, 'error');
    } finally {
      setCreateSubmitting(false);
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const clearFilters = () => { clearSharedFilters(); setSchoolYear('all'); setSemester('all'); setCourseId(0); setFacultyId(0); setSearch(''); setQ(''); setPage(1); };

  const openRoster = (item: AdminClassRow) => {
    setRosterClass(item);
    setRoster(null);
    getAdminClassDetailApi(item.csId)
      .then(r => setRoster(r.roster))
      .catch(err => { setRosterClass(null); showFeedback(err instanceof Error ? err.message : 'Could not load the class details. Try again.', 'error'); });
  };
  const openChange = (item: AdminClassRow) => { setToUserId(''); setReason(''); setReasonError(''); setFormError(''); setChangeClass(item); };
  const closeChange = () => { if (!busy) setChangeClass(null); };
  const confirmChange = async () => {
    if (!changeClass) return;
    const note = reason.trim();
    if (note.length < 8) { setReasonError('Enter a reason of 8 to 240 characters.'); return; }
    if (!toUserId) { setFormError('Choose an active Faculty member.'); return; }
    setBusy(true);
    try {
      const response = await changeClassFacultyApi(changeClass.csId, Number(toUserId), note);
      showFeedback(response.message, 'success');
      setChangeClass(null);
      load();
    } catch (err) {
      setFormError(err instanceof ApiError || err instanceof Error ? err.message : 'Could not change the Faculty member. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mx-auto max-w-7xl animate-fade-in space-y-6">
      <p className="px-1.5 text-xs text-slate-500 dark:text-slate-400">Showing <b className="text-slate-800 dark:text-slate-100">{classes.length}</b> of {total} {view} classes {'\u00B7'} {counts.active} active overall</p>

      <ListToolbar
        left={(
          <>
            <Tabs variant="switch" color="accent" label="Class views" value={view} onChange={value => { setView(value); setPage(1); }} tabs={[
              { id: 'active', label: 'Active Classes', icon: <BookOpen className="h-4 w-4" />, count: counts.active },
              { id: 'archived', label: 'Archived Classes', icon: <Archive className="h-4 w-4" />, count: counts.archived },
            ]} />
          </>
        )}
        right={(
          <>
            <button
              type="button"
              onClick={() => setIsImportOpen(true)}
              disabled={!filters.currentSchoolYear}
              className="flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-accent-200 bg-accent-50 px-3.5 py-2 text-xs font-bold text-accent-700 transition-all hover:bg-accent-100 active:scale-[0.99] cursor-pointer whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-50 dark:border-accent-800 dark:bg-accent-950/40 dark:text-accent-300 dark:hover:bg-accent-900/40 sm:min-h-0"
            >
              <Upload className="h-4 w-4 shrink-0" />
              <span>Import class</span>
            </button>
            <button
              type="button"
              onClick={handleOpenCreate}
              disabled={!filters.currentSchoolYear}
              className="flex min-h-11 items-center justify-center gap-1.5 rounded-xl bg-accent-600 px-3.5 py-2 text-xs font-bold text-white shadow-md shadow-accent-600/20 transition-all hover:bg-accent-700 active:scale-[0.99] cursor-pointer whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-0"
            >
              <Plus className="h-4 w-4 shrink-0" />
              <span>Create class</span>
            </button>
          </>
        )}
        below={(
          <>
            <SearchField value={search} onChange={setSearch} placeholder="Search course, section or Faculty..." color="accent" />
            <label className="w-full min-w-0 sm:w-auto sm:flex-none"><span className="sr-only">School Year</span><select aria-label="School Year" value={schoolYear} onChange={event => { setSchoolYear(event.target.value); writeSharedSchoolYear(user?.user_id, event.target.value); setPage(1); }} className={filterClass}><option value="all">All school years</option>{filters.schoolYears.map(year => <option key={year} value={year}>{schoolYearText(year)}{year === filters.currentSchoolYear ? ' (Current)' : ''}</option>)}</select></label>
            <label className="w-full min-w-0 sm:w-auto sm:flex-none"><span className="sr-only">Semester</span><select aria-label="Semester" value={semester} onChange={event => { setSemester(event.target.value); setPage(1); }} className={filterClass}><option value="all">All semesters</option><option value="1ST">1st Semester</option><option value="2ND">2nd Semester</option><option value="Summer">Summer</option></select></label>
            <label className="w-full min-w-0 sm:w-auto sm:max-w-56 sm:flex-none"><span className="sr-only">Course</span><select aria-label="Course" value={courseId} onChange={event => { setCourseId(Number(event.target.value)); writeSharedCourse(user?.user_id, filters.courses.find(course => course.courseId === Number(event.target.value))?.courseCode ?? 'all'); setPage(1); }} className={filterClass}><option value={0}>All courses</option>{filters.courses.map(course => <option key={course.courseId} value={course.courseId}>{course.courseCode} {'\u00B7'} {course.title}</option>)}</select></label>
            <label className="w-full min-w-0 sm:w-auto sm:max-w-56 sm:flex-none"><span className="sr-only">Faculty</span><select aria-label="Faculty" value={facultyId} onChange={event => { setFacultyId(Number(event.target.value)); setPage(1); }} className={filterClass}><option value={0}>All Faculty</option>{filters.faculty.map(member => <option key={member.userId} value={member.userId}>{sheetName(member)}{member.status === 'deactivated' ? ' (deactivated)' : ''}</option>)}</select></label>
            <button type="button" onClick={clearFilters} className="min-h-10 rounded-lg px-3 text-xs font-bold text-accent-700 hover:bg-accent-50 dark:text-accent-300 dark:hover:bg-accent-950/40">Clear filters</button>
          </>
        )}
      />

      {error && (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-2xl border border-amber-500/20 bg-amber-500/10 p-4 text-xs text-amber-800 dark:text-amber-300">
          <span className="break-words">{error}</span>
          <button type="button" onClick={load} className="min-h-[44px] font-bold underline">Retry</button>
        </div>
      )}

      {loading ? (
        <div role="status" className="rounded-3xl border border-slate-200 bg-white p-12 text-center text-sm font-semibold text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">Loading classes...</div>
      ) : classes.length === 0 ? (
        <div className="rounded-3xl border border-slate-200 bg-white px-6 py-14 text-center dark:border-slate-800 dark:bg-slate-900"><BookOpen className="mx-auto h-9 w-9 text-slate-300 dark:text-slate-600" /><h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">No matching classes</h3><p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Adjust the filters or create a new class section.</p></div>
      ) : (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2 xl:grid-cols-3">
          {classes.map(item => <ClassCard key={item.csId} item={item} archived={view === 'archived'} onChangeFaculty={() => openChange(item)} onRoster={() => openRoster(item)} />)}
        </div>
      )}

      {total > PAGE_SIZE && (
        <div className="flex items-center justify-between text-xs">
          <span className="text-slate-500 dark:text-slate-400">Page {page} of {totalPages}</span>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1 || loading} className="min-h-[44px] rounded-lg border border-slate-200 px-3 py-1.5 font-bold disabled:opacity-40 dark:border-slate-800">Previous</button>
            <button type="button" onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page >= totalPages || loading} className="min-h-[44px] rounded-lg border border-slate-200 px-3 py-1.5 font-bold disabled:opacity-40 dark:border-slate-800">Next</button>
          </div>
        </div>
      )}

      {isCreateOpen && (
        <Modal isOpen={isCreateOpen} onClose={() => { if (!createSubmitting) setIsCreateOpen(false); }} title="Create New Class Section">
          <form onSubmit={e => void handleCreateSubmit(e, false)} noValidate className="space-y-4 text-xs">
            <div className="rounded-xl border p-3 text-xs border-accent-200 bg-accent-50 text-accent-800 dark:border-accent-900 dark:bg-accent-950/30 dark:text-accent-200 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <CalendarDays className="w-4 h-4 text-accent-600 dark:text-accent-400 shrink-0" />
                <span className="font-bold text-xs">
                  Academic Year: <span className="font-extrabold underline decoration-accent-500">{filters.currentSchoolYear ? schoolYearText(filters.currentSchoolYear) : 'Loading...'}</span> (current active year)
                </span>
              </div>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-accent-200/70 dark:bg-accent-900/60 text-accent-800 dark:text-accent-200 whitespace-nowrap">
                Current year only
              </span>
            </div>

            {academicTerms.length === 0 && (
              <p role="status" className="rounded-xl border p-3 text-xs border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                No open term. Add the terms for {filters.currentSchoolYear} in Academic Terms.
              </p>
            )}

            <div>
              <label htmlFor="admin-create-faculty" className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Assigned Faculty *</label>
              <select
                id="admin-create-faculty"
                required
                {...fieldAria('faculty')}
                value={createFacultyId}
                onChange={e => setCreateFacultyId(e.target.value)}
                className={`w-full px-3.5 py-2.5 rounded-xl border text-slate-800 dark:text-slate-100 font-medium cursor-pointer ${fieldCls('faculty', 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800')}`}
              >
                <option value="">Choose an active Faculty member</option>
                {activeFaculty.map(member => (
                  <option key={member.userId} value={String(member.userId)}>{sheetName(member)}</option>
                ))}
              </select>
              {fieldErr('faculty')}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="admin-create-code" className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Course Code *</label>
                <input
                  id="admin-create-code"
                  type="text"
                  required
                  maxLength={50}
                  {...fieldAria('code')}
                  list="admin-course-catalog-codes"
                  value={createCourseCode}
                  onChange={(e) => {
                    const code = e.target.value.toUpperCase();
                    setCreateCourseCode(code);
                    const found = catalogCourses.find(c => c.courseCode.toLowerCase() === code.trim().toLowerCase());
                    if (found) {
                      setCreateCourseId(found.courseId);
                      setCreateCourseName(found.title);
                      setCreateYearLevel(Math.min(Math.max(found.yearLevel || 1, 1), 6));
                      const catalogComponents = componentsFromUnits(found.lectureUnits, found.labUnits);
                      if (catalogComponents) {
                        setCreateComponents(catalogComponents);
                        setCreateLectureUnits(String(found.lectureUnits ?? 0));
                        setCreateLabUnits(String(found.labUnits ?? 0));
                      }
                    } else {
                      setCreateCourseId(0);
                    }
                  }}
                  placeholder="e.g. DENT 301"
                  className={`w-full px-3.5 py-2.5 rounded-xl border text-slate-800 dark:text-slate-100 font-medium ${fieldCls('code', 'border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900')}`}
                />
                {fieldErr('code')}
                <datalist id="admin-course-catalog-codes">
                  {catalogCourses.map(c => (
                    <option key={c.courseId} value={c.courseCode}>{c.title}</option>
                  ))}
                </datalist>
              </div>

              <div>
                <label htmlFor="admin-create-title" className="font-bold text-slate-700 dark:text-slate-300 block mb-1">
                  {selectedCatalogCourse ? 'Course Title for This Class *' : 'Course Title *'}
                </label>
                <input
                  id="admin-create-title"
                  type="text"
                  required
                  {...fieldAria('title')}
                  value={createCourseName}
                  onChange={(e) => setCreateCourseName(e.target.value)}
                  placeholder="e.g. Restorative Dentistry I"
                  className={`w-full px-3.5 py-2.5 rounded-xl border text-slate-800 dark:text-slate-100 font-medium ${fieldCls('title', 'border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900')}`}
                />
                {fieldErr('title')}
                <p className="mt-1 text-[10px] text-slate-500 dark:text-slate-400">
                  {selectedCatalogCourse
                    ? `Catalog name: ${selectedCatalogCourse.title}. A different title here shows only for this class.`
                    : 'New course code: it will be added to the shared course catalog.'}
                </p>
              </div>
            </div>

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
                      aria-checked={createComponents === value}
                      disabled={catalogUnitsLocked}
                      onClick={() => setCreateComponents(value)}
                      className={`px-2.5 py-2 rounded-xl border text-xs font-bold transition-all disabled:cursor-not-allowed ${
                        createComponents === value
                          ? 'border-accent-500 bg-accent-600 text-white shadow-xs'
                          : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-50'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                {createComponents !== 'lab' && (
                  <label className="font-bold text-slate-700 dark:text-slate-300 block">
                    Lecture Units *
                    <input
                      type="number"
                      min={0.5}
                      max={20}
                      step={0.5}
                      id="admin-create-lecUnits"
                      required
                      {...fieldAria('lecUnits')}
                      readOnly={catalogUnitsLocked}
                      value={createLectureUnits}
                      onChange={(e) => setCreateLectureUnits(e.target.value)}
                      className={`mt-1 w-full px-3.5 py-2.5 rounded-xl border text-slate-800 dark:text-slate-100 font-medium ${fieldCls('lecUnits', 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800')}`}
                    />
                    {fieldErr('lecUnits')}
                  </label>
                )}
                {createComponents !== 'lecture' && (
                  <label className="font-bold text-slate-700 dark:text-slate-300 block">
                    Laboratory Units *
                    <input
                      type="number"
                      min={0.5}
                      max={20}
                      step={0.5}
                      id="admin-create-labUnits"
                      required
                      {...fieldAria('labUnits')}
                      readOnly={catalogUnitsLocked}
                      value={createLabUnits}
                      onChange={(e) => setCreateLabUnits(e.target.value)}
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

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="admin-create-block" className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Section / Block *</label>
                <input
                  id="admin-create-block"
                  type="text"
                  required
                  maxLength={50}
                  {...fieldAria('block')}
                  value={createBlock}
                  onChange={(e) => setCreateBlock(e.target.value.toUpperCase())}
                  placeholder="e.g. 4B or Section 3-A"
                  className={`w-full px-3.5 py-2.5 rounded-xl border text-slate-800 dark:text-slate-100 font-medium ${fieldCls('block', 'border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900')}`}
                />
                {fieldErr('block')}
              </div>
              <div>
                <label htmlFor="admin-create-year" className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Year Level *</label>
                <select
                  id="admin-create-year"
                  value={createYearLevel}
                  onChange={(e) => setCreateYearLevel(Number(e.target.value))}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 font-medium cursor-pointer"
                >
                  {[1, 2, 3, 4, 5, 6].map(year => <option key={year} value={year}>Year {year}</option>)}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="admin-create-term" className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Academic Term *</label>
                <select
                  id="admin-create-term"
                  required
                  disabled={academicTerms.length === 0}
                  {...fieldAria('term')}
                  value={createTermId}
                  onChange={(e) => setCreateTermId(e.target.value)}
                  className={`w-full px-3.5 py-2.5 rounded-xl border text-slate-800 dark:text-slate-100 font-medium cursor-pointer ${fieldCls('term', 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800')}`}
                >
                  <option value="">{academicTerms.length === 0 ? 'No open term available' : 'Choose a term'}</option>
                  {academicTerms.map(term => (
                    <option key={term.id} value={String(term.id)}>
                      {semesterLabel(term.semester)} {schoolYearText(term.schoolYear)} ({termDate(term.startDate)} - {termDate(term.endDate, true)})
                    </option>
                  ))}
                </select>
                {fieldErr('term')}
              </div>
            </div>

            <div className="space-y-3.5">
              <label className="font-bold text-slate-800 dark:text-slate-100 text-xs block">Schedules &amp; Rooms</label>
              {sessionSlots.map((slot) => (
                <div key={slot.id} className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/50 space-y-3.5">
                  <div className="flex items-center gap-2 border-b border-slate-200/80 dark:border-slate-800 pb-2.5">
                    <span className={`w-2 h-2 rounded-full ${slot.type === 'Lecture' ? 'bg-accent-500' : 'bg-sky-500'}`}></span>
                    <span className="text-[11px] font-extrabold text-slate-500 dark:text-slate-300 uppercase tracking-wider">{slot.type} Schedule</span>
                  </div>

                  <div className={problemMsg(`room-${slot.id}`) ? `p-1.5 rounded-xl border ${invalidCls}` : undefined}>
                    <RoomSelector
                      key={`${slot.id}-${slot.type}-room`}
                      id={`admin-create-room-${slot.id}`}
                      label={`${slot.type} Room Venue *`}
                      value={slot.room}
                      onChange={(r) => handleUpdateSlot(slot.id, { room: r })}
                      placeholder={`Choose ${slot.type} Room`}
                    />
                    {fieldErr(`room-${slot.id}`)}
                  </div>

                  <div>
                    <span className="font-semibold text-slate-600 dark:text-slate-400 block mb-1.5 text-[11px]">{slot.type} Day(s) *</span>
                    <div id={`admin-create-days-${slot.id}`} tabIndex={-1} {...fieldAria(`days-${slot.id}`)} className={`flex flex-wrap gap-1.5 ${problemMsg(`days-${slot.id}`) ? 'p-1.5 rounded-xl ring-1 ring-rose-300 dark:ring-rose-700 bg-rose-50/60 dark:bg-rose-950/30' : ''}`}>
                      {SCHEDULE_DAYS.map(day => {
                        const isDaySelected = slot.days.includes(day);
                        return (
                          <button
                            key={`${slot.id}-${day}`}
                            type="button"
                            onClick={() => {
                              const nextDays = isDaySelected ? slot.days.filter(d => d !== day) : [...slot.days, day];
                              handleUpdateSlot(slot.id, { days: nextDays });
                            }}
                            className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                              isDaySelected
                                ? 'bg-accent-600 text-white shadow-xs'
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
                          className="text-accent-600 dark:text-accent-400 font-bold hover:underline cursor-pointer"
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <MeetingTimes
                    component={slot.type}
                    days={slot.days}
                    value={slot.dayTimes ?? {}}
                    defaultStart={slot.startTime}
                    defaultEnd={slot.endTime}
                    onChange={dayTimes => handleUpdateSlot(slot.id, { dayTimes })}
                  />
                </div>
              ))}
            </div>

            <div className="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 text-xs space-y-1">
              <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider block">Class Schedule Preview</span>
              {sessionSlots.map((slot) => (
                <div key={`prev-${slot.id}`} className="font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                  <span className={`px-1.5 py-0.5 rounded font-bold text-[10px] ${
                    slot.type === 'Lecture'
                      ? 'bg-blue-100 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                      : 'bg-accent-100 dark:bg-accent-950/60 text-accent-700 dark:text-accent-300'
                  }`}>
                    {slot.type}
                  </span>
                  <span>
                    {slot.room || 'Venue TBA'} &bull; {slot.days.length > 0 ? slot.days.map(day => `${day} ${displayMeetingTime(slot.dayTimes?.[day]?.startTime ?? slot.startTime)} - ${displayMeetingTime(slot.dayTimes?.[day]?.endTime ?? slot.endTime)}`).join('; ') : 'No days selected'}
                  </span>
                </div>
              ))}
            </div>

            {createServerError && (
              <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-700 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-300">{createServerError}</p>
            )}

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

            <div className="pt-2 flex justify-end gap-2">
              <button
                type="button"
                disabled={createSubmitting}
                onClick={() => setIsCreateOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold cursor-pointer hover:bg-slate-200"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={createSubmitting}
                className="px-5 py-2 rounded-xl bg-accent-600 hover:bg-accent-700 active:scale-[0.99] text-white font-bold shadow-md shadow-accent-600/20 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer transition-all"
              >
                {createSubmitting ? 'Saving...' : 'Save class section'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      <OverlapConfirmModal
        overlaps={createOverlap}
        forClass
        onCancel={() => setCreateOverlap(null)}
        onConfirm={() => { setCreateOverlap(null); void handleCreateSubmit(null, true); }}
      />

      {isImportOpen && (
        <AdminClassImportModal
          isOpen={isImportOpen}
          onClose={() => setIsImportOpen(false)}
          currentSchoolYear={filters.currentSchoolYear}
          academicTerms={academicTerms}
          catalogCourses={catalogCourses}
          faculty={filters.faculty}
          onSuccess={async () => { await reloadFilters(false); load(); }}
        />
      )}

      <Modal isOpen={Boolean(changeClass)} onClose={closeChange} title="Change Faculty" size="sm">
        {changeClass && (
          <div className="space-y-4 p-5 sm:p-6">
            <div>
              <p className="text-sm font-bold text-slate-800 dark:text-slate-100">{changeClass.courseCode} {'\u00B7'} {changeClass.section}</p>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">Current Faculty: {changeClass.faculty.name}</p>
            </div>
            <ul className="list-disc space-y-1 pl-5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              <li>Students, grades, attendance, sessions, the Class Secretary and the join code stay with the class.</li>
              <li>The new Faculty member gets full access; the class leaves the current Faculty member's classes and reports.</li>
              <li>Both Faculty members get a notice and an email; the Class Secretary gets a notice.</li>
            </ul>
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">New Faculty
              <select value={toUserId} onChange={event => { setToUserId(event.target.value); setFormError(''); }} className={inputClass}>
                <option value="">Choose an active Faculty member</option>
                {activeFaculty.filter(member => member.userId !== changeClass.faculty.userId).map(member => <option key={member.userId} value={member.userId}>{sheetName(member)}</option>)}
              </select>
            </label>
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">Reason (8 to 240 characters)
              <input maxLength={240} value={reason} onChange={event => { setReason(event.target.value); setReasonError(''); }} className={inputClass} />
              {reasonError && <span role="alert" className="mt-1 block text-xs font-semibold text-rose-600 dark:text-rose-400">{reasonError}</span>}
            </label>
            {formError && <div role="alert" className="rounded-xl border border-rose-500/20 bg-rose-500/10 p-3 text-xs font-semibold text-rose-700 dark:text-rose-400">{formError}</div>}
            <div className="flex justify-end gap-2 border-t border-slate-100 pt-4 dark:border-slate-800">
              <button type="button" disabled={busy} onClick={closeChange} className="min-h-11 rounded-xl px-4 text-xs font-bold text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800">Cancel</button>
              <button type="button" disabled={busy} onClick={() => void confirmChange()} className="min-h-11 rounded-xl bg-accent-600 px-4 text-xs font-bold text-white hover:bg-accent-700 disabled:opacity-50">Change Faculty</button>
            </div>
          </div>
        )}
      </Modal>

      <Modal isOpen={Boolean(rosterClass)} onClose={() => setRosterClass(null)} title="Class Details" size="lg">
        {rosterClass && <div className="space-y-4 p-5 sm:p-6">
          <div><p className="text-sm font-bold text-slate-800 dark:text-slate-100">{rosterClass.courseCode} {'\u00B7'} {rosterClass.section}</p><p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{rosterClass.courseTitle} {'\u00B7'} {studentsText(rosterClass.studentCount)}</p></div>
          <dl className="grid grid-cols-2 gap-3 rounded-2xl border border-slate-200 p-4 dark:border-slate-800 sm:grid-cols-3">{[['School Year', schoolYearText(rosterClass.schoolYear)], ['Semester', semesterLabel(rosterClass.semester)], ['Year Level', `Year ${rosterClass.yearLevel}`], ['Assigned Faculty', rosterClass.faculty.name], ['Class Secretary', rosterClass.secretary?.name ?? 'None'], ['Class Schedule', scheduleText(rosterClass)], ['Room', roomText(rosterClass)]].map(([label, value]) => <div key={label}><dt className="text-[10px] font-semibold text-slate-400">{label}</dt><dd className="mt-1 text-xs font-semibold text-slate-700 dark:text-slate-300">{value}</dd></div>)}</dl>
          {roster === null ? (
            <div role="status" className="p-12 text-center text-sm font-semibold text-slate-500 dark:text-slate-400">Loading roster...</div>
          ) : (
            <div className="table-pin table-pin-first rounded-2xl border border-slate-200 dark:border-slate-800"><table className="w-full min-w-[560px] text-left text-xs"><thead className="bg-slate-50 text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:bg-slate-950/50 dark:text-slate-400"><tr><th className="whitespace-nowrap px-4 py-3">Student No.</th><th className="px-4 py-3">Name</th><th className="whitespace-nowrap px-4 py-3">Email</th><th className="whitespace-nowrap px-4 py-3">Year Level</th></tr></thead><tbody className="divide-y divide-slate-100 dark:divide-slate-800">{roster.map(student => <tr key={student.studentNo}><td className="whitespace-nowrap px-4 py-3 text-slate-500 dark:text-slate-400">{student.studentNo}</td><td className="px-4 py-3 font-semibold text-slate-800 dark:text-slate-100">{sheetName(student)}</td><td className="whitespace-nowrap px-4 py-3 text-slate-500 dark:text-slate-400">{student.email}</td><td className="whitespace-nowrap px-4 py-3 text-slate-500 dark:text-slate-400">Year {student.yearLevel}</td></tr>)}</tbody></table></div>
          )}
        </div>}
      </Modal>
    </section>
  );
};

function ClassCard({ item, archived, onChangeFaculty, onRoster }: { item: AdminClassRow; archived: boolean; onChangeFaculty: () => void; onRoster: () => void }) {
  return <article className="flex min-w-0 flex-col justify-between space-y-4 rounded-3xl border border-slate-200/80 bg-white p-5 shadow-xs transition hover:shadow-md dark:border-slate-800 dark:bg-slate-900">
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2"><span className="rounded-lg bg-accent-50 px-2.5 py-1 text-[10px] font-extrabold tracking-wide text-accent-700 dark:bg-accent-950/40 dark:text-accent-300">{item.courseCode} {'\u00B7'} Year {item.yearLevel}</span>{archived && <span className={`rounded-full px-2.5 py-1 text-[10px] font-bold ${item.archiveReason === 'cancelled' || item.archiveReason === 'mistake' ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'}`}>{toReasonLabel(item.archiveReason)}</span>}</div>
      <div><h3 className="text-base font-bold text-slate-800 dark:text-slate-100">{item.courseTitle}</h3><p className="mt-1 text-xs font-bold text-accent-700 dark:text-accent-300">{item.section}</p></div>
      <div className="space-y-2 text-xs text-slate-500 dark:text-slate-400"><p className="flex items-center gap-2"><CalendarDays className="h-3.5 w-3.5 shrink-0 text-accent-500" />{semesterLabel(item.semester)} {'\u00B7'} {schoolYearText(item.schoolYear)}</p><p className="flex items-center gap-2"><Users className="h-3.5 w-3.5 shrink-0 text-accent-500" />{item.faculty.name}</p><p className="flex items-start gap-2"><Clock3 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-500" />{scheduleText(item)} {'\u00B7'} {roomText(item)}</p></div>
    </div>
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3 dark:border-slate-800"><span className="text-xs font-bold text-slate-600 dark:text-slate-300">{studentsText(item.studentCount)}</span><div className="ml-auto flex shrink-0 flex-nowrap items-center justify-end gap-2">
      {item.canChangeFaculty && <button type="button" aria-label={`Change Faculty for ${item.courseCode} ${item.section}`} title={`Change Faculty for ${item.courseCode} ${item.section}`} onClick={onChangeFaculty} className="inline-flex h-10 w-10 items-center justify-center rounded-lg bg-slate-100 text-slate-600 hover:bg-slate-200 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"><UserRoundCog className="h-4 w-4" /></button>}
      <button type="button" aria-label={`View details for ${item.courseCode} ${item.section}`} title={`View details for ${item.courseCode} ${item.section}`} onClick={onRoster} className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"><Eye className="h-4 w-4" /></button>
    </div></div>
  </article>;
}
