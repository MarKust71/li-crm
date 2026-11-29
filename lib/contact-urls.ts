import type { Prisma } from "@prisma/client";
import { logActivity } from "./activity-log";
import { prisma } from "./prisma";

// Adresy profilu kontaktu: aktualny (Contact.profileUrl) i poprzednie (ContactPreviousUrl). Każde szukanie kontaktu po adresie
// idzie tędy, bo LinkedIn pozwala zmienić adres, a źródła potrafią długo podawać stary. Każdy adres występuje najwyżej raz,
// jako aktualny albo poprzedni; między tabelami pilnuje tego ten moduł (przy zmianie adresu najpierw sprawdź `urlOwnerId`).
// Adresy wejściowe muszą być już znormalizowane (lib/profile-url.ts).

type Db = Prisma.TransactionClient;

/** Adres → id kontaktu. Aktualny adres ma pierwszeństwo przed poprzednim. Adresów bez kontaktu nie ma w wyniku. */
export async function resolveContactIds(urls: string[], db: Db = prisma): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!urls.length) return out;
  const current = await db.contact.findMany({ where: { profileUrl: { in: urls } }, select: { id: true, profileUrl: true } });
  for (const c of current) out.set(c.profileUrl, c.id);
  const rest = urls.filter((u) => !out.has(u));
  if (rest.length) {
    const previous = await db.contactPreviousUrl.findMany({ where: { profileUrl: { in: rest } }, select: { contactId: true, profileUrl: true } });
    for (const p of previous) out.set(p.profileUrl, p.contactId);
  }
  return out;
}

/** Id innego kontaktu, który ma ten adres (aktualny albo poprzedni), lub null. */
export async function urlOwnerId(url: string, exceptContactId: string, db: Db = prisma): Promise<string | null> {
  const current = await db.contact.findFirst({ where: { profileUrl: url, id: { not: exceptContactId } }, select: { id: true } });
  if (current) return current.id;
  const previous = await db.contactPreviousUrl.findFirst({ where: { profileUrl: url, contactId: { not: exceptContactId } }, select: { contactId: true } });
  return previous?.contactId ?? null;
}

/**
 * Zmiana adresu kontaktu: stary trafia do poprzednich, a nowy z nich znika (powrót do dawnego adresu).
 * Wywołuj tylko po sprawdzeniu `urlOwnerId` w tej samej transakcji.
 */
export async function changeProfileUrlTx(tx: Db, contactId: string, from: string, to: string): Promise<void> {
  await tx.contactPreviousUrl.deleteMany({ where: { contactId, profileUrl: to } });
  await tx.contact.update({ where: { id: contactId }, data: { profileUrl: to } });
  await tx.contactPreviousUrl.upsert({ where: { profileUrl: from }, create: { contactId, profileUrl: from }, update: { contactId } });
}

/** Usunięcie poprzedniego adresu (np. po błędnym połączeniu). Danych, które już przyszły pod tym adresem, nie cofa. */
export async function removePreviousUrl(contactId: string, previousUrlId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const row = await tx.contactPreviousUrl.findFirst({ where: { id: previousUrlId, contactId }, select: { profileUrl: true, contact: { select: { name: true } } } });
    if (!row) return;
    if ((await tx.contactPreviousUrl.deleteMany({ where: { id: previousUrlId } })).count === 0) return;
    await logActivity({ source: "UI", action: "contact.previous_url_removed", contactId, summary: `Usunięto poprzedni adres profilu kontaktu ${row.contact.name}`, details: { url: row.profileUrl } }, tx);
  });
}
