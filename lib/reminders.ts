import type { Prisma, ReminderKind, ReminderSource } from "@prisma/client";
import { connection } from "next/server";
import { contactName, logActivity } from "./activity-log";
import { prisma } from "./prisma";
import { addDays, parseDateInput, todayWarsaw, warsawDateOf } from "./dates";
import { followUpHalfYearMessage, followUpMonthMessage, followUpWeekMessage } from "./invite-message";
import { STALE_INVITE_NOTE, staleInviteFirstView, staleReminderDate } from "./viewed-after-invite";

export const OVERDUE_PAGE_SIZE = 50;
/** LinkedIn nie pozwala ponownie zaprosić osoby wcześniej niż 3 tygodnie po wycofaniu zaproszenia. */
export const RECONNECT_DAYS = 21;
export const UPCOMING_DAYS = 7;
/** Po ilu dniach od „Podziękowanie wysłane” przypominamy o pytaniu o otwartość na rozmowę. */
export const ASK_OPEN_DAYS = 2;
export const ASK_OPEN_NOTE = "Zapytać o otwartość na rozmowę";

export type ReminderResult = { ok: true } | { ok: false; error: string };

const SELECT = {
  id: true,
  kind: true,
  dueAt: true,
  allDay: true,
  note: true,
  status: true,
  source: true,
  doneAt: true,
  contact: { select: { id: true, name: true, profileUrl: true } },
} satisfies Prisma.ReminderSelect;

export type ReminderRow = Prisma.ReminderGetPayload<{ select: typeof SELECT }>;

/** Granice dnia w czasie warszawskim: [start, tomorrow) to "dziś". */
function dayBounds() {
  const today = todayWarsaw();
  return {
    start: parseDateInput(today)!,
    tomorrow: parseDateInput(addDays(today, 1))!,
    upcomingEnd: parseDateInput(addDays(today, 1 + UPCOMING_DAYS))!,
  };
}

// ───────────────────────── odczyt ─────────────────────────

export async function listToday(overduePage: number) {
  // Liczy "dziś", więc najpierw jawnie oznacz jako zależne od żądania (jak countDue).
  await connection();
  const { start, tomorrow, upcomingEnd } = dayBounds();
  const open = { status: "OPEN" } as const;
  const overdueWhere: Prisma.ReminderWhereInput = { ...open, dueAt: { lt: start } };

  const overdueTotal = await prisma.reminder.count({ where: overdueWhere });
  const overduePages = Math.max(1, Math.ceil(overdueTotal / OVERDUE_PAGE_SIZE));
  const page = Math.min(Math.max(1, overduePage), overduePages);

  const [overdue, today, upcoming] = await Promise.all([
    prisma.reminder.findMany({
      where: overdueWhere,
      orderBy: [{ dueAt: "asc" }, { id: "asc" }],
      skip: (page - 1) * OVERDUE_PAGE_SIZE,
      take: OVERDUE_PAGE_SIZE,
      select: SELECT,
    }),
    prisma.reminder.findMany({ where: { ...open, dueAt: { gte: start, lt: tomorrow } }, orderBy: [{ dueAt: "asc" }, { id: "asc" }], select: SELECT }),
    prisma.reminder.findMany({ where: { ...open, dueAt: { gte: tomorrow, lt: upcomingEnd } }, orderBy: [{ dueAt: "asc" }, { id: "asc" }], select: SELECT }),
  ]);
  return { overdue, overdueTotal, overduePages, overduePage: page, today, upcoming };
}

/** Liczba przypomnień do zrobienia: zaległe + dzisiejsze (do znaczka w nawigacji). */
export async function countDue(): Promise<number> {
  // Liczy "dziś", więc musi być jawnie zależne od żądania (cacheComponents zabrania czasu w prerenderze).
  await connection();
  const { tomorrow } = dayBounds();
  return prisma.reminder.count({ where: { status: "OPEN", dueAt: { lt: tomorrow } } });
}

/** Przypomnienia kontaktu bez anulowanych: otwarte najpierw (najbliższe), potem odbyte (najnowsze). */
export async function listContactReminders(contactId: string): Promise<ReminderRow[]> {
  const rows = await prisma.reminder.findMany({ where: { contactId, status: { not: "CANCELED" } }, select: SELECT });
  return rows.sort((a, b) => {
    if (a.status !== b.status) return a.status === "OPEN" ? -1 : 1;
    return a.status === "OPEN" ? a.dueAt.getTime() - b.dueAt.getTime() : b.dueAt.getTime() - a.dueAt.getTime();
  });
}

/** Przypomnienie dla strony akcji otwieranej z wydarzenia w kalendarzu (także zamknięte: strona pokazuje wtedy jego stan). */
export async function getReminder(id: string): Promise<ReminderRow | null> {
  return prisma.reminder.findUnique({ where: { id }, select: SELECT });
}

// ───────────────────────── zapis ─────────────────────────

export async function createReminder(input: {
  contactId: string;
  kind: ReminderKind;
  /** "YYYY-MM-DD" (przypomnienie całodniowe, czas warszawski) */
  dueDate: string;
  note: string | null;
  source: ReminderSource;
}): Promise<ReminderResult> {
  const dueAt = parseDateInput(input.dueDate);
  if (!dueAt) return { ok: false, error: "date" };
  const exists = await prisma.contact.findUnique({ where: { id: input.contactId }, select: { id: true, name: true } });
  if (!exists) return { ok: false, error: "notfound" };
  const created = await prisma.reminder.create({
    data: { contactId: input.contactId, kind: input.kind, dueAt, allDay: true, note: input.note, source: input.source, syncState: "PENDING", syncAttempts: 0, syncError: null },
  });
  await logActivity({
    source: "UI",
    action: "reminder.created",
    contactId: input.contactId,
    summary: `Nowe przypomnienie (${input.kind === "RECONNECT" ? "ponowne zaproszenie" : "przypomnienie"}) na ${input.dueDate}: ${exists.name}`,
    details: { reminderId: created.id, kind: input.kind, dueDate: input.dueDate },
  });
  return { ok: true };
}

/** Wpis do dziennika o zmianie przypomnienia (po udanej zmianie). */
async function logReminder(id: string, action: string, verb: string, extra?: Record<string, string>) {
  const r = await prisma.reminder.findUnique({ where: { id }, select: { contactId: true, kind: true } });
  if (!r) return;
  await logActivity({ source: "UI", action: `reminder.${action}`, contactId: r.contactId, summary: `${verb}: ${await contactName(r.contactId)}`, details: { reminderId: id, kind: r.kind, ...extra } });
}

export async function completeReminder(id: string): Promise<ReminderResult> {
  const r = await prisma.reminder.updateMany({ where: { id, status: "OPEN" }, data: { status: "DONE", doneAt: new Date(), syncState: "PENDING", syncAttempts: 0, syncError: null } });
  if (r.count === 1) await logReminder(id, "completed", "Przypomnienie wykonane");
  return r.count === 1 ? { ok: true } : { ok: false, error: "notfound" };
}

export async function reopenReminder(id: string): Promise<ReminderResult> {
  const r = await prisma.reminder.updateMany({ where: { id, status: "DONE" }, data: { status: "OPEN", doneAt: null, syncState: "PENDING", syncAttempts: 0, syncError: null } });
  if (r.count === 1) await logReminder(id, "reopened", "Przypomnienie otwarte ponownie");
  return r.count === 1 ? { ok: true } : { ok: false, error: "notfound" };
}

export async function rescheduleReminder(id: string, dueDate: string): Promise<ReminderResult> {
  const dueAt = parseDateInput(dueDate);
  if (!dueAt) return { ok: false, error: "date" };
  const r = await prisma.reminder.updateMany({ where: { id, status: "OPEN" }, data: { dueAt, allDay: true, syncState: "PENDING", syncAttempts: 0, syncError: null } });
  if (r.count === 1) await logReminder(id, "rescheduled", `Przypomnienie przesunięte na ${dueDate}`, { dueDate });
  return r.count === 1 ? { ok: true } : { ok: false, error: "notfound" };
}

/** Anulowanie zostawia wiersz w bazie (status CANCELED), żeby n8n mógł skasować wydarzenie w kalendarzu Google. */
export async function cancelReminder(id: string, opts: { onlyOpen?: boolean } = {}): Promise<ReminderResult> {
  const r = await prisma.reminder.updateMany({ where: { id, status: opts.onlyOpen ? "OPEN" : { not: "CANCELED" } }, data: { status: "CANCELED", syncState: "PENDING", syncAttempts: 0, syncError: null } });
  if (r.count === 1) await logReminder(id, "canceled", "Przypomnienie anulowane");
  return r.count === 1 ? { ok: true } : { ok: false, error: "notfound" };
}

// ───────────────────────── automaty przy zdarzeniach kontaktu ─────────────────────────

type Tx = Prisma.TransactionClient;

/** Dodaje miesiące do daty "YYYY-MM-DD" (31 stycznia + 1 miesiąc = ostatni dzień lutego). */
function addMonths(dateInput: string, n: number): string {
  const [y, m, d] = dateInput.split("-").map(Number);
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
}

/** Automatyczne przypomnienia po pytaniu o rozmowę: AUTO + REMINDER (RECONNECT jest osobnym rodzajem). */
const FOLLOW_UP_WHERE = (contactId: string) => ({ contactId, kind: "REMINDER", source: "AUTO", status: "OPEN" }) as const;

async function createFollowUps(tx: Tx, contactId: string, occurredAt: Date) {
  if ((await tx.reminder.count({ where: FOLLOW_UP_WHERE(contactId) })) > 0) return; // pytanie powtórzone: nie dublujemy
  const contact = await tx.contact.findUnique({ where: { id: contactId }, select: { salutation: true } });
  const base = warsawDateOf(occurredAt);
  const plan = [
    { date: addDays(base, 7), note: followUpWeekMessage(contact?.salutation) },
    { date: addDays(base, 28), note: followUpMonthMessage(contact?.salutation) },
    { date: addMonths(base, 6), note: followUpHalfYearMessage(contact?.salutation) },
  ];
  for (const p of plan) {
    const dueAt = parseDateInput(p.date);
    if (dueAt) await tx.reminder.create({ data: { contactId, kind: "REMINDER", dueAt, allDay: true, note: p.note, source: "AUTO", syncState: "PENDING", syncAttempts: 0, syncError: null } });
  }
  await logActivity({ source: "SYSTEM", action: "reminder.auto_created", contactId, summary: `Automatyczne przypomnienia po pytaniu o rozmowę (${plan.map((p) => p.date).join(", ")}): ${await contactName(contactId, tx)}` }, tx);
}

/** Anuluje otwarte automatyczne przypomnienia (wiersze zostają jako CANCELED, żeby n8n skasował wydarzenia). */
export async function cancelFollowUps(tx: Tx, contactId: string) {
  const r = await tx.reminder.updateMany({ where: FOLLOW_UP_WHERE(contactId), data: { status: "CANCELED", syncState: "PENDING", syncAttempts: 0, syncError: null } });
  if (r.count > 0) await logActivity({ source: "SYSTEM", action: "reminder.auto_canceled", contactId, summary: `Anulowano ${r.count} automatycznych przypomnień: ${await contactName(contactId, tx)}` }, tx);
}

/** Termin przypomnienia o pytaniu o rozmowę ("YYYY-MM-DD"): 2 dni kalendarzowe po podziękowaniu. */
export const askOpenDate = (thankedAt: Date) => addDays(warsawDateOf(thankedAt), ASK_OPEN_DAYS);

/**
 * Przypomnienie o pytaniu o rozmowę (ASK_OPEN) żyje tylko przy etapie „Podziękowano”. Wołać PO przeliczeniu etapu. `thankedAt` (nowe
 * „Podziękowanie wysłane”) zakłada je, o ile kontakt nie jest zarchiwizowany i nie ma otwartego. Gdy etap się zmienił: po zapytaniu
 * (ASKED_OPEN, „Nie teraz”) otwarte jest odbyte, w każdym innym przypadku (odpowiedź, usunięte podziękowanie) anulowane.
 */
export async function syncAskOpenTx(tx: Tx, contactId: string, opts: { type?: string; thankedAt?: Date } = {}): Promise<"created" | "done" | "canceled" | null> {
  const contact = await tx.contact.findUnique({ where: { id: contactId }, select: { stage: true, archived: true } });
  if (!contact) return null;
  const where = { contactId, kind: "ASK_OPEN", status: "OPEN" } as const;
  const hasOpen = (await tx.reminder.count({ where })) > 0;
  const pending = { syncState: "PENDING", syncAttempts: 0, syncError: null } as const;
  if (contact.stage !== "THANKED") {
    if (!hasOpen) return null;
    const done = opts.type === "ASKED_OPEN" || opts.type === "ASKED_OPEN_REMINDER" || opts.type === "NOT_NOW";
    await tx.reminder.updateMany({ where, data: done ? { status: "DONE", doneAt: new Date(), ...pending } : { status: "CANCELED", ...pending } });
    await logActivity({ source: "SYSTEM", action: done ? "reminder.auto_done" : "reminder.auto_canceled", contactId, summary: `${done ? "Odbyte" : "Anulowane"} przypomnienie o pytaniu o rozmowę: ${await contactName(contactId, tx)}` }, tx);
    return done ? "done" : "canceled";
  }
  if (!opts.thankedAt || contact.archived || hasOpen) return null;
  const date = askOpenDate(opts.thankedAt);
  const dueAt = parseDateInput(date);
  if (!dueAt) return null;
  await tx.reminder.create({ data: { contactId, kind: "ASK_OPEN", dueAt, allDay: true, note: ASK_OPEN_NOTE, source: "AUTO", ...pending } });
  await logActivity({ source: "SYSTEM", action: "reminder.auto_created", contactId, summary: `Automatyczne przypomnienie o pytaniu o rozmowę (${date}): ${await contactName(contactId, tx)}` }, tx);
  return "created";
}

/**
 * Przypomnienie „rozważ archiwizację” (INVITE_STALE): otwarte anulujemy, gdy kontakt przestał spełniać regułę; z `create` (nowe oglądanie)
 * zakładamy je, najwyżej raz na kontakt (liczy się też zamknięte i anulowane) i tylko z terminem od dziś: zaległe pokazuje filtr listy.
 */
export async function syncStaleInviteTx(tx: Tx, contactId: string, opts: { create: boolean }): Promise<"created" | "canceled" | null> {
  const where = { contactId, kind: "INVITE_STALE" } as const;
  const existing = await tx.reminder.findMany({ where, select: { status: true } });
  const hasOpen = existing.some((r) => r.status === "OPEN");
  if (!hasOpen && (!opts.create || existing.length > 0)) return null;
  const contact = await tx.contact.findUnique({
    where: { id: contactId },
    select: { archived: true, events: { select: { type: true, occurredAt: true, createdAt: true, dateUnknown: true } } },
  });
  if (!contact) return null;
  const firstView = contact.archived ? null : staleInviteFirstView(contact.events);
  if (hasOpen) {
    if (firstView) return null;
    await tx.reminder.updateMany({ where: { ...where, status: "OPEN" }, data: { status: "CANCELED", syncState: "PENDING", syncAttempts: 0, syncError: null } });
    await logActivity({ source: "SYSTEM", action: "reminder.auto_canceled", contactId, summary: `Anulowano przypomnienie o archiwizacji: ${await contactName(contactId, tx)}` }, tx);
    return "canceled";
  }
  if (!firstView) return null;
  const date = staleReminderDate(firstView);
  const dueAt = parseDateInput(date);
  if (!dueAt || date < todayWarsaw()) return null;
  await tx.reminder.create({ data: { contactId, kind: "INVITE_STALE", dueAt, allDay: true, note: STALE_INVITE_NOTE, source: "AUTO", syncState: "PENDING", syncAttempts: 0, syncError: null } });
  await logActivity({ source: "SYSTEM", action: "reminder.auto_created", contactId, summary: `Automatyczne przypomnienie o archiwizacji (oglądał po zaproszeniu, ${date}): ${await contactName(contactId, tx)}` }, tx);
  return "created";
}

/**
 * Dla importów, które zapisują oglądania zbiorczo z pominięciem addEventTx. Jednym zapytaniem zawęża listę (do 200 osób, zdalna baza),
 * a transakcję otwiera tylko dla kandydatów. Można bezpiecznie powtarzać.
 */
export async function syncStaleInvites(contactIds: string[]): Promise<void> {
  if (!contactIds.length) return;
  const rows = await prisma.contact.findMany({
    where: {
      id: { in: contactIds },
      OR: [
        { archived: false, stage: "INVITED", events: { some: { type: "INVITE_SENT" } }, reminders: { none: { kind: "INVITE_STALE" } } },
        { reminders: { some: { kind: "INVITE_STALE", status: "OPEN" } } },
      ],
    },
    select: { id: true },
  });
  for (const { id } of rows) await prisma.$transaction((tx) => syncStaleInviteTx(tx, id, { create: true }));
}

/**
 * Wywoływane z addContactEvent (w tej samej transakcji):
 *  - wycofanie zaproszenia → przypomnienie RECONNECT za 3 tygodnie (o ile kontakt nie ma już otwartego),
 *  - ponowne zaproszenie (INVITE_SENT) → zamyka otwarty RECONNECT jako odbyty,
 *  - podziękowanie i dalsze kroki → przypomnienie o pytaniu o rozmowę (`syncAskOpenTx`),
 *  - każde zdarzenie → sprawdza przypomnienie o archiwizacji (nowe powstaje tylko po oglądaniu profilu).
 */
export async function applyEventAutomations(tx: Tx, contactId: string, type: string, occurredAt: Date, opts: { skipFollowUps?: boolean } = {}) {
  if (type === "INVITE_WITHDRAWN") {
    const open = await tx.reminder.count({ where: { contactId, kind: "RECONNECT", status: "OPEN" } });
    if (open === 0) {
      const dueAt = parseDateInput(addDays(warsawDateOf(occurredAt), RECONNECT_DAYS));
      if (dueAt) {
        await tx.reminder.create({ data: { contactId, kind: "RECONNECT", dueAt, allDay: true, source: "AUTO", syncState: "PENDING", syncAttempts: 0, syncError: null } });
        await logActivity({ source: "SYSTEM", action: "reminder.auto_created", contactId, summary: `Automatyczne przypomnienie o ponownym zaproszeniu (${warsawDateOf(dueAt)}): ${await contactName(contactId, tx)}` }, tx);
      }
    }
  } else if (type === "ASKED_OPEN") {
    // użytkownik mógł odmówić standardowych przypomnień (pytanie w UI: Tak/Nie)
    if (!opts.skipFollowUps) await createFollowUps(tx, contactId, occurredAt);
  } else if (type === "ASKED_OPEN_RESPONSE" || type === "OPEN_TO_TALK" || type === "NOT_INTERESTED") {
    // osoba odpowiedziała, więc "przypominajki" nie mają sensu
    await cancelFollowUps(tx, contactId);
  } else if (type === "INVITE_SENT") {
    await tx.reminder.updateMany({
      where: { contactId, kind: "RECONNECT", status: "OPEN" },
      data: { status: "DONE", doneAt: new Date(), syncState: "PENDING", syncAttempts: 0, syncError: null },
    });
  }
  await syncAskOpenTx(tx, contactId, { type, thankedAt: type === "THANKS_SENT" ? occurredAt : undefined });
  await syncStaleInviteTx(tx, contactId, { create: type === "VIEWED_MY_PROFILE" });
}
