import type { EventType } from "@prisma/client";
import { addDelay, warsawDateOf } from "./dates";
import { computeStage } from "./stage";

// „Oglądał po zaproszeniu, bez przyjęcia”: jedna reguła dla filtra listy, automatycznego przypomnienia i skryptu uzupełniającego.
// Czyste funkcje, bez bazy.

/** Po ilu miesiącach od pierwszego oglądania przypada przypomnienie o archiwizacji. */
export const STALE_REMINDER_MONTHS = 1;

export const STALE_INVITE_NOTE =
  "Oglądał(a) Twój profil po zaproszeniu i go nie przyjął(-ęła). Chyba nie jest zainteresowany(-a) kontaktem: rozważ archiwizację (Zaproszenie odrzucone / nieaktywne).";

export type StaleEvent = { type: EventType; occurredAt: Date; createdAt: Date; dateUnknown: boolean };

/**
 * Dzień ("YYYY-MM-DD", czas warszawski) pierwszego oglądania, gdy kontakt spełnia regułę, inaczej null. Archiwizację sprawdza wywołujący.
 * Warunki: etap „Zaproszony” bez zaproszenia od tej osoby; wysłane zaproszenie (po ostatnim wycofaniu) ze znaną datą; co najmniej jedno
 * oglądanie i WSZYSTKIE ze znaną datą późniejszą niż dzień zaproszenia. Kto oglądał profil przed zaproszeniem (albo w jego dniu, albo
 * w nieznanym czasie), tego nie ruszamy: reakcja na zaproszenie pojawia się czasem po kilku miesiącach.
 */
export function staleInviteFirstView(events: StaleEvent[]): string | null {
  if (computeStage(events) !== "INVITED" || events.some((e) => e.type === "INVITE_RECEIVED")) return null;
  const sorted = [...events].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || a.createdAt.getTime() - b.createdAt.getTime());
  const lastWithdrawn = sorted.map((e) => e.type).lastIndexOf("INVITE_WITHDRAWN");
  const invites = sorted.slice(lastWithdrawn + 1).filter((e) => e.type === "INVITE_SENT");
  if (!invites.length || invites.some((e) => e.dateUnknown)) return null;
  const invited = warsawDateOf(invites[0].occurredAt);
  const views = sorted.filter((e) => e.type === "VIEWED_MY_PROFILE");
  if (!views.length || views.some((e) => e.dateUnknown || warsawDateOf(e.occurredAt) <= invited)) return null;
  return warsawDateOf(views[0].occurredAt);
}

/** Czy od pierwszego oglądania minęło co najmniej `months` miesięcy (kalendarzowo). */
export function isStaleFor(firstView: string, months: number, today: string): boolean {
  return addDelay(firstView, months, "months") <= today;
}

export function staleReminderDate(firstView: string): string {
  return addDelay(firstView, STALE_REMINDER_MONTHS, "months");
}
