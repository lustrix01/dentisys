import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  Users,
} from 'lucide-react';
import { Modal } from './Modal';
import { OverlapConfirmModal, overlapsFrom, type BookingOverlap } from './OverlapConfirmModal';
import { RoomSelector, retiredRoomError, useRooms } from './RoomSelector';
import { showFeedback } from './FeedbackCenter';
import { NamesToggle, StudentName } from './NamePrivacyToggle';
import { formatSchoolYear } from '../utils/schoolYear';
import { sheetName } from '../utils/officialGradeSheetExport';
import {
  ParsedRosterStudent,
  catalogUnitsNote,
  newClassBlockers,
  parseCSVRoster,
  sortRosterPreviewRows,
  termForHeader,
  validateRosterStudents,
  type RosterPDFHeader,
  type RosterPDFResult,
} from '../utils/rosterImportHelper';
import {
  SCHEDULE_DAYS,
  SCHEDULE_TIME_SLOTS,
  checkScheduleConflicts,
  displayMeetingTime,
  formatSessionsForSubmission,
  type ClassSessionSlot,
} from '../utils/scheduleHelper';
import {
  createAdminClassApi,
  getAdminPeopleApi,
  type AcademicTerm,
  type AdminCatalogCourse,
  type AdminClassFilters,
  type AdminPerson,
} from '../services/apiClient';
import { useRuntimeConfig } from '../context/RuntimeConfigContext';

interface AdminClassImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentSchoolYear: string;
  academicTerms: AcademicTerm[];
  catalogCourses: AdminCatalogCourse[];
  faculty: AdminClassFilters['faculty'];
  onSuccess: () => Promise<void> | void;
}

interface AdminClassDraft {
  code: string;
  title: string;
  section: string;
  yearLevel: number;
  lectureUnits: string;
  labUnits: string;
  termChoice: string | null;
  fileUnits: { lectureUnits?: number; labUnits?: number };
  meetings: Array<{ id: string; component: 'Lecture' | 'Laboratory'; day: string; startTime: string; endTime: string; room: string }>;
  notRead: string[];
}

const labelCls = 'block text-xs font-semibold leading-5 text-slate-600 dark:text-slate-300';
const fieldCls = 'w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 font-medium focus:outline-none focus:ring-2 focus:ring-accent-500';
const invalidFieldCls = '!border-rose-500 !bg-rose-50/70 dark:!border-rose-400 dark:!bg-rose-950/30 focus:!ring-rose-500';

const UNSUPPORTED_TYPE_ERROR = 'This file type is not supported. Choose the official class list PDF, or a CSV, TSV or TXT roster file.';
const PDF_LAYOUT_ERROR = 'This PDF does not use the class list layout, so no students were read. Use the official list of enrolled students PDF, or a CSV roster file.';
const PDF_SCANNED_ERROR = 'This PDF has no readable text, so no students were read. Use the official list of enrolled students PDF, or a CSV roster file.';
const PDF_UNREADABLE_ERROR = 'This PDF could not be read, so no students were read. Use the official list of enrolled students PDF, or a CSV roster file.';
const PDF_NO_ROWS_ERROR = 'No students were read from this PDF. Check that it is the official list of enrolled students PDF, or use a CSV roster file.';
const CSV_LAYOUT_ERROR = "This file's columns do not match the roster layout, so no students were read. Check the column headings or use the official class list PDF.";
const CSV_POSITIONAL_WARNING = 'No column headings were recognised, so this file was read by column position. Check the preview against your file.';
const fileErrorNoteCls = 'rounded-xl border p-3 text-xs';
const fileErrorRoseCls = `${fileErrorNoteCls} border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200`;
const fileErrorAmberCls = `${fileErrorNoteCls} border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200`;

export const AdminClassImportModal: React.FC<AdminClassImportModalProps> = ({
  isOpen,
  onClose,
  currentSchoolYear,
  academicTerms,
  catalogCourses,
  faculty,
  onSuccess,
}) => {
  const [facultyUserId, setFacultyUserId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [isParsing, setIsParsing] = useState(false);
  const [parsedStudents, setParsedStudents] = useState<ParsedRosterStudent[]>([]);
  const [searchFilter, setSearchFilter] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [targetReviewed, setTargetReviewed] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [pdfInfo, setPdfInfo] = useState<(Omit<RosterPDFResult, 'students'> & { read: number }) | null>(null);
  const [draft, setDraft] = useState<AdminClassDraft | null>(null);
  const [fileError, setFileError] = useState<{ message: string; detail?: string } | null>(null);
  const [positionalCsv, setPositionalCsv] = useState(false);
  const [registeredStudents, setRegisteredStudents] = useState<Array<{ studentId: number; studentNo: string; name: string; yearLevel: number | null }>>([]);
  const [loadingRegistered, setLoadingRegistered] = useState(false);
  const [importOverlaps, setImportOverlaps] = useState<BookingOverlap[] | null>(null);
  const [sendInvitations, setSendInvitations] = useState(false);
  const [editingStudentKeys, setEditingStudentKeys] = useState<Record<string, boolean>>({});
  const fileInputRef = useRef<HTMLInputElement>(null);
  const previewListRef = useRef<HTMLDivElement>(null);
  const parseSequence = useRef(0);
  const meetingCounter = useRef(0);
  const runtime = useRuntimeConfig();
  const rooms = useRooms();

  useEffect(() => () => { parseSequence.current++; }, []);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    setLoadingRegistered(true);
    const loadAllStudents = async () => {
      const collected: AdminPerson[] = [];
      let page = 1;
      while (active) {
        const res = await getAdminPeopleApi({ kind: 'student', status: 'all', page });
        collected.push(...(res.people ?? []));
        if (!res.people?.length || collected.length >= res.total || page >= 50) break;
        page += 1;
      }
      if (!active) return;
      const activeStudents = collected
        .filter(p => p.status !== 'deactivated' && p.studentId != null && Boolean(p.studentNo))
        .map(p => ({
          studentId: Number(p.studentId),
          studentNo: String(p.studentNo),
          name: p.name,
          yearLevel: p.yearLevel ?? null,
        }));
      setRegisteredStudents(activeStudents);
    };
    loadAllStudents()
      .catch(() => { if (active) setRegisteredStudents([]); })
      .finally(() => { if (active) setLoadingRegistered(false); });
    return () => { active = false; };
  }, [isOpen]);

  const activeFaculty = useMemo(
    () => faculty.filter(member => member.status === 'active'),
    [faculty]
  );

  const validatedStudents = validateRosterStudents(parsedStudents, runtime.allowed_email_domains);

  const registeredByNumber = useMemo(() => {
    const map = new Map<string, { studentId: number; studentNo: string; name: string; yearLevel: number | null }>();
    for (const st of registeredStudents) {
      map.set(st.studentNo.trim().toLowerCase(), st);
    }
    return map;
  }, [registeredStudents]);

  const matchStateOf = (studentId: string): { kind: 'matched' | 'unregistered'; match?: { studentId: number; studentNo: string; name: string; yearLevel: number | null } } => {
    const key = studentId.trim().toLowerCase();
    if (!key) return { kind: 'unregistered' };
    const match = registeredByNumber.get(key);
    if (match) return { kind: 'matched', match };
    return { kind: 'unregistered' };
  };

  const readyMatchedStudents = validatedStudents.filter(student => {
    const m = matchStateOf(student.studentId);
    return student.included && student.reviewed && m.kind === 'matched';
  });
  const selectedNewStudents = validatedStudents.filter(student => {
    const m = matchStateOf(student.studentId);
    return student.included && m.kind === 'unregistered';
  });
  const isNewStudentRowValid = (student: ParsedRosterStudent): boolean => {
    const yl = student.yearLevel ?? draft?.yearLevel ?? 1;
    return student.status !== 'error' && Number.isInteger(yl) && yl >= 1 && yl <= 6;
  };
  const invalidNewStudents = selectedNewStudents.filter(student => !isNewStudentRowValid(student));
  const readyNewStudents = selectedNewStudents.filter(student => isNewStudentRowValid(student));
  const readyStudentsCount = readyMatchedStudents.length + readyNewStudents.length;

  const catalogCourse = draft
    ? catalogCourses.find(course => course.courseCode.toLowerCase() === draft.code.trim().toLowerCase())
    : undefined;
  const catalogLocked = Boolean(catalogCourse && (Number(catalogCourse.lectureUnits ?? 0) > 0 || Number(catalogCourse.labUnits ?? 0) > 0));
  const lectureUnits = catalogLocked ? String(catalogCourse?.lectureUnits ?? 0) : draft?.lectureUnits ?? '';
  const labUnits = catalogLocked ? String(catalogCourse?.labUnits ?? 0) : draft?.labUnits ?? '';
  const unitsNote = draft && catalogLocked && catalogCourse
    ? catalogUnitsNote(draft.code, draft.fileUnits, { lectureUnits: catalogCourse.lectureUnits, labUnits: catalogCourse.labUnits })
    : null;
  const slots: ClassSessionSlot[] = (draft?.meetings ?? []).map(meeting => ({
    id: meeting.id,
    type: meeting.component,
    room: meeting.room,
    days: [meeting.day],
    startTime: meeting.startTime,
    endTime: meeting.endTime,
  }));
  const fileTerm = pdfInfo ? termForHeader(pdfInfo.header, currentSchoolYear, academicTerms) : { termId: '' };
  const termId = draft?.termChoice ?? (fileTerm.termId || String(academicTerms[0]?.id ?? ''));
  const selectedTerm = academicTerms.find(term => term.id !== null && String(term.id) === termId);
  const selectedTermYear = selectedTerm?.schoolYear.replace(/\s/g, '');
  const pastTermProblem = selectedTerm && selectedTermYear !== currentSchoolYear.replace(/\s/g, '')
    ? `Selected academic term is for ${formatSchoolYear(selectedTermYear)}. Choose a term for the current school year (${formatSchoolYear(currentSchoolYear)}) to create this class.`
    : undefined;
  const termOverrideNotice = pdfInfo?.header.schoolYear && selectedTerm && selectedTermYear !== pdfInfo.header.schoolYear
    ? `The file says ${formatSchoolYear(pdfInfo.header.schoolYear)}; this class will use the selected term for ${formatSchoolYear(selectedTerm.schoolYear)}.`
    : undefined;
  const scheduleError = checkScheduleConflicts(slots, [], currentSchoolYear);
  const retiredRoomMsg = useMemo(() => {
    for (const slot of slots) {
      const err = retiredRoomError(rooms, slot.room);
      if (err) return err;
    }
    return null;
  }, [slots, rooms]);
  const baseProblems = draft ? newClassBlockers({
    code: draft.code,
    title: draft.title,
    section: draft.section,
    lectureUnits,
    labUnits,
    termId,
    pastYear: pastTermProblem,
    noTerm: 'noTerm' in fileTerm && !draft.termChoice ? fileTerm.noTerm : undefined,
    rooms: slots.map(slot => slot.room),
    scheduleError,
  }) : [];
  const classProblems = [
    ...(!facultyUserId ? ['Choose an active Faculty member.'] : []),
    ...baseProblems,
    ...(retiredRoomMsg ? [retiredRoomMsg] : []),
    ...(invalidNewStudents.length > 0 ? [`Fix ${invalidNewStudents.length} selected new student row(s) with missing or invalid details before creating the class.`] : []),
  ];
  const problemFor = (message: string) => classProblems.find(problem => problem === message);
  const termProblem = classProblems.find(problem => problem.startsWith('Selected academic term ') || problem.startsWith('No defined term matches ') || problem.startsWith('This file is for ') || problem === 'Choose an academic term.');
  const overlapMatch = scheduleError?.match(/^Internal Conflict: (.+?) \(Session (\d+)\) and (.+?) \(Session (\d+)\) overlap on (.+?) at the same time\.$/);

  const updateDraft = (changes: Partial<AdminClassDraft>) => setDraft(previous => previous && { ...previous, ...changes });
  const updateMeeting = (id: string, changes: Partial<AdminClassDraft['meetings'][number]>) => setDraft(previous => previous && {
    ...previous,
    meetings: previous.meetings.map(meeting => meeting.id === id ? { ...meeting, ...changes } : meeting),
  });
  const newMeeting = (component: 'Lecture' | 'Laboratory', day: string, startTime: string, endTime: string, room: string) => ({
    id: `admin-import-meeting-${++meetingCounter.current}`,
    component,
    day,
    startTime,
    endTime,
    room,
  });
  const buildDraft = (header?: RosterPDFHeader): AdminClassDraft => ({
    code: header?.courseCode ?? '',
    title: header?.courseTitle ?? '',
    section: header?.section ?? '',
    yearLevel: header?.yearLevel ?? 1,
    lectureUnits: header?.lectureUnits === undefined ? '3' : String(header.lectureUnits),
    labUnits: header?.labUnits === undefined ? '0' : String(header.labUnits),
    termChoice: null,
    fileUnits: { lectureUnits: header?.lectureUnits, labUnits: header?.labUnits },
    meetings: (header?.meetings ?? []).map(meeting => newMeeting(meeting.component, meeting.day, displayMeetingTime(meeting.startTime), displayMeetingTime(meeting.endTime), meeting.room)),
    notRead: header?.notRead ?? [],
  });

  const failFile = (message: string, detail?: string) => {
    setFile(null);
    setParsedStudents([]);
    setPdfInfo(null);
    setDraft(null);
    setPositionalCsv(false);
    setFileError(detail ? { message, detail } : { message });
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleFileChange = async (selectedFile: File) => {
    if (isSubmitting || isParsing) return;
    const sequence = ++parseSequence.current;
    setFile(selectedFile);
    setIsParsing(true);
    setParsedStudents([]);
    setPdfInfo(null);
    setDraft(null);
    setPositionalCsv(false);
    setFileError(null);
    setTargetReviewed(false);
    setSubmitError('');
    setSendInvitations(false);
    setEditingStudentKeys({});

    try {
      const fileName = selectedFile.name.toLowerCase();
      if (fileName.endsWith('.pdf')) {
        const buffer = await selectedFile.arrayBuffer();
        const { parseRosterPDF } = await import('../utils/rosterPDF');
        const { students: parsed, ...info } = await parseRosterPDF(buffer);
        if (sequence !== parseSequence.current) return;
        if (parsed.length === 0) {
          failFile(PDF_NO_ROWS_ERROR);
        } else {
          setParsedStudents(parsed);
          setPdfInfo({ ...info, read: parsed.length });
          setDraft(buildDraft(info.header));
          showFeedback(`Previewed ${parsed.length} student record(s). Pick an assigned Faculty member and review the class details.`, 'info');
        }
      } else if (!/\.(csv|tsv|txt)$/i.test(fileName)) {
        failFile(UNSUPPORTED_TYPE_ERROR);
      } else {
        const text = await selectedFile.text();
        try {
          const parsed = parseCSVRoster(text);
          if (sequence !== parseSequence.current) return;
          if (parsed.students.length === 0) {
            failFile(CSV_LAYOUT_ERROR, 'No student records were found in the uploaded file.');
          } else {
            setParsedStudents(parsed.students);
            setDraft(buildDraft());
            setPositionalCsv(parsed.positional);
            if (!parsed.positional) showFeedback(`Parsed ${parsed.students.length} student record(s) from CSV.`, 'success');
          }
        } catch (csvError: any) {
          if (sequence !== parseSequence.current) return;
          failFile(CSV_LAYOUT_ERROR, typeof csvError?.message === 'string' ? csvError.message : undefined);
        }
      }
    } catch (err: any) {
      if (sequence !== parseSequence.current) return;
      const reason = typeof err?.message === 'string' ? err.message.trim() : '';
      if (/no readable text/i.test(reason)) failFile(PDF_SCANNED_ERROR, reason);
      else if (/^Page \d+:/i.test(reason)) failFile(PDF_LAYOUT_ERROR, reason);
      else failFile(PDF_UNREADABLE_ERROR, reason || undefined);
    } finally {
      if (sequence === parseSequence.current) setIsParsing(false);
    }
  };

  const handleRemoveStudent = (tempKey: string) => {
    setParsedStudents(prev => prev.filter(s => s.tempKey !== tempKey));
  };

  const handleToggleInclude = (tempKey: string, checked: boolean) => {
    setParsedStudents(prev => prev.map(s => s.tempKey === tempKey ? { ...s, included: checked, reviewed: checked } : s));
  };

  const handleUpdateStudentField = (tempKey: string, changes: Partial<ParsedRosterStudent>) => {
    setParsedStudents(prev => prev.map(s => s.tempKey === tempKey ? { ...s, ...changes, reviewed: true } : s));
  };

  const toggleEditStudent = (tempKey: string) => {
    setEditingStudentKeys(prev => ({ ...prev, [tempKey]: !prev[tempKey] }));
  };

  const handleSubmit = async (confirmOverlap = false) => {
    if (isSubmitting || runtime.loading || !draft) return;
    if (!targetReviewed) {
      showFeedback('Review the class details and student rows before creating the class.', 'error');
      return;
    }
    if (classProblems.length > 0) {
      showFeedback(classProblems[0], 'error');
      return;
    }

    const includesLecture = Number(lectureUnits) > 0;
    const includesLab = Number(labUnits) > 0;
    const roundUnits = (value: string) => Math.round(Number(value) * 10) / 10;
    const { lecRoom, labRoom, meetings } = formatSessionsForSubmission(slots);
    const csName = `${draft.code.trim()}-${draft.section.trim()}`;
    const studentIds = readyMatchedStudents
      .map(st => matchStateOf(st.studentId).match?.studentId)
      .filter((id): id is number => typeof id === 'number' && id > 0);
    const newStudents = readyNewStudents.map(st => ({
      studentNumber: st.studentId.trim(),
      firstName: st.firstName.trim(),
      middleName: st.middleName?.trim() || undefined,
      lastName: st.lastName.trim(),
      email: st.email.trim(),
      yearLevel: st.yearLevel ?? draft.yearLevel,
      contact: st.contact?.trim() || undefined,
      sex: (st.sex === 'M' || st.sex === 'F' || st.sex === 'Other' ? st.sex : undefined) as 'M' | 'F' | 'Other' | undefined,
    }));

    setIsSubmitting(true);
    setSubmitError('');
    try {
      const res = await createAdminClassApi({
        facultyUserId: Number(facultyUserId),
        csName,
        courseId: catalogCourse && catalogCourse.courseId > 0 ? catalogCourse.courseId : undefined,
        courseCode: draft.code.trim(),
        courseName: draft.title.trim(),
        academicTermId: Number(termId),
        yearLevel: draft.yearLevel,
        block: draft.section.trim(),
        lecRoom: includesLecture ? (lecRoom || undefined) : undefined,
        labRoom: includesLab ? (labRoom || undefined) : undefined,
        lectureUnits: includesLecture ? roundUnits(lectureUnits) : null,
        labUnits: includesLab ? roundUnits(labUnits) : null,
        meetings,
        studentIds: studentIds.length > 0 ? studentIds : undefined,
        newStudents: newStudents.length > 0 ? newStudents : undefined,
        sendInvitations: newStudents.length > 0 ? sendInvitations : undefined,
        ...(confirmOverlap ? { confirmOverlap: true } : {}),
      });
      const parts: string[] = [];
      if (res.createdStudentsCount > 0) parts.push(`${res.createdStudentsCount} new student(s) registered`);
      if (res.enrolledCount > 0) parts.push(`${res.enrolledCount} student(s) enrolled`);
      if (res.invitedCount > 0) parts.push(`${res.invitedCount} invitation(s) sent`);
      const suffix = parts.length > 0 ? ` (${parts.join(', ')})` : '';
      showFeedback(`Class ${csName} created${suffix}.`, 'success');
      await onSuccess();
      onClose();
    } catch (error: any) {
      const overlaps = overlapsFrom(error, 'CLASS_SESSION_OVERLAP');
      if (overlaps) {
        setImportOverlaps(overlaps);
        return;
      }
      const message = error?.message || 'Failed to create class section.';
      setSubmitError(message);
      showFeedback(message, 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const filteredPreview = validatedStudents.filter(s => {
    if (!searchFilter.trim()) return true;
    const q = searchFilter.toLowerCase();
    return (
      s.studentId.toLowerCase().includes(q) ||
      s.firstName.toLowerCase().includes(q) ||
      s.lastName.toLowerCase().includes(q) ||
      s.email.toLowerCase().includes(q)
    );
  });
  const orderedPreview = sortRosterPreviewRows(filteredPreview);
  const filterActive = searchFilter.trim().length > 0;
  const selectableStudents = filteredPreview.filter(student => !student.possibleCrossedOut);
  const unregisteredCount = validatedStudents.filter(student => matchStateOf(student.studentId).kind === 'unregistered').length;
  const allSelectableStudentsSelected = selectableStudents.length > 0 && selectableStudents.every(student => student.included);

  const handleSelectAllStudents = () => {
    const selected = !allSelectableStudentsSelected;
    const selectableKeys = new Set(selectableStudents.map(student => student.tempKey));
    setParsedStudents(previous => previous.map(student => selectableKeys.has(student.tempKey)
      ? { ...student, included: selected, reviewed: selected }
      : student));
    if (selected && previewListRef.current) {
      previewListRef.current.scrollTop = 0;
    }
  };

  const submitDisabledReason = isSubmitting || isParsing ? ''
    : runtime.loading ? 'Wait for the page setup to finish loading.'
    : !draft ? 'Upload a BU Class List PDF or CSV file to begin.'
    : classProblems.length > 0 ? classProblems[0]
    : !targetReviewed ? 'Tick the review box above to enable class creation.'
    : '';

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => { if (!isSubmitting) onClose(); }}
      title="Import Class from Class List"
      size="xl"
    >
      <div className="space-y-5 font-sans text-sm">
        <fieldset disabled={isSubmitting} className="space-y-4 min-w-0 text-left">
          {file && (
            <div role="note" className="space-y-0.5 rounded-xl border border-slate-200 bg-slate-50 p-3 text-left text-xs leading-5 text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
              <p>{pdfInfo?.official && <strong className="mr-1">Official class list.</strong>}Review the class details, choose an active Faculty member, and select Students to enroll when creating the class.</p>
              <p>Selected Students who are not yet in DentiSYS will be registered and enrolled in one step.</p>
            </div>
          )}

          {(!file || (!isParsing && !draft)) && (
            <div className="space-y-2">
              <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                Class List File (.pdf, .csv, .tsv, .txt)
              </span>
              <div
                onClick={() => fileInputRef.current?.click()}
                className="border-2 border-dashed border-slate-300 dark:border-slate-700 hover:border-accent-500 dark:hover:border-accent-500 rounded-2xl p-6 text-center cursor-pointer bg-slate-50/40 dark:bg-slate-900/30 transition-all group"
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  id="admin-class-import-file"
                  aria-label="Official class list PDF or roster file"
                  aria-invalid={Boolean(fileError)}
                  aria-describedby={fileError ? 'admin-class-file-error' : undefined}
                  disabled={isParsing || isSubmitting}
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleFileChange(f);
                  }}
                />
                <div className="flex flex-col items-center justify-center gap-2">
                  <div className="w-12 h-12 rounded-2xl bg-accent-50 dark:bg-accent-950/40 border border-accent-200 dark:border-accent-800 flex items-center justify-center text-accent-600 dark:text-accent-400 group-hover:scale-105 transition-transform">
                    <Upload className="w-6 h-6" />
                  </div>
                  <div>
                    <p className="font-extrabold text-sm text-slate-800 dark:text-slate-100">
                      {file ? file.name : 'Click to select a BU Class List PDF or CSV'}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Official BU class list PDFs prefill course, section, units, schedule, and students.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          )}

          {fileError && (
            <div id="admin-class-file-error" role="alert" className={fileErrorRoseCls}>
              <b className="flex items-start gap-1.5">
                <AlertTriangle className="mt-0.5 w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{fileError.message}</span>
              </b>
              {fileError.detail && <p className="mt-1 pl-[1.375rem] text-[11px] font-normal">{fileError.detail}</p>}
            </div>
          )}

          {isParsing && (
            <div role="status" className="p-12 text-center text-sm font-semibold text-slate-500 dark:text-slate-400">Extracting class details and student records...</div>
          )}

          {!isParsing && positionalCsv && parsedStudents.length > 0 && (
            <div role="status" className={fileErrorAmberCls}>
              {CSV_POSITIONAL_WARNING}
            </div>
          )}

          {!isParsing && draft && (
            <div className="p-4 rounded-2xl bg-slate-50/80 dark:bg-slate-900/60 border border-slate-200/90 dark:border-slate-800 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">Class Details</h3>
                <button
                  type="button"
                  onClick={() => {
                    parseSequence.current++;
                    setFile(null);
                    setParsedStudents([]);
                    setPdfInfo(null);
                    setDraft(null);
                    setTargetReviewed(false);
                    setSubmitError('');
                    setFileError(null);
                    setPositionalCsv(false);
                    if (fileInputRef.current) fileInputRef.current.value = '';
                  }}
                  className="text-xs font-bold text-accent-700 hover:underline dark:text-accent-300 cursor-pointer"
                >
                  Choose a different file
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className={`${labelCls} sm:col-span-3`}>
                  Assigned Faculty *
                  <select
                    aria-label="Assigned Faculty"
                    value={facultyUserId}
                    onChange={e => setFacultyUserId(e.target.value)}
                    aria-invalid={!facultyUserId}
                    className={`mt-1 cursor-pointer ${fieldCls} ${!facultyUserId ? invalidFieldCls : ''}`}
                  >
                    <option value="">Choose an active Faculty member</option>
                    {activeFaculty.map(member => (
                      <option key={member.userId} value={String(member.userId)}>{sheetName(member)}</option>
                    ))}
                  </select>
                </label>

                <label className={labelCls}>Course Code *
                  <input type="text" maxLength={50} value={draft.code} onChange={e => updateDraft({ code: e.target.value.toUpperCase() })} aria-invalid={Boolean(problemFor('Enter a course code.'))} className={`mt-1 ${fieldCls} ${problemFor('Enter a course code.') ? invalidFieldCls : ''}`} />
                  {problemFor('Enter a course code.') && <span role="alert" className="mt-1 block text-xs font-medium text-rose-700 dark:text-rose-300">Enter a course code.</span>}
                </label>

                <label className={labelCls}>Course Title *
                  <input type="text" maxLength={255} value={draft.title} onChange={e => updateDraft({ title: e.target.value })} aria-invalid={Boolean(problemFor('Enter the course title.'))} className={`mt-1 ${fieldCls} ${problemFor('Enter the course title.') ? invalidFieldCls : ''}`} />
                  {problemFor('Enter the course title.') && <span role="alert" className="mt-1 block text-xs font-medium text-rose-700 dark:text-rose-300">Enter the course title.</span>}
                </label>

                <label className={labelCls}>Section / Block *
                  <input type="text" maxLength={50} value={draft.section} onChange={e => updateDraft({ section: e.target.value.toUpperCase() })} aria-invalid={Boolean(problemFor('Enter the section or block.'))} className={`mt-1 ${fieldCls} ${problemFor('Enter the section or block.') ? invalidFieldCls : ''}`} />
                  {problemFor('Enter the section or block.') && <span role="alert" className="mt-1 block text-xs font-medium text-rose-700 dark:text-rose-300">Enter a section or block.</span>}
                </label>

                <label className={labelCls}>Year Level *
                  <select value={draft.yearLevel} onChange={e => updateDraft({ yearLevel: Number(e.target.value) })} className={`mt-1 cursor-pointer ${fieldCls}`}>
                    {[1, 2, 3, 4, 5, 6].map(year => <option key={year} value={year}>Year {year}</option>)}
                  </select>
                </label>

                <label className={labelCls}>Lecture Units
                  <input type="number" min={0} max={20} step={0.5} value={lectureUnits} disabled={catalogLocked} onChange={e => updateDraft({ lectureUnits: e.target.value })} aria-invalid={Boolean(problemFor('Enter units between 0.5 and 20.'))} className={`mt-1 ${fieldCls} ${problemFor('Enter units between 0.5 and 20.') ? invalidFieldCls : ''}`} />
                </label>

                <label className={labelCls}>Laboratory Units
                  <input type="number" min={0} max={20} step={0.5} value={labUnits} disabled={catalogLocked} onChange={e => updateDraft({ labUnits: e.target.value })} aria-invalid={Boolean(problemFor('Enter units between 0.5 and 20.'))} className={`mt-1 ${fieldCls} ${problemFor('Enter units between 0.5 and 20.') ? invalidFieldCls : ''}`} />
                </label>

                <label className={`${labelCls} sm:col-span-3`}>Academic Term *
                  <select value={termId} onChange={e => updateDraft({ termChoice: e.target.value })} aria-invalid={Boolean(termProblem)} className={`mt-1 cursor-pointer ${fieldCls} ${termProblem ? invalidFieldCls : ''}`}>
                    <option value="">Choose a term</option>
                    {academicTerms.filter(term => term.id !== null).map(term => (
                      <option key={term.id} value={String(term.id)}>
                        {term.semester} {formatSchoolYear(term.schoolYear)}{term.schoolYear.replace(/\s/g, '') === currentSchoolYear.replace(/\s/g, '') ? ' (Current year)' : ''} ({term.startDate} - {term.endDate})
                      </option>
                    ))}
                  </select>
                  {termProblem && <span role="alert" className="mt-1 block text-xs font-medium text-rose-700 dark:text-rose-300">{termProblem}</span>}
                  {termOverrideNotice && <span className="mt-1 block text-xs font-normal text-slate-500 dark:text-slate-400">{termOverrideNotice}</span>}
                </label>
              </div>

              {unitsNote
                ? <div role="alert" className={fileErrorAmberCls}>{unitsNote}</div>
                : Number(labUnits) === 0 && Number(lectureUnits) > 0 && <p className="text-xs text-slate-500 dark:text-slate-400">Laboratory units 0: this class is graded <b>Lecture only</b>.</p>}

              <h4 className="pt-1 text-sm font-semibold text-slate-700 dark:text-slate-200">Meetings</h4>
              {draft.meetings.map((meeting, index) => {
                const meetingHasOverlap = Boolean(overlapMatch && [Number(overlapMatch[2]), Number(overlapMatch[4])].includes(index + 1));
                const roomIsMissing = !meeting.room.trim() && Boolean(problemFor('Every meeting needs a room.'));
                return (
                  <div key={meeting.id} className={`grid grid-cols-2 sm:grid-cols-6 gap-2 items-start ${meetingHasOverlap ? 'rounded-lg bg-rose-50/70 dark:bg-rose-950/20 p-1' : ''}`}>
                    <select aria-label={`Meeting ${index + 1} day`} value={meeting.day} onChange={e => updateMeeting(meeting.id, { day: e.target.value })} aria-invalid={meetingHasOverlap} className={`cursor-pointer ${fieldCls} ${meetingHasOverlap ? invalidFieldCls : ''}`}>
                      {SCHEDULE_DAYS.map(day => <option key={day} value={day}>{day}</option>)}
                    </select>
                    <select aria-label={`Meeting ${index + 1} component`} value={meeting.component} onChange={e => updateMeeting(meeting.id, { component: e.target.value as 'Lecture' | 'Laboratory' })} className={`cursor-pointer ${fieldCls}`}>
                      <option value="Lecture">Lecture</option>
                      <option value="Laboratory">Laboratory</option>
                    </select>
                    {(['startTime', 'endTime'] as const).map(key => (
                      <select key={key} aria-label={`Meeting ${index + 1} ${key === 'startTime' ? 'start' : 'end'} time`} value={meeting[key]} onChange={e => updateMeeting(meeting.id, { [key]: e.target.value })} aria-invalid={meetingHasOverlap} className={`cursor-pointer ${fieldCls} ${meetingHasOverlap ? invalidFieldCls : ''}`}>
                        {Array.from(new Set([...SCHEDULE_TIME_SLOTS, meeting[key]])).map(time => <option key={time} value={time}>{time}</option>)}
                      </select>
                    ))}
                    <div>
                      <RoomSelector
                        id={`admin-import-room-${meeting.id}`}
                        value={meeting.room}
                        onChange={room => updateMeeting(meeting.id, { room })}
                        placeholder="Room"
                      />
                      {roomIsMissing && <span role="alert" className="mt-1 block text-xs font-medium text-rose-700 dark:text-rose-300">Enter a room.</span>}
                    </div>
                    <button type="button" aria-label={`Remove meeting ${index + 1}`} onClick={() => setDraft(previous => previous && { ...previous, meetings: previous.meetings.filter(item => item.id !== meeting.id) })} className="p-2 rounded-lg text-slate-500 dark:text-slate-400 hover:text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors justify-self-start">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}

              {scheduleError && !problemFor('Every meeting needs a room.') && (
                <p role="alert" className={fileErrorRoseCls}>{scheduleError}</p>
              )}
              {retiredRoomMsg && (
                <p role="alert" className={fileErrorRoseCls}>{retiredRoomMsg}</p>
              )}

              <button type="button" onClick={() => setDraft(previous => previous && { ...previous, meetings: [...previous.meetings, newMeeting('Lecture', 'Mon', '08:00 AM', '09:00 AM', '')] })} className="inline-flex items-center gap-1 text-xs font-bold text-accent-700 dark:text-accent-300 hover:underline cursor-pointer">
                <Plus className="w-3.5 h-3.5" />
                Add meeting
              </button>

              {draft.notRead.length > 0 && (
                <div role="alert" className={fileErrorAmberCls}>
                  {draft.notRead.map(line => <div key={line}>Not read: <b>{line}</b></div>)}
                  Add it as a meeting by hand if it is needed.
                </div>
              )}
            </div>
          )}

          {!isParsing && parsedStudents.length > 0 && (
            <div className="space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Users className="w-4 h-4 text-accent-600" />
                  <span className="font-semibold text-slate-800 dark:text-slate-100 text-sm">
                    Parsed Students ({parsedStudents.length})
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-accent-100 dark:bg-accent-950/50 text-accent-800 dark:text-accent-300 text-xs font-bold">
                    {readyStudentsCount} Ready to enroll
                  </span>
                  {unregisteredCount > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 text-xs font-semibold">
                      {unregisteredCount} New student{unregisteredCount === 1 ? '' : 's'}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <NamesToggle />
                  <button
                    type="button"
                    onClick={handleSelectAllStudents}
                    disabled={selectableStudents.length === 0}
                    aria-pressed={allSelectableStudentsSelected}
                    className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition-colors hover:border-accent-300 hover:bg-accent-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-accent-700 dark:hover:bg-accent-950/40"
                  >
                    {filterActive
                      ? `${allSelectableStudentsSelected ? 'Clear' : 'Select'} the ${selectableStudents.length} shown`
                      : allSelectableStudentsSelected ? 'Clear selection' : 'Select all'}
                  </button>
                  <div className="relative w-full sm:w-48">
                    <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      placeholder="Filter preview..."
                      value={searchFilter}
                      onChange={(e) => setSearchFilter(e.target.value)}
                      className="w-full pl-8 pr-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm focus:outline-none focus:ring-2 focus:ring-accent-500"
                    />
                  </div>
                </div>
              </div>

              {loadingRegistered && <p role="status" className="text-xs text-slate-500 dark:text-slate-400">Matching Student Numbers against registered Students...</p>}
              {pdfInfo?.total != null && (pdfInfo.total === pdfInfo.read
                ? <p role="status" className="text-xs font-semibold text-accent-700 dark:text-accent-300">{pdfInfo.read} of {pdfInfo.total} students read</p>
                : <p role="alert" className={fileErrorAmberCls}>The file lists {pdfInfo.total} students, but {pdfInfo.read} {pdfInfo.read === 1 ? 'was' : 'were'} read. Check the PDF before saving.</p>)}

              <div ref={previewListRef} role="table" aria-label="Student roster preview" className="max-h-80 overflow-y-auto overflow-x-hidden rounded-xl border border-slate-200 bg-slate-50/70 dark:border-slate-800 dark:bg-slate-950/30">
                <div role="rowgroup" className="divide-y divide-slate-200 dark:divide-slate-800">
                  {orderedPreview.map(st => {
                    const state = matchStateOf(st.studentId);
                    const isNew = state.kind === 'unregistered';
                    const isValidNew = !isNew || isNewStudentRowValid(st);
                    const isEditing = isNew && (Boolean(editingStudentKeys[st.tempKey]) || (st.included && !isValidNew));
                    const displayName = state.match?.name ?? `${st.lastName}, ${st.firstName}${st.middleName ? ` ${st.middleName}` : ''}`;
                    return (
                      <div role="row" key={st.tempKey} className="p-3.5 transition-colors bg-white hover:bg-accent-50/40 dark:bg-slate-900 dark:hover:bg-slate-800/50 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex items-center gap-3 min-w-0">
                            <input
                              type="checkbox"
                              aria-label={`Include student ${st.studentId}`}
                              checked={st.included}
                              onChange={event => handleToggleInclude(st.tempKey, event.target.checked)}
                              className="h-4 w-4 rounded accent-accent-600 shrink-0"
                            />
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono text-xs font-bold text-slate-800 dark:text-slate-100">{st.studentId || '(no Student No.)'}</span>
                                <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                                  <StudentName name={displayName} studentKey={st.studentId || st.tempKey} />
                                </span>
                                {(state.match?.yearLevel ?? st.yearLevel ?? draft?.yearLevel) ? (
                                  <span className="rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[10px] font-bold text-slate-600 dark:text-slate-300">
                                    Year {state.match?.yearLevel ?? st.yearLevel ?? draft?.yearLevel}
                                  </span>
                                ) : null}
                              </div>
                              {isNew && st.email && (
                                <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 truncate">{st.email}</p>
                              )}
                              {st.possibleCrossedOut && <p className="mt-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300">Possible crossed-out row</p>}
                              {isNew && st.included && st.status === 'error' && st.validationMessage && (
                                <p role="alert" className="mt-0.5 text-[11px] font-semibold text-rose-700 dark:text-rose-300">{st.validationMessage}</p>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            {state.kind === 'matched' && (
                              <span className="rounded-full bg-emerald-50 dark:bg-emerald-950/40 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                                Registered - ready to enroll
                              </span>
                            )}
                            {isNew && (
                              <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${isValidNew ? 'bg-accent-50 dark:bg-accent-950/40 text-accent-700 dark:text-accent-300' : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300'}`}>
                                {isValidNew ? 'New student - will be registered & enrolled' : 'New student - fix details'}
                              </span>
                            )}
                            {isNew && (
                              <button
                                type="button"
                                onClick={() => toggleEditStudent(st.tempKey)}
                                aria-label={`Edit new student ${st.studentId || st.tempKey}`}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                              >
                                <Pencil className="h-3 w-3" />
                                {isEditing ? 'Done' : 'Edit'}
                              </button>
                            )}
                            <button type="button" onClick={() => handleRemoveStudent(st.tempKey)} aria-label={`Remove student ${st.studentId} from preview`} className="rounded-lg p-1 text-slate-500 transition-colors hover:bg-rose-50 hover:text-rose-500 dark:text-slate-400 dark:hover:bg-rose-950/40">
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                        {isEditing && (
                          <div className="grid grid-cols-1 sm:grid-cols-6 gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                            <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 sm:col-span-2">
                              Student Number
                              <input
                                type="text"
                                value={st.studentId}
                                onChange={e => handleUpdateStudentField(st.tempKey, { studentId: e.target.value })}
                                className="mt-0.5 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs text-slate-800 dark:text-slate-100"
                              />
                            </label>
                            <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 sm:col-span-2">
                              First Name
                              <input
                                type="text"
                                value={st.firstName}
                                onChange={e => handleUpdateStudentField(st.tempKey, { firstName: e.target.value })}
                                className="mt-0.5 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs text-slate-800 dark:text-slate-100"
                              />
                            </label>
                            <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 sm:col-span-2">
                              Last Name
                              <input
                                type="text"
                                value={st.lastName}
                                onChange={e => handleUpdateStudentField(st.tempKey, { lastName: e.target.value })}
                                className="mt-0.5 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs text-slate-800 dark:text-slate-100"
                              />
                            </label>
                            <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 sm:col-span-2">
                              Middle Name
                              <input
                                type="text"
                                value={st.middleName}
                                onChange={e => handleUpdateStudentField(st.tempKey, { middleName: e.target.value })}
                                className="mt-0.5 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs text-slate-800 dark:text-slate-100"
                              />
                            </label>
                            <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 sm:col-span-3">
                              BU Email
                              <input
                                type="email"
                                value={st.email}
                                onChange={e => handleUpdateStudentField(st.tempKey, { email: e.target.value })}
                                className="mt-0.5 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs text-slate-800 dark:text-slate-100"
                              />
                            </label>
                            <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 sm:col-span-1">
                              Year
                              <select
                                value={st.yearLevel ?? draft?.yearLevel ?? 1}
                                onChange={e => handleUpdateStudentField(st.tempKey, { yearLevel: Number(e.target.value) })}
                                className="mt-0.5 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1.5 text-xs text-slate-800 dark:text-slate-100"
                              >
                                {[1, 2, 3, 4, 5, 6].map(y => <option key={y} value={y}>{y}</option>)}
                              </select>
                            </label>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {draft && unregisteredCount > 0 && (
            <label className="flex items-start gap-2 text-xs leading-5 text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={sendInvitations}
                onChange={event => setSendInvitations(event.target.checked)}
                className="mt-0.5 h-4 w-4 rounded accent-accent-600 shrink-0"
              />
              Send activation invitations to newly registered students
            </label>
          )}

          {draft && (
            <label className="flex items-start gap-2 text-xs leading-5 text-slate-700 dark:text-slate-300">
              <input type="checkbox" checked={targetReviewed} onChange={event => setTargetReviewed(event.target.checked)} />
              I reviewed the class details, assigned Faculty, and student rows from this file.
            </label>
          )}

          {submitError && <p role="alert" className={fileErrorRoseCls}>{submitError}</p>}

          <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-end gap-2">
            {submitDisabledReason && <span className="mr-auto min-w-0 text-xs text-slate-500 dark:text-slate-400">{submitDisabledReason}</span>}
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 font-bold text-xs cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleSubmit(false)}
              disabled={isSubmitting || isParsing || runtime.loading || !draft || !targetReviewed || classProblems.length > 0}
              className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-accent-600 hover:bg-accent-700 disabled:opacity-50 disabled:cursor-not-allowed text-white font-extrabold text-xs shadow-md shadow-accent-600/20 transition-all cursor-pointer"
            >
              {isSubmitting ? <RefreshCw className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
              <span>
                {isSubmitting
                  ? 'Creating class...'
                  : readyStudentsCount > 0
                    ? `Create class & enroll ${readyStudentsCount} student${readyStudentsCount === 1 ? '' : 's'}`
                    : 'Create class'}
              </span>
            </button>
          </div>
        </fieldset>
      </div>
      <OverlapConfirmModal
        overlaps={importOverlaps}
        forClass
        onCancel={() => setImportOverlaps(null)}
        onConfirm={() => { setImportOverlaps(null); void handleSubmit(true); }}
      />
    </Modal>
  );
};
