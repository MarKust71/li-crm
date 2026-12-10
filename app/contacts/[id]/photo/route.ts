import { hasAccess } from "@/lib/access";
import { findContactPhoto } from "@/lib/profile-photo";
import { prisma } from "@/lib/prisma";

/**
 * Miniatura zdjęcia kontaktu, tylko dla zalogowanego (proxy nie jest pełną autoryzacją). Strona podaje w adresie `?v=<data zapisu>`,
 * więc przeglądarka może trzymać obraz bez ponownego pytania, a nowe zdjęcie ma nowy adres.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await hasAccess())) return new Response("Wymagane logowanie.", { status: 401 });
  const { id } = await params;
  const contact = await prisma.contact.findUnique({ where: { id }, select: { profileUrl: true, previousUrls: { select: { profileUrl: true }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] } } });
  const found = contact && (await findContactPhoto(contact));
  const photo = found && (await prisma.profilePhoto.findUnique({ where: { profileUrl: found.profileUrl }, select: { data: true } }));
  if (!photo) return new Response("Brak zdjęcia.", { status: 404 });
  return new Response(new Uint8Array(photo.data), {
    headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" },
  });
}
