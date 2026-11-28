/**
 * Jednorazowo: przypomnienia „rozważ archiwizację” dla kontaktów, które JUŻ oglądały profil po zaproszeniu i go nie przyjęły, a termin
 * (miesiąc od pierwszego oglądania) jest od dziś. Zaległych nie tworzymy: pokazuje je filtr listy kontaktów. Reguła i zapis te same co
 * w aplikacji (`syncStaleInviteTx`), więc kontakt, który ma już takie przypomnienie, jest pomijany.
 *
 *   npx tsx --env-file=.env scripts/backfill-stale-invites.ts          # na sucho: tylko liczy
 *   npx tsx --env-file=.env scripts/backfill-stale-invites.ts --apply  # wykonuje
 *
 * Baza docelowa = DATABASE_URL (host wypisywany na początku). Migracja z wartością INVITE_STALE musi już być zastosowana.
 */
import { todayWarsaw } from "../lib/dates";
import { prisma } from "../lib/prisma";
import { syncStaleInviteTx } from "../lib/reminders";
import { staleInviteFirstView, staleReminderDate } from "../lib/viewed-after-invite";

async function main() {
  const apply = process.argv.includes("--apply");
  console.log(`Baza: ${new URL(process.env.DATABASE_URL!).host} · tryb: ${apply ? "WYKONANIE" : "na sucho"}`);

  const contacts = await prisma.contact.findMany({
    where: { archived: false, stage: "INVITED", AND: [{ events: { some: { type: "INVITE_SENT" } } }, { events: { some: { type: "VIEWED_MY_PROFILE" } } }] },
    select: { id: true, events: { select: { type: true, occurredAt: true, createdAt: true, dateUnknown: true } }, reminders: { where: { kind: "INVITE_STALE" }, select: { id: true } } },
  });
  const today = todayWarsaw();
  const matching = contacts.flatMap((c) => {
    const view = staleInviteFirstView(c.events);
    return view ? [{ id: c.id, date: staleReminderDate(view), has: c.reminders.length > 0 }] : [];
  });
  const todo = matching.filter((m) => !m.has && m.date >= today).sort((a, b) => a.date.localeCompare(b.date));
  console.log(`Spełnia regułę: ${matching.length}; z terminem przed dziś (${today}): ${matching.filter((m) => !m.has && m.date < today).length}; ma już przypomnienie: ${matching.filter((m) => m.has).length}`);
  console.log(`Do utworzenia: ${todo.length}${todo.length ? ` (terminy od ${todo[0].date} do ${todo[todo.length - 1].date})` : ""}`);
  if (!apply) return console.log("Na sucho: nic nie zmieniono. Dodaj --apply, żeby wykonać.");

  let created = 0;
  for (const t of todo) if ((await prisma.$transaction((tx) => syncStaleInviteTx(tx, t.id, { create: true }))) === "created") created++;
  console.log(`Utworzono: ${created}`);
}

main().finally(() => prisma.$disconnect());
