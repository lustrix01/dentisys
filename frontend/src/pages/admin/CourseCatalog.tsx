import React, { useEffect, useMemo, useState } from 'react';
import { Archive, ArchiveRestore, BookOpen, Download, Pencil, Search, X } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import Tabs from '../../components/Tabs';
import { DEFAULT_COURSE_SORT, filterCourses } from './courseCatalogFilters';
import type { CourseFilters } from './courseCatalogFilters';
import { SortableHeader, ariaSort } from '../../components/SortableHeader';
import { ListToolbar, SearchField } from '../../components/FilterBars';
import { Modal } from '../../components/Modal';
import { requestConfirmation, showFeedback } from '../../components/FeedbackCenter';
import { useAuth } from '../../context/AuthContext';
import { downloadXlsx } from '../../utils/xlsxDownload';
import { buildReportSheet } from '../../utils/reportWorkbook';
import { getAdminCoursesApi, restoreCourseApi, retireCourseApi, updateCourseApi } from '../../services/apiClient';
import type { CatalogCourse } from '../../services/apiClient';

// ADM-001 Part B (docs/contracts/superadmin.md): the Dean edits, retires and restores courses in Superadmin mode.
// Page parts copied from the earlier preview and from pages/admin/Rooms.tsx (loading, empty state, retire confirm).
type Draft = { id: number; courseCode: string; name: string; lectureUnits: string; labUnits: string; classCount: number; currentClassCount: number; reason: string };

const inputClass = 'mt-1.5 min-h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 text-sm text-slate-800 outline-none transition focus:border-accent-500 focus:ring-2 focus:ring-accent-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100';
const cancelButton = 'min-h-11 rounded-xl px-4 text-xs font-bold text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800';
const iconButton = 'inline-flex h-9 w-9 sm:h-8 sm:w-8 items-center justify-center rounded-lg border border-slate-200/80 bg-slate-100 text-slate-600 transition-colors hover:border-slate-300 hover:bg-slate-200 dark:border-slate-700/80 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-slate-600 dark:hover:bg-slate-700 disabled:opacity-40';
const filterClass = 'min-h-10 w-full min-w-36 cursor-pointer rounded-xl border border-slate-200 bg-white pl-3.5 pr-8 text-xs font-semibold text-slate-700 outline-none transition focus:border-accent-500 focus:ring-2 focus:ring-accent-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200';
const num = (value: number | null) => (value ?? 0);
const shownUnits = (value: number | null) => (value === null ? '—' : String(value)); // older courses have no lecture/lab split
const used = (course: CatalogCourse) => `Used by ${course.classCount} ${course.classCount === 1 ? 'class' : 'classes'} (${course.currentClassCount} this school year)`;

export const CourseCatalog: React.FC = () => {
  const { user } = useAuth();
  const [courses, setCourses] = useState<CatalogCourse[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [params] = useSearchParams();
  const [tab, setTab] = useState<CourseFilters['tab']>(() => params.get('tab') === 'retired' ? 'retired' : 'active');
  const [search, setSearch] = useState('');
  const [units, setUnits] = useState<CourseFilters['units']>('all');
  const [use, setUse] = useState<CourseFilters['use']>('all');
  const [sort, setSort] = useState<CourseFilters['sort']>(DEFAULT_COURSE_SORT);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [formError, setFormError] = useState('');
  const [retiring, setRetiring] = useState<CatalogCourse | null>(null);
  const [reason, setReason] = useState('');

  const load = async () => setCourses((await getAdminCoursesApi('all')).courses);
  useEffect(() => {
    load()
      .catch(err => showFeedback(err instanceof Error ? err.message : 'Could not load courses. Reload the page.', 'error'))
      .finally(() => setLoading(false));
  }, []);

  const filtered = useMemo(() => filterCourses(courses, { tab, search, units, use, sort }), [courses, tab, search, units, use, sort]);
  const filtering = Boolean(search) || units !== 'all' || use !== 'all';
  const clearFilters = () => { setSearch(''); setUnits('all'); setUse('all'); };
  const activeCount = courses.filter(course => course.status === 'active').length;
  const retiredCount = courses.length - activeCount;

  const exportExcel = async () => {
    try {
      await downloadXlsx('Course Catalog.xlsx', [buildReportSheet({
        sheet: 'Courses', title: 'COURSE CATALOG', filter: `${tab === 'active' ? 'Active' : 'Retired'} courses${search ? ` · Search: ${search}` : ''}`, term: `${filtered.length} ${filtered.length === 1 ? 'course' : 'courses'}`,
        by: user?.display_name ?? "Dean's Office",
        columns: [{ header: 'Course Code', width: 16 }, { header: 'Course Title', width: 40 }, { header: 'Lecture Units', width: 14 }, { header: 'Laboratory Units', width: 16 }, { header: 'Total Units', width: 12 }, { header: 'Classes', width: 24 }],
        rows: filtered.map(c => [c.courseCode, c.name, shownUnits(c.lectureUnits), shownUnits(c.labUnits), c.units, `${c.classCount} (${c.currentClassCount} this year)`]),
      })]);
    } catch (err) {
      showFeedback(err instanceof Error ? err.message : 'Export failed.', 'error');
    }
  };

  const openEdit = (course: CatalogCourse) => {
    setFormError('');
    setDraft({ id: course.id, courseCode: course.courseCode, name: course.name, lectureUnits: String(course.lectureUnits === null && course.labUnits === null ? course.units : num(course.lectureUnits)), labUnits: String(num(course.labUnits)), classCount: course.classCount, currentClassCount: course.currentClassCount, reason: '' });
  };
  const run = async (action: () => Promise<unknown>, done: string, close: () => void) => {
    setBusy(true);
    try {
      await action();
      close();
      showFeedback(done, 'success');
      await load();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not save the course. Try again.';
      if (draft) setFormError(message); else { close(); showFeedback(message, 'error'); }
    } finally {
      setBusy(false);
    }
  };
  const saveCourse = (event: React.FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    setFormError('');
    void run(() => updateCourseApi({ id: draft.id, courseCode: draft.courseCode, name: draft.name, lectureUnits: Number(draft.lectureUnits) || 0, labUnits: Number(draft.labUnits) || 0, reason: draft.reason.trim() || undefined }),
      `${draft.courseCode.trim()} saved.`, () => setDraft(null));
  };
  const retireCourse = () => {
    if (!retiring) return;
    const target = retiring;
    void run(() => retireCourseApi(target.id, reason.trim() || undefined), `${target.courseCode} retired.`, () => { setRetiring(null); setReason(''); });
  };
  const restoreCourse = async (course: CatalogCourse) => {
    if (!await requestConfirmation(`Restore ${course.courseCode}? It will be available in Faculty course lists again.`, 'Restore course', 'Restore')) return;
    await run(() => restoreCourseApi(course.id), `${course.courseCode} restored.`, () => undefined);
  };

  const actions = (course: CatalogCourse) => course.status === 'active' ? (
    <>
      <button type="button" disabled={busy} onClick={() => openEdit(course)} aria-label={`Edit ${course.courseCode}`} title={`Edit ${course.courseCode}`} className={iconButton}><Pencil className="h-4 w-4" /></button>
      <button type="button" disabled={busy} onClick={() => { setReason(''); setRetiring(course); }} aria-label={`Retire ${course.courseCode}`} title={`Retire ${course.courseCode}`} className={`${iconButton} hover:bg-rose-50 hover:text-rose-700 dark:hover:bg-rose-950/40 dark:hover:text-rose-300`}><Archive className="h-4 w-4" /></button>
    </>
  ) : (
    <button type="button" disabled={busy} onClick={() => restoreCourse(course)} aria-label={`Restore ${course.courseCode}`} title={`Restore ${course.courseCode}`} className={iconButton}><ArchiveRestore className="h-4 w-4" /></button>
  );

  return (
    <section className="mx-auto max-w-7xl animate-fade-in space-y-6">
      <p className="px-1.5 text-xs text-slate-500 dark:text-slate-400">Showing <b className="text-slate-800 dark:text-slate-100">{filtered.length}</b> of {tab === 'active' ? activeCount : retiredCount} {tab} courses</p>

      <ListToolbar
        left={(
          <Tabs variant="switch" color="accent" label="Course views" value={tab} onChange={setTab} tabs={[
            { id: 'active', label: 'Active Courses', icon: <BookOpen className="h-4 w-4" />, count: activeCount },
            { id: 'retired', label: 'Retired Courses', icon: <Archive className="h-4 w-4" />, count: retiredCount },
          ]} />
        )}
        right={(
          <div className="no-print inline-flex flex-shrink-0 items-center rounded-xl border border-slate-200/90 bg-white p-0.5 shadow-2xs dark:border-slate-800 dark:bg-slate-900">
            <button
              type="button"
              onClick={() => void exportExcel()}
              className="flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-bold text-slate-700 transition-colors hover:bg-emerald-50 hover:text-emerald-700 dark:text-slate-200 dark:hover:bg-emerald-950/40 dark:hover:text-emerald-300"
            >
              <Download className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>Export Excel</span>
            </button>
          </div>
        )}
        below={(
          <>
            <SearchField value={search} onChange={setSearch} placeholder="Search course code or title…" color="accent" />
            <label className="min-w-0 flex-1 sm:flex-none"><span className="sr-only">Units</span>
              <select aria-label="Units" value={units} onChange={event => setUnits(event.target.value as CourseFilters['units'])} className={filterClass}>
                <option value="all">All units</option><option value="lecture">Lecture only</option><option value="lab">Has Laboratory</option>
              </select>
            </label>
            <label className="min-w-0 flex-1 sm:flex-none"><span className="sr-only">Use</span>
              <select aria-label="Use" value={use} onChange={event => setUse(event.target.value as CourseFilters['use'])} className={filterClass}>
                <option value="all">All courses</option><option value="current">Used this school year</option><option value="unused">Not used</option>
              </select>
            </label>
            <button type="button" onClick={clearFilters} className="min-h-10 rounded-lg px-3 text-xs font-bold text-accent-700 hover:bg-accent-50 dark:text-accent-300 dark:hover:bg-accent-950/40">Clear filters</button>
          </>
        )}
      />

      {loading ? (
        <div role="status" className="rounded-3xl border border-slate-200/80 bg-white p-12 text-center text-sm font-semibold text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">Loading courses…</div>
      ) : filtered.length === 0 ? (
        <div className="rounded-3xl border border-slate-200 bg-white px-6 py-14 text-center dark:border-slate-800 dark:bg-slate-900">
          <Search className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" />
          <h3 className="mt-3 text-sm font-bold text-slate-800 dark:text-slate-100">{filtering ? 'No matching courses' : tab === 'retired' ? 'Nothing is retired' : 'No courses yet'}</h3>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{filtering ? 'Change the search or filters.' : tab === 'retired' ? 'Retired courses appear here.' : 'Faculty add a course when they create a class.'}</p>
          {filtering && <button type="button" onClick={clearFilters} className="mt-3 inline-flex min-h-10 items-center gap-1.5 rounded-lg px-3 text-xs font-bold text-accent-700 hover:bg-accent-50 dark:text-accent-300 dark:hover:bg-accent-950/40"><X className="h-3.5 w-3.5" />Clear filters</button>}
        </div>
      ) : (
        <>
          <div className="table-pin table-pin-first data-table-ruled hidden sm:block">
            <table className="w-full min-w-[650px] text-left text-xs">
              <thead className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400"><tr>
                <th scope="col" aria-sort={ariaSort(sort, 'code')} className="whitespace-nowrap pl-3.5 pr-2 py-2.5 xl:pl-5 xl:pr-4"><SortableHeader label="Course Code" sortKey="code" sort={sort} onSort={setSort} /></th>
                <th scope="col" aria-sort={ariaSort(sort, 'title')} className="px-2 py-2.5 xl:px-4"><SortableHeader label="Course Title" sortKey="title" sort={sort} onSort={setSort} /></th>
                <th scope="col" className="w-[68px] border-l border-slate-200/70 px-2 py-2.5 text-right leading-tight dark:border-slate-800 xl:w-auto xl:whitespace-nowrap xl:px-4">Lecture Units</th>
                <th scope="col" className="w-[82px] px-2 py-2.5 text-right leading-tight xl:w-auto xl:whitespace-nowrap xl:px-4">Laboratory Units</th>
                <th scope="col" aria-sort={ariaSort(sort, 'units')} className="whitespace-nowrap px-2 py-2.5 text-right xl:px-4"><SortableHeader label="Total Units" sortKey="units" sort={sort} onSort={setSort} align="right" /></th>
                <th scope="col" aria-sort={ariaSort(sort, 'classes')} className="whitespace-nowrap border-l border-slate-200/70 px-2 py-2.5 text-right dark:border-slate-800 xl:px-4"><SortableHeader label="Classes" sortKey="classes" first="desc" sort={sort} onSort={setSort} align="right" /></th>
                <th scope="col" className="whitespace-nowrap border-l border-slate-200/70 pl-2 pr-3.5 py-2.5 text-right dark:border-slate-800 xl:pl-4 xl:pr-5">Actions</th>
              </tr></thead>
              <tbody>{filtered.map(course => (
                <tr key={course.id}>
                  <td className="whitespace-nowrap pl-3.5 pr-2 py-3 font-bold text-accent-800 dark:text-accent-300 xl:pl-5 xl:pr-4">{course.courseCode}</td>
                  <td className="px-2 py-3 font-medium text-slate-800 dark:text-slate-100 xl:px-4">{course.name}</td>
                  <td className="whitespace-nowrap border-l border-slate-100 px-2 py-3 text-right tabular-nums text-slate-600 dark:border-slate-800/80 dark:text-slate-400 xl:px-4">{shownUnits(course.lectureUnits)}</td>
                  <td className="whitespace-nowrap px-2 py-3 text-right tabular-nums text-slate-600 dark:text-slate-400 xl:px-4">{shownUnits(course.labUnits)}</td>
                  <td className="whitespace-nowrap px-2 py-3 text-right font-bold tabular-nums text-slate-800 dark:text-slate-100 xl:px-4">{course.units}</td>
                  <td className="whitespace-nowrap border-l border-slate-100 px-2 py-3 text-right tabular-nums text-slate-500 dark:border-slate-800/80 dark:text-slate-400 xl:px-4"><span className="font-semibold text-slate-800 dark:text-slate-100">{course.classCount}</span> <span>({course.currentClassCount} this year)</span></td>
                  <td className="whitespace-nowrap border-l border-slate-100 pl-2 pr-3.5 py-2 dark:border-slate-800/80 xl:pl-4 xl:pr-5"><div className="flex justify-end gap-1.5">{actions(course)}</div></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <div className="space-y-2.5 sm:hidden">{filtered.map(course => (
            <article key={course.id} className="rounded-2xl border border-slate-200/90 border-l-[3px] border-l-accent-500/80 bg-white p-3 shadow-2xs dark:border-slate-800 dark:border-l-accent-400/70 dark:bg-slate-900">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="whitespace-nowrap text-[11px] font-extrabold tracking-wide text-accent-700 dark:text-accent-300">{course.courseCode}</p>
                  <h3 className="mt-0.5 text-[13px] font-bold leading-snug text-slate-800 dark:text-slate-100">{course.name}</h3>
                </div>
                <span className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-bold ${course.status === 'active' ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'}`}>{course.status === 'active' ? 'Active' : 'Retired'}</span>
              </div>
              <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-xl bg-slate-50/90 px-2.5 py-2 dark:bg-slate-800/50">
                {[['Lecture Units', shownUnits(course.lectureUnits)], ['Laboratory Units', shownUnits(course.labUnits)], ['Total Units', String(course.units)], ['Classes', `${course.classCount} (${course.currentClassCount} this year)`]].map(([label, value], idx) => (
                  <div key={label} className="min-w-0">
                    <dt className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">{label}</dt>
                    <dd className={`mt-0.5 whitespace-nowrap text-xs tabular-nums ${idx === 2 ? 'font-bold text-slate-800 dark:text-slate-100' : 'font-medium text-slate-700 dark:text-slate-200'}`}>{value}</dd>
                  </div>
                ))}
              </dl>
              <div className="mt-2 flex justify-end gap-1.5">{actions(course)}</div>
            </article>
          ))}</div>
        </>
      )}

      <Modal isOpen={Boolean(draft)} onClose={() => { if (!busy) setDraft(null); }} title="Edit Course" size="lg">
        {draft && <form onSubmit={saveCourse} className="space-y-5 p-5 sm:p-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Course Code"><input required maxLength={50} value={draft.courseCode} onChange={event => setDraft({ ...draft, courseCode: event.target.value })} placeholder="e.g. DENT 101" className={inputClass} /></Field>
            <Field label="Course Title"><input required maxLength={255} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} placeholder="Course title" className={inputClass} /></Field>
            <Field label="Lecture Units"><input type="number" min="0" max="20" step="0.5" value={draft.lectureUnits} onChange={event => setDraft({ ...draft, lectureUnits: event.target.value })} className={inputClass} /></Field>
            <Field label="Laboratory Units"><input type="number" min="0" max="20" step="0.5" value={draft.labUnits} onChange={event => setDraft({ ...draft, labUnits: event.target.value })} className={inputClass} /></Field>
            <div className="sm:col-span-2"><Field label="Reason (optional)"><input maxLength={500} value={draft.reason} onChange={event => setDraft({ ...draft, reason: event.target.value })} className={inputClass} /></Field></div>
          </div>
          <p role="note" className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-xs leading-relaxed text-slate-600 dark:border-slate-800 dark:bg-slate-950/40 dark:text-slate-300">
            {`Used by ${draft.classCount} ${draft.classCount === 1 ? 'class' : 'classes'} (${draft.currentClassCount} this school year). A change applies to every class that uses this course; grades and attendance are not affected.`}
          </p>
          {formError && <p role="alert" className="text-xs font-semibold text-rose-600 dark:text-rose-400">{formError}</p>}
          <div className="flex flex-col-reverse gap-2 border-t border-slate-100 pt-4 dark:border-slate-800 sm:flex-row sm:justify-end"><button type="button" disabled={busy} onClick={() => setDraft(null)} className={cancelButton}>Cancel</button><button type="submit" disabled={busy} className="min-h-11 rounded-xl bg-accent-600 px-4 text-xs font-bold text-white hover:bg-accent-700 disabled:opacity-50">Save Changes</button></div>
        </form>}
      </Modal>

      <Modal isOpen={Boolean(retiring)} onClose={() => { if (!busy) setRetiring(null); }} title="Retire Course" size="sm">
        {retiring && <div className="space-y-4 p-5 sm:p-6">
          <p className="text-sm font-bold text-slate-800 dark:text-slate-100">{retiring.courseCode} · {retiring.name}</p>
          <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">{`${used(retiring)}. Retiring hides the course from Faculty's course list and stops it being typed again. Existing classes keep it. You can restore it later.`}</p>
          <Field label="Reason (optional)"><input maxLength={500} value={reason} onChange={event => setReason(event.target.value)} className={inputClass} /></Field>
          <div className="flex justify-end gap-2 border-t border-slate-100 pt-4 dark:border-slate-800"><button type="button" disabled={busy} onClick={() => setRetiring(null)} className={cancelButton}>Cancel</button><button type="button" disabled={busy} onClick={retireCourse} className="min-h-11 rounded-xl bg-rose-600 px-4 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-50">Retire course</button></div>
        </div>}
      </Modal>
    </section>
  );
};

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block min-w-0 text-xs font-bold text-slate-700 dark:text-slate-300">{label}{children}</label>;
}
