export function stripCourseCodePrefix(
  courseCode: string | null | undefined,
  section: string | null | undefined,
): string {
  const trimmedCode = (courseCode ?? '').trim();
  const trimmedSection = (section ?? '').trim();
  if (!trimmedCode || !trimmedSection) {
    return trimmedSection;
  }
  if (trimmedSection.toLowerCase().startsWith(trimmedCode.toLowerCase())) {
    const rest = trimmedSection.slice(trimmedCode.length);
    if (/^[\s\-·–—/:]+/.test(rest)) {
      const cleaned = rest.replace(/^[\s\-·–—/:]+/, '').trim();
      if (cleaned.length > 0) {
        return cleaned;
      }
    }
  }
  return trimmedSection;
}

export function formatClassFilterOption(
  courseCode: string | null | undefined,
  section: string | null | undefined,
  courseTitle: string | null | undefined,
): string {
  const code = (courseCode ?? '').trim() || 'Course';
  const title = (courseTitle ?? '').trim() || code;
  const cleanSection = stripCourseCodePrefix(code, section);
  if (!cleanSection || cleanSection.toLowerCase() === code.toLowerCase()) {
    return `${code} · ${title}`;
  }
  return `${code} · ${cleanSection} · ${title}`;
}
