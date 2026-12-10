// Czysta walidacja miniatury zdjęcia profilowego z rozszerzenia (bez bazy). Warstwa bazy: lib/profile-photo.ts.

export const MAX_PHOTO_BYTES = 100 * 1024;
const PREFIX = "data:image/jpeg;base64,";

/** `data:image/jpeg;base64,…` → bajty. null = brak zdjęcia albo nie jest to mały JPEG (wtedy je pomijamy, reszta profilu się zapisuje). */
export function parsePhoto(v: unknown): Uint8Array<ArrayBuffer> | null {
  if (typeof v !== "string" || !v.startsWith(PREFIX) || v.length > PREFIX.length + Math.ceil(MAX_PHOTO_BYTES / 3) * 4) return null;
  const bytes = new Uint8Array(Buffer.from(v.slice(PREFIX.length), "base64"));
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff; // sprawdzamy zawartość, nie deklarowany typ
  return jpeg && bytes.length <= MAX_PHOTO_BYTES ? bytes : null;
}
