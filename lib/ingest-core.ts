import { warsawDateOf } from "./dates";
import { SITE, link } from "./notify-core";
import { parsePhoto } from "./profile-photo-core";

// Czysta logika przyjmowania danych z rozszerzenia (bez bazy). Warstwa bazy: lib/ingest.ts.

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export type ViewedAgo = {
  at: Date;
  /** zaokrąglenie LinkedIn („3d” = 3–4 dni): w tym oknie to samo wyświetlenie uznajemy za powtórkę */
  toleranceMs: number;
  /** false = nie rozpoznano tekstu, przyjęto chwilę zebrania */
  exact: boolean;
};

/** Tekst „Viewed 2h ago” (LinkedIn po angielsku) → moment wyświetlenia liczony od chwili zebrania danych. */
export function parseViewedAgo(text: string | null | undefined, scrapedAt: Date): ViewedAgo {
  const t = (text ?? "").toLowerCase();
  const m = /(\d+)\s*(mo|mos|months?|yrs?|y|w|wks?|weeks?|d|days?|h|hrs?|hours?|mins?|minutes?|m|secs?|s)\b/.exec(t);
  if (!m) {
    const yesterday = /yesterday/.test(t);
    return {
      at: new Date(scrapedAt.getTime() - (yesterday ? DAY : 0)),
      toleranceMs: yesterday ? 36 * HOUR : 2 * HOUR,
      exact: /just now|\bnow\b|moment/.test(t) || yesterday,
    };
  }
  const n = Math.min(Number(m[1]), 1000);
  const u = m[2];
  const [unitMs, toleranceMs] = u.startsWith("mo")
    ? [30 * DAY, 32 * DAY]
    : u.startsWith("y")
      ? [365 * DAY, 400 * DAY]
      : u.startsWith("w")
        ? [7 * DAY, 8 * DAY]
        : u.startsWith("d")
          ? [DAY, 36 * HOUR]
          : u.startsWith("h")
            ? [HOUR, 2 * HOUR]
            : u.startsWith("m")
              ? [MIN, 2 * HOUR]
              : [1000, 2 * HOUR];
  return { at: new Date(scrapedAt.getTime() - n * unitMs), toleranceMs, exact: true };
}

/** Moment zebrania z rozszerzenia (ISO), ale tylko rozsądny (nie z przyszłości, nie starszy niż 2 dni); inaczej chwila przyjęcia. */
export function resolveScrapedAt(raw: unknown, now: Date): Date {
  if (typeof raw === "string") {
    const d = new Date(raw);
    const t = d.getTime();
    if (Number.isFinite(t) && t <= now.getTime() + 5 * MIN && t >= now.getTime() - 2 * DAY) return d;
  }
  return now;
}

const text = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : null;
};

const fold = (v: string) =>
  v
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/ł/g, "l")
    .toLowerCase();

/**
 * Rozszerzenie przy kartach bez własnego przycisku „Message” (2./3. stopień) potrafi wziąć imię z innej karty. Rozpoznajemy to po tym,
 * że żaden człon imienia (min. 3 litery) nie występuje w adresie profilu (`/in/<slug>`); takiego imienia nie zapisujemy.
 */
export function nameMatchesProfile(name: string, profileUrl: string): boolean {
  const slug = fold(decodeURIComponentSafe(profileUrl.split("/in/")[1] ?? ""));
  const tokens = fold(name).split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
  return tokens.length === 0 || tokens.some((t) => slug.includes(t));
}

function decodeURIComponentSafe(v: string): string {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
}

export type ViewerInput = { name: string; profileUrl: unknown; occupation: string | null; viewedAt: string | null; openToWork: OtwReading; photo: Uint8Array<ArrayBuffer> | null };

export const MAX_VIEWERS = 200;

/** Walidacja ładunku z n8n: `{ source: "profile_viewers", scrapedAt?, results: [...] }`. */
export function parseViewersPayload(
  body: unknown,
): { ok: true; items: ViewerInput[]; invalid: number; scrapedAt: unknown } | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "body" };
  const b = body as Record<string, unknown>;
  if (b.source !== "profile_viewers") return { ok: false, error: "source" };
  if (!Array.isArray(b.results)) return { ok: false, error: "results" };
  if (b.results.length > MAX_VIEWERS) return { ok: false, error: "too-many" };
  const items: ViewerInput[] = [];
  let invalid = 0;
  for (const r of b.results) {
    const o = r && typeof r === "object" ? (r as Record<string, unknown>) : null;
    const name = text(o?.name, 200);
    if (!o || !name) {
      invalid++;
      continue;
    }
    items.push({ name, profileUrl: o.profileUrl, occupation: text(o.occupation, 300), viewedAt: text(o.viewedAt, 100), openToWork: parseOpenToWork(o.openToWork), photo: parsePhoto(o.photo) });
  }
  return { ok: true, items, invalid, scrapedAt: b.scrapedAt };
}

export type IngestReport = {
  received: number;
  /** pozycje bez poprawnego imienia lub adresu profilu */
  skipped: number;
  /** nowe osoby, które trafiły do poczekalni (nie są jeszcze kontaktami) */
  queued: { name: string; profileUrl: string; openToWork: boolean }[];
  /** z nich z „Open to work” */
  queuedOpenToWork: number;
  /** osoby, które już czekały w poczekalni */
  alreadyQueued: number;
  /** osoby odrzucone wcześniej w poczekalni (pominięte) */
  rejected: number;
  /** kontakty, którym uzupełniono puste „Zajęcie” */
  occupationFilled: number;
  /** nowe wyświetlenia kontaktów (zdarzenia) */
  viewsAdded: number;
  /** wyświetlenia zapisane przy osobach z poczekalni (staną się zdarzeniami po dodaniu kontaktu) */
  queuedViews: number;
  /** to samo wyświetlenie było już zapisane */
  duplicates: number;
  /** nowe osoby pominięte, bo imię z rozszerzenia nie pasuje do adresu profilu (zob. nameMatchesProfile) */
  unclearName: number;
  /** wśród oglądających były kontakty zarchiwizowane (zdarzenie zapisano, archiwum bez zmian) */
  archivedViewers: number;
  /** kontakty, którym włączono / wyłączono „Open to work” wg odczytu */
  openToWorkSet: number;
  openToWorkCleared: number;
};

export function reportText(r: IngestReport): string {
  const lines = ["👀 <b>li-crm: kto oglądał profil</b>", `Sprawdzono: ${r.received - r.skipped} z ${r.received}`];
  lines.push(`Do poczekalni: ${r.queued.length}${r.queuedOpenToWork ? ` (w tym Open to work: ${r.queuedOpenToWork})` : ""}`);
  if (r.alreadyQueued) lines.push(`Już w poczekalni: ${r.alreadyQueued}`);
  if (r.rejected) lines.push(`Odrzucone wcześniej (pominięte): ${r.rejected}`);
  lines.push(`Nowe wyświetlenia: ${r.viewsAdded + r.queuedViews}${r.duplicates ? ` (już zapisane, pominięte: ${r.duplicates})` : ""}`);
  if (r.openToWorkSet) lines.push(`Włączono Open to work u kontaktów: ${r.openToWorkSet}`);
  if (r.openToWorkCleared) lines.push(`Wyłączono Open to work u kontaktów: ${r.openToWorkCleared}`);
  if (r.occupationFilled) lines.push(`Uzupełniono zajęcie u kontaktów: ${r.occupationFilled}`);
  if (r.archivedViewers) lines.push(`Zarchiwizowani wśród oglądających: ${r.archivedViewers}`);
  if (r.skipped) lines.push(`Pominięto (brak imienia lub adresu): ${r.skipped}`);
  if (r.unclearName) lines.push(`Pominięto (imię niezgodne z adresem profilu): ${r.unclearName}`);
  if (r.queued.length) {
    lines.push("", "<b>Nowe w poczekalni</b>", ...r.queued.slice(0, 10).map((c) => `• ${link(c.name, c.profileUrl)}${c.openToWork ? " 🟢" : ""}`));
    if (r.queued.length > 10) lines.push(`… i ${r.queued.length - 10} więcej`);
  }
  lines.push("", link("Poczekalnia", `${SITE}/inbox`));
  return lines.join("\n").slice(0, 3900);
}

// ───────────── Strona profilu (content6.js, source "profile_page") ─────────────

/** Status „Open to work” z rozszerzenia: true/false = odczytano na stronie, null = brak pola (nie odczytywano), więc niczego nie zmieniamy. */
export type OtwReading = boolean | null;

export function parseOpenToWork(v: unknown): OtwReading {
  if (v === true) return true;
  if (v === false) return false;
  if (typeof v === "string") {
    const t = v.trim().toLowerCase();
    if (t === "prawda" || t === "true") return true;
    if (t === "fałsz" || t === "falsz" || t === "false") return false;
  }
  return null;
}

export type ProfileInput = { name: string; profileUrl: unknown; location: string | null; occupation: string | null; openToWork: OtwReading; photo: Uint8Array<ArrayBuffer> | null };

/** Walidacja ładunku z n8n: `{ source: "profile_page", results: [{ name, profileUrl, location, occupation, openToWork?, photo? }] }`. Jeden profil na żądanie (bierzemy pierwszą pozycję). */
export function parseProfilePayload(body: unknown): { ok: true; item: ProfileInput } | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "body" };
  const b = body as Record<string, unknown>;
  if (b.source !== "profile_page") return { ok: false, error: "source" };
  if (!Array.isArray(b.results) || b.results.length === 0) return { ok: false, error: "results" };
  const o = b.results[0] && typeof b.results[0] === "object" ? (b.results[0] as Record<string, unknown>) : null;
  const name = text(o?.name, 200);
  if (!o || !name) return { ok: false, error: "name" };
  return { ok: true, item: { name, profileUrl: o.profileUrl, location: text(o.location, 200), occupation: text(o.occupation, 300), openToWork: parseOpenToWork(o.openToWork), photo: parsePhoto(o.photo) } };
}

export type ProfileReport = {
  /** queued / already-queued / revived = osoba nie jest kontaktem i czeka w poczekalni (revived: była odrzucona) */
  outcome: "queued" | "already-queued" | "revived" | "updated" | "unchanged" | "skipped-url";
  name: string;
  profileUrl: string | null;
  /** nazwy pól uzupełnionych / zmienionych w istniejącym kontakcie (location, occupation, openToWork, photo) */
  filled: string[];
  /** odczytany status (null = rozszerzenie go nie przysłało) */
  openToWork: OtwReading;
  /** zmiana „Open to work” u istniejącego kontaktu */
  otwChanged: "on" | "off" | null;
  archived: boolean;
};

export const FIELD_PL: Record<string, string> = { location: "lokalizacja", occupation: "zajęcie", openToWork: "open to work", photo: "zdjęcie" };

export function profileReportText(r: ProfileReport): string {
  const who = r.profileUrl ? link(r.name, r.profileUrl) : r.name;
  const lines = ["👤 <b>li-crm: dane profilu</b>"];
  if (r.outcome === "skipped-url") lines.push(`Pominięto: brak poprawnego adresu profilu (${r.name})`);
  else if (r.outcome === "queued") lines.push(`Do poczekalni: ${who}`);
  else if (r.outcome === "already-queued") lines.push(`Już w poczekalni: ${who}`);
  else if (r.outcome === "revived") lines.push(`Wróciła do poczekalni (wcześniej odrzucona): ${who}`);
  else if (r.outcome === "updated") lines.push(`Zaktualizowano: ${who}`, `Zmieniono: ${r.filled.map((f) => FIELD_PL[f] ?? f).join(", ")}`);
  else lines.push(`Bez zmian: ${who}`);
  if (r.otwChanged === "off") lines.push("Open to work: wyłączono (status zniknął z profilu)");
  else if (r.openToWork) lines.push(r.otwChanged === "on" ? "🟢 Open to work: włączono" : "🟢 Open to work");
  if (r.archived) lines.push("Kontakt jest zarchiwizowany");
  const inQueue = r.outcome === "queued" || r.outcome === "already-queued" || r.outcome === "revived";
  lines.push("", inQueue ? link("Poczekalnia", `${SITE}/inbox?${new URLSearchParams({ q: r.name.slice(0, 100) })}`) : link("Kontakty", `${SITE}/contacts`));
  return lines.join("\n").slice(0, 3900);
}

// ───────────── Listy osób: PYMK, More profiles, wyniki wyszukiwania, sugestie zaproszeń (content4/7/2/5.js) ─────────────

export type PymkInput = { name: string; profileUrl: unknown; occupation: string | null; location: string | null; openToWork: OtwReading; photo: Uint8Array<ArrayBuffer> | null };

export const MAX_PYMK = 300;

/** Walidacja ładunku z n8n: `{ source, results: [{ name, profileUrl, occupation, location?, openToWork?, photo? }] }`; ten sam kształt mają wszystkie listy osób (`expectedSource`). */
export function parsePymkPayload(
  body: unknown,
  expectedSource: string = "people_you_may_know",
): { ok: true; items: PymkInput[]; invalid: number } | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "body" };
  const b = body as Record<string, unknown>;
  if (b.source !== expectedSource) return { ok: false, error: "source" };
  if (!Array.isArray(b.results)) return { ok: false, error: "results" };
  if (b.results.length > MAX_PYMK) return { ok: false, error: "too-many" };
  const items: PymkInput[] = [];
  let invalid = 0;
  for (const r of b.results) {
    const o = r && typeof r === "object" ? (r as Record<string, unknown>) : null;
    const name = text(o?.name, 200);
    if (!o || !name) {
      invalid++;
      continue;
    }
    items.push({ name, profileUrl: o.profileUrl, occupation: text(o.occupation, 300), location: text(o.location, 200), openToWork: parseOpenToWork(o.openToWork), photo: parsePhoto(o.photo) });
  }
  return { ok: true, items, invalid };
}

export type PymkReport = {
  received: number;
  /** pozycje bez poprawnego imienia lub adresu profilu */
  skipped: number;
  /** nowe osoby, które trafiły do poczekalni */
  queued: { name: string; profileUrl: string; openToWork: boolean }[];
  /** z nich z „Open to work” */
  queuedOpenToWork: number;
  /** osoby, które już czekały w poczekalni */
  alreadyQueued: number;
  /** osoby odrzucone wcześniej w poczekalni (pominięte) */
  rejected: number;
  /** znane kontakty (są już w bazie) */
  known: number;
  /** znane kontakty, którym uzupełniono puste „Zajęcie” */
  occupationFilled: number;
  /** znane kontakty, którym uzupełniono pustą „Lokalizację” */
  locationFilled: number;
  /** znane kontakty, którym włączono „Open to work” */
  openToWorkSet: number;
  /** znane kontakty, którym wyłączono „Open to work” (status zniknął) */
  openToWorkCleared: number;
};

export function pymkReportText(r: PymkReport, title = "People you may know"): string {
  const lines = [`🤝 <b>li-crm: ${title}</b>`, `Sprawdzono: ${r.received - r.skipped} z ${r.received}`];
  lines.push(`Do poczekalni: ${r.queued.length}${r.queuedOpenToWork ? ` (w tym Open to work: ${r.queuedOpenToWork})` : ""}`);
  if (r.alreadyQueued) lines.push(`Już w poczekalni: ${r.alreadyQueued}`);
  if (r.rejected) lines.push(`Odrzucone wcześniej (pominięte): ${r.rejected}`);
  lines.push(`Już w bazie (kontakty): ${r.known}`);
  if (r.openToWorkSet) lines.push(`Włączono Open to work u kontaktów: ${r.openToWorkSet}`);
  if (r.openToWorkCleared) lines.push(`Wyłączono Open to work u kontaktów: ${r.openToWorkCleared}`);
  if (r.occupationFilled) lines.push(`Uzupełniono zajęcie u kontaktów: ${r.occupationFilled}`);
  if (r.locationFilled) lines.push(`Uzupełniono lokalizację u kontaktów: ${r.locationFilled}`);
  if (r.skipped) lines.push(`Pominięto (brak imienia lub adresu): ${r.skipped}`);
  if (r.queued.length) {
    lines.push("", "<b>Nowe w poczekalni</b>", ...r.queued.slice(0, 10).map((c) => `• ${link(c.name, c.profileUrl)}${c.openToWork ? " 🟢" : ""}`));
    if (r.queued.length > 10) lines.push(`… i ${r.queued.length - 10} więcej`);
  }
  lines.push("", link("Poczekalnia", `${SITE}/inbox`));
  return lines.join("\n").slice(0, 3900);
}

// ───────────── Wpisy dziennika o konkretnych osobach (importy masowe) ─────────────

export type ContactChange = {
  name: string;
  /** moment nowo zapisanego wyświetlenia profilu */
  viewedAt?: Date;
  occupationFilled?: boolean;
  locationFilled?: boolean;
  openToWork?: "on" | "off";
};

/** Opis zmian jednego kontaktu. Przy wyświetleniu sama data: LinkedIn zaokrągla czas („3d ago”), więc godzina udawałaby dokładność. */
export function contactChangeText(origin: string, c: ContactChange): string {
  const parts: string[] = [];
  if (c.viewedAt) parts.push(`nowe wyświetlenie ${warsawDateOf(c.viewedAt).split("-").reverse().join(".")}`);
  if (c.occupationFilled) parts.push("uzupełniono zajęcie");
  if (c.locationFilled) parts.push("uzupełniono lokalizację");
  if (c.openToWork) parts.push(`Open to work ${c.openToWork === "on" ? "włączono" : "wyłączono"}`);
  return `${origin}: ${c.name} (${parts.join(", ")})`;
}
