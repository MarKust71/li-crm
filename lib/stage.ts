import type { Direction, EventType, Stage } from "@prisma/client";

// Jedyne miejsce wyliczania Contact.stage (CLAUDE.md). Etap = najpóźniejszy etap
// (wg kolejności enuma Stage) spośród zdarzeń lejka. NOTE i VIEWED_MY_PROFILE go nie zmieniają.
const ORDER: Stage[] = [
  "CAPTURED",
  "INVITED",
  "ACCEPTED",
  "THANKED",
  "ASKED_OPEN",
  "OPEN_TO_TALK",
  "NOT_INTERESTED",
  "BOM_PROPOSED",
  "BOM_SCHEDULED",
  "BOM_COMPLETED",
  "DECISION_YES",
  "DECISION_NO",
];

const EVENT_STAGE: Partial<Record<EventType, Stage>> = {
  INVITE_SENT: "INVITED",
  INVITE_RECEIVED: "INVITED",
  ACCEPTED: "ACCEPTED",
  REACTION_RECEIVED: "ACCEPTED",
  THANKS_SENT: "THANKED",
  ASKED_OPEN: "ASKED_OPEN",
  ASKED_OPEN_REMINDER: "ASKED_OPEN",
  ASKED_OPEN_RESPONSE: "ASKED_OPEN",
  NOT_NOW: "ASKED_OPEN", // odpowiedź na pytanie bez zamykania: etap zostaje "Zapytano o rozmowę"
  OPEN_TO_TALK: "OPEN_TO_TALK",
  NOT_INTERESTED: "NOT_INTERESTED",
  BOM_PROPOSED: "BOM_PROPOSED",
  BOM_PROPOSAL_REMINDER: "BOM_PROPOSED",
  BOM_SCHEDULED: "BOM_SCHEDULED",
  BOM_CONFIRMED: "BOM_SCHEDULED",
  BOM_CANCELED: "BOM_SCHEDULED",
  BOM_NO_SHOW: "BOM_SCHEDULED",
  BOM_COMPLETED: "BOM_COMPLETED",
  DECISION_YES: "DECISION_YES",
  DECISION_NO: "DECISION_NO",
};

type StageEvent = { type: EventType; occurredAt?: Date; createdAt?: Date };

const INVITE_TYPES: EventType[] = ["INVITE_SENT", "INVITE_RECEIVED", "INVITE_WITHDRAWN"];

function chronological(events: StageEvent[]): StageEvent[] {
  const t = (d?: Date) => d?.getTime() ?? 0;
  return [...events].sort((a, b) => t(a.occurredAt) - t(b.occurredAt) || t(a.createdAt) - t(b.createdAt));
}

// Wycofanie zaproszenia cofa kontakt do "Zebrany": zdarzenia zaproszenia do ostatniego wycofania włącznie
// się nie liczą. Nowe INVITE_SENT/INVITE_RECEIVED po wycofaniu znów daje "Zaproszony". Kolejność:
// occurredAt, potem createdAt (gdy podane), a bez dat kolejność wejściowa.
export function computeStage(events: StageEvent[]): Stage {
  const sorted = chronological(events);
  const lastWithdrawn = sorted.map((e) => e.type).lastIndexOf("INVITE_WITHDRAWN");
  let best = 0;
  sorted.forEach((e, i) => {
    if (i <= lastWithdrawn && INVITE_TYPES.includes(e.type)) return;
    const s = EVENT_STAGE[e.type];
    if (s) best = Math.max(best, ORDER.indexOf(s));
  });
  return ORDER[best];
}

/**
 * Kierunek kontaktu po dodaniu albo usunięciu zdarzenia `changed` (`events` to historia już po zmianie).
 * „Zaproszenie otrzymane” bez mojego ważnego (niewycofanego) „Zaproszenia wysłanego” → INBOUND. Powrót na OUTBOUND tylko po usunięciu
 * ostatniego „Zaproszenia otrzymanego”. W pozostałych przypadkach kierunek zostaje: kontakty z arkuszy bywają INBOUND bez tego zdarzenia.
 */
export function computeDirection(current: Direction, events: StageEvent[], changed: { type: EventType; deleted?: boolean }): Direction {
  if (!INVITE_TYPES.includes(changed.type)) return current;
  const sorted = chronological(events);
  if (!sorted.some((e) => e.type === "INVITE_RECEIVED")) return changed.deleted && changed.type === "INVITE_RECEIVED" ? "OUTBOUND" : current;
  const lastWithdrawn = sorted.map((e) => e.type).lastIndexOf("INVITE_WITHDRAWN");
  return sorted.slice(lastWithdrawn + 1).some((e) => e.type === "INVITE_SENT") ? current : "INBOUND";
}
