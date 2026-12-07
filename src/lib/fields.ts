/**
 * Document fields (Word's PAGE, NUMPAGES, DATE, …) as used by header/footer
 * bands. A field keeps Word's instruction and its last shown value; the kinds
 * we can compute are filled in live, the rest show their last value and keep
 * the instruction for Word to recalculate.
 */
export type FieldKind =
  | "page"
  | "pages"
  | "sectionPages"
  | "date"
  | "time"
  | "title"
  | "author"
  | "other";

export interface FieldAttrs {
  kind?: FieldKind | string | null;
  /** Word field instruction, e.g. ` DATE \@ "MMMM d, yyyy" `. */
  instr?: string | null;
  /** Last shown value (from Word, or computed at export). */
  text?: string | null;
}

export interface FieldContext {
  pageIndex: number;
  pageCount: number;
  /** Pages in the current section (SECTIONPAGES). */
  sectionPageCount?: number;
  title?: string;
  author?: string;
  now?: Date;
}

export const FIELD_LABELS: Record<Exclude<FieldKind, "other">, string> = {
  page: "Page number",
  pages: "Page count",
  sectionPages: "Section page count",
  date: "Date",
  time: "Time",
  title: "Document title",
  author: "Author",
};

/** The field kind for a Word instruction. */
export function fieldKindForInstruction(instruction: string): FieldKind {
  const name = instruction.trim().split(/\s+/)[0]?.toUpperCase() ?? "";
  switch (name) {
    case "PAGE":
      return "page";
    case "NUMPAGES":
      return "pages";
    case "SECTIONPAGES":
      return "sectionPages";
    case "DATE":
      return "date";
    case "TIME":
      return "time";
    case "TITLE":
    case "FILENAME":
      return "title";
    case "AUTHOR":
    case "LASTSAVEDBY":
      return "author";
    default:
      return "other";
  }
}

/** The instruction written for a field inserted in the app. */
export function defaultInstruction(kind: FieldKind): string {
  switch (kind) {
    case "page":
      return " PAGE ";
    case "pages":
      return " NUMPAGES ";
    case "sectionPages":
      return " SECTIONPAGES ";
    case "date":
      return ' DATE \\@ "MMMM d, yyyy" ';
    case "time":
      return ' TIME \\@ "h:mm am/pm" ';
    case "title":
      return " FILENAME ";
    case "author":
      return " AUTHOR ";
    default:
      return "";
  }
}

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** Word's date-time picture switch (\@ "…"), the common tokens. */
export function formatWordDate(date: Date, picture: string): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const hours12 = date.getHours() % 12 || 12;
  const tokens: [RegExp, () => string][] = [
    [/^dddd/, () => DAYS[date.getDay()]],
    [/^ddd/, () => DAYS[date.getDay()].slice(0, 3)],
    [/^dd/, () => pad(date.getDate())],
    [/^d/, () => String(date.getDate())],
    [/^MMMM/, () => MONTHS[date.getMonth()]],
    [/^MMM/, () => MONTHS[date.getMonth()].slice(0, 3)],
    [/^MM/, () => pad(date.getMonth() + 1)],
    [/^M/, () => String(date.getMonth() + 1)],
    [/^yyyy/, () => String(date.getFullYear())],
    [/^yy/, () => String(date.getFullYear()).slice(-2)],
    [/^HH/, () => pad(date.getHours())],
    [/^H/, () => String(date.getHours())],
    [/^hh/, () => pad(hours12)],
    [/^h/, () => String(hours12)],
    [/^mm/, () => pad(date.getMinutes())],
    [/^m/, () => String(date.getMinutes())],
    [/^ss/, () => pad(date.getSeconds())],
    [/^s/, () => String(date.getSeconds())],
    [/^AM\/PM/, () => (date.getHours() < 12 ? "AM" : "PM")],
    [/^am\/pm/, () => (date.getHours() < 12 ? "am" : "pm")],
  ];
  let out = "";
  let rest = picture;
  while (rest.length > 0) {
    if (rest[0] === "'") {
      const end = rest.indexOf("'", 1);
      out += end > 0 ? rest.slice(1, end) : rest.slice(1);
      rest = end > 0 ? rest.slice(end + 1) : "";
      continue;
    }
    const token = tokens.find(([pattern]) => pattern.test(rest));
    if (token) {
      const match = rest.match(token[0])![0];
      out += token[1]();
      rest = rest.slice(match.length);
    } else {
      out += rest[0];
      rest = rest.slice(1);
    }
  }
  return out;
}

function picture(instruction: string | null | undefined): string | null {
  return instruction?.match(/\\@\s*"([^"]*)"/)?.[1] ?? null;
}

/** What a field shows in a given context. */
export function fieldValue(attrs: FieldAttrs, context: FieldContext): string {
  const kind = (attrs.kind ?? "page") as FieldKind;
  const now = context.now ?? new Date();
  switch (kind) {
    case "page":
      return String(context.pageIndex + 1);
    case "pages":
      return String(context.pageCount);
    case "sectionPages":
      return String(context.sectionPageCount ?? context.pageCount);
    case "date":
      return formatWordDate(now, picture(attrs.instr) ?? "MMMM d, yyyy");
    case "time":
      return formatWordDate(now, picture(attrs.instr) ?? "h:mm am/pm");
    case "title":
      return context.title || attrs.text || "";
    case "author":
      return context.author || attrs.text || "";
    default:
      return attrs.text ?? "";
  }
}
