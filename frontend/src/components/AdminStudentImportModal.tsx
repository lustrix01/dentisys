import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, RefreshCw, Search, Trash2, Upload, Users } from 'lucide-react';
import { Modal } from './Modal';
import { showFeedback } from './FeedbackCenter';
import { validateBicolUEmail } from '../services/authService';
import { normalizeNameAffix } from '../utils/nameNormalization';
import { normalizePhMobile } from '../utils/phMobile';
import { filterPersonNameInput, preventInvalidPersonNameKey } from '../utils/personNameValidation';
import {
  ParsedRosterStudent,
  parseCSVRoster,
  sortRosterPreviewRows,
  validateRosterStudents,
} from '../utils/rosterImportHelper';
import { createAdminStudentApi, getAdminPeopleApi } from '../services/apiClient';
import { useRuntimeConfig } from '../context/RuntimeConfigContext';

interface AdminStudentImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (invited: boolean) => Promise<void> | void;
}

const UNSUPPORTED_TYPE_ERROR = 'This file type is not supported. Choose the official class list PDF, or a CSV, TSV or TXT roster file.';
const PDF_LAYOUT_ERROR = 'This PDF does not use the class list layout, so no students were read. Use the official list of enrolled students PDF, or a CSV roster file.';
const PDF_SCANNED_ERROR = 'This PDF has no readable text, so no students were read. Use the official list of enrolled students PDF, or a CSV roster file.';
const PDF_UNREADABLE_ERROR = 'This PDF could not be read, so no students were read. Use the official list of enrolled students PDF, or a CSV roster file.';
const PDF_NO_ROWS_ERROR = 'No students were read from this PDF. Check that it is the official list of enrolled students PDF, or use a CSV roster file.';
const CSV_LAYOUT_ERROR = "This file's columns do not match the roster layout, so no students were read. Check the column headings or use the official class list PDF.";
const CSV_POSITIONAL_WARNING = 'No column headings were recognised, so this file was read by column position. Check the preview against your file.';
const NAME_FIELDS: (keyof ParsedRosterStudent)[] = ['firstName', 'middleName', 'lastName', 'prefix', 'suffix'];

export const AdminStudentImportModal: React.FC<AdminStudentImportModalProps> = ({ isOpen, onClose, onSuccess }) => {
  const runtime = useRuntimeConfig();
  const [file, setFile] = useState<File | null>(null);
  const [isParsing, setIsParsing] = useState(false);
  const [parsedStudents, setParsedStudents] = useState<ParsedRosterStudent[]>([]);
  const [existingNumbers, setExistingNumbers] = useState<Set<string>>(new Set());
  const [loadingExisting, setLoadingExisting] = useState(false);
  const [searchFilter, setSearchFilter] = useState('');
  const [sendInvitations, setSendInvitations] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [progress, setProgress] = useState<{ current: number; total: number; name: string } | null>(null);
  const [importErrors, setImportErrors] = useState<string[]>([]);
  const [fileError, setFileError] = useState<{ message: string; detail?: string } | null>(null);
  const [positionalCsv, setPositionalCsv] = useState(false);
  const [pdfMeta, setPdfMeta] = useState<{ official: boolean; total: number | null; read: number } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const parseSeq = useRef(0);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    setLoadingExisting(true);
    const loadExisting = async () => {
      try {
        const numbers = new Set<string>();
        for (let page = 1; page <= 200; page++) {
          const res = await getAdminPeopleApi({ kind: 'student', status: 'all', page });
          for (const person of res.people) {
            if (person.studentNo) numbers.add(person.studentNo.trim().toLowerCase());
          }
          if (page >= Math.ceil(res.total / (res.pageSize || 50))) break;
        }
        if (active) setExistingNumbers(numbers);
      } catch {
        if (active) setExistingNumbers(new Set());
      } finally {
        if (active) setLoadingExisting(false);
      }
    };
    void loadExisting();
    return () => { active = false; };
  }, [isOpen]);

  const resetState = () => {
    parseSeq.current++;
    setFile(null);
    setParsedStudents([]);
    setSearchFilter('');
    setSendInvitations(false);
    setReviewed(false);
    setImportErrors([]);
    setFileError(null);
    setPositionalCsv(false);
    setPdfMeta(null);
    setIsParsing(false);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const failFile = (message: string, detail?: string) => {
    setFile(null);
    setParsedStudents([]);
    setPdfMeta(null);
    setPositionalCsv(false);
    setFileError(detail ? { message, detail } : { message });
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleFileChange = async (selectedFile: File) => {
    if (isImporting || isParsing) return;
    const seq = ++parseSeq.current;
    setFile(selectedFile);
    setIsParsing(true);
    setParsedStudents([]);
    setPdfMeta(null);
    setPositionalCsv(false);
    setFileError(null);
    setReviewed(false);
    setImportErrors([]);

    try {
      const fileName = selectedFile.name.toLowerCase();
      if (fileName.endsWith('.pdf')) {
        const buffer = await selectedFile.arrayBuffer();
        const { parseRosterPDF } = await import('../utils/rosterPDF');
        const { students: parsed, official, total } = await parseRosterPDF(buffer);
        if (seq !== parseSeq.current) return;
        if (parsed.length === 0) {
          failFile(PDF_NO_ROWS_ERROR);
        } else {
          setParsedStudents(parsed);
          setPdfMeta({ official, total, read: parsed.length });
          showFeedback(`Previewed ${parsed.length} student record(s). Review before importing.`, 'info');
        }
      } else if (!/\.(csv|tsv|txt)$/i.test(fileName)) {
        failFile(UNSUPPORTED_TYPE_ERROR);
      } else {
        const text = await selectedFile.text();
        try {
          const parsed = parseCSVRoster(text);
          if (seq !== parseSeq.current) return;
          if (parsed.students.length === 0) {
            failFile(CSV_LAYOUT_ERROR, 'No student records were found in the uploaded file.');
          } else {
            setParsedStudents(parsed.students);
            setPositionalCsv(parsed.positional);
          }
        } catch (csvErr: any) {
          if (seq !== parseSeq.current) return;
          failFile(CSV_LAYOUT_ERROR, typeof csvErr?.message === 'string' ? csvErr.message : undefined);
        }
      }
    } catch (err: any) {
      if (seq !== parseSeq.current) return;
      const reason = typeof err?.message === 'string' ? err.message.trim() : '';
      if (/no readable text/i.test(reason)) failFile(PDF_SCANNED_ERROR, reason);
      else if (/^Page \d+:/i.test(reason)) failFile(PDF_LAYOUT_ERROR, reason);
      else failFile(PDF_UNREADABLE_ERROR, reason || undefined);
    } finally {
      if (seq === parseSeq.current) setIsParsing(false);
    }
  };

  const isAlreadyRegistered = (studentId: string) => {
    const key = studentId.trim().toLowerCase();
    return key.length > 0 && existingNumbers.has(key);
  };

  const validatedStudents = validateRosterStudents(parsedStudents, runtime.allowed_email_domains);
  const readyStudents = validatedStudents.filter(st =>
    st.included && st.reviewed && st.status === 'valid' && !isAlreadyRegistered(st.studentId) && (st.yearLevel ?? 1) >= 1 && (st.yearLevel ?? 1) <= 6
  );

  const handleUpdateField = (tempKey: string, field: keyof ParsedRosterStudent, value: any) => {
    setParsedStudents(prev => prev.map(st => {
      if (st.tempKey !== tempKey) return st;
      const next = { ...st, [field]: value };
      if (field === 'included') next.reviewed = Boolean(value);
      else if (NAME_FIELDS.includes(field) && (next.requiresNameReview || next.possibleCrossedOut)) {
        next.reviewed = false;
        next.included = false;
      }
      return next;
    }));
  };

  const handleRemoveRow = (tempKey: string) => {
    setParsedStudents(prev => prev.filter(st => st.tempKey !== tempKey));
  };

  const filteredPreview = validatedStudents.filter(st => {
    if (!searchFilter.trim()) return true;
    const q = searchFilter.toLowerCase();
    return st.studentId.toLowerCase().includes(q)
      || st.firstName.toLowerCase().includes(q)
      || st.lastName.toLowerCase().includes(q)
      || st.email.toLowerCase().includes(q);
  });
  const orderedPreview = sortRosterPreviewRows(filteredPreview);
  const selectableRows = filteredPreview.filter(st =>
    st.status !== 'error' && !isAlreadyRegistered(st.studentId) && !st.possibleCrossedOut && !st.requiresNameReview
  );
  const allSelected = selectableRows.length > 0 && selectableRows.every(st => st.included);
  const skippedCount = validatedStudents.filter(st => isAlreadyRegistered(st.studentId)).length;

  const handleToggleSelectAll = () => {
    const next = !allSelected;
    const keys = new Set(selectableRows.map(st => st.tempKey));
    setParsedStudents(prev => prev.map(st => keys.has(st.tempKey) ? { ...st, included: next, reviewed: next } : st));
  };

  const handleExecuteImport = async () => {
    if (isImporting || runtime.loading || !reviewed || readyStudents.length === 0) return;
    setIsImporting(true);
    setImportErrors([]);
    const auditBatchId = crypto.randomUUID();
    let created = 0;
    let skipped = 0;
    let failed = 0;
    const errors: string[] = [];
    const doneKeys = new Set<string>();

    for (let i = 0; i < readyStudents.length; i++) {
      const st = readyStudents[i];
      setProgress({ current: i + 1, total: readyStudents.length, name: `${st.firstName} ${st.lastName} (${st.studentId})` });
      try {
        await createAdminStudentApi({
          studentNumber: st.studentId.trim(),
          prefix: normalizeNameAffix(st.prefix ?? '', 'prefix') || undefined,
          firstName: st.firstName.trim(),
          middleName: st.middleName?.trim() || undefined,
          lastName: st.lastName.trim(),
          suffix: normalizeNameAffix(st.suffix ?? '', 'suffix') || undefined,
          email: st.email.trim().toLowerCase(),
          yearLevel: st.yearLevel ?? 1,
          contact: normalizePhMobile(st.contact ?? '') || undefined,
          sex: st.sex || undefined,
          sendInvitation: sendInvitations,
        }, auditBatchId);
        created++;
        doneKeys.add(st.tempKey);
        setExistingNumbers(prev => new Set(prev).add(st.studentId.trim().toLowerCase()));
      } catch (err: any) {
        if (err?.code === 'student_number_taken') {
          skipped++;
          doneKeys.add(st.tempKey);
          setExistingNumbers(prev => new Set(prev).add(st.studentId.trim().toLowerCase()));
        } else {
          failed++;
          errors.push(`${st.studentId}: ${err?.message || 'Could not add Student.'}`);
        }
      }
    }

    setIsImporting(false);
    setProgress(null);
    setImportErrors(errors);
    setParsedStudents(prev => prev.filter(row => !doneKeys.has(row.tempKey)));

    if (created > 0) {
      showFeedback(
        `Added ${created} Student${created === 1 ? '' : 's'}${skipped ? `, ${skipped} already registered skipped` : ''}${failed ? `, ${failed} failed` : ''}.`,
        failed ? 'info' : 'success',
      );
      await onSuccess(sendInvitations);
      if (!failed) {
        resetState();
        onClose();
      }
    } else if (skipped > 0 && !failed) {
      showFeedback(`${skipped} Student(s) were already registered and skipped.`, 'info');
    } else {
      showFeedback(`Could not import Students. ${errors.slice(0, 2).join('; ')}`, 'error');
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => { if (!isImporting) { resetState(); onClose(); } }}
      title="Import Students"
      size="xl"
    >
      <div className="space-y-4 font-sans text-sm">
        <fieldset disabled={isImporting} className="space-y-4 min-w-0 text-left">
          <div role="note" className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs leading-5 text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
            Upload an official BU Class List PDF or CSV roster file to add canonical Student records. Already-registered Student Numbers are skipped automatically and never overwritten.
          </div>

          {(!file || (!isParsing && parsedStudents.length === 0)) && (
            <div
              onClick={() => fileInputRef.current?.click()}
              className="border-2 border-dashed border-slate-300 dark:border-slate-700 hover:border-accent-500 rounded-2xl p-6 text-center cursor-pointer bg-slate-50/40 dark:bg-slate-900/30 transition-all"
            >
              <input
                ref={fileInputRef}
                type="file"
                id="admin-student-import-file"
                aria-label="Official class list PDF or CSV file"
                disabled={isParsing || isImporting}
                className="hidden"
                onChange={e => { const f = e.target.files?.[0]; if (f) void handleFileChange(f); }}
              />
              <div className="flex flex-col items-center gap-2">
                <div className="w-12 h-12 rounded-2xl bg-accent-50 dark:bg-accent-950/40 border border-accent-200 dark:border-accent-800 flex items-center justify-center text-accent-600 dark:text-accent-400">
                  <Upload className="w-6 h-6" />
                </div>
                <p className="font-bold text-sm text-slate-800 dark:text-slate-100">{file ? file.name : 'Click to select a PDF or CSV file'}</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">Official class list PDFs, or CSV, TSV and TXT roster files.</p>
              </div>
            </div>
          )}

          {fileError && (
            <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
              <b className="flex items-start gap-1.5"><AlertTriangle className="mt-0.5 w-4 h-4 shrink-0" /><span>{fileError.message}</span></b>
              {fileError.detail && <p className="mt-1 pl-5 text-[11px]">{fileError.detail}</p>}
            </div>
          )}

          {(isParsing || loadingExisting) && (
            <div role="status" className="p-8 text-center text-xs font-semibold text-slate-500 dark:text-slate-400">
              {isParsing ? 'Reading student records from file...' : 'Checking existing registered Students...'}
            </div>
          )}

          {!isParsing && positionalCsv && parsedStudents.length > 0 && (
            <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
              {CSV_POSITIONAL_WARNING}
            </div>
          )}

          {!isParsing && parsedStudents.length > 0 && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Users className="w-4 h-4 text-accent-600" />
                  <span className="font-semibold text-slate-800 dark:text-slate-100 text-sm">Parsed Students ({parsedStudents.length})</span>
                  <span className="px-2 py-0.5 rounded-full bg-accent-50 dark:bg-accent-950/50 text-accent-700 dark:text-accent-300 text-xs font-bold">
                    {readyStudents.length} ready to add
                  </span>
                  {skippedCount > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-xs font-semibold">
                      {skippedCount} already registered
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleToggleSelectAll}
                    disabled={selectableRows.length === 0}
                    className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:border-accent-400 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    {allSelected ? 'Clear selection' : 'Select all new'}
                  </button>
                  <div className="relative w-44">
                    <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      placeholder="Filter preview..."
                      value={searchFilter}
                      onChange={e => setSearchFilter(e.target.value)}
                      className="w-full pl-8 pr-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs focus:outline-none focus:ring-2 focus:ring-accent-500"
                    />
                  </div>
                </div>
              </div>

              {pdfMeta?.total != null && pdfMeta.total !== pdfMeta.read && (
                <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                  The file lists {pdfMeta.total} students, but {pdfMeta.read} {pdfMeta.read === 1 ? 'was' : 'were'} read. Check the PDF before saving.
                </p>
              )}

              <div role="table" aria-label="Student import preview" className="max-h-96 overflow-y-auto overflow-x-hidden rounded-xl border border-slate-200 bg-slate-50/70 dark:border-slate-800 dark:bg-slate-950/30">
                <div role="rowgroup" className="divide-y divide-slate-200 dark:divide-slate-800">
                  {orderedPreview.map(st => {
                    const already = isAlreadyRegistered(st.studentId);
                    return (
                      <div role="row" key={st.tempKey} className={`grid grid-cols-2 gap-x-3 gap-y-2.5 p-4 sm:grid-cols-6 lg:grid-cols-12 ${already ? 'bg-slate-50 dark:bg-slate-900/50 opacity-75' : 'bg-white dark:bg-slate-900'}`}>
                        <div role="cell" className="col-span-2 flex items-center gap-2 sm:col-span-1 lg:col-span-1">
                          <input
                            type="checkbox"
                            aria-label={`Include student ${st.studentId}`}
                            checked={!already && st.included}
                            disabled={already || st.status === 'error'}
                            onChange={e => handleUpdateField(st.tempKey, 'included', e.target.checked)}
                          />
                          <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">Add</span>
                        </div>
                        <label role="cell" className="col-span-2 block min-w-0 sm:col-span-2 lg:col-span-2">
                          <span className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">Student Number</span>
                          <input
                            type="text"
                            minLength={3}
                            maxLength={50}
                            disabled={already}
                            value={st.studentId}
                            aria-label={`Student number row ${st.tempKey}`}
                            onChange={e => handleUpdateField(st.tempKey, 'studentId', e.target.value)}
                            className="w-full min-w-0 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs font-bold text-slate-800 disabled:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                          />
                        </label>
                        <div role="cell" className="col-span-2 min-w-0 sm:col-span-3 lg:col-span-8">
                          <span className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">Name</span>
                          {already ? (
                            <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">{st.lastName}, {st.firstName} {st.middleName ?? ''}</p>
                          ) : (
                            <div className="grid min-w-0 grid-cols-2 gap-1.5">
                              <input type="text" maxLength={100} value={st.firstName} placeholder="First name" aria-label={`First name for ${st.studentId}`} onChange={e => handleUpdateField(st.tempKey, 'firstName', filterPersonNameInput('firstName', e.target.value, (e.nativeEvent as InputEvent).isComposing))} onCompositionEnd={e => handleUpdateField(st.tempKey, 'firstName', filterPersonNameInput('firstName', e.currentTarget.value))} onKeyDown={e => preventInvalidPersonNameKey('firstName', e)} className="w-full min-w-0 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900" />
                              <input type="text" maxLength={100} value={st.lastName} placeholder="Last name" aria-label={`Last name for ${st.studentId}`} onChange={e => handleUpdateField(st.tempKey, 'lastName', filterPersonNameInput('lastName', e.target.value, (e.nativeEvent as InputEvent).isComposing))} onCompositionEnd={e => handleUpdateField(st.tempKey, 'lastName', filterPersonNameInput('lastName', e.currentTarget.value))} onKeyDown={e => preventInvalidPersonNameKey('lastName', e)} className="w-full min-w-0 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900" />
                              <input type="text" maxLength={100} value={st.middleName ?? ''} placeholder="Middle name" aria-label={`Middle name for ${st.studentId}`} onChange={e => handleUpdateField(st.tempKey, 'middleName', filterPersonNameInput('middleName', e.target.value, (e.nativeEvent as InputEvent).isComposing))} onCompositionEnd={e => handleUpdateField(st.tempKey, 'middleName', filterPersonNameInput('middleName', e.currentTarget.value))} className="w-full min-w-0 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900" />
                              <input type="text" maxLength={50} value={st.prefix ?? ''} placeholder="Prefix" aria-label={`Prefix for ${st.studentId}`} onChange={e => handleUpdateField(st.tempKey, 'prefix', filterPersonNameInput('prefix', e.target.value))} className="w-full min-w-0 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900" />
                              <input type="text" maxLength={50} value={st.suffix ?? ''} placeholder="Suffix" aria-label={`Suffix for ${st.studentId}`} onChange={e => handleUpdateField(st.tempKey, 'suffix', filterPersonNameInput('suffix', e.target.value))} className="w-full min-w-0 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900" />
                            </div>
                          )}
                        </div>
                        <div role="cell" className="col-span-2 flex items-center justify-end sm:col-span-2 lg:col-span-1 lg:row-start-1 lg:col-start-12">
                          <button type="button" onClick={() => handleRemoveRow(st.tempKey)} aria-label={`Remove student ${st.studentId} from preview`} className="rounded-lg p-1 text-slate-500 hover:bg-rose-50 hover:text-rose-500">
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        {!already && (
                          <>
                            <label role="cell" className="col-span-2 block min-w-0 sm:col-span-4 lg:col-span-6">
                              <span className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">Institutional Email *</span>
                              <input type="text" maxLength={254} value={st.email} aria-label={`Email for ${st.studentId}`} onChange={e => handleUpdateField(st.tempKey, 'email', e.target.value)} className="w-full min-w-0 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900" />
                              {st.email && !validateBicolUEmail(st.email, ['bicol-u.edu.ph']).isValid && <span role="alert" className="mt-1 block text-[11px] font-medium text-rose-600 dark:text-rose-300">Use a valid @bicol-u.edu.ph email address.</span>}
                            </label>
                            <label role="cell" className="col-span-1 block min-w-0 sm:col-span-1 lg:col-span-2">
                              <span className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">Year Level *</span>
                              <select value={st.yearLevel ?? 1} aria-label={`Year level for ${st.studentId}`} onChange={e => handleUpdateField(st.tempKey, 'yearLevel', Number(e.target.value))} className="w-full min-w-0 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-semibold dark:border-slate-700 dark:bg-slate-900">
                                {[1, 2, 3, 4, 5, 6].map(y => <option key={y} value={y}>Year {y}</option>)}
                              </select>
                            </label>
                            <div role="cell" className="col-span-2 min-w-0 sm:col-span-3 lg:col-span-4">
                              <span className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">Sex and Contact</span>
                              <div className="grid grid-cols-2 gap-1.5">
                                <select aria-label={`Sex for ${st.studentId}`} value={st.sex ?? ''} onChange={e => handleUpdateField(st.tempKey, 'sex', e.target.value)} className="w-full min-w-0 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900">
                                  <option value="">-</option>
                                  <option value="M">Male</option>
                                  <option value="F">Female</option>
                                </select>
                                <input type="text" aria-label={`Contact for ${st.studentId}`} placeholder="Contact" value={st.contact ?? ''} onChange={e => handleUpdateField(st.tempKey, 'contact', e.target.value)} className="w-full min-w-0 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900" />
                              </div>
                            </div>
                          </>
                        )}
                        {(already || st.possibleCrossedOut || st.validationMessage) && (
                          <div role="cell" className="col-span-2 space-y-0.5 border-t border-slate-100 pt-2 text-xs sm:col-span-6 lg:col-span-12">
                            {already && <span className="font-semibold text-slate-600 dark:text-slate-300">Already registered - skipped</span>}
                            {!already && st.possibleCrossedOut && <span className="mr-2 font-semibold text-amber-700 dark:text-amber-300">Possible crossed-out row</span>}
                            {!already && st.validationMessage && <span className={st.status === 'error' ? 'text-rose-600' : 'text-amber-700 dark:text-amber-300'}>{st.validationMessage}</span>}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              <label className="flex items-start gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer">
                <input type="checkbox" checked={sendInvitations} onChange={e => setSendInvitations(e.target.checked)} className="mt-0.5 h-4 w-4 accent-accent-600" />
                Send activation invitation emails now (unchecked saves Students as Not invited)
              </label>

              <label className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                <input type="checkbox" checked={reviewed} onChange={e => setReviewed(e.target.checked)} className="mt-0.5 h-4 w-4 accent-accent-600" />
                I reviewed the student records in this file before saving.
              </label>
            </div>
          )}

          {importErrors.length > 0 && (
            <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
              <strong>Rows Requiring Correction</strong>
              <ul className="mt-1 list-disc pl-4">{importErrors.map((err, idx) => <li key={idx}>{err}</li>)}</ul>
            </div>
          )}

          {isImporting && progress && (
            <div className="rounded-xl border border-accent-200 bg-accent-50 p-3 text-xs text-accent-800 dark:border-accent-900 dark:bg-accent-950/30 dark:text-accent-200 space-y-2">
              <div className="flex items-center justify-between font-bold">
                <span className="flex items-center gap-1.5"><RefreshCw className="w-3.5 h-3.5 animate-spin" />Adding: {progress.name}</span>
                <span>{progress.current} / {progress.total}</span>
              </div>
              <div className="w-full bg-accent-200/60 dark:bg-accent-900/60 rounded-full h-2 overflow-hidden">
                <div className="bg-accent-600 h-2 transition-all" style={{ width: `${(progress.current / progress.total) * 100}%` }} />
              </div>
            </div>
          )}

          <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              disabled={isImporting}
              onClick={() => { resetState(); onClose(); }}
              className="min-h-11 rounded-xl px-4 text-xs font-bold text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={isImporting || isParsing || runtime.loading || !reviewed || readyStudents.length === 0}
              onClick={() => void handleExecuteImport()}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-accent-600 hover:bg-accent-700 disabled:opacity-50 px-5 text-xs font-bold text-white"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>{isImporting ? `Adding (${progress?.current ?? 0}/${progress?.total ?? 0})...` : `Import ${readyStudents.length} Student${readyStudents.length === 1 ? '' : 's'}`}</span>
            </button>
          </div>
        </fieldset>
      </div>
    </Modal>
  );
};
