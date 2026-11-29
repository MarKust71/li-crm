import type { Prisma } from "@prisma/client";
import { newViewDates } from "./candidate-merge-core";
import { cleanOccupation } from "./contacts";
import { syncStaleInviteTx } from "./reminders";

// Przejście danych z wpisu w poczekalni na istniejący kontakt. Osobny moduł, bo korzystają z niego i lib/candidates.ts, i lib/contact-events.ts.

type Tx = Prisma.TransactionClient;

/**
 * Dopisuje kontaktowi wyświetlenia profilu z poczekalni (bez powtórek) i sprawdza przypomnienie o archiwizacji. Zwraca liczbę dopisanych.
 * VIEWED_MY_PROFILE nie zmienia etapu, więc nie przechodzi przez addEventTx.
 */
export async function moveViewsTx(tx: Tx, contactId: string, views: { viewedAt: Date }[]): Promise<number> {
  if (!views.length) return 0;
  const existing = await tx.contactEvent.findMany({ where: { contactId, type: "VIEWED_MY_PROFILE", dateUnknown: false }, select: { occurredAt: true } });
  const add = newViewDates(existing.map((e) => e.occurredAt), views.map((v) => v.viewedAt));
  if (add.length) await tx.contactEvent.createMany({ data: add.map((occurredAt) => ({ contactId, type: "VIEWED_MY_PROFILE" as const, occurredAt })) });
  await syncStaleInviteTx(tx, contactId, { create: add.length > 0 });
  return add.length;
}

/**
 * Wpis w poczekalni okazał się tą samą osobą co kontakt: wyświetlenia przechodzą na kontakt, puste „Zajęcie” i „Lokalizacja” są uzupełniane,
 * „Open to work” tylko włączane (false w poczekalni może znaczyć „nie odczytano”). Wpis znika.
 * null = wpisu już nie ma (podwójne kliknięcie, równoległy import).
 */
export async function absorbCandidateTx(tx: Tx, contactId: string, candidateId: string): Promise<{ views: number; filled: string[] } | null> {
  const candidate = await tx.candidate.findUnique({ where: { id: candidateId }, select: { occupation: true, location: true, openToWork: true, views: { select: { viewedAt: true } } } });
  if (!candidate) return null;
  if ((await tx.candidate.deleteMany({ where: { id: candidateId } })).count === 0) return null;
  const contact = await tx.contact.findUniqueOrThrow({ where: { id: contactId }, select: { occupation: true, location: true, openToWork: true } });
  const occupation = cleanOccupation(candidate.occupation);
  const data: Prisma.ContactUpdateInput = {};
  if (occupation && !cleanOccupation(contact.occupation)) data.occupation = occupation;
  if (candidate.location?.trim() && !contact.location?.trim()) data.location = candidate.location;
  if (candidate.openToWork && !contact.openToWork) data.openToWork = true;
  const filled = Object.keys(data);
  if (filled.length) await tx.contact.update({ where: { id: contactId }, data });
  return { views: await moveViewsTx(tx, contactId, candidate.views), filled };
}

/** Szczegóły do podsumowania w dzienniku. */
export const absorbText = (r: { views: number; filled: string[] }) => `przeniesione wyświetlenia: ${r.views}${r.filled.length ? `, uzupełniono: ${r.filled.join(", ")}` : ""}`;
