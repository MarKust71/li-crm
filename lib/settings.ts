import { DEFAULT_NOTIFY, type NotifySettings } from "./notify-core";
import { prisma } from "./prisma";
import { DEFAULT_REPORT, normalizeRecipient, type ReportSettings } from "./report-core";

// Proste ustawienia aplikacji (tabela klucz → wartość).
export const KEYS = {
  intervalMinutes: "calendarSync.intervalMinutes",
  lastRunAt: "calendarSync.lastRunAt",
  lastFinishedAt: "calendarSync.lastFinishedAt",
  manualRequestedAt: "calendarSync.manualRequestedAt",
  pullCursor: "calendarSync.pullCursor",
  lastError: "calendarSync.lastError",
} as const;

export const DEFAULT_INTERVAL_MINUTES = 5;
export const MAX_INTERVAL_MINUTES = 1440;

async function get(key: string): Promise<string | null> {
  return (await prisma.appSetting.findUnique({ where: { key } }))?.value ?? null;
}

export async function setSetting(key: string, value: string): Promise<void> {
  await prisma.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
}

const asDate = (v: string | null) => (v && !Number.isNaN(Date.parse(v)) ? new Date(v) : null);

export async function getSyncSettings() {
  const rows = await prisma.appSetting.findMany({ where: { key: { in: Object.values(KEYS) } } });
  const m = new Map(rows.map((r) => [r.key, r.value]));
  const interval = Number(m.get(KEYS.intervalMinutes));
  return {
    // poprawne: -1 (wyłączona), 0 (ręcznie) lub 1…MAX; wszystko inne → domyślne
    intervalMinutes: Number.isInteger(interval) && interval >= -1 && interval <= MAX_INTERVAL_MINUTES && m.has(KEYS.intervalMinutes) ? interval : DEFAULT_INTERVAL_MINUTES,
    lastRunAt: asDate(m.get(KEYS.lastRunAt) ?? null),
    /** koniec ostatniego przebiegu: n8n zgłosił wyniki (/api/sync/result) */
    lastFinishedAt: asDate(m.get(KEYS.lastFinishedAt) ?? null),
    manualRequestedAt: asDate(m.get(KEYS.manualRequestedAt) ?? null),
    pullCursor: asDate(m.get(KEYS.pullCursor) ?? null),
    lastError: m.get(KEYS.lastError) ?? null,
  };
}

/** Liczba minut: -1 = wyłączona, 0 = tylko ręcznie, 1…1440 = co tyle minut. Zwraca false dla niepoprawnej wartości. */
export async function setIntervalMinutes(n: number): Promise<boolean> {
  if (!Number.isInteger(n) || n < -1 || n > MAX_INTERVAL_MINUTES) return false;
  await setSetting(KEYS.intervalMinutes, String(n));
  return true;
}

export const requestManualSync = () => setSetting(KEYS.manualRequestedAt, new Date().toISOString());
export { get as getSetting };

// ───────────────────────── powiadomienia Telegram ─────────────────────────

export const NOTIFY_KEYS = {
  digestHour: "notify.digestHour",
  meetingLeadMinutes: "notify.meetingLeadMinutes",
  errorAlerts: "notify.errorAlerts",
  testRequestedAt: "notify.testRequestedAt",
} as const;

export const MAX_LEAD_MINUTES = 720;

const intIn = (v: string | undefined, min: number, max: number, fallback: number) => {
  const n = Number(v);
  return v !== undefined && v !== "" && Number.isInteger(n) && n >= min && n <= max ? n : fallback;
};

export async function getNotifySettings(): Promise<NotifySettings & { testRequestedAt: Date | null }> {
  const rows = await prisma.appSetting.findMany({ where: { key: { in: Object.values(NOTIFY_KEYS) } } });
  const m = new Map(rows.map((r) => [r.key, r.value]));
  return {
    digestHour: intIn(m.get(NOTIFY_KEYS.digestHour), -1, 23, DEFAULT_NOTIFY.digestHour),
    meetingLeadMinutes: intIn(m.get(NOTIFY_KEYS.meetingLeadMinutes), 0, MAX_LEAD_MINUTES, DEFAULT_NOTIFY.meetingLeadMinutes),
    errorAlerts: m.has(NOTIFY_KEYS.errorAlerts) ? m.get(NOTIFY_KEYS.errorAlerts) === "1" : DEFAULT_NOTIFY.errorAlerts,
    testRequestedAt: asDate(m.get(NOTIFY_KEYS.testRequestedAt) ?? null),
  };
}

/** Zwraca false, gdy któraś wartość jest poza zakresem (nic wtedy nie zapisuje). */
export async function setNotifySettings(input: NotifySettings): Promise<boolean> {
  const { digestHour: h, meetingLeadMinutes: l } = input;
  if (!Number.isInteger(h) || h < -1 || h > 23 || !Number.isInteger(l) || l < 0 || l > MAX_LEAD_MINUTES) return false;
  await setSetting(NOTIFY_KEYS.digestHour, String(h));
  await setSetting(NOTIFY_KEYS.meetingLeadMinutes, String(l));
  await setSetting(NOTIFY_KEYS.errorAlerts, input.errorAlerts ? "1" : "0");
  return true;
}

export const requestNotifyTest = () => setSetting(NOTIFY_KEYS.testRequestedAt, new Date().toISOString());

// ───────────────────────── raport dzienny e-mailem ─────────────────────────

export const REPORT_KEYS = {
  recipient: "report.recipient",
  sendHour: "report.sendHour",
  testRequestedAt: "report.testRequestedAt",
} as const;

export async function getReportSettings(): Promise<ReportSettings & { testRequestedAt: Date | null }> {
  const rows = await prisma.appSetting.findMany({ where: { key: { in: Object.values(REPORT_KEYS) } } });
  const m = new Map(rows.map((r) => [r.key, r.value]));
  return {
    recipient: normalizeRecipient(m.get(REPORT_KEYS.recipient) ?? "") ?? "",
    sendHour: intIn(m.get(REPORT_KEYS.sendHour), -1, 23, DEFAULT_REPORT.sendHour),
    testRequestedAt: asDate(m.get(REPORT_KEYS.testRequestedAt) ?? null),
  };
}

/** Zwraca false dla niepoprawnego adresu lub godziny (nic wtedy nie zapisuje). */
export async function setReportSettings(input: ReportSettings): Promise<boolean> {
  const recipient = normalizeRecipient(input.recipient);
  const h = input.sendHour;
  if (recipient === null || !Number.isInteger(h) || h < -1 || h > 23) return false;
  await setSetting(REPORT_KEYS.recipient, recipient);
  await setSetting(REPORT_KEYS.sendHour, String(h));
  return true;
}

export const requestReportTest = () => setSetting(REPORT_KEYS.testRequestedAt, new Date().toISOString());

// ───────────────────────── czas pracy: podpowiedzi ─────────────────────────

export const TIME_KEYS = {
  idleMinutes: "time.idleMinutes",
  pauseMinutes: "time.pauseMinutes",
  suggestStart: "time.suggestStart",
} as const;

export const DEFAULT_IDLE_MINUTES = 120;
export const DEFAULT_PAUSE_MINUTES = 15;
export const MAX_IDLE_MINUTES = 1440;
export const MIN_PAUSE_MINUTES = 5;

export type TimeSettings = { idleMinutes: number; pauseMinutes: number; suggestStart: boolean };

/**
 * idleMinutes: po tylu minutach bez aktywności w aplikacji trwająca sesja dostaje propozycję zakończenia (0 = wyłączone).
 * pauseMinutes: po tylu minutach bez aktywności dostaje propozycję wstrzymania (0 = wyłączone); działa przed propozycją zakończenia.
 */
export async function getTimeSettings(): Promise<TimeSettings> {
  const rows = await prisma.appSetting.findMany({ where: { key: { in: Object.values(TIME_KEYS) } } });
  const m = new Map(rows.map((r) => [r.key, r.value]));
  return {
    idleMinutes: intIn(m.get(TIME_KEYS.idleMinutes), 0, MAX_IDLE_MINUTES, DEFAULT_IDLE_MINUTES),
    pauseMinutes: intIn(m.get(TIME_KEYS.pauseMinutes), 0, MAX_IDLE_MINUTES, DEFAULT_PAUSE_MINUTES),
    suggestStart: m.has(TIME_KEYS.suggestStart) ? m.get(TIME_KEYS.suggestStart) === "1" : true,
  };
}

/** Zwraca false dla wartości spoza zakresu (idle: 0 lub 15…1440; pauza: 0 lub 5…1440). */
export async function setTimeSettings(input: TimeSettings): Promise<boolean> {
  const n = input.idleMinutes;
  const p = input.pauseMinutes;
  if (!Number.isInteger(n) || n < 0 || n > MAX_IDLE_MINUTES || (n > 0 && n < 15)) return false;
  if (!Number.isInteger(p) || p < 0 || p > MAX_IDLE_MINUTES || (p > 0 && p < MIN_PAUSE_MINUTES)) return false;
  await setSetting(TIME_KEYS.idleMinutes, String(n));
  await setSetting(TIME_KEYS.pauseMinutes, String(p));
  await setSetting(TIME_KEYS.suggestStart, input.suggestStart ? "1" : "0");
  return true;
}

// ───────────────────────── spotkania: domyślny link BOM ─────────────────────────

export const MEETING_LINK_KEY = "meeting.defaultLink";
export const DEFAULT_MEETING_LINK = "https://mydmb.pl/c/mk/zoom";
export const MAX_MEETING_LINK_LENGTH = 500;

/** Link do spotkania wpisywany w lokalizację wydarzeń BOM i FU; pusty zapis = bez lokalizacji, brak wpisu = domyślny. */
export async function getMeetingLink(): Promise<string | null> {
  const v = await get(MEETING_LINK_KEY);
  return v === null ? DEFAULT_MEETING_LINK : v.trim() || null;
}

/** Poprawny adres http(s) albo pusty (= bez lokalizacji). Zwraca znormalizowaną wartość, "" dla pustego, null dla niepoprawnego. */
export function normalizeMeetingLink(input: string): string | "" | null {
  const t = input.trim();
  if (!t) return "";
  if (t.length > MAX_MEETING_LINK_LENGTH) return null;
  try {
    const u = new URL(t);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Zwraca false dla niepoprawnego adresu (nic wtedy nie zapisuje). */
export async function setMeetingLink(input: string): Promise<boolean> {
  const link = normalizeMeetingLink(input);
  if (link === null) return false;
  await setSetting(MEETING_LINK_KEY, link);
  return true;
}

// ───────────────────────── lista kontaktów ─────────────────────────

export const COLLAPSE_FILTERS_KEY = "contacts.collapseFilters";

/** Czy sekcja „Filtry” na liście kontaktów ma być zwinięta po zastosowaniu filtrów (brak wpisu = tak). */
export async function getCollapseFilters(): Promise<boolean> {
  return (await get(COLLAPSE_FILTERS_KEY)) !== "0";
}

export const setCollapseFilters = (on: boolean) => setSetting(COLLAPSE_FILTERS_KEY, on ? "1" : "0");
