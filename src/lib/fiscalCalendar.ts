import { DEFAULT_FISCAL_CALENDAR, type FiscalCalendar } from "./ipc";

export type FiscalDatePreset =
  | "thisFiscalQuarter"
  | "lastFiscalQuarter"
  | "thisFiscalYear"
  | "lastFiscalYear";

export const FISCAL_DATE_PRESETS: Array<{
  id: FiscalDatePreset;
  label: string;
}> = [
  { id: "thisFiscalQuarter", label: "This FQ" },
  { id: "lastFiscalQuarter", label: "Last FQ" },
  { id: "thisFiscalYear", label: "This FY" },
  { id: "lastFiscalYear", label: "Last FY" },
];

export const MONTH_SHORT_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export const MONTH_FULL_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

function normalizedStartMonth(calendar?: FiscalCalendar | null): number {
  const raw = calendar?.startMonth ?? DEFAULT_FISCAL_CALENDAR.startMonth;
  return Math.min(12, Math.max(1, Math.trunc(raw)));
}

function addCalendarMonths(
  year: number,
  month1Based: number,
  deltaMonths: number,
): { year: number; month: number } {
  const total = year * 12 + (month1Based - 1) + deltaMonths;
  const nextYear = Math.floor(total / 12);
  const nextMonth = (((total % 12) + 12) % 12) + 1;
  return { year: nextYear, month: nextMonth };
}

function lastDayOfMonth(year: number, month1Based: number): number {
  return new Date(year, month1Based, 0).getDate();
}

export function formatLocalIsoDate(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function formatFiscalCalendarBadge(
  calendar?: FiscalCalendar | null,
): string {
  const startMonth = normalizedStartMonth(calendar);
  const shortMonth = MONTH_SHORT_NAMES[startMonth - 1];
  if (startMonth === 1) {
    return "FY: Jan (Cal)";
  }
  const naming =
    (calendar?.yearNaming ?? DEFAULT_FISCAL_CALENDAR.yearNaming) ===
    "startingYear"
      ? "Start"
      : "End";
  return `FY: ${shortMonth} (${naming})`;
}

export function formatFiscalYearPreview(
  calendar?: FiscalCalendar | null,
  referenceYear: number = new Date().getFullYear(),
): { label: string; quarters: string } {
  const startMonth = normalizedStartMonth(calendar);
  const yearNaming = calendar?.yearNaming ?? DEFAULT_FISCAL_CALENDAR.yearNaming;
  const end = addCalendarMonths(referenceYear, startMonth, 11);
  const fiscalYearNum =
    startMonth === 1
      ? referenceYear
      : yearNaming === "endingYear"
        ? end.year
        : referenceYear;
  const startLabel = `${MONTH_SHORT_NAMES[startMonth - 1]} ${referenceYear}`;
  const endLabel = `${MONTH_SHORT_NAMES[end.month - 1]} ${end.year}`;
  const quarters = [0, 1, 2, 3]
    .map((q) => {
      const qs = addCalendarMonths(referenceYear, startMonth, q * 3);
      const qe = addCalendarMonths(referenceYear, startMonth, q * 3 + 2);
      return `Q${q + 1}: ${MONTH_SHORT_NAMES[qs.month - 1]}–${MONTH_SHORT_NAMES[qe.month - 1]}`;
    })
    .join(" · ");
  return {
    label: `${startLabel} – ${endLabel} → FY${fiscalYearNum}`,
    quarters,
  };
}

export function computeFiscalDatePreset(
  preset: FiscalDatePreset,
  today: Date = new Date(),
  fiscalCalendar: FiscalCalendar = DEFAULT_FISCAL_CALENDAR,
): { start: string; end: string } {
  const startMonth = normalizedStartMonth(fiscalCalendar);
  const calYear = today.getFullYear();
  const calMonth = today.getMonth() + 1;
  const fyStartYear = calMonth >= startMonth ? calYear : calYear - 1;
  const monthOffset = (calMonth - startMonth + 12) % 12;
  const q0 = Math.floor(monthOffset / 3);

  const rangeForMonths = (
    baseYear: number,
    baseMonth: number,
    deltaStart: number,
    spanMonths: number,
  ) => {
    const s = addCalendarMonths(baseYear, baseMonth, deltaStart);
    const e = addCalendarMonths(
      baseYear,
      baseMonth,
      deltaStart + spanMonths - 1,
    );
    return {
      start: formatLocalIsoDate(new Date(s.year, s.month - 1, 1)),
      end: formatLocalIsoDate(
        new Date(e.year, e.month - 1, lastDayOfMonth(e.year, e.month)),
      ),
    };
  };

  switch (preset) {
    case "thisFiscalQuarter":
      return rangeForMonths(fyStartYear, startMonth, q0 * 3, 3);
    case "lastFiscalQuarter":
      return rangeForMonths(fyStartYear, startMonth, q0 * 3 - 3, 3);
    case "thisFiscalYear":
      return rangeForMonths(fyStartYear, startMonth, 0, 12);
    case "lastFiscalYear":
      return rangeForMonths(fyStartYear - 1, startMonth, 0, 12);
  }
}
