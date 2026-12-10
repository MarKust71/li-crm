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

/** Adres, pod którym leży zdjęcie kontaktu (aktualny ma pierwszeństwo, potem poprzednie od najnowszego), z datą zapisu; null = brak zdjęcia. */
export async function findContactPhoto(contact: ContactUrls): Promise<{ profileUrl: string; updatedAt: Date } | null> {
  const urls = [contact.profileUrl, ...contact.previousUrls.map((u) => u.profileUrl)];
  const rows = await prisma.profilePhoto.findMany({ where: { profileUrl: { in: urls } }, select: { profileUrl: true, updatedAt: true } });
  const byUrl = new Map(rows.map((r) => [r.profileUrl, r]));
  return urls.map((u) => byUrl.get(u)).find((r) => r !== undefined) ?? null;
}
