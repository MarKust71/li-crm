import { prisma } from "./prisma";

// Miniatury zdjęć profilowych (tabela ProfilePhoto), zapisane pod adresem profilu, nie przy kontakcie ani wpisie w poczekalni:
// dzięki temu „Dodaj” i „To ta sama osoba” niczego nie muszą przenosić. Linki do zdjęć na LinkedIn wygasają, więc trzymamy kopię.
// Adresy wejściowe muszą być już znormalizowane (lib/profile-url.ts).

type ContactUrls = { profileUrl: string; previousUrls: { profileUrl: string }[] };

/** Zapisuje zdjęcie pod adresem. Zwraca false, gdy jest takie samo jak zapisane. */
export async function saveProfilePhoto(profileUrl: string, data: Uint8Array<ArrayBuffer>): Promise<boolean> {
  const existing = await prisma.profilePhoto.findUnique({ where: { profileUrl }, select: { data: true } });
  if (existing && Buffer.from(existing.data).equals(data)) return false;
  await prisma.profilePhoto.upsert({ where: { profileUrl }, create: { profileUrl, data }, update: { data } });
  return true;
}

/**
 * Miniatury z list (100 px): tylko tam, gdzie pod adresem nie ma jeszcze zdjęcia, żeby nie zastąpić lepszego ze strony profilu (200 px).
 * Odrzuconym w poczekalni nie zapisujemy (odrzucenie usuwa zdjęcie). Zwraca liczbę zapisanych.
 */
export async function saveListPhotos(people: { profileUrl: string; photo: Uint8Array<ArrayBuffer> | null }[]): Promise<number> {
  const withPhoto = people.flatMap((p) => (p.photo ? [{ profileUrl: p.profileUrl, data: p.photo }] : []));
  if (!withPhoto.length) return 0;
  const rejected = new Set(
    (await prisma.candidate.findMany({ where: { profileUrl: { in: withPhoto.map((p) => p.profileUrl) }, status: "REJECTED" }, select: { profileUrl: true } })).map((c) => c.profileUrl),
  );
  const data = withPhoto.filter((p) => !rejected.has(p.profileUrl));
  return (await prisma.profilePhoto.createMany({ data, skipDuplicates: true })).count;
}

/** Lista kontaktów: id → data zapisu zdjęcia (te same zasady wyboru adresu co na karcie, `findContactPhoto`), jednym zestawem zapytań. */
export async function contactPhotoDates(ids: string[]): Promise<Map<string, Date>> {
  const contacts = await prisma.contact.findMany({ where: { id: { in: ids } }, select: { id: true, profileUrl: true, previousUrls: { select: { profileUrl: true }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] } } });
  const urls = contacts.map((c) => [c.id, [c.profileUrl, ...c.previousUrls.map((u) => u.profileUrl)]] as const);
  const dates = await photoDates(urls.flatMap(([, u]) => u));
  return new Map(urls.flatMap(([id, u]) => {
    const found = u.find((x) => dates.has(x));
    return found ? [[id, dates.get(found)!] as const] : [];
  }));
}

/** Zdjęcia dla listy adresów (poczekalnia): adres → data zapisu. */
export async function photoDates(profileUrls: string[]): Promise<Map<string, Date>> {
  const rows = await prisma.profilePhoto.findMany({ where: { profileUrl: { in: profileUrls } }, select: { profileUrl: true, updatedAt: true } });
  return new Map(rows.map((r) => [r.profileUrl, r.updatedAt]));
}

/** Adres, pod którym leży zdjęcie kontaktu (aktualny ma pierwszeństwo, potem poprzednie od najnowszego), z datą zapisu; null = brak zdjęcia. */
export async function findContactPhoto(contact: ContactUrls): Promise<{ profileUrl: string; updatedAt: Date } | null> {
  const urls = [contact.profileUrl, ...contact.previousUrls.map((u) => u.profileUrl)];
  const rows = await prisma.profilePhoto.findMany({ where: { profileUrl: { in: urls } }, select: { profileUrl: true, updatedAt: true } });
  const byUrl = new Map(rows.map((r) => [r.profileUrl, r]));
  return urls.map((u) => byUrl.get(u)).find((r) => r !== undefined) ?? null;
}
