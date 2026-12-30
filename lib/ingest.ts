import type { Prisma } from "@prisma/client";
import { logActivity } from "./activity-log";
import { dropCandidates, upsertCandidates } from "./candidates";
import { resolveContactIds } from "./contact-urls";
import { syncStaleInvites } from "./reminders";
import { cleanOccupation } from "./contacts";
import { contactChangeText, nameMatchesProfile, parseViewedAgo, profileReportText, FIELD_PL, pymkReportText, resolveScrapedAt, reportText, type ContactChange, type IngestReport, type ProfileInput, type ProfileReport, type OtwReading, type PymkInput, type PymkReport, type ViewerInput } from "./ingest-core";
import { saveListPhotos, saveProfilePhoto } from "./profile-photo";
import { normalizeProfileUrl } from "./profile-url";
import { prisma } from "./prisma";

/**
 * Ustawia „Open to work” znanym kontaktom wg odczytu z rozszerzenia (true/false; null = brak odczytu, bez zmiany).
 * Zmiany dopisuje do `changes` (trafią do dziennika). Zwraca liczby włączonych i wyłączonych.
 */
async function syncOpenToWork(
  people: { profileUrl: string; openToWork: OtwReading }[],
  known: Map<string, { id: string; name: string; openToWork: boolean }>,
  changes: ContactChanges,
): Promise<{ set: number; cleared: number }> {
  const flips = people.flatMap((p) => {
    const c = known.get(p.profileUrl);
    return c && p.openToWork !== null && p.openToWork !== c.openToWork ? [{ id: c.id, name: c.name, on: p.openToWork }] : [];
  });
  const out = { set: 0, cleared: 0 };
  for (const on of [true, false]) {
    const batch = flips.filter((c) => c.on === on);
    if (!batch.length) continue;
    const res = await prisma.contact.updateMany({ where: { id: { in: batch.map((c) => c.id) }, openToWork: !on }, data: { openToWork: on } });
    if (on) out.set = res.count;
    else out.cleared = res.count;
    for (const c of batch) noteChange(changes, c, { openToWork: on ? "on" : "off" });
  }
  return out;
}

/** Kontakty dla adresów z importu, po aktualnym albo poprzednim adresie. Klucz = adres z importu, więc dwa adresy mogą wskazywać ten sam kontakt. */
async function knownContacts<S extends Prisma.ContactSelect & { id: true }>(urls: string[], select: S) {
  const ids = await resolveContactIds(urls);
  type Row = Prisma.ContactGetPayload<{ select: { id: true } }> & Prisma.ContactGetPayload<{ select: S }>;
  const rows = (ids.size ? await prisma.contact.findMany({ where: { id: { in: [...ids.values()] } }, select: select as Prisma.ContactSelect }) : []) as unknown as Row[];
  const byId = new Map(rows.map((r) => [r.id, r]));
  return new Map([...ids].flatMap(([url, id]) => (byId.has(id) ? [[url, byId.get(id)!] as const] : [])));
}

/**
 * Po jednej pozycji importu na kontakt, do pól opisujących osobę („Zajęcie”, „Open to work”): gdy ta sama osoba przyszła pod starym
 * i aktualnym adresem, liczy się odczyt spod aktualnego.
 */
function onePerContact<P extends { profileUrl: string }>(people: P[], known: Map<string, { id: string; profileUrl: string }>): P[] {
  const out = new Map<string, P>();
  for (const p of people) {
    const c = known.get(p.profileUrl);
    if (c && (!out.has(c.id) || p.profileUrl === c.profileUrl)) out.set(c.id, p);
  }
  return [...out.values()];
}

/** Zmiany z jednego importu zebrane po kontakcie (klucz = id): jedna osoba to jeden wpis w dzienniku. */
type ContactChanges = Map<string, ContactChange>;

function noteChange(changes: ContactChanges, contact: { id: string; name: string }, change: Omit<ContactChange, "name">): void {
  changes.set(contact.id, { ...changes.get(contact.id), name: contact.name, ...change });
}

/**
 * Wpisy o konkretnych osobach: jeden na każdy zmieniony kontakt (z linkiem) i na każdą nową osobę w poczekalni. Zapis zbiorczy (jedno zapytanie);
 * jak w logActivity błąd zapisu nie przerywa importu.
 */
async function logPeople(origin: string, changes: ContactChanges, queued: { name: string }[]): Promise<void> {
  const data = [
    ...[...changes].map(([contactId, c]) => ({ source: "SYNC" as const, action: "ingest.contact_updated", contactId, summary: contactChangeText(origin, c) })),
    ...queued.map((c) => ({ source: "SYNC" as const, action: "ingest.candidate_queued", summary: `${origin}: ${c.name}, nowa osoba w poczekalni` })),
  ];
  if (!data.length) return;
  try {
    await prisma.activityLog.createMany({ data });
  } catch (e) {
    console.error("activity log:", e instanceof Error ? e.message : e);
  }
}

/**
 * Przyjęcie listy „Kto oglądał Twój profil” z rozszerzenia (przez n8n).
 * Znany kontakt: zdarzenie VIEWED_MY_PROFILE, puste „Zajęcie” uzupełniane (istniejącego nie nadpisujemy), „Open to work” ustawiane wg odczytu.
 * Nowa osoba NIE zakłada kontaktu: trafia do poczekalni (lib/candidates.ts, /inbox) razem z momentami wyświetlenia (CandidateView),
 * które po dodaniu kontaktu stają się zdarzeniami VIEWED_MY_PROFILE; odrzucona osoba nie wraca. Imię niezgodne z adresem profilu (błąd rozszerzenia) pomijamy.
 * Zapisy są zbiorcze (kilka zapytań niezależnie od liczby osób): lista ma do 200 pozycji, a baza jest zdalna. Ponowienie tego samego żądania jest bezpieczne
 * (powtórne wyświetlenia są rozpoznawane, adresy unikalne). Zdarzenie VIEWED_MY_PROFILE nie zmienia etapu i nie uruchamia automatyzacji,
 * więc nie przechodzi przez addEventTx; przypomnienie o archiwizacji (oglądał po zaproszeniu) załatwia syncStaleInvites. W dzienniku jedno podsumowanie.
 */
export async function ingestViewers(items: ViewerInput[], invalidCount: number, scrapedAtRaw: unknown, now = new Date()): Promise<{ report: IngestReport; message: string }> {
  const scrapedAt = resolveScrapedAt(scrapedAtRaw, now);
  const report: IngestReport = {
    received: items.length + invalidCount,
    skipped: invalidCount,
    queued: [],
    queuedOpenToWork: 0,
    alreadyQueued: 0,
    rejected: 0,
    occupationFilled: 0,
    viewsAdded: 0,
    queuedViews: 0,
    duplicates: 0,
    unclearName: 0,
    archivedViewers: 0,
    openToWorkSet: 0,
    openToWorkCleared: 0,
  };

  const seen = new Set<string>();
  const people: { profileUrl: string; name: string; occupation: string | null; nameOk: boolean; viewed: ReturnType<typeof parseViewedAgo>; openToWork: OtwReading; photo: Uint8Array<ArrayBuffer> | null }[] = [];
  for (const item of items) {
    const profileUrl = normalizeProfileUrl(item.profileUrl);
    if (!profileUrl) {
      report.skipped++;
      continue;
    }
    if (seen.has(profileUrl)) continue;
    seen.add(profileUrl);
    const nameOk = nameMatchesProfile(item.name, profileUrl);
    // przy niezgodnym imieniu także „zajęcie” jest nie do zaufania (rozszerzenie wstawia tam prawdziwe imię)
    people.push({ profileUrl, name: item.name, occupation: nameOk ? cleanOccupation(item.occupation) : null, nameOk, viewed: parseViewedAgo(item.viewedAt, scrapedAt), openToWork: item.openToWork, photo: nameOk ? item.photo : null });
  }

  const origin = "Kto oglądał profil";
  const changes: ContactChanges = new Map();
  let photos = 0;
  try {
    const select = { id: true, profileUrl: true, name: true, occupation: true, archived: true, openToWork: true } as const;
    const known = await knownContacts(people.map((p) => p.profileUrl), select);

    // nowe osoby (z pewnym imieniem) → poczekalnia
    const fresh = people.filter((p) => !known.has(p.profileUrl) && p.nameOk);
    report.unclearName = people.filter((p) => !known.has(p.profileUrl) && !p.nameOk).length;
    const queue = await upsertCandidates(fresh.map((p) => ({ profileUrl: p.profileUrl, name: p.name, occupation: p.occupation, openToWork: p.openToWork, source: "VIEWERS" as const })), now);
    report.queued = queue.created;
    report.queuedOpenToWork = queue.created.filter((c) => c.openToWork).length;
    report.alreadyQueued = queue.pending;
    report.rejected = queue.rejected;

    // znane kontakty: uzupełnienie pustego „Zajęcia” i „Open to work” wg odczytu
    const unique = onePerContact(people, known);
    const fills = unique.filter((p) => p.occupation && !cleanOccupation(known.get(p.profileUrl)!.occupation));
    if (fills.length) {
      await prisma.$transaction(fills.map((p) => prisma.contact.update({ where: { id: known.get(p.profileUrl)!.id }, data: { occupation: p.occupation } })));
      report.occupationFilled = fills.length;
      for (const p of fills) noteChange(changes, known.get(p.profileUrl)!, { occupationFilled: true });
    }
    const otw = await syncOpenToWork(unique, known, changes);
    report.openToWorkSet = otw.set;
    report.openToWorkCleared = otw.cleared;

    // osoba, która stała się kontaktem inną drogą, nie powinna wisieć w poczekalni. Jej wyświetlenia przechodzą na kontakt PRZED
    // dopisaniem tych z importu, żeby to samo wyświetlenie rozpoznała kontrola powtórek poniżej (z tolerancją danej pozycji).
    await dropCandidates([...known.keys()]);

    // wyświetlenia kontaktów: powtórka = istniejące zdarzenie w oknie zaokrąglenia LinkedIn
    const targets = people.filter((p) => known.has(p.profileUrl));
    report.archivedViewers = targets.filter((p) => known.get(p.profileUrl)!.archived).length;
    if (targets.length) {
      const ids = targets.map((p) => known.get(p.profileUrl)!.id);
      const lo = new Date(Math.min(...targets.map((p) => p.viewed.at.getTime() - p.viewed.toleranceMs)));
      const hi = new Date(Math.max(...targets.map((p) => p.viewed.at.getTime() + p.viewed.toleranceMs)));
      const existing = await prisma.contactEvent.findMany({ where: { type: "VIEWED_MY_PROFILE", contactId: { in: ids }, occurredAt: { gte: lo, lte: hi } }, select: { contactId: true, occurredAt: true } });
      const byContact = new Map<string, number[]>();
      for (const e of existing) byContact.set(e.contactId, [...(byContact.get(e.contactId) ?? []), e.occurredAt.getTime()]);
      const add: { contactId: string; type: "VIEWED_MY_PROFILE"; occurredAt: Date }[] = [];
      const viewed: { contact: { id: string; name: string }; at: Date }[] = [];
      for (const p of targets) {
        const contactId = known.get(p.profileUrl)!.id;
        const dup = (byContact.get(contactId) ?? []).some((t) => Math.abs(t - p.viewed.at.getTime()) <= p.viewed.toleranceMs);
        if (dup) report.duplicates++;
        else {
          // ta sama osoba bywa w jednej liście pod starym i aktualnym adresem: drugie wyświetlenie to powtórka
          byContact.set(contactId, [...(byContact.get(contactId) ?? []), p.viewed.at.getTime()]);
          add.push({ contactId, type: "VIEWED_MY_PROFILE", occurredAt: p.viewed.at });
          viewed.push({ contact: known.get(p.profileUrl)!, at: p.viewed.at });
        }
      }
      if (add.length) await prisma.contactEvent.createMany({ data: add });
      for (const v of viewed) noteChange(changes, v.contact, { viewedAt: v.at });
      report.viewsAdded = add.length;
      // wszyscy znani, nie tylko z nowym wyświetleniem: ponowione żądanie ma dokończyć przerwany import
      await syncStaleInvites(ids);
    }

    // wyświetlenia osób z poczekalni: te same okna powtórek
    const queuedTargets = fresh.filter((p) => queue.ids.has(p.profileUrl));
    if (queuedTargets.length) {
      const ids = queuedTargets.map((p) => queue.ids.get(p.profileUrl)!);
      const lo = new Date(Math.min(...queuedTargets.map((p) => p.viewed.at.getTime() - p.viewed.toleranceMs)));
      const hi = new Date(Math.max(...queuedTargets.map((p) => p.viewed.at.getTime() + p.viewed.toleranceMs)));
      const existing = await prisma.candidateView.findMany({ where: { candidateId: { in: ids }, viewedAt: { gte: lo, lte: hi } }, select: { candidateId: true, viewedAt: true } });
      const byCandidate = new Map<string, number[]>();
      for (const e of existing) byCandidate.set(e.candidateId, [...(byCandidate.get(e.candidateId) ?? []), e.viewedAt.getTime()]);
      const add: { candidateId: string; viewedAt: Date }[] = [];
      for (const p of queuedTargets) {
        const candidateId = queue.ids.get(p.profileUrl)!;
        const dup = (byCandidate.get(candidateId) ?? []).some((t) => Math.abs(t - p.viewed.at.getTime()) <= p.viewed.toleranceMs);
        if (dup) report.duplicates++;
        else add.push({ candidateId, viewedAt: p.viewed.at });
      }
      if (add.length) await prisma.candidateView.createMany({ data: add });
      report.queuedViews = add.length;
    }
    photos = await saveListPhotos(people);
  } catch (e) {
    // to, co zdążyło się zapisać, ma zostać w dzienniku: ponowienie żądania uzna to już za niezmienione
    await logPeople(origin, changes, report.queued);
    await logActivity({ source: "SYNC", action: "ingest.profile_viewers", level: "ERROR", summary: `Kto oglądał profil: błąd przetwarzania (${e instanceof Error ? e.message.slice(0, 200) : "nieznany"})` });
    throw e;
  }

  // przed podsumowaniem, żeby w dzienniku (od najnowszych) było nad szczegółami
  await logPeople(origin, changes, report.queued);
  await logActivity({
    source: "SYNC",
    action: "ingest.profile_viewers",
    summary: `Kto oglądał profil: sprawdzono ${report.received - report.skipped}, do poczekalni ${report.queued.length}, już czekało ${report.alreadyQueued}, odrzuconych ${report.rejected}, wyświetleń ${report.viewsAdded + report.queuedViews}, powtórek ${report.duplicates}${report.unclearName ? `, niepewnych imion ${report.unclearName}` : ""}`,
    details: {
      received: report.received,
      skipped: report.skipped,
      queued: report.queued.length,
      queuedOpenToWork: report.queuedOpenToWork,
      alreadyQueued: report.alreadyQueued,
      rejected: report.rejected,
      occupationFilled: report.occupationFilled,
      viewsAdded: report.viewsAdded,
      queuedViews: report.queuedViews,
      duplicates: report.duplicates,
      unclearName: report.unclearName,
      archivedViewers: report.archivedViewers,
      photos,
      openToWorkSet: report.openToWorkSet,
      openToWorkCleared: report.openToWorkCleared,
    },
  });
  return { report, message: reportText(report) };
}

/**
 * Przyjęcie danych ze strony profilu (content6.js, przez n8n). Nowa osoba NIE zakłada kontaktu: trafia do poczekalni
 * (`source = PROFILE`; już czekająca zachowuje swoje źródło). Odrzucona wcześniej wraca do oczekujących, bo zebranie profilu to świadoma decyzja.
 * Znany kontakt: uzupełniamy puste „Lokalizację” i „Zajęcie” (niepustych nie nadpisujemy), a „Open to work” ustawiamy wg odczytu
 * (true/false z rozszerzenia; brak pola = nie odczytywano, bez zmiany). Zarchiwizowany zostaje zarchiwizowany.
 * Bez straży imienia (`nameMatchesProfile`): imię pochodzi z tytułu strony tego profilu, a adres bywa własnym skrótem bez imienia.
 * Miniatura zdjęcia (jeśli przyszła) zapisuje się pod adresem profilu; brak zdjęcia niczego nie usuwa.
 * Bez zdarzeń, więc etap się nie zmienia. Ponowienie tego samego żądania jest bezpieczne (unikalny adres, wypełniamy tylko braki;
 * rośnie jedynie licznik zebrań w poczekalni).
 */
export async function ingestProfile(item: ProfileInput): Promise<{ report: ProfileReport; message: string }> {
  const profileUrl = normalizeProfileUrl(item.profileUrl);
  const base = { name: item.name, profileUrl, filled: [] as string[], openToWork: item.openToWork, otwChanged: null as "on" | "off" | null, archived: false };
  let report: ProfileReport;
  if (!profileUrl) {
    report = { ...base, outcome: "skipped-url" };
  } else {
    try {
      const occupation = cleanOccupation(item.occupation);
      const existing = (await knownContacts([profileUrl], { id: true, name: true, location: true, occupation: true, openToWork: true, archived: true })).get(profileUrl);
      if (existing) {
        const data: { location?: string; occupation?: string; openToWork?: boolean } = {};
        if (item.location && !existing.location?.trim()) data.location = item.location;
        if (occupation && !cleanOccupation(existing.occupation)) data.occupation = occupation;
        if (item.openToWork !== null && item.openToWork !== existing.openToWork) data.openToWork = item.openToWork;
        const filled = Object.keys(data);
        if (filled.length) await prisma.contact.update({ where: { id: existing.id }, data });
        if (item.photo && (await saveProfilePhoto(profileUrl, item.photo))) filled.push("photo");
        const otwChanged = data.openToWork === undefined ? null : data.openToWork ? ("on" as const) : ("off" as const);
        report = { ...base, name: existing.name, filled, otwChanged, archived: existing.archived, outcome: filled.length ? "updated" : "unchanged" };
        if (filled.length) await logActivity({ source: "SYNC", action: "contact.profile_updated", contactId: existing.id, summary: `Dane profilu: ${existing.name} (uzupełniono: ${filled.map((f) => FIELD_PL[f] ?? f).join(", ")})` });
      } else {
        const queue = await upsertCandidates(
          [{ profileUrl, name: item.name, location: item.location, occupation, openToWork: item.openToWork, source: "PROFILE" }],
          new Date(),
          { reviveRejected: true },
        );
        const outcome = queue.created.length ? "queued" : queue.rejected ? "revived" : "already-queued";
        if (item.photo) await saveProfilePhoto(profileUrl, item.photo);
        report = { ...base, outcome };
        if (outcome !== "already-queued") {
          await logActivity({ source: "SYNC", action: "ingest.candidate_queued", summary: `Dane profilu: ${item.name}, ${outcome === "revived" ? "wcześniej odrzucona, wróciła do poczekalni" : "nowa osoba w poczekalni"}` });
        }
      }
    } catch (e) {
      await logActivity({ source: "SYNC", action: "ingest.profile", level: "ERROR", summary: `Dane profilu: błąd przetwarzania (${e instanceof Error ? e.message.slice(0, 200) : "nieznany"})` });
      throw e;
    }
  }
  await logActivity({
    source: "SYNC",
    action: "ingest.profile",
    level: report.outcome.startsWith("skipped") ? "WARN" : "INFO",
    summary: `Dane profilu: ${report.outcome}${report.filled.length ? ` (${report.filled.join(", ")})` : ""}`,
    details: { outcome: report.outcome, filled: report.filled, openToWork: report.openToWork, otwChanged: report.otwChanged, archived: report.archived },
  });
  return { report, message: profileReportText(report) };
}

/** Importy będące zwykłą listą osób: nazwa w raporcie i dzienniku oraz akcja wpisu zbiorczego. */
const PEOPLE_LISTS = {
  PYMK: { label: "People you may know", action: "ingest.pymk" },
  MORE_PROFILES: { label: "More profiles", action: "ingest.more_profiles" },
  SEARCH: { label: "Wyniki wyszukiwania", action: "ingest.search_results" },
  SUGGESTIONS: { label: "Sugestie zaproszeń", action: "ingest.invitation_suggestions" },
} as const;

/**
 * Przyjęcie listy osób z rozszerzenia (przez n8n): PYMK, More profiles, wyniki wyszukiwania, sugestie zaproszeń. Nowe osoby NIE zakładają kontaktów: trafiają do poczekalni
 * (lib/candidates.ts, strona /inbox), gdzie użytkownik wybiera, kogo dodać, a kogo odrzucić; odrzuceni nie wracają przy kolejnych importach.
 * Znany kontakt: puste „Zajęcie” uzupełniane (niepustego nie nadpisujemy), „Open to work” ustawiane wg odczytu (true/false; brak pola = bez zmiany);
 * pusta „Lokalizacja” uzupełniana, jeśli lista ją podaje (wyniki wyszukiwania); zarchiwizowany zostaje zarchiwizowany. Imię pochodzi z tej samej karty,
 * więc bez straży imienia jak przy liście oglądających.
 * Bez zdarzeń (etap się nie zmienia). Zapisy zbiorcze; ponowienie tego samego żądania jest bezpieczne.
 */
export async function ingestPymk(
  items: PymkInput[],
  invalidCount: number,
  kind: keyof typeof PEOPLE_LISTS = "PYMK",
): Promise<{ report: PymkReport; message: string }> {
  const { label, action } = PEOPLE_LISTS[kind];
  const report: PymkReport = {
    received: items.length + invalidCount,
    skipped: invalidCount,
    queued: [],
    queuedOpenToWork: 0,
    alreadyQueued: 0,
    rejected: 0,
    known: 0,
    occupationFilled: 0,
    locationFilled: 0,
    openToWorkSet: 0,
    openToWorkCleared: 0,
  };

  const seen = new Set<string>();
  const people: { profileUrl: string; name: string; occupation: string | null; location: string | null; openToWork: OtwReading; photo: Uint8Array<ArrayBuffer> | null }[] = [];
  for (const item of items) {
    const profileUrl = normalizeProfileUrl(item.profileUrl);
    if (!profileUrl) {
      report.skipped++;
      continue;
    }
    if (seen.has(profileUrl)) continue;
    seen.add(profileUrl);
    people.push({ profileUrl, name: item.name, occupation: cleanOccupation(item.occupation), location: item.location, openToWork: item.openToWork, photo: item.photo });
  }

  const changes: ContactChanges = new Map();
  let photos = 0;
  try {
    const select = { id: true, profileUrl: true, name: true, occupation: true, location: true, openToWork: true } as const;
    const known = await knownContacts(people.map((p) => p.profileUrl), select);
    report.known = known.size;

    // nie-kontakty → poczekalnia
    const queue = await upsertCandidates(people.filter((p) => !known.has(p.profileUrl)).map((p) => ({ ...p, source: kind })));
    report.queued = queue.created;
    report.queuedOpenToWork = queue.created.filter((c) => c.openToWork).length;
    report.alreadyQueued = queue.pending;
    report.rejected = queue.rejected;

    // znane kontakty: uzupełnienie pustych „Zajęcia” i „Lokalizacji” oraz „Open to work” wg odczytu
    const unique = onePerContact(people, known);
    const fills = unique.filter((p) => p.occupation && !cleanOccupation(known.get(p.profileUrl)!.occupation));
    if (fills.length) {
      await prisma.$transaction(fills.map((p) => prisma.contact.update({ where: { id: known.get(p.profileUrl)!.id }, data: { occupation: p.occupation } })));
      report.occupationFilled = fills.length;
      for (const p of fills) noteChange(changes, known.get(p.profileUrl)!, { occupationFilled: true });
    }
    const places = unique.filter((p) => p.location && !known.get(p.profileUrl)!.location?.trim());
    if (places.length) {
      await prisma.$transaction(places.map((p) => prisma.contact.update({ where: { id: known.get(p.profileUrl)!.id }, data: { location: p.location } })));
      report.locationFilled = places.length;
      for (const p of places) noteChange(changes, known.get(p.profileUrl)!, { locationFilled: true });
    }
    const otw = await syncOpenToWork(unique, known, changes);
    report.openToWorkSet = otw.set;
    report.openToWorkCleared = otw.cleared;
    // osoba, która stała się kontaktem inną drogą, nie powinna wisieć w poczekalni
    await dropCandidates([...known.keys()]);
    photos = await saveListPhotos(people);
  } catch (e) {
    await logPeople(label, changes, report.queued);
    await logActivity({ source: "SYNC", action, level: "ERROR", summary: `${label}: błąd przetwarzania (${e instanceof Error ? e.message.slice(0, 200) : "nieznany"})` });
    throw e;
  }

  await logPeople(label, changes, report.queued);
  await logActivity({
    source: "SYNC",
    action,
    summary: `${label}: sprawdzono ${report.received - report.skipped}, do poczekalni ${report.queued.length}, już czekało ${report.alreadyQueued}, odrzuconych ${report.rejected}, kontaktów ${report.known}`,
    details: {
      received: report.received,
      skipped: report.skipped,
      queued: report.queued.length,
      queuedOpenToWork: report.queuedOpenToWork,
      alreadyQueued: report.alreadyQueued,
      rejected: report.rejected,
      known: report.known,
      occupationFilled: report.occupationFilled,
      locationFilled: report.locationFilled,
      photos,
      openToWorkSet: report.openToWorkSet,
      openToWorkCleared: report.openToWorkCleared,
    },
  });
  return { report, message: pymkReportText(report, label) };
}
