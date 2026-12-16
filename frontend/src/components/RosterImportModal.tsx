import React, { useState, useRef, useEffect, useMemo } from 'react';
import {
  Upload,
  CheckCircle2,
  RefreshCw,
  Trash2,
  Users,
  Search,
  AlertTriangle,
} from 'lucide-react';
import { Modal } from './Modal';
import { showFeedback } from './FeedbackCenter';
import { NamesToggle, StudentName } from './NamePrivacyToggle';
import {
  ParsedRosterStudent,
  parseCSVRoster,
  validateRosterStudents,
  sortRosterPreviewRows,
  compareRosterHeader,
  findClassMatchingHeader,
  type RosterPDFResult,
} from '../utils/rosterImportHelper';
import {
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
  courses?: CourseCatalogItem[];
  academicTerms?: AcademicTerm[];
  onSuccess: () => Promise<void>;
}

const labelCls = 'block text-xs font-semibold leading-5 text-slate-600 dark:text-slate-300';
const fieldCls = 'w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500';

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

export const RosterImportModal: React.FC<RosterImportModalProps> = ({
  isOpen,
  onClose,
  classes,
  defaultClassId,
  studentsOnly = false,
  currentSchoolYear,
  existingStudents,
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
  const [pickedFromFile, setPickedFromFile] = useState(false);
  const [noMatchNotice, setNoMatchNotice] = useState(false);
  const [matchPrompt, setMatchPrompt] = useState('');
  const [fileError, setFileError] = useState<{ message: string; detail?: string } | null>(null);
  const [positionalCsv, setPositionalCsv] = useState(false);
  const [registeredStudents, setRegisteredStudents] = useState<Array<{ id: string; studentId: string; name: string; yearLevel: number | null }>>([]);
  const [loadingRegistered, setLoadingRegistered] = useState(false);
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
    setMatchPrompt('');
    setPickedFromFile(false);
    setNoMatchNotice(false);
    setSelectedClassId(prev => (studentsOnly ? (defaultClassId || 0) : (availableClasses.some(cls => cls.csId === prev) ? prev : (defaultClassId || availableClasses[0]?.csId || 0))));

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
            const match = findClassMatchingHeader(info.header, availableClasses);
            if (match) {
              setSelectedClassId(match.csId);
              setPickedFromFile(true);
            } else {
              setNoMatchNotice(true);
              setSelectedClassId(availableClasses.some(cls => cls.csId === (defaultClassId || 0)) ? (defaultClassId || 0) : (availableClasses[0]?.csId || 0));
            }
          }
          showFeedback(`Previewed ${parsed.length} student record(s). Review each PDF row before selecting it.`, 'info');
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
            setPositionalCsv(parsed.positional);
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

  const handleExecuteImport = async () => {
    if (isImporting || runtime.loading) return;
    if (!targetReviewed) {
      showFeedback(studentsOnly ? 'Review the student rows before importing.' : 'Select and review a target class section before importing.', 'error');
      return;
    }
    if (!availableClasses.some(cls => cls.csId === selectedClassId)) {
      showFeedback('Select a target class section to import students into.', 'error');
      return;
    }

    const validStudents = readyStudents;
    if (validStudents.length === 0) {
      showFeedback('No valid students to import. Check the preview list for errors.', 'error');
      return;
    }

    setIsImporting(true);
    const csId = selectedClassId;
    const auditBatchId = crypto.randomUUID();
    setImportErrors([]);
    let available: Awaited<ReturnType<typeof getAvailableStudentsForClassApi>>['students'];
    try {
      available = (await getAvailableStudentsForClassApi(csId)).students;
    } catch (error) {
      setIsImporting(false);
      const reason = error instanceof Error ? error.message : 'Could not verify existing students. Nothing was imported.';
      setImportErrors([reason]);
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

    if (successCount > 0) {
      showFeedback(`${successCount} student(s) enrolled.${failCount ? ` ${failCount} skipped.` : ''}`, failCount ? 'info' : 'success');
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
    : availableClasses.length === 0 ? 'No matching class found. Ask the Associate Dean to create this class first.'
    : !readyStudents.length && parsedStudents.length > 0 ? 'Select at least one registered Student to enroll.'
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
        onClose();
      }}
      title={studentsOnly ? 'Import Students' : 'Import Roster'}
      size="xl"
    >
      <div className="space-y-5 font-sans text-sm">
        <fieldset disabled={isImporting} className="space-y-4 min-w-0 text-left">
        {file && (
          <div role="note" className="space-y-0.5 rounded-xl border border-slate-200 bg-slate-50 p-3 text-left text-xs leading-5 text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
            <p>{pdfInfo?.official && <strong className="mr-1">Official class list.</strong>}{studentsOnly ? `Matched registered Students will be enrolled into ${targetClass ? `${targetClass.courseCode} (${targetClass.block})` : 'this class'}.` : 'Review the target class and matched registered Students before enrolling.'} Rows are read-only and matched by Student Number.</p>
            <p>Students not yet registered in DentiSYS cannot be enrolled here. Ask the Associate Dean to add missing Students first.</p>
          </div>
        )}
        {parsedStudents.length > 0 && !studentsOnly && noMatchNotice && (
          <div role="alert" className={fileErrorAmberCls}>
            <p className="font-semibold">No matching class found. Ask the Associate Dean to create this class first.</p>
            {availableClasses.length > 0 && (
              <p className="mt-1">Or select one of your existing assigned classes below to enroll matched Students into it.</p>
            )}
          </div>
        )}
        {parsedStudents.length > 0 && !studentsOnly && availableClasses.length > 0 && (
          <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
            <label className={labelCls}>
              Target Class Section *
              <select
                value={selectedClassId}
                aria-label="Target class section"
                onChange={(e) => { setSelectedClassId(Number(e.target.value)); setTargetReviewed(false); setPickedFromFile(false); setMatchPrompt(''); }}
                className={`mt-1 cursor-pointer ${fieldCls}`}
              >
                {!availableClasses.some(cls => cls.csId === selectedClassId) && <option value={0}>Select a current-year class</option>}
                {availableClasses.map(c => (
                  <option key={c.csId} value={c.csId}>
                    {c.courseCode} - {c.courseName} ({c.block}) - {c.semester}, {c.schoolYear}
                  </option>
                ))}
              </select>
            </label>
            {pickedFromFile && <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">Picked from the file. Change it if this is wrong.</p>}
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Matched registered Students will be enrolled into this class section.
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
                  setFile(null); setParsedStudents([]); setPdfInfo(null); setMatchPrompt(''); setPickedFromFile(false); setNoMatchNotice(false); setTargetReviewed(false); setIsParsing(false); setFileError(null); setPositionalCsv(false);
                  if (fileInputRef.current) fileInputRef.current.value = '';
                }}
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 font-bold text-xs cursor-pointer"
              >
                Cancel
              </button>
            </div>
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
                            Not registered - ask the Associate Dean to add them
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

        {parsedStudents.length > 0 && <label className="flex items-start gap-2 text-xs leading-5 text-slate-700 dark:text-slate-300"><input type="checkbox" checked={targetReviewed} onChange={event => setTargetReviewed(event.target.checked)} />{studentsOnly ? 'I reviewed the student rows for this class.' : 'I reviewed the source course, section, semester and school year against the selected target class.'}</label>}
        {importErrors.length > 0 && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200"><strong>Rows Requiring Correction</strong><ul>{importErrors.map((error, index) => <li key={index}>{error}</li>)}</ul></div>}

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

        <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-end gap-2">
          {importDisabledReason && <span className="mr-auto min-w-0 text-xs text-slate-500 dark:text-slate-400">{importDisabledReason}</span>}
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
            disabled={isImporting || isParsing || runtime.loading || !readyStudents.length || !targetReviewed || Boolean(matchPrompt) || !availableClasses.some(cls => cls.csId === selectedClassId)}
            className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white font-extrabold text-xs shadow-md shadow-emerald-600/20 transition-all cursor-pointer"
          >
            <CheckCircle2 className="w-4 h-4" />
            <span>
              {isImporting
                ? `Importing (${importProgress?.current || 0}/${importProgress?.total || 0})...`
                : studentsOnly ? `Import ${readyStudents.length} students` : `Confirm & import (${readyStudents.length}) Students`}
            </span>
          </button>
        </div>
        </fieldset>
      </div>
    </Modal>
  );
};
