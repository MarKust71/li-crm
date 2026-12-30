import { hasAccess } from "@/lib/access";
import { prisma } from "@/lib/prisma";

/** Miniatura zdjęcia osoby z poczekalni, tylko dla zalogowanego. `?v=<data zapisu>` w adresie jak przy kontakcie (app/contacts/[id]/photo). */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await hasAccess())) return new Response("Wymagane logowanie.", { status: 401 });
  const { id } = await params;
  const candidate = await prisma.candidate.findUnique({ where: { id }, select: { profileUrl: true } });
  const photo = candidate && (await prisma.profilePhoto.findUnique({ where: { profileUrl: candidate.profileUrl }, select: { data: true } }));
  if (!photo) return new Response("Brak zdjęcia.", { status: 404 });
  return new Response(new Uint8Array(photo.data), {
    headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" },
  });
}
