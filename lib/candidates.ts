import { Prisma, type CandidateStatus, type Source } from "@prisma/client";
import { logActivity } from "./activity-log";
import { absorbCandidateTx, absorbText, moveViewsTx } from "./candidate-absorb";
import { markContactCalendarPending } from "./contact-events";
import { changeProfileUrlTx, resolveContactIds, urlOwnerId } from "./contact-urls";
import { cleanOccupation } from "./contacts";
import { groupByNameKey, nameKey } from "./duplicate-names";
import { prisma } from "./prisma";

// Poczekalnia (tabela Candidate): osoby z importów z rozszerzenia (masowych i ze strony profilu), które jeszcze nie są kontaktami.
// Użytkownik wybiera, kogo dodać (powstaje Contact „Zebrany”), a kogo odrzucić (wiersz zostaje jako REJECTED, żeby import jej nie przywracał).

export const CANDIDATE_PAGE_SIZE = 100;

export const CANDIDATE_SOURCES: Source[] = ["PYMK", "MORE_PROFILES", "SEARCH", "SUGGESTIONS", "VIEWERS", "PROFILE"];

export type CandidateFilters = { status: CandidateStatus; q: string; otw: boolean; source: Source | ""; page: number };

type Params = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

/** `widok=odrzucone` → odrzucone, inaczej oczekujące; `q` szukane w imieniu i zajęciu; `otw=1` tylko z „Open to work”. */
export function parseCandidateFilters(params: Params): CandidateFilters {
  return {
    status: first(params.widok) === "odrzucone" ? "REJECTED" : "PENDING",
    q: first(params.q).trim().slice(0, 100),
    otw: first(params.otw) === "1",
    source: CANDIDATE_SOURCES.find((x) => x === first(params.source)) ?? "",
    page: Math.max(1, Math.floor(Number(first(params.page))) || 1),
  };
}

function where(f: CandidateFilters): Prisma.CandidateWhereInput {
  return {
    status: f.status,
    ...(f.otw ? { openToWork: true } : {}),
    ...(f.source ? { source: f.source } : {}),
    ...(f.q ? { OR: [{ name: { contains: f.q, mode: "insensitive" } }, { occupation: { contains: f.q, mode: "insensitive" } }] } : {}),
  };
}

export async function listCandidates(f: CandidateFilters) {
  const w = where(f);
  const total = await prisma.candidate.count({ where: w });
  const pages = Math.max(1, Math.ceil(total / CANDIDATE_PAGE_SIZE));
  const page = Math.min(f.page, pages);
  const rows = await prisma.candidate.findMany({
    where: w,
    orderBy: [{ openToWork: "desc" }, { lastSeenAt: "desc" }, { id: "desc" }],
    skip: (page - 1) * CANDIDATE_PAGE_SIZE,
    take: CANDIDATE_PAGE_SIZE,
    include: { _count: { select: { views: true } } },
  });
  return { rows, total, pages, page };
}

/** Liczby do zakładek i do znacznika w menu. */
export async function candidateCounts(): Promise<{ pending: number; rejected: number }> {
  const [pending, rejected] = await Promise.all([prisma.candidate.count({ where: { status: "PENDING" } }), prisma.candidate.count({ where: { status: "REJECTED" } })]);
  return { pending, rejected };
}

export const countPendingCandidates = () => prisma.candidate.count({ where: { status: "PENDING" } });

export type CandidateInput = { profileUrl: string; name: string; occupation: string | null; location?: string | null; openToWork: boolean | null; source?: Source };

/**
 * Zapis osób z importu do poczekalni (zbiorczo). Nowa → PENDING; już czekająca lub odrzucona → odświeżamy „ostatnio widziana”, licznik,
 * puste „Zajęcie” i „Lokalizację” oraz aktualny „Open to work” (brak odczytu = bez zmiany). Źródło zostaje pierwotne.
 * Status odrzuconej zostaje, więc import jej nie przywraca; wyjątkiem jest `reviveRejected` (ręczne zebranie profilu: wraca do oczekujących).
 * `pending` i `rejected` liczą stan sprzed tego zapisu.
 */
export async function upsertCandidates(
  people: CandidateInput[],
  now = new Date(),
  { reviveRejected = false }: { reviveRejected?: boolean } = {},
): Promise<{ created: { name: string; profileUrl: string; openToWork: boolean }[]; pending: number; rejected: number; ids: Map<string, string> }> {
  const ids = new Map<string, string>();
  if (!people.length) return { created: [], pending: 0, rejected: 0, ids };
  const existing = new Map(
    (await prisma.candidate.findMany({ where: { profileUrl: { in: people.map((p) => p.profileUrl) } }, select: { id: true, profileUrl: true, occupation: true, location: true, openToWork: true, status: true } })).map((c) => [c.profileUrl, c]),
  );

  const fresh = people.filter((p) => !existing.has(p.profileUrl));
  const created: { name: string; profileUrl: string; openToWork: boolean }[] = [];
  if (fresh.length) {
    const rows = await prisma.candidate.createManyAndReturn({
      data: fresh.map((p) => ({ profileUrl: p.profileUrl, name: p.name, occupation: p.occupation, location: p.location ?? null, openToWork: p.openToWork === true, source: p.source ?? "PYMK", firstSeenAt: now, lastSeenAt: now })),
      skipDuplicates: true, // równoległe ponowienie tego samego żądania
      select: { id: true, profileUrl: true, name: true, openToWork: true },
    });
    for (const r of rows) {
      ids.set(r.profileUrl, r.id);
      created.push({ name: r.name, profileUrl: r.profileUrl, openToWork: r.openToWork });
    }
    // kandydat mógł powstać równolegle (ponowione żądanie): dociągnij identyfikatory brakujących
    const missing = fresh.filter((p) => !ids.has(p.profileUrl)).map((p) => p.profileUrl);
    if (missing.length) for (const c of await prisma.candidate.findMany({ where: { profileUrl: { in: missing } }, select: { id: true, profileUrl: true } })) ids.set(c.profileUrl, c.id);
  }
  for (const [url, c] of existing) ids.set(url, c.id);

  const seen = people.filter((p) => existing.has(p.profileUrl));
  if (seen.length) {
    await prisma.$transaction(
      seen.map((p) => {
        const c = existing.get(p.profileUrl)!;
        return prisma.candidate.update({
          where: { id: c.id },
          data: {
            lastSeenAt: now,
            seenCount: { increment: 1 },
            ...(p.occupation && !cleanOccupation(c.occupation) ? { occupation: p.occupation } : {}),
            ...(p.location && !c.location?.trim() ? { location: p.location } : {}),
            ...(p.openToWork !== null && p.openToWork !== c.openToWork ? { openToWork: p.openToWork } : {}),
            ...(reviveRejected && c.status === "REJECTED" ? { status: "PENDING" as const } : {}),
          },
        });
      }),
    );
  }
  return {
    created,
    pending: seen.filter((p) => existing.get(p.profileUrl)!.status === "PENDING").length,
    rejected: seen.filter((p) => existing.get(p.profileUrl)!.status === "REJECTED").length,
    ids,
  };
}

/** Kontakt założono inną drogą (profil, lista oglądających): jego wpis w poczekalni jest już zbędny. */
export async function dropCandidates(profileUrls: string[]): Promise<void> {
  if (!profileUrls.length) return;
  // zapisane wyświetlenia profilu przechodzą na kontakt jako zdarzenia (inaczej zniknęłyby razem z wpisem)
  const withViews = await prisma.candidate.findMany({ where: { profileUrl: { in: profileUrls }, views: { some: {} } }, select: { id: true, profileUrl: true } });
  if (withViews.length) {
    const contacts = await resolveContactIds(withViews.map((c) => c.profileUrl));
    for (const c of withViews) {
      const contactId = contacts.get(c.profileUrl);
      if (!contactId) continue;
      await prisma.$transaction(async (tx) => {
        const views = await tx.candidateView.findMany({ where: { candidateId: c.id }, select: { viewedAt: true } });
        await moveViewsTx(tx, contactId, views);
        await tx.candidate.deleteMany({ where: { id: c.id } });
      });
    }
  }
  await prisma.candidate.deleteMany({ where: { profileUrl: { in: profileUrls } } });
}

/** Kontakty o tym samym imieniu i nazwisku co osoby z poczekalni (także zarchiwizowane): możliwa zmiana adresu profilu. */
export async function candidateMatches(f: CandidateFilters) {
  const candidates = await prisma.candidate.findMany({ where: where(f), orderBy: [{ lastSeenAt: "desc" }, { id: "desc" }], select: { id: true, name: true, profileUrl: true, occupation: true } });
  if (!candidates.length) return [];
  const contacts = await prisma.contact.findMany({ select: { id: true, name: true, profileUrl: true, occupation: true, stage: true, archived: true }, orderBy: [{ archived: "asc" }, { createdAt: "asc" }] });
  const byKey = groupByNameKey(contacts);
  return candidates.flatMap((candidate) => {
    const key = nameKey(candidate.name);
    const matches = key ? (byKey.get(key) ?? []).filter((c) => c.profileUrl !== candidate.profileUrl) : [];
    return matches.length ? [{ candidate, contacts: matches }] : [];
  });
}

/**
 * „To ta sama osoba”: kontakt dostaje adres profilu z poczekalni (nowy), a dane wpisu przechodzą na kontakt.
 * Tylko na wyraźne kliknięcie i tylko przy zgodnym imieniu i nazwisku. Archiwizacji ani etapu nie zmienia.
 */
export async function mergeCandidateIntoContact(candidateId: string, contactId: string): Promise<"merged" | "gone" | "taken"> {
  try {
    return await prisma.$transaction(async (tx) => {
      const [candidate, contact] = await Promise.all([
        tx.candidate.findUnique({ where: { id: candidateId }, select: { name: true, profileUrl: true } }),
        tx.contact.findUnique({ where: { id: contactId }, select: { name: true, profileUrl: true } }),
      ]);
      if (!candidate || !contact || nameKey(candidate.name) === null || nameKey(candidate.name) !== nameKey(contact.name)) return "gone" as const;
      if (await urlOwnerId(candidate.profileUrl, contactId, tx)) return "taken" as const;
      const absorbed = await absorbCandidateTx(tx, contactId, candidateId);
      if (!absorbed) return "gone" as const;
      await changeProfileUrlTx(tx, contactId, contact.profileUrl, candidate.profileUrl);
      // wpis w poczekalni pod starym adresem to też ta sama osoba
      const leftover = await tx.candidate.findUnique({ where: { profileUrl: contact.profileUrl }, select: { id: true } });
      const more = leftover ? await absorbCandidateTx(tx, contactId, leftover.id) : null;
      if (more) {
        absorbed.views += more.views;
        absorbed.filled.push(...more.filled);
      }
      await logActivity(
        { source: "UI", action: "inbox.merged", contactId, summary: `Poczekalnia: ${contact.name} to ta sama osoba, zmieniono adres profilu (${absorbText(absorbed)})`, details: { from: contact.profileUrl, to: candidate.profileUrl, views: absorbed.views, filled: absorbed.filled } },
        tx,
      );
      const n = await markContactCalendarPending(tx, contactId);
      if (n > 0) await logActivity({ source: "UI", action: "contact.calendar_refresh", contactId, summary: `Wydarzenia kontaktu ${contact.name} oznaczone do aktualizacji w kalendarzu: ${n}`, details: { count: n } }, tx);
      return "merged" as const;
    });
  } catch (e) {
    // adres zajęty w ostatniej chwili (unikalność profileUrl): transakcja cofnięta
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return "taken";
    throw e;
  }
}

/** „Dodaj zaznaczone”: z czekających powstają kontakty „Zebrany” (`source` jak we wpisie), wpisy znikają z poczekalni. Zwraca liczby. */
export async function acceptCandidates(ids: string[]): Promise<{ added: number; alreadyContacts: number }> {
  if (!ids.length) return { added: 0, alreadyContacts: 0 };
  return prisma.$transaction(async (tx) => {
    const picked = await tx.candidate.findMany({ where: { id: { in: ids }, status: "PENDING" }, include: { views: { select: { viewedAt: true } } } });
    if (!picked.length) return { added: 0, alreadyContacts: 0 };
    // adres bywa już kontaktem, także jako jego poprzedni adres: wtedy nie powstaje drugi kontakt
    const owned = await resolveContactIds(picked.map((c) => c.profileUrl), tx);
    const created = await tx.contact.createManyAndReturn({
      data: picked.filter((c) => !owned.has(c.profileUrl)).map((c) => ({ profileUrl: c.profileUrl, name: c.name, occupation: c.occupation, location: c.location, openToWork: c.openToWork, source: c.source })),
      skipDuplicates: true, // adres mógł w międzyczasie stać się kontaktem
      select: { id: true, name: true, profileUrl: true },
    });
    // wyświetlenia profilu zebrane w poczekalni stają się zdarzeniami kontaktu (VIEWED_MY_PROFILE nie zmienia etapu)
    const viewsByUrl = new Map(picked.map((c) => [c.profileUrl, c.views]));
    const events = created.flatMap((c) => (viewsByUrl.get(c.profileUrl) ?? []).map((v) => ({ contactId: c.id, type: "VIEWED_MY_PROFILE" as const, occurredAt: v.viewedAt })));
    if (events.length) await tx.contactEvent.createMany({ data: events });
    // adres był już kontaktem: wyświetlenia z poczekalni dostaje istniejący kontakt, zamiast zniknąć razem z wpisem
    const createdUrls = new Set(created.map((c) => c.profileUrl));
    const skipped = picked.filter((c) => !createdUrls.has(c.profileUrl));
    if (skipped.length) {
      const ownerIds = await resolveContactIds(skipped.map((c) => c.profileUrl), tx);
      const owners = new Map((await tx.contact.findMany({ where: { id: { in: [...ownerIds.values()] } }, select: { id: true, name: true } })).map((c) => [c.id, c]));
      for (const c of skipped) {
        const owner = owners.get(ownerIds.get(c.profileUrl) ?? "");
        if (!owner) continue;
        const views = await moveViewsTx(tx, owner.id, viewsByUrl.get(c.profileUrl) ?? []);
        if (views) await logActivity({ source: "UI", action: "inbox.absorbed", contactId: owner.id, summary: `Poczekalnia: ${owner.name} był(a) już kontaktem, przeniesione wyświetlenia: ${views}` }, tx);
      }
    }
    await tx.candidate.deleteMany({ where: { id: { in: picked.map((c) => c.id) } } });
    if (created.length) {
      await tx.activityLog.createMany({
        data: created.map((c) => ({ source: "UI" as const, action: "contact.created", contactId: c.id, summary: `Dodano kontakt z poczekalni: ${c.name}` })),
      });
    }
    await logActivity({ source: "UI", action: "inbox.accepted", summary: `Poczekalnia: dodano ${created.length} kontaktów`, details: { added: created.length, picked: picked.length } }, tx);
    return { added: created.length, alreadyContacts: picked.length - created.length };
  });
}

/** „Odrzuć zaznaczone”: czekające → odrzucone (ukryte, import ich nie przywraca). */
export async function rejectCandidates(ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  const res = await prisma.$transaction(async (tx) => {
    const picked = await tx.candidate.findMany({ where: { id: { in: ids }, status: "PENDING" }, select: { profileUrl: true } });
    // zdjęć odrzuconych osób nie trzymamy (przywrócona dostanie je przy kolejnym zebraniu profilu)
    await tx.profilePhoto.deleteMany({ where: { profileUrl: { in: picked.map((c) => c.profileUrl) } } });
    return tx.candidate.updateMany({ where: { id: { in: ids }, status: "PENDING" }, data: { status: "REJECTED" } });
  });
  if (res.count) await logActivity({ source: "UI", action: "inbox.rejected", summary: `Poczekalnia: odrzucono ${res.count} osób`, details: { count: res.count } });
  return res.count;
}

/** „Przywróć zaznaczone”: odrzucone → znów czekają na decyzję. */
export async function restoreCandidates(ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  const res = await prisma.candidate.updateMany({ where: { id: { in: ids }, status: "REJECTED" }, data: { status: "PENDING" } });
  if (res.count) await logActivity({ source: "UI", action: "inbox.restored", summary: `Poczekalnia: przywrócono ${res.count} osób`, details: { count: res.count } });
  return res.count;
}
