import { formatSchoolYear } from '../utils/schoolYear';
import React, { useState, useRef, useEffect, useMemo } from 'react';
import {
  Upload,
  CheckCircle2,
  Plus,
  RefreshCw,
  Trash2,
  Users,
  Search,
  AlertTriangle,
} from 'lucide-react';
import { Modal } from './Modal';
import { OverlapConfirmModal, overlapsFrom, type BookingOverlap } from './OverlapConfirmModal';
import { showFeedback } from './FeedbackCenter';
import { NamesToggle, StudentName } from './NamePrivacyToggle';
import {
  ParsedRosterStudent,
  parseCSVRoster,
  validateRosterStudents,
  sortRosterPreviewRows,
  compareRosterHeader,
  findClassMatchingHeader,
  termForHeader,
  catalogUnitsNote,
  newClassBlockers,
  type RosterPDFHeader,
  type RosterPDFResult,
} from '../utils/rosterImportHelper';
import {
  checkScheduleConflicts,
  displayMeetingTime,
  formatSessionsForSubmission,
  SCHEDULE_DAYS,
  SCHEDULE_TIME_SLOTS,
  type ClassSessionSlot,
} from '../utils/scheduleHelper';
import {
  createFacultyClassApi,
  enrollStudentsInClassApi,
  getAvailableStudentsForClassApi,
  FacultyClassItem,
  type AcademicTerm,
  type CourseCatalogItem,
} from '../services/apiClient';
import { useRuntimeConfig } from '../context/RuntimeConfigContext';

interface RosterImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  classes: FacultyClassItem[];
  defaultClassId?: number;
  studentsOnly?: boolean;
  currentSchoolYear: string;
  existingStudents: Array<{ id: string; studentId: string; classSections?: Array<{ classId: string }> }>;
  courses: CourseCatalogItem[];
  academicTerms: AcademicTerm[];
  onSuccess: () => Promise<void>;
}

/** Step 1 value for "New class from this file". */
const NEW_CLASS = -1;

/** The new-class form, prefilled from the file header. Meeting times use the 12-hour labels Create Class uses. */
interface NewClassDraft {
  code: string; title: string; section: string; yearLevel: number; lectureUnits: string; labUnits: string;
  /** null until the Faculty picks a term; the file's own term (found from the Dean's list) applies meanwhile. */
  termChoice: string | null; fileUnits: { lectureUnits?: number; labUnits?: number };
  meetings: Array<{ id: string; component: 'Lecture' | 'Laboratory'; day: string; startTime: string; endTime: string; room: string }>;
  notRead: string[];
}

const labelCls = 'block text-xs font-semibold leading-5 text-slate-600 dark:text-slate-300';
const fieldCls = 'w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500';
const invalidFieldCls = '!border-rose-500 !bg-rose-50/70 dark:!border-rose-400 dark:!bg-rose-950/30 focus:!ring-rose-500';

// One persistent banner per whole-file failure cause (T3). These sit beside the file chooser and never auto-dismiss.
const UNSUPPORTED_TYPE_ERROR = 'This file type is not supported. Choose the official class list PDF, or a CSV, TSV or TXT roster file.';
const PDF_LAYOUT_ERROR = 'This PDF does not use the class list layout, so no students were read. Use the official list of enrolled students PDF, or a CSV roster file.';
const PDF_SCANNED_ERROR = 'This PDF has no readable text, so no students were read. Use the official list of enrolled students PDF, or a CSV roster file.';
const PDF_UNREADABLE_ERROR = 'This PDF could not be read, so no students were read. Use the official list of enrolled students PDF, or a CSV roster file.';
const PDF_NO_ROWS_ERROR = 'No students were read from this PDF. Check that it is the official list of enrolled students PDF, or use a CSV roster file.';
const CSV_LAYOUT_ERROR = "This file's columns do not match the roster layout, so no students were read. Check the column headings or use the official class list PDF.";
// Amber warning, not an error: the rows were read by column position (headerless CSV support is kept).
const CSV_POSITIONAL_WARNING = 'No column headings were recognised, so this file was read by column position. Check the preview against your file.';
const fileErrorNoteCls = 'rounded-xl border p-3 text-xs';
const fileErrorRoseCls = `${fileErrorNoteCls} border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200`;
const fileErrorAmberCls = `${fileErrorNoteCls} border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200`;

export const RosterImportModal: React.FC<RosterImportModalProps> = ({
  isOpen,
  onClose,
  classes,
  defaultClassId,
  studentsOnly = false,
  currentSchoolYear,
  existingStudents,
  courses,
  academicTerms,
  onSuccess,
}) => {
  const [selectedClassId, setSelectedClassId] = useState<number>(defaultClassId || classes[0]?.csId || 0);
  const [file, setFile] = useState<File | null>(null);
  const [isParsing, setIsParsing] = useState(false);
  const [parsedStudents, setParsedStudents] = useState<ParsedRosterStudent[]>([]);
  const [searchFilter, setSearchFilter] = useState('');
  const [isImporting, setIsImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<{ current: number; total: number; name: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const previewListRef = useRef<HTMLDivElement>(null);
  const parseSequence = useRef(0);
  const runtime = useRuntimeConfig();
  const [targetReviewed, setTargetReviewed] = useState(false);
  const [importErrors, setImportErrors] = useState<string[]>([]);
  const [pdfInfo, setPdfInfo] = useState<(Omit<RosterPDFResult, 'students'> & { read: number }) | null>(null);
  const [draft, setDraft] = useState<NewClassDraft | null>(null);
  const [pickedFromFile, setPickedFromFile] = useState(false);
  const [chooseExistingClass, setChooseExistingClass] = useState(false);
  const [matchPrompt, setMatchPrompt] = useState('');
  const [createdCsId, setCreatedCsId] = useState<number | null>(null);
  const [classNotice, setClassNotice] = useState('');
  const [fileError, setFileError] = useState<{ message: string; detail?: string } | null>(null);
  const [positionalCsv, setPositionalCsv] = useState(false);
  const [registeredStudents, setRegisteredStudents] = useState<Array<{ id: string; studentId: string; name: string; yearLevel: number | null }>>([]);
  const [loadingRegistered, setLoadingRegistered] = useState(false);
  const meetingCounter = useRef(0);
  useEffect(() => () => { parseSequence.current++; }, []);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    setLoadingRegistered(true);
    const csIdParam = selectedClassId > 0 ? selectedClassId : undefined;
    getAvailableStudentsForClassApi(csIdParam)
      .then(res => { if (active) setRegisteredStudents(res.students ?? []); })
      .catch(() => { if (active) setRegisteredStudents([]); })
      .finally(() => { if (active) setLoadingRegistered(false); });
    return () => { active = false; };
  }, [isOpen, selectedClassId]);

  const availableClasses = classes.filter(c => currentSchoolYear && c.schoolYear === currentSchoolYear && c.status.toLowerCase() === 'active' && !c.archiveReason);
  const targetClass = availableClasses.find(cls => cls.csId === selectedClassId);
  const headerDiffs = pdfInfo && targetClass ? compareRosterHeader(pdfInfo.header, targetClass) : [];
  const validatedStudents = validateRosterStudents(parsedStudents, runtime.allowed_email_domains);

  const alreadyInTargetClass = useMemo(() => {
    const set = new Set<string>();
    if (selectedClassId > 0) {
      for (const st of existingStudents) {
        if ((st.classSections ?? []).some(sec => String(sec.classId) === String(selectedClassId))) {
          set.add(st.studentId.trim().toLowerCase());
        }
      }
    }
    return set;
  }, [existingStudents, selectedClassId]);

  const registeredByNumber = useMemo(() => {
    const map = new Map<string, { id: string; studentId: string; name: string; yearLevel: number | null }>();
    for (const st of registeredStudents) {
      map.set(st.studentId.trim().toLowerCase(), st);
    }
    return map;
  }, [registeredStudents]);

  const matchStateOf = (studentId: string): { kind: 'enrolled' | 'matched' | 'unregistered'; match?: { id: string; studentId: string; name: string; yearLevel: number | null } } => {
    const key = studentId.trim().toLowerCase();
    if (!key) return { kind: 'unregistered' };
    if (alreadyInTargetClass.has(key)) return { kind: 'enrolled' };
    const match = registeredByNumber.get(key);
    if (match) return { kind: 'matched', match };
    return { kind: 'unregistered' };
  };

  const readyStudents = validatedStudents.filter(student => {
    const m = matchStateOf(student.studentId);
    return student.included && student.reviewed && m.kind === 'matched';
  });

  // "New class from this file": decisions come from the pure helpers.
  const isNewClass = selectedClassId === NEW_CLASS && Boolean(draft);
  const catalogCourse = draft ? courses.find(course => course.courseCode.toLowerCase() === draft.code.trim().toLowerCase()) : undefined;
  const catalogLocked = Boolean(catalogCourse && (Number(catalogCourse.lectureUnits ?? 0) > 0 || Number(catalogCourse.labUnits ?? 0) > 0));
  const lectureUnits = catalogLocked ? String(catalogCourse?.lectureUnits ?? 0) : draft?.lectureUnits ?? '';
  const labUnits = catalogLocked ? String(catalogCourse?.labUnits ?? 0) : draft?.labUnits ?? '';
  const unitsNote = draft && catalogLocked ? catalogUnitsNote(draft.code, draft.fileUnits, catalogCourse) : null;
  const slots: ClassSessionSlot[] = (draft?.meetings ?? []).map(meeting => ({ id: meeting.id, type: meeting.component, room: meeting.room, days: [meeting.day], startTime: meeting.startTime, endTime: meeting.endTime }));
  const fileTerm = pdfInfo ? termForHeader(pdfInfo.header, currentSchoolYear, academicTerms) : { termId: '' };
  const termId = draft?.termChoice ?? fileTerm.termId;
  const selectedTerm = academicTerms.find(term => term.id !== null && String(term.id) === termId);
  const selectedTermYear = selectedTerm?.schoolYear.replace(/\s/g, '');
  const pastTermProblem = selectedTerm && selectedTermYear !== currentSchoolYear.replace(/\s/g, '')
    ? `Selected academic term is for ${formatSchoolYear(selectedTermYear)}. Choose a term for the current school year (${formatSchoolYear(currentSchoolYear)}) to create this class.`
    : undefined;
  const termOverrideNotice = pdfInfo?.header.schoolYear && selectedTerm && selectedTermYear !== pdfInfo.header.schoolYear
    ? `The file says ${formatSchoolYear(pdfInfo.header.schoolYear)}; this class will use the selected term for ${formatSchoolYear(selectedTerm.schoolYear)}.`
    : undefined;
  const scheduleError = checkScheduleConflicts(slots, classes, currentSchoolYear);
  const newClassProblems = isNewClass && draft ? newClassBlockers({
    code: draft.code, title: draft.title, section: draft.section, lectureUnits, labUnits, termId,
    pastYear: pastTermProblem, noTerm: 'noTerm' in fileTerm ? fileTerm.noTerm : undefined, rooms: slots.map(slot => slot.room),
    scheduleError,
  }) : [];
  const problemFor = (message: string) => newClassProblems.find(problem => problem === message);
  const termProblem = newClassProblems.find(problem => problem.startsWith('Selected academic term ') || problem.startsWith('No Dean-defined term matches AY ') || problem.startsWith('This file is for AY ') || problem === 'Choose an academic term.');
  const overlapMatch = scheduleError?.match(/^Internal Conflict: (.+?) \(Session (\d+)\) and (.+?) \(Session (\d+)\) overlap on (.+?) at the same time\.$/);
  const scheduleGuidance = overlapMatch
    ? `${overlapMatch[1]} (Session ${overlapMatch[2]}) and ${overlapMatch[3]} (Session ${overlapMatch[4]}) overlap on ${overlapMatch[5]}. Change one meeting's day or start/end time so they no longer overlap.`
    : scheduleError?.startsWith('Room Conflict:')
      ? `${scheduleError} Choose another room or change the meeting day/time.`
      : scheduleError?.startsWith('Schedule Conflict:')
        ? `${scheduleError} Change the meeting day or time so it no longer overlaps.`
        : scheduleError;
  const updateDraft = (changes: Partial<NewClassDraft>) => setDraft(previous => previous && { ...previous, ...changes });
  const updateMeeting = (id: string, changes: Partial<NewClassDraft['meetings'][number]>) => setDraft(previous => previous && { ...previous, meetings: previous.meetings.map(meeting => meeting.id === id ? { ...meeting, ...changes } : meeting) });
  const newMeeting = (component: 'Lecture' | 'Laboratory', day: string, startTime: string, endTime: string, room: string) => ({ id: `new-meeting-${++meetingCounter.current}`, component, day, startTime, endTime, room });
  const buildDraft = (header: RosterPDFHeader): NewClassDraft => {
    return {
      code: header.courseCode ?? '', title: header.courseTitle ?? '', section: header.section ?? '', yearLevel: header.yearLevel ?? 1,
      lectureUnits: header.lectureUnits === undefined ? '' : String(header.lectureUnits), labUnits: header.labUnits === undefined ? '' : String(header.labUnits),
      termChoice: null, fileUnits: { lectureUnits: header.lectureUnits, labUnits: header.labUnits },
      meetings: (header.meetings ?? []).map(meeting => newMeeting(meeting.component, meeting.day, displayMeetingTime(meeting.startTime), displayMeetingTime(meeting.endTime), meeting.room)),
      notRead: header.notRead ?? [],
    };
  };

  // A file that cannot be read gets one persistent, per-cause banner and its input cleared, so the same file can be retried.
  const failFile = (message: string, detail?: string) => {
    setFile(null);
    setParsedStudents([]);
    setPdfInfo(null);
    setPositionalCsv(false);
    setFileError(detail ? { message, detail } : { message });
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleFileChange = async (selectedFile: File) => {
    if (isImporting || isParsing) return;
    const sequence = ++parseSequence.current;
    setFile(selectedFile);
    setIsParsing(true);
    setParsedStudents([]);
    setPdfInfo(null);
    setPositionalCsv(false);
    setFileError(null);
    setTargetReviewed(false);
    setImportErrors([]);
    setClassNotice('');
    setCreatedCsId(null);
    setDraft(null);
    setMatchPrompt('');
    setPickedFromFile(false);
    setChooseExistingClass(false);
    setSelectedClassId(studentsOnly ? (defaultClassId || 0) : id => id === NEW_CLASS ? (defaultClassId || availableClasses[0]?.csId || 0) : id);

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
          if (!studentsOnly && info.official && info.header.courseCode && info.header.section && info.header.schoolYear && info.header.semester) {
            // N1: Step 1 is always set from the file (a header with course, section, school year and semester): the Faculty own matching class, else a new one.
            const match = findClassMatchingHeader(info.header, availableClasses);
            setDraft(buildDraft(info.header));
            setSelectedClassId(match ? match.csId : NEW_CLASS);
            setMatchPrompt(match ? `${match.courseCode}-${match.block}` : '');
            setPickedFromFile(true);
          }
          showFeedback(`Previewed ${parsed.length} student record(s). Review each PDF row before selecting it.`, 'info');
        }
      } else if (!/\.(csv|tsv|txt)$/i.test(fileName)) {
        failFile(UNSUPPORTED_TYPE_ERROR);
      } else {
        // CSV / TSV / TXT
        const text = await selectedFile.text();
        try {
          const parsed = parseCSVRoster(text);
          if (sequence !== parseSequence.current) return;
          if (parsed.students.length === 0) {
            failFile(CSV_LAYOUT_ERROR, 'No student records were found in the uploaded file.');
          } else {
            setParsedStudents(parsed.students);
            setPositionalCsv(parsed.positional);
            // A positional read gets the amber banner above the preview instead of a success toast.
            if (!parsed.positional) showFeedback(`Parsed ${parsed.students.length} student record(s) from CSV!`, 'success');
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

  const [importOverlaps, setImportOverlaps] = useState<BookingOverlap[] | null>(null);
  const handleExecuteImport = async (confirmOverlap = false) => {
    if (isImporting || runtime.loading) return;
    if (!targetReviewed) {
      showFeedback(studentsOnly ? 'Review the student rows before importing.' : 'Select and review a target class section before importing.', 'error');
      return;
    }
    if (isNewClass ? newClassProblems.length > 0 : !availableClasses.some(cls => cls.csId === selectedClassId)) {
      showFeedback('Select a target class section to import students into.', 'error');
      return;
    }

    const validStudents = readyStudents;
    if (validStudents.length === 0) {
      showFeedback('No valid students to import. Check the preview list for errors.', 'error');
      return;
    }

    setIsImporting(true);
    setClassNotice('');
    let csId = selectedClassId;
    let createdLabel = '';
    if (isNewClass && draft) {
      // N6a: the class is created first; once it exists it is never created again.
      const includesLecture = Number(lectureUnits) > 0, includesLab = Number(labUnits) > 0;
      const units = (value: string) => Math.round(Number(value) * 10) / 10;
      const { lecRoom, labRoom, meetings } = formatSessionsForSubmission(slots);
      const csName = `${draft.code.trim()}-${draft.section.trim()}`;
      try {
        const res = await createFacultyClassApi({
          csName,
          courseId: catalogCourse && catalogCourse.id > 0 ? catalogCourse.id : undefined,
          courseCode: draft.code.trim(),
          courseName: draft.title.trim(),
          academicTermId: Number(termId),
          yearLevel: draft.yearLevel,
          block: draft.section.trim(),
          lecRoom: includesLecture ? (lecRoom || undefined) : undefined,
          labRoom: includesLab ? (labRoom || undefined) : undefined,
          lectureUnits: includesLecture ? units(lectureUnits) : null,
          labUnits: includesLab ? units(labUnits) : null,
          meetings,
          ...(confirmOverlap ? { confirmOverlap: true } : {}),
        });
        csId = res.csId;
        createdLabel = csName;
      } catch (error: any) {
        setIsImporting(false);
        const overlaps = overlapsFrom(error, 'CLASS_SESSION_OVERLAP');
        if (overlaps) { setImportOverlaps(overlaps); return; }
        showFeedback(error.message || 'Failed to create class section.', 'error');
        return;
      }
      setCreatedCsId(csId);
      try { await onSuccess(); } catch { /* the class list refreshes again after the students */ }
      setSelectedClassId(csId);
      setPickedFromFile(false);
      setTargetReviewed(false);
    }
    const auditBatchId = crypto.randomUUID();
    setImportErrors([]);
    let available: Awaited<ReturnType<typeof getAvailableStudentsForClassApi>>['students'];
    try {
      available = (await getAvailableStudentsForClassApi(csId)).students;
    } catch (error) {
      setIsImporting(false);
      const reason = error instanceof Error ? error.message : 'Could not verify existing students. Nothing was imported.';
      if (createdLabel) {
        setClassNotice(`Class created. Students were not added: ${reason}. Try again.`);
        showFeedback(`Class created. Students were not added: ${reason}. Try again.`, 'error');
      } else setImportErrors([reason]);
      return;
    }

    const byNo = new Map(available.map(row => [row.studentId.trim().toLowerCase(), row]));
    const studentIdsToEnroll: number[] = [];
    const completedKeys = new Set<string>();
    const errors: string[] = [];

    for (const student of validStudents) {
      const match = byNo.get(student.studentId.trim().toLowerCase());
      if (match) {
        studentIdsToEnroll.push(Number(match.id));
        completedKeys.add(student.tempKey);
      } else {
        errors.push(`${student.studentId}: Not registered or already in class.`);
      }
    }

    let successCount = 0;
    let failCount = errors.length;
    if (studentIdsToEnroll.length > 0) {
      setImportProgress({ current: 1, total: studentIdsToEnroll.length, name: `Enrolling ${studentIdsToEnroll.length} student(s)` });
      try {
        await enrollStudentsInClassApi({ csId, studentIds: studentIdsToEnroll }, auditBatchId);
        successCount = studentIdsToEnroll.length;
      } catch (enrollErr: any) {
        completedKeys.clear();
        failCount += studentIdsToEnroll.length;
        errors.push(enrollErr?.message || 'Enrollment failed.');
      }
    }

    setIsImporting(false);
    setImportProgress(null);
    setImportErrors(errors);
    setParsedStudents(previous => previous.filter(row => !completedKeys.has(row.tempKey)));

    if (createdLabel && (failCount > 0 || successCount === 0)) {
      const message = `Class created. Students were not added: ${errors.slice(0, 2).join('; ')}. Try again.`;
      setClassNotice(message);
      showFeedback(message, 'error');
      if (successCount > 0) { try { await onSuccess(); } catch {} }
      return;
    }
    if (successCount > 0) {
      if (createdLabel) showFeedback(`Class ${createdLabel} created and ${successCount} students enrolled.`, 'success');
      else showFeedback(`${successCount} student(s) enrolled.${failCount ? ` ${failCount} skipped.` : ''}`, failCount ? 'info' : 'success');
      try { await onSuccess(); } catch { setImportErrors(previous => [...previous, 'Records were saved, but refreshing the roster failed. Reload the page.']); return; }
      if (!failCount) onClose();
    } else {
      showFeedback(`Failed to enroll students. ${errors.slice(0, 2).join('; ')}`, 'error');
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
  const selectableStudents = filteredPreview.filter(student => matchStateOf(student.studentId).kind === 'matched' && !student.possibleCrossedOut);
  const unregisteredCount = validatedStudents.filter(student => matchStateOf(student.studentId).kind === 'unregistered').length;
  const alreadyEnrolledCount = validatedStudents.filter(student => matchStateOf(student.studentId).kind === 'enrolled').length;
  const allSelectableStudentsSelected = selectableStudents.length > 0 && selectableStudents.every(student => student.included);
  const importDisabledReason = isImporting || isParsing ? ''
    : runtime.loading ? 'Wait for the page setup to finish loading.'
    : matchPrompt ? ''
    : !isNewClass && !readyStudents.length && parsedStudents.length > 0 ? 'Select at least one registered Student to enroll.'
    : !targetReviewed && parsedStudents.length > 0 ? 'Tick the review box above to enable importing.'
    : '';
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

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => {
        if (isImporting) return;
        setChooseExistingClass(false);
        onClose();
      }}
      title={studentsOnly ? 'Import Students' : 'Import Class and Roster'}
      size="xl"
    >
      <div className="space-y-5 font-sans text-sm">
        <fieldset disabled={isImporting} className="space-y-4 min-w-0 text-left">
        {file && (
          <div role="note" className="space-y-0.5 rounded-xl border border-slate-200 bg-slate-50 p-3 text-left text-xs leading-5 text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
            <p>{pdfInfo?.official && <strong className="mr-1">Official class list.</strong>}{studentsOnly ? `Matched registered Students will be enrolled into ${targetClass ? `${targetClass.courseCode} (${targetClass.block})` : 'this class'}.` : 'Review the class details and matched registered Students before enrolling.'} Rows are read-only and matched by Student Number.</p>
            <p>Students not yet registered in DentiSYS cannot be enrolled here. Ask the Superadmin to add missing Students first.</p>
          </div>
        )}
        {parsedStudents.length > 0 && !studentsOnly && isNewClass && !chooseExistingClass && (
          <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
            <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">None of your classes matches this file, so a new class is created from it.</p>
            <p className="text-xs text-slate-500 dark:text-slate-400">Check the class details below, then the students are enrolled into it.</p>
            {availableClasses.length > 0 && (
              <button type="button" onClick={() => { setSelectedClassId(availableClasses[0].csId); setTargetReviewed(false); setPickedFromFile(false); setChooseExistingClass(true); }} className="inline-flex min-h-[44px] items-center text-xs font-semibold text-emerald-700 underline hover:opacity-80 dark:text-emerald-400">
                Import into one of my existing classes instead
              </button>
            )}
            {availableClasses.length === 0 && <p className="text-xs text-slate-500 dark:text-slate-400">You have no current-year class to import into.</p>}
          </div>
        )}
        {parsedStudents.length > 0 && !studentsOnly && (!isNewClass || chooseExistingClass) && (
          <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
            <label className={labelCls}>
              Target Class Section *
              <select
                value={selectedClassId}
                aria-label="Target class section"
                onChange={(e) => { setSelectedClassId(Number(e.target.value)); setTargetReviewed(false); setPickedFromFile(false); setMatchPrompt(''); }}
                className={`mt-1 cursor-pointer ${fieldCls}`}
              >
                {pdfInfo?.official && draft && !createdCsId && <option value={NEW_CLASS}>New class from this file</option>}
                {selectedClassId !== NEW_CLASS && !availableClasses.some(cls => cls.csId === selectedClassId) && <option value={0}>Select a current-year class</option>}
                {availableClasses.map(c => (
                  <option key={c.csId} value={c.csId}>
                    {c.courseCode} - {c.courseName} ({c.block}) — {c.semester}, {c.schoolYear}
                  </option>
                ))}
              </select>
            </label>
            {pickedFromFile && <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">Picked from the file. Change it if this is wrong.</p>}
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {isNewClass ? 'The class below is created, then matched registered Students are enrolled into it.' : 'Matched registered Students will be enrolled into this class section.'}
            </p>
          </div>
        )}
        {matchPrompt && !studentsOnly && (
          <div role="alert" className="rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
            This file matches <b>{matchPrompt}</b>. Import into it?
            <div className="mt-1.5 flex flex-wrap gap-2">
              <button type="button" onClick={() => setMatchPrompt('')} className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs cursor-pointer">Import into this class</button>
              <button
                type="button"
                onClick={() => {
                  parseSequence.current++;
                  setFile(null); setParsedStudents([]); setPdfInfo(null); setDraft(null); setMatchPrompt(''); setPickedFromFile(false); setChooseExistingClass(false); setTargetReviewed(false); setIsParsing(false); setFileError(null); setPositionalCsv(false);
                  if (fileInputRef.current) fileInputRef.current.value = '';
                }}
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 font-bold text-xs cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {isNewClass && draft && (
          <div className="p-4 rounded-2xl bg-slate-50/80 dark:bg-slate-900/60 border border-slate-200/90 dark:border-slate-800 space-y-2">
            <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">New Class from This File</h3>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              <label className={labelCls}>Course Code
                <input type="text" maxLength={50} value={draft.code} onChange={e => updateDraft({ code: e.target.value.toUpperCase() })} aria-invalid={Boolean(problemFor('Enter a course code.'))} className={`mt-1 ${fieldCls} ${problemFor('Enter a course code.') ? invalidFieldCls : ''}`} />
                {problemFor('Enter a course code.') && <span role="alert" className="mt-1 block text-xs font-medium text-rose-700 dark:text-rose-300">Enter a course code.</span>}
              </label>
              <label className={labelCls}>Course Title
                <input type="text" maxLength={255} value={draft.title} onChange={e => updateDraft({ title: e.target.value })} aria-invalid={Boolean(problemFor('Enter the course title.'))} className={`mt-1 ${fieldCls} ${problemFor('Enter the course title.') ? invalidFieldCls : ''}`} />
                {problemFor('Enter the course title.') && <span role="alert" className="mt-1 block text-xs font-medium text-rose-700 dark:text-rose-300">Enter the course title.</span>}
              </label>
              <label className={labelCls}>Section
                <input type="text" maxLength={50} value={draft.section} onChange={e => updateDraft({ section: e.target.value.toUpperCase() })} aria-invalid={Boolean(problemFor('Enter the section or block.'))} className={`mt-1 ${fieldCls} ${problemFor('Enter the section or block.') ? invalidFieldCls : ''}`} />
                {problemFor('Enter the section or block.') && <span role="alert" className="mt-1 block text-xs font-medium text-rose-700 dark:text-rose-300">Enter a section or block.</span>}
              </label>
              <label className={labelCls}>Year Level
                <select value={draft.yearLevel} onChange={e => updateDraft({ yearLevel: Number(e.target.value) })} className={`mt-1 cursor-pointer ${fieldCls}`}>
                  {[1, 2, 3, 4, 5, 6].map(year => <option key={year} value={year}>Year {year}</option>)}
                </select>
              </label>
              <label className={labelCls}>Lecture Units
                <input type="number" min={0} max={20} step={0.5} value={lectureUnits} disabled={catalogLocked} onChange={e => updateDraft({ lectureUnits: e.target.value })} aria-invalid={Boolean(problemFor('Enter units between 0.5 and 20.'))} className={`mt-1 ${fieldCls} ${problemFor('Enter units between 0.5 and 20.') ? invalidFieldCls : ''}`} />
                {problemFor('Enter units between 0.5 and 20.') && <span role="alert" className="mt-1 block text-xs font-medium text-rose-700 dark:text-rose-300">Use 0.5–20 units, or 0 if not offered. Lecture or Laboratory must have units.</span>}
              </label>
              <label className={labelCls}>Laboratory Units
                <input type="number" min={0} max={20} step={0.5} value={labUnits} disabled={catalogLocked} onChange={e => updateDraft({ labUnits: e.target.value })} aria-invalid={Boolean(problemFor('Enter units between 0.5 and 20.'))} className={`mt-1 ${fieldCls} ${problemFor('Enter units between 0.5 and 20.') ? invalidFieldCls : ''}`} />
                {problemFor('Enter units between 0.5 and 20.') && <span role="alert" className="mt-1 block text-xs font-medium text-rose-700 dark:text-rose-300">Use 0.5–20 units, or 0 if not offered. Lecture or Laboratory must have units.</span>}
              </label>
              <label className={`${labelCls} col-span-2 sm:col-span-3`}>Academic Term
                <select value={termId} onChange={e => updateDraft({ termChoice: e.target.value })} aria-invalid={Boolean(termProblem)} className={`mt-1 cursor-pointer ${fieldCls} ${termProblem ? invalidFieldCls : ''}`}>
                  <option value="">Choose a term</option>
                  {academicTerms.filter(term => term.id !== null).map(term => <option key={term.id} value={String(term.id)}>{term.semester} {formatSchoolYear(term.schoolYear)}{term.schoolYear.replace(/\s/g, '') === currentSchoolYear.replace(/\s/g, '') ? ' (Current year)' : ''} ({term.startDate} – {term.endDate})</option>)}
                </select>
                {termProblem && <span role="alert" className="mt-1 block text-xs font-medium text-rose-700 dark:text-rose-300">
                  {termProblem}
                </span>}
                {termOverrideNotice && <span className="mt-1 block text-xs font-normal text-slate-500 dark:text-slate-400">{termOverrideNotice}</span>}
              </label>
            </div>
            {unitsNote
              ? <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">{unitsNote}</div>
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
                  <input type="text" aria-label={`Meeting ${index + 1} room`} placeholder="Room (required)" maxLength={100} value={meeting.room} onChange={e => updateMeeting(meeting.id, { room: e.target.value })} aria-invalid={roomIsMissing} className={`${fieldCls} ${roomIsMissing ? invalidFieldCls : ''}`} />
                  {roomIsMissing && <span role="alert" className="mt-1 block text-xs font-medium text-rose-700 dark:text-rose-300">Enter a room.</span>}
                </div>
                <button type="button" aria-label={`Remove meeting ${index + 1}`} onClick={() => setDraft(previous => previous && { ...previous, meetings: previous.meetings.filter(item => item.id !== meeting.id) })} className="p-1 rounded-lg text-slate-500 dark:text-slate-400 hover:text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors justify-self-start">
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
              );
            })}
            {isNewClass && scheduleGuidance && !problemFor('Every meeting needs a room.') && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">{scheduleGuidance}</p>}
            <button type="button" onClick={() => setDraft(previous => previous && { ...previous, meetings: [...previous.meetings, newMeeting('Lecture', 'Mon', '08:00 AM', '09:00 AM', '')] })} className="inline-flex items-center gap-1 text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer">
              <Plus className="w-3.5 h-3.5" />
              Add meeting
            </button>
            {draft.notRead.length > 0 && (
              <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                {draft.notRead.map(line => <div key={line}>Not read: <b>{line}</b></div>)}
                Add it as a meeting by hand if it is needed.
              </div>
            )}
          </div>
        )}

        {(!file || (!isParsing && parsedStudents.length === 0)) && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
              File (.csv, .tsv, .txt, .pdf)
            </span>
          </div>

          <div
            onClick={() => fileInputRef.current?.click()}
            className="border-2 border-dashed border-slate-300 dark:border-slate-700 hover:border-emerald-500 dark:hover:border-emerald-500 rounded-2xl p-6 text-center cursor-pointer bg-slate-50/40 dark:bg-slate-900/30 transition-all group"
          >
            <input
              ref={fileInputRef}
              type="file"
              id="roster-file-input"
              aria-label="Class list or student roster file"
              aria-invalid={Boolean(fileError)}
              aria-describedby={fileError ? 'roster-file-error' : undefined}
              disabled={isParsing || isImporting}
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleFileChange(f);
              }}
            />

            <div className="flex flex-col items-center justify-center gap-2">
              <div className="w-12 h-12 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 flex items-center justify-center text-emerald-600 dark:text-emerald-400 group-hover:scale-105 transition-transform">
                <Upload className="w-6 h-6" />
              </div>
              <div>
                <p className="font-extrabold text-sm text-slate-800 dark:text-slate-100">
                  {file ? file.name : 'Click to select a roster file'}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Official class list PDFs, or CSV, TSV and TXT. Scans and Excel workbooks are not supported.
                </p>
              </div>
            </div>
          </div>
        </div>
        )}

        {fileError && (
          <div id="roster-file-error" role="alert" className={fileErrorRoseCls}>
            <b className="flex items-start gap-1.5">
              <AlertTriangle className="mt-0.5 w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{fileError.message}</span>
            </b>
            {fileError.detail && <p className="mt-1 pl-[1.375rem] text-[11px] font-normal">{fileError.detail}</p>}
          </div>
        )}

        {/* Loading Spinner during parse */}
        {isParsing && (
          <div role="status" className="p-12 text-center text-sm font-semibold text-slate-500 dark:text-slate-400">Extracting and analyzing registrar student records...</div>
        )}

        {!isParsing && positionalCsv && parsedStudents.length > 0 && (
          <div role="status" className={fileErrorAmberCls}>
            {CSV_POSITIONAL_WARNING}
          </div>
        )}

        {!isParsing && parsedStudents.length > 0 && (
          <div className="space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-2">
              <div className="flex flex-wrap items-center gap-2">
                <Users className="w-4 h-4 text-emerald-600" />
                <span className="font-semibold text-slate-800 dark:text-slate-100 text-sm">
                  Parsed Students ({parsedStudents.length})
                </span>
                <span className="px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 text-xs font-bold">
                  {readyStudents.length} Ready to enroll
                </span>
                {alreadyEnrolledCount > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-xs font-semibold">
                    {alreadyEnrolledCount} Already in class
                  </span>
                )}
                {unregisteredCount > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 text-xs font-semibold">
                    {unregisteredCount} Not registered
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
                  className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition-colors hover:border-emerald-300 hover:bg-emerald-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-emerald-700 dark:hover:bg-emerald-950/40"
                >
                  {filterActive
                    ? `${allSelectableStudentsSelected ? 'Clear' : 'Select'} the ${selectableStudents.length} shown`
                    : allSelectableStudentsSelected ? 'Clear selection' : 'Select all matched'}
                </button>
                <div className="relative w-full sm:w-48">
                  <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    placeholder="Filter preview..."
                    value={searchFilter}
                    onChange={(e) => setSearchFilter(e.target.value)}
                    className="w-full pl-8 pr-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              </div>
            </div>
            {loadingRegistered && <p role="status" className="text-xs text-slate-500 dark:text-slate-400">Matching Student Numbers against registered Students...</p>}
            {pdfInfo?.total != null && (pdfInfo.total === pdfInfo.read
              ? <p role="status" className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">{pdfInfo.read} of {pdfInfo.total} students read</p>
              : <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">The file lists {pdfInfo.total} students, but {pdfInfo.read} {pdfInfo.read === 1 ? 'was' : 'were'} read. Check the PDF before saving.</p>)}
            {headerDiffs.length > 0 && (
              <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                <strong>This file may be for a different class. Check you chose the right file.</strong>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">{headerDiffs.map(diff => <li key={diff}>{diff}</li>)}</ul>
              </div>
            )}
            <div ref={previewListRef} role="table" aria-label="Student roster preview" className="max-h-96 overflow-y-auto overflow-x-hidden rounded-xl border border-slate-200 bg-slate-50/70 dark:border-slate-800 dark:bg-slate-950/30">
              <div role="rowgroup" className="divide-y divide-slate-200 dark:divide-slate-800">
                {orderedPreview.map(st => {
                  const state = matchStateOf(st.studentId);
                  const selectable = state.kind === 'matched';
                  const displayName = state.match?.name ?? `${st.lastName}, ${st.firstName}${st.middleName ? ` ${st.middleName}` : ''}`;
                  return (
                    <div role="row" key={st.tempKey} className={`flex flex-wrap items-center justify-between gap-3 p-3.5 transition-colors ${selectable ? 'bg-white hover:bg-emerald-50/40 dark:bg-slate-900 dark:hover:bg-slate-800/50' : 'bg-slate-50/80 dark:bg-slate-900/50 opacity-80'}`}>
                      <div className="flex items-center gap-3 min-w-0">
                        <input
                          type="checkbox"
                          aria-label={`Include student ${st.studentId}`}
                          checked={selectable && st.included}
                          disabled={!selectable}
                          onChange={event => handleToggleInclude(st.tempKey, event.target.checked)}
                          className="h-4 w-4 rounded accent-clinical-600 shrink-0"
                        />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs font-bold text-slate-800 dark:text-slate-100">{st.studentId || '(no Student No.)'}</span>
                            <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                              <StudentName name={displayName} studentKey={st.studentId || st.tempKey} />
                            </span>
                            {(state.match?.yearLevel ?? st.yearLevel) ? (
                              <span className="rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[10px] font-bold text-slate-600 dark:text-slate-300">
                                Year {state.match?.yearLevel ?? st.yearLevel}
                              </span>
                            ) : null}
                          </div>
                          {st.possibleCrossedOut && <p className="mt-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300">Possible crossed-out row</p>}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        {state.kind === 'matched' && (
                          <span className="rounded-full bg-emerald-50 dark:bg-emerald-950/40 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                            Registered - ready to enroll
                          </span>
                        )}
                        {state.kind === 'enrolled' && (
                          <span className="rounded-full bg-slate-200/70 dark:bg-slate-800 px-2.5 py-0.5 text-[11px] font-bold text-slate-600 dark:text-slate-300">
                            Already in class
                          </span>
                        )}
                        {state.kind === 'unregistered' && (
                          <span className="rounded-full bg-amber-50 dark:bg-amber-950/40 px-2.5 py-0.5 text-[11px] font-bold text-amber-800 dark:text-amber-300">
                            Not registered - ask the Superadmin to add them
                          </span>
                        )}
                        <button type="button" onClick={() => handleRemoveStudent(st.tempKey)} aria-label={`Remove student ${st.studentId} from preview`} className="rounded-lg p-1 text-slate-500 transition-colors hover:bg-rose-50 hover:text-rose-500 dark:text-slate-400 dark:hover:bg-rose-950/40">
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {parsedStudents.length > 0 && <label className="flex items-start gap-2 text-xs leading-5 text-slate-700 dark:text-slate-300"><input type="checkbox" checked={targetReviewed} onChange={event => setTargetReviewed(event.target.checked)} />{isNewClass ? 'I reviewed the class details and student rows from this file.' : studentsOnly ? 'I reviewed the student rows for this class.' : 'I reviewed the source course, section, semester and school year against the selected target class.'}</label>}
        {classNotice && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">{classNotice}</p>}
        {importErrors.length > 0 && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200"><strong>Rows Requiring Correction</strong><ul>{importErrors.map((error, index) => <li key={index}>{error}</li>)}</ul></div>}

        {/* Progress Bar during import */}
        {isImporting && importProgress && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200 space-y-2">
            <div className="flex items-center justify-between text-xs font-bold text-emerald-800 dark:text-emerald-200">
              <span className="flex items-center gap-1.5">
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                Importing: {importProgress.name}
              </span>
              <span>
                {importProgress.current} / {importProgress.total}
              </span>
            </div>
            <div className="w-full bg-emerald-200/60 dark:bg-emerald-900/60 rounded-full h-2 overflow-hidden">
              <div
                className="bg-emerald-600 h-2 transition-all duration-200"
                style={{ width: `${(importProgress.current / importProgress.total) * 100}%` }}
              />
            </div>
          </div>
        )}

        {/* Action Buttons */}
        <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-end gap-2">
          {importDisabledReason && <span className="mr-auto min-w-0 text-xs text-slate-500 dark:text-slate-400">{importDisabledReason}</span>}
          {isNewClass && pdfInfo && !isParsing && !parsedStudents.some(st => st.status !== 'error') && <span className="text-slate-500 dark:text-slate-400 text-xs mr-auto">No students are ready to add. To make an empty class, use Create class.</span>}
          <button
            type="button"
            onClick={onClose}
            disabled={isImporting}
            className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 font-bold text-xs cursor-pointer"
          >
            Cancel
          </button>

          <button
            type="button"
            onClick={() => void handleExecuteImport()}
            disabled={isImporting || isParsing || runtime.loading || !readyStudents.length || !targetReviewed || Boolean(matchPrompt) || (isNewClass ? newClassProblems.length > 0 : !availableClasses.some(cls => cls.csId === selectedClassId))}
            className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white font-extrabold text-xs shadow-md shadow-emerald-600/20 transition-all cursor-pointer"
          >
            <CheckCircle2 className="w-4 h-4" />
            <span>
              {isImporting
                ? `Importing (${importProgress?.current || 0}/${importProgress?.total || 0})...`
                : isNewClass ? `Create class and add ${readyStudents.length} students` : studentsOnly ? `Import ${readyStudents.length} students` : `Confirm & import (${readyStudents.length}) Students`}
            </span>
          </button>
        </div>
        </fieldset>
      </div>
      <OverlapConfirmModal overlaps={importOverlaps} forClass onCancel={() => setImportOverlaps(null)} onConfirm={() => { setImportOverlaps(null); void handleExecuteImport(true); }} />
    </Modal>
  );
};
