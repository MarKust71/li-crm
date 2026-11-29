/**
 * Uzupełnia poprzednie adresy profilu dla zmian sprzed wprowadzenia tabeli ContactPreviousUrl. Spec 13.9.
 *
 *   npx tsx --env-file=.env scripts/backfill-previous-urls.ts            # na sucho
 *   npx tsx --env-file=.env scripts/backfill-previous-urls.ts --apply    # wykonuje
 *
 * Źródła:
 *  1. dziennik: wpisy `inbox.merged` (stary i nowy adres w szczegółach),
 *  2. zrzuty w `_backups/` (tylko tego samego hosta co baza): inny adres tego samego kontaktu niż dziś. To jedyne źródło zmian ręcznych.
 *     `--backups <etykieta>` bierze zrzuty innego hosta (np. `db-prisma-io` przy próbie na lokalnej kopii produkcji).
 * Pomija: adresy, które są dziś aktualnym adresem innego kontaktu (wypisuje je), adresy wskazywane przez dwa różne kontakty
 * i już zapisane. Nie zmienia aktualnych adresów ani niczego nie łączy. Powtarzalny. Baza docelowa = DATABASE_URL (host na początku).
 * Wypisuje każdą parę z nazwą kontaktu do przejrzenia przed --apply.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { logActivity } from "../lib/activity-log";
import { prisma } from "../lib/prisma";
import { normalizeProfileUrl } from "../lib/profile-url";

const apply = process.argv.includes("--apply");
const labelArg = process.argv.indexOf("--backups");
const DIR = join(process.cwd(), "_backups");

/** Pary (id, profileUrl) z sekcji `COPY public."Contact"` zrzutu pg_dump. */
function contactsFromDump(file: string): { id: string; url: string }[] {
  const lines = readFileSync(file, "utf8").split("\n");
  const start = lines.findIndex((l) => l.startsWith('COPY public."Contact" ('));
  if (start < 0) return [];
  const columns = lines[start].slice(lines[start].indexOf("(") + 1, lines[start].lastIndexOf(")")).split(", ").map((c) => c.replaceAll('"', ""));
  const idAt = columns.indexOf("id");
  const urlAt = columns.indexOf("profileUrl");
  const out: { id: string; url: string }[] = [];
  for (let i = start + 1; i < lines.length && lines[i] !== "\\."; i++) {
    const cells = lines[i].split("\t");
    out.push({ id: cells[idAt], url: cells[urlAt].replaceAll("\\\\", "\\") });
  }
  return out;
}

async function main() {
  const dbUrl = new URL(process.env.DATABASE_URL!);
  const label = labelArg > -1 ? process.argv[labelArg + 1] : dbUrl.hostname.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase();
  console.log(`Baza: ${dbUrl.host} · tryb: ${apply ? "WYKONANIE" : "na sucho"}`);

  const contacts = new Map((await prisma.contact.findMany({ select: { id: true, name: true, profileUrl: true, archived: true } })).map((c) => [c.id, c]));
  const currentOwner = new Map([...contacts.values()].map((c) => [c.profileUrl, c.id]));
  const stored = new Map((await prisma.contactPreviousUrl.findMany({ select: { profileUrl: true, contactId: true } })).map((p) => [p.profileUrl, p.contactId]));

  // adres → kontakty, które go kiedyś miały (z opisem źródła)
  const found = new Map<string, Map<string, Set<string>>>();
  const note = (contactId: string, raw: unknown, source: string) => {
    const url = normalizeProfileUrl(raw);
    const contact = contacts.get(contactId);
    if (!url || !contact || contact.profileUrl === url) return;
    const owners = found.get(url) ?? new Map<string, Set<string>>();
    owners.set(contactId, (owners.get(contactId) ?? new Set()).add(source));
    found.set(url, owners);
  };

  const merged = await prisma.activityLog.findMany({ where: { action: "inbox.merged", contactId: { not: null } }, select: { contactId: true, details: true } });
  for (const l of merged) note(l.contactId!, (l.details as { from?: unknown } | null)?.from, "dziennik");

  let files: string[] = [];
  try {
    files = readdirSync(DIR).filter((f) => f.startsWith(`li-crm-backup-${label}-`) && f.endsWith(".sql")).sort();
  } catch {
    // brak folderu z kopiami: zostaje sam dziennik
  }
  for (const f of files) for (const r of contactsFromDump(join(DIR, f))) note(r.id, r.url, "kopia " + f.replace(`li-crm-backup-${label}-`, "").replace(".sql", ""));
  console.log(`Źródła: wpisy inbox.merged ${merged.length}, kopie (${label}) ${files.length}`);

  const add: { url: string; contactId: string; sources: string[] }[] = [];
  const skipped: string[] = [];
  let already = 0;
  for (const [url, owners] of found) {
    const names = [...owners.keys()].map((id) => contacts.get(id)!.name).join(", ");
    if (stored.has(url)) already++;
    else if (currentOwner.has(url)) {
      const holder = contacts.get(currentOwner.get(url)!)!;
      skipped.push(`${url} (dawniej: ${names}) jest dziś aktualnym adresem kontaktu: ${holder.name}${holder.archived ? " (zarchiwizowany)" : ""}`);
    } else if (owners.size > 1) skipped.push(`${url} wskazują różne kontakty: ${names}`);
    else {
      const [[contactId, sources]] = owners;
      add.push({ url, contactId, sources: [...sources] });
    }
  }

  console.log(`\nDo zapisania: ${add.length}, już zapisanych: ${already}, pominiętych: ${skipped.length}`);
  for (const a of add) {
    const c = contacts.get(a.contactId)!;
    console.log(`  ${c.name}${c.archived ? " (zarchiwizowany)" : ""}\n    dawny:    ${a.url}\n    aktualny: ${c.profileUrl}\n    źródło:   ${a.sources[0]}${a.sources.length > 1 ? ` (i ${a.sources.length - 1} dalszych)` : ""}`);
  }
  if (skipped.length) console.log(`\nPominięte:\n  ${skipped.join("\n  ")}`);

  if (!apply) return console.log("\nNa sucho: nic nie zmieniono. Dodaj --apply, żeby wykonać.");

  let done = 0;
  for (const a of add) {
    await prisma.$transaction(async (tx) => {
      await tx.contactPreviousUrl.create({ data: { contactId: a.contactId, profileUrl: a.url } });
      await logActivity({ source: "SYNC", action: "contact.previous_url_backfilled", contactId: a.contactId, summary: `Zapisano poprzedni adres profilu kontaktu ${contacts.get(a.contactId)!.name}`, details: { url: a.url } }, tx);
    });
    done++;
  }
  console.log(`\nZapisano: ${done}`);
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
