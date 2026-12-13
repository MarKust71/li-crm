import type { ArchiveReason, Direction, EventType, Prisma } from "@prisma/client";
import { contactName, logActivity } from "./activity-log";
import { changeProfileUrlTx, urlOwnerId } from "./contact-urls";
import { absorbCandidateTx, absorbText } from "./candidate-absorb";
import { acceptDelaySuffix } from "./accept-delay";
import { DIRECTION_LABEL, EVENT_LABEL } from "./labels";
import { prisma } from "./prisma";
import { scheduleBomDraft, scheduleBomDraftsForContact } from "./bom-draft";
import { applyEventAutomations, cancelFollowUps, syncAskOpenTx, syncStaleInviteTx } from "./reminders";
import { MEETING_TYPES, OUTCOME_TYPES } from "./meeting-sync-core";
import { computeDirection, computeStage } from "./stage";

// Jedyne miejsce zapisu zdarzeń: każde dodanie/usunięcie przelicza Contact.stage (CLAUDE.md).

/** Etap i kierunek po zmianie historii. Zwraca nowy kierunek, gdy się zmienił. */
async function recomputeStage(tx: Prisma.TransactionClient, contactId: string, changed: { type: EventType; deleted?: boolean }): Promise<Direction | null> {
  const events = await tx.contactEvent.findMany({ where: { contactId }, select: { type: true, occurredAt: true, createdAt: true } });
  const { direction: before } = await tx.contact.findUniqueOrThrow({ where: { id: contactId }, select: { direction: true } });
  const direction = computeDirection(before, events, changed);
  await tx.contact.update({ where: { id: contactId }, data: { stage: computeStage(events), direction } });
  return direction === before ? null : direction;
}

async function logDirection(tx: Prisma.TransactionClient, contactId: string, direction: Direction, source: "UI" | "SYNC") {
  await logActivity(
    { source, action: "contact.direction_changed", contactId, summary: `Kierunek: „${DIRECTION_LABEL[direction]}”: ${await contactName(contactId, tx)}`, details: { to: direction } },
    tx,
  );
}

export type EventResult = { ok: true } | { ok: false; error: "no-bom" | "no-schedule" };

/** Dane synchronizacji z kalendarzem przy tworzeniu zdarzenia na podstawie wydarzenia (patrz lib/calendar-sync.ts). */
export type EventSyncData = {
  googleEventId: string;
  googleCalendarId: string;
  calendarTitle: string;
  durationMinutes: number;
  calendarUpdatedAt: Date | null;
};

const isMeetingType = (t: EventType) => (MEETING_TYPES as readonly string[]).includes(t);
const affectsMeetings = (t: EventType) => isMeetingType(t) || (OUTCOME_TYPES as readonly string[]).includes(t);

/** Zmiana w historii kontaktu może zmienić tytuł/stan wydarzeń spotkań, więc oznacz je do wysłania do kalendarza. */
async function markMeetingsPending(tx: Prisma.TransactionClient, contactId: string) {
  await tx.contactEvent.updateMany({
    where: { contactId, type: { in: [...MEETING_TYPES] }, scheduledAt: { not: null } },
    data: { syncState: "PENDING", syncAttempts: 0, syncError: null },
  });
}

/**
 * Dane kontaktu (imię, adres profilu, wątek, zwrot, e-mail, telefon) trafiają do opisu wydarzeń w kalendarzu, więc po ich zmianie
 * oznacz do ponownego wysłania otwarte przypomnienia i nadchodzące spotkania kontaktu, które już mają wydarzenie. Przeszłe zostają.
 */
export async function markContactCalendarPending(tx: Prisma.TransactionClient, contactId: string, now = new Date()): Promise<number> {
  const data = { syncState: "PENDING" as const, syncAttempts: 0, syncError: null };
  const [reminders, meetings] = await Promise.all([
    tx.reminder.updateMany({ where: { contactId, status: "OPEN", googleEventId: { not: null } }, data }),
    tx.contactEvent.updateMany({ where: { contactId, type: { in: [...MEETING_TYPES] }, scheduledAt: { gt: now }, googleEventId: { not: null } }, data }),
  ]);
  return reminders.count + meetings.count;
}

/** Zmiana ustawienia „Domyślny link BOM”: nadchodzące spotkania z wydarzeniem dostają nową lokalizację. */
export async function markUpcomingMeetingsPending(now = new Date()): Promise<number> {
  const res = await prisma.contactEvent.updateMany({
    where: { type: { in: [...MEETING_TYPES] }, scheduledAt: { gt: now }, googleEventId: { not: null } },
    data: { syncState: "PENDING", syncAttempts: 0, syncError: null },
  });
  return res.count;
}

/**
 * Zapis zdarzenia w transakcji. Zasady: FOLLOW_UP wymaga terminu i odbytego BOM (BOM_COMPLETED); BOM_SCHEDULED wymaga terminu.
 * `fromCalendar` = zdarzenie pochodzi z kalendarza, więc nie oznaczamy spotkań do ponownego wysłania.
 */
export async function addEventTx(
  tx: Prisma.TransactionClient,
  contactId: string,
  data: { type: EventType; occurredAt: Date; message?: string | null; scheduledAt?: Date | null; /** occurredAt to znacznik (np. 2000-01-01), nie prawdziwa data */ dateUnknown?: boolean; sync?: EventSyncData },
  opts: { fromCalendar?: boolean; /** nie zakładaj standardowych przypomnień po „Zapytano o rozmowę” (wybór użytkownika) */ skipFollowUps?: boolean; /** pomija wpis w dzienniku (np. import zbiorczy zapisuje jedno podsumowanie) */ skipLog?: boolean } = {},
): Promise<EventResult> {
  if (isMeetingType(data.type) && !data.scheduledAt) return { ok: false, error: "no-schedule" };
  if (data.type === "FOLLOW_UP") {
    const bom = await tx.contactEvent.count({ where: { contactId, type: "BOM_COMPLETED" } });
    if (bom === 0) return { ok: false, error: "no-bom" };
  }
  const created = await tx.contactEvent.create({
    data: {
      contactId,
      type: data.type,
      occurredAt: data.occurredAt,
      dateUnknown: data.dateUnknown ?? false,
      message: data.message ?? null,
      scheduledAt: isMeetingType(data.type) ? (data.scheduledAt ?? null) : null,
      ...(data.sync ? { ...data.sync, syncState: "SYNCED" as const } : {}),
    },
  });
  const direction = await recomputeStage(tx, contactId, { type: data.type });
  await applyEventAutomations(tx, contactId, data.type, data.occurredAt, { skipFollowUps: opts.skipFollowUps });
  // Decyzja (tak/nie) zamyka sprawę, a "Nie chce rozmawiać" kończy rozmowy: kontakt trafia do archiwum, a otwarte
  // przypomnienia tracą sens. Już zarchiwizowany zostaje przy swoim powodzie i dacie.
  const autoReason = AUTO_ARCHIVE_REASON[data.type];
  if (autoReason) {
    const c = await tx.contact.findUnique({ where: { id: contactId }, select: { archived: true } });
    if (c && !c.archived) await setArchivedTx(tx, contactId, autoReason, { cancelReminders: true, source: opts.fromCalendar ? "SYNC" : "UI", trigger: data.type });
  }
  let delay = "";
  if (!opts.skipLog && data.type === "ACCEPTED") {
    const invites = await tx.contactEvent.findMany({ where: { contactId, type: "INVITE_SENT" }, select: { type: true, occurredAt: true, dateUnknown: true } });
    const s = acceptDelaySuffix({ type: data.type, occurredAt: data.occurredAt, dateUnknown: data.dateUnknown ?? false }, invites);
    if (s) delay = ` ${s}`;
  }
  if (!opts.skipLog) await logActivity(
    {
      source: opts.fromCalendar ? "SYNC" : "UI",
      action: "event.added",
      contactId,
      summary: `${EVENT_LABEL[data.type]}${delay}: ${await contactName(contactId, tx)}${opts.fromCalendar ? " (z kalendarza)" : ""}`,
      details: { type: data.type, occurredAt: data.occurredAt.toISOString(), ...(data.dateUnknown ? { dateUnknown: true } : {}), ...(data.scheduledAt ? { scheduledAt: data.scheduledAt.toISOString() } : {}) },
    },
    tx,
  );
  if (!opts.skipLog && direction) await logDirection(tx, contactId, direction, opts.fromCalendar ? "SYNC" : "UI");
  if (!opts.fromCalendar && affectsMeetings(data.type)) await markMeetingsPending(tx, contactId);
  if (data.type === "BOM_SCHEDULED") scheduleBomDraft(created.id); // po zatwierdzeniu transakcji
  return { ok: true };
}

/** Zdarzenia, które same archiwizują kontakt, i powód archiwizacji. */
export const AUTO_ARCHIVE_REASON: Partial<Record<EventType, ArchiveReason>> = {
  DECISION_YES: "DECISION_MADE",
  DECISION_NO: "DECISION_MADE",
  NOT_INTERESTED: "NO_CONVERSATION",
};

export async function addContactEvent(
  contactId: string,
  data: { type: EventType; occurredAt: Date; message?: string | null; scheduledAt?: Date | null; dateUnknown?: boolean },
  opts: { skipFollowUps?: boolean } = {},
): Promise<EventResult> {
  return prisma.$transaction((tx) => addEventTx(tx, contactId, data, opts));
}

export type DeleteResult = { ok: true; contactId: string } | { ok: false; error: "not-found" | "has-follow-up" };

/** Usunięcie zdarzenia. Powiązane wydarzenie w kalendarzu zostaje usunięte przez synchronizację ("nagrobek"). */
export async function deleteContactEvent(eventId: string): Promise<DeleteResult> {
  return prisma.$transaction(async (tx) => {
    const event = await tx.contactEvent.findUnique({ where: { id: eventId }, select: { contactId: true, type: true, occurredAt: true, dateUnknown: true, googleEventId: true, googleCalendarId: true } });
    if (!event) return { ok: false, error: "not-found" } as const;
    if (event.type === "BOM_COMPLETED") {
      // FU nie może istnieć bez odbytego BOM
      const [completed, followUps] = await Promise.all([
        tx.contactEvent.count({ where: { contactId: event.contactId, type: "BOM_COMPLETED" } }),
        tx.contactEvent.count({ where: { contactId: event.contactId, type: "FOLLOW_UP" } }),
      ]);
      if (completed === 1 && followUps > 0) return { ok: false, error: "has-follow-up" } as const;
    }
    await tx.contactEvent.delete({ where: { id: eventId } });
    if (isMeetingType(event.type) && event.googleEventId && event.googleCalendarId) {
      await tx.calendarTombstone.upsert({
        where: { googleCalendarId_googleEventId: { googleCalendarId: event.googleCalendarId, googleEventId: event.googleEventId } },
        create: { googleCalendarId: event.googleCalendarId, googleEventId: event.googleEventId },
        update: { syncState: "PENDING", syncAttempts: 0, syncError: null },
      });
    }
    const direction = await recomputeStage(tx, event.contactId, { type: event.type, deleted: true });
    // usunięto jedyne pytanie o rozmowę → jego automatyczne przypomnienia tracą sens
    if (event.type === "ASKED_OPEN" && (await tx.contactEvent.count({ where: { contactId: event.contactId, type: "ASKED_OPEN" } })) === 0) await cancelFollowUps(tx, event.contactId);
    await syncAskOpenTx(tx, event.contactId);
    await syncStaleInviteTx(tx, event.contactId, { create: false });
    let delay = "";
    if (event.type === "ACCEPTED") {
      const invites = await tx.contactEvent.findMany({ where: { contactId: event.contactId, type: "INVITE_SENT" }, select: { type: true, occurredAt: true, dateUnknown: true } });
      const s = acceptDelaySuffix(event, invites);
      if (s) delay = ` ${s}`;
    }
    await logActivity(
      { source: "UI", action: "event.deleted", contactId: event.contactId, summary: `Usunięto zdarzenie „${EVENT_LABEL[event.type]}"${delay}: ${await contactName(event.contactId, tx)}`, details: { type: event.type, occurredAt: event.occurredAt.toISOString() } },
      tx,
    );
    if (direction) await logDirection(tx, event.contactId, direction, "UI");
    if (affectsMeetings(event.type)) await markMeetingsPending(tx, event.contactId);
    return { ok: true, contactId: event.contactId } as const;
  });
}

/** Archiwizacja/przywrócenie w istniejącej transakcji (wspólne dla ręcznej zmiany i automatu po decyzji). */
export async function setArchivedTx(
  tx: Prisma.TransactionClient,
  contactId: string,
  reason: ArchiveReason | null,
  opts: { cancelReminders?: boolean; source?: "UI" | "SYNC"; /** zdarzenie, które wywołało archiwizację automatyczną */ trigger?: EventType } = {},
) {
  await tx.contact.update({
    where: { id: contactId },
    data: reason
      ? { archived: true, archiveReason: reason, archivedAt: new Date() }
      : { archived: false, archiveReason: null, archivedAt: null },
  });
  // Anulowanie zostawia wiersze (CANCELED), a synchronizacja sama usuwa ich wydarzenia z kalendarza Google.
  // Przypomnienie o archiwizacji (INVITE_STALE) po archiwizacji nie ma sensu, więc znika niezależnie od wyboru.
  const canceled = reason
    ? (
        await tx.reminder.updateMany({
          where: { contactId, status: "OPEN", ...(opts.cancelReminders ? {} : { kind: "INVITE_STALE" }) },
          data: { status: "CANCELED", syncState: "PENDING", syncAttempts: 0, syncError: null },
        })
      ).count
    : 0;
  await logActivity(
    {
      source: opts.source ?? "UI",
      action: reason ? "contact.archived" : "contact.unarchived",
      contactId,
      summary: `${reason ? (opts.trigger ? `Zarchiwizowano automatycznie po „${EVENT_LABEL[opts.trigger]}"` : "Zarchiwizowano") : "Przywrócono z archiwum"}: ${await contactName(contactId, tx)}${canceled ? ` (anulowano ${canceled} przypomnień)` : ""}`,
      ...(reason ? { details: { reason, canceledReminders: canceled, ...(opts.trigger ? { auto: true, trigger: opts.trigger } : {}) } } : {}),
    },
    tx,
  );
}

export async function setArchived(contactId: string, reason: ArchiveReason | null, opts: { cancelReminders?: boolean } = {}) {
  await prisma.$transaction((tx) => setArchivedTx(tx, contactId, reason, opts));
}

/**
 * Masowa archiwizacja (reason) albo przywrócenie (reason = null) zaznaczonych kontaktów.
 * Kontakty już w docelowym stanie pomijamy, żeby nie nadpisać pierwotnego powodu i daty archiwizacji.
 * Każdy kontakt ma własną transakcję i wpis w dzienniku (jak przy pojedynczej zmianie).
 */
export async function bulkSetArchived(ids: string[], reason: ArchiveReason | null, opts: { cancelReminders?: boolean } = {}) {
  const rows = await prisma.contact.findMany({ where: { id: { in: ids }, archived: reason === null }, select: { id: true } });
  for (const { id } of rows) await setArchived(id, reason, opts);
  return { changed: rows.length, skipped: ids.length - rows.length };
}

export async function setOpenToWork(contactId: string, value: boolean) {
  await prisma.$transaction(async (tx) => {
    await tx.contact.update({ where: { id: contactId }, data: { openToWork: value } });
    await logActivity(
      { source: "UI", action: "contact.otw_changed", contactId, summary: `OTW ${value ? "włączone" : "wyłączone"}: ${await contactName(contactId, tx)}`, details: { from: !value, to: value } },
      tx,
    );
  });
}

export async function updateContactDetails(
  contactId: string,
  data: { /** null = bez zmiany (imię nie może być puste) */ name: string | null; /** znormalizowany adres profilu (klucz unikalności); null = bez zmiany */ profileUrl?: string | null; occupation: string | null; location: string | null; threadUrl: string | null; salutation: string | null; email: string | null; phone: string | null; info: string | null },
  opts: { applyLocationToAll?: boolean } = {},
) {
  await prisma.$transaction(async (tx) => {
    const before = await tx.contact.findUnique({ where: { id: contactId }, select: { name: true, profileUrl: true, occupation: true, location: true, threadUrl: true, salutation: true, email: true, phone: true, info: true } });
    const { name, profileUrl, ...rest } = data;
    await tx.contact.update({ where: { id: contactId }, data: { ...rest, ...(name ? { name } : {}) } });
    // nowy adres: stary zostaje zapamiętany, żeby importy podające go nadal trafiały do tego kontaktu
    if (profileUrl && before && profileUrl !== before.profileUrl) {
      // wywołujący sprawdza to wcześniej i pokazuje komunikat; tu tylko ostatnia zapora przed dwoma właścicielami adresu
      if (await urlOwnerId(profileUrl, contactId, tx)) throw new Error("Adres profilu ma już inny kontakt");
      await changeProfileUrlTx(tx, contactId, before.profileUrl, profileUrl);
    }
    // wpisy w poczekalni pod adresami kontaktu (aktualnym i poprzednimi) to ta sama osoba: przejmujemy ich dane
    const own = await tx.contact.findUnique({ where: { id: contactId }, select: { profileUrl: true, previousUrls: { select: { profileUrl: true } } } });
    const queued = own ? await tx.candidate.findMany({ where: { profileUrl: { in: [own.profileUrl, ...own.previousUrls.map((p) => p.profileUrl)] } }, select: { id: true } }) : [];
    for (const q of queued) {
      const absorbed = await absorbCandidateTx(tx, contactId, q.id);
      if (absorbed) await logActivity({ source: "UI", action: "inbox.absorbed", contactId, summary: `Poczekalnia: dane przeszły na kontakt ${name || before?.name || ""} (${absorbText(absorbed)})`, details: { views: absorbed.views, filled: absorbed.filled } }, tx);
    }
    // w logu tylko nazwy zmienionych pól (e-mail i telefon to dane osobowe)
    const changed: string[] = (["occupation", "location", "threadUrl", "salutation", "email", "phone", "info"] as const).filter((k) => (before?.[k] ?? null) !== rest[k]);
    if (profileUrl && profileUrl !== before?.profileUrl) changed.unshift("profileUrl");
    if (name && name !== before?.name) changed.unshift("name");
    if (changed.length) {
      await logActivity({ source: "UI", action: "contact.updated", contactId, summary: `Zmieniono dane kontaktu ${before?.name ?? ""}: ${changed.join(", ")}`, details: { fields: changed, ...(changed.includes("profileUrl") ? { from: before?.profileUrl ?? null, to: profileUrl ?? null } : {}) } }, tx);
    }
    // pola widoczne w opisie wydarzenia w kalendarzu → odśwież wydarzenia kontaktu
    if (changed.some((k) => ["name", "profileUrl", "threadUrl", "salutation", "email", "phone"].includes(k))) {
      const n = await markContactCalendarPending(tx, contactId);
      if (n > 0) await logActivity({ source: "UI", action: "contact.calendar_refresh", contactId, summary: `Wydarzenia kontaktu ${before?.name ?? ""} oznaczone do aktualizacji w kalendarzu: ${n}`, details: { count: n } }, tx);
    }

    // e-mail i zwrot są w szkicu e-maila po umówieniu BOM → nowy szkic dla nadchodzących BOM kontaktu (po zatwierdzeniu transakcji)
    if (changed.includes("email") || changed.includes("salutation")) scheduleBomDraftsForContact(contactId);

    // Zmiana lokalizacji dla wszystkich kontaktów z taką samą dotychczasową wartością (jak w arkuszach: "Wałbrzych, dolnośląskie" → "dolnośląskie").
    // Dopasowanie dokładne (bez rozróżniania wielkości liter), nie "zawiera", żeby krótki zapis nie zmienił setek innych.
    const old = before?.location?.trim() || null;
    if (opts.applyLocationToAll && old && (before?.location ?? null) !== data.location) {
      const res = await tx.contact.updateMany({ where: { id: { not: contactId }, location: { equals: old, mode: "insensitive" } }, data: { location: data.location } });
      if (res.count > 0) {
        await logActivity(
          {
            source: "UI",
            action: "contacts.location_bulk",
            contactId,
            summary: `Zmieniono lokalizację „${old}” → „${data.location ?? "(puste)"}” u ${res.count} innych kontaktów`,
            details: { from: old, to: data.location, count: res.count },
          },
          tx,
        );
      }
    }
  });
}

/** Ile innych kontaktów ma taką samą lokalizację (bez rozróżniania wielkości liter): do podpowiedzi przy edycji. */
export async function countSameLocation(contactId: string, location: string | null): Promise<number> {
  const old = location?.trim();
  if (!old) return 0;
  return prisma.contact.count({ where: { id: { not: contactId }, location: { equals: old, mode: "insensitive" } } });
}
