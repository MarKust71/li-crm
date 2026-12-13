/**
 * Jednorazowo: przypomnienia „Zapytać o otwartość na rozmowę” dla kontaktów, które JUŻ są na etapie „Podziękowano”, a termin (2 dni po
 * ostatnim podziękowaniu) jest od dziś albo minął najwyżej 7 dni temu. Starsze pokazuje filtr etapu na liście. Zapis ten sam co
 * w aplikacji (`syncAskOpenTx`); kontakt, który miał już takie przypomnienie, jest pomijany.
 *
 *   npx tsx --env-file=.env scripts/backfill-ask-open.ts          # na sucho: tylko liczy
 *   npx tsx --env-file=.env scripts/backfill-ask-open.ts --apply  # wykonuje
 *
 * Baza docelowa = DATABASE_URL (host wypisywany na początku). Migracja z wartością ASK_OPEN musi już być zastosowana.
 */
import { addDays, todayWarsaw } from "../lib/dates";
import { prisma } from "../lib/prisma";
import { askOpenDate, syncAskOpenTx } from "../lib/reminders";

const OVERDUE_DAYS = 7;

async function main() {
  const apply = process.argv.includes("--apply");
  console.log(`Baza: ${new URL(process.env.DATABASE_URL!).host} · tryb: ${apply ? "WYKONANIE" : "na sucho"}`);

  const contacts = await prisma.contact.findMany({
    where: { archived: false, stage: "THANKED" },
    select: {
      id: true,
      events: { where: { type: "THANKS_SENT", dateUnknown: false }, orderBy: { occurredAt: "desc" }, take: 1, select: { occurredAt: true } },
      reminders: { where: { kind: "ASK_OPEN" }, select: { id: true } },
    },
  });
  const from = addDays(todayWarsaw(), -OVERDUE_DAYS);
  const todo = contacts
    .flatMap((c) => (c.events[0] && !c.reminders.length ? [{ id: c.id, at: c.events[0].occurredAt, date: askOpenDate(c.events[0].occurredAt) }] : []))
    .filter((c) => c.date >= from)
    .sort((a, b) => a.date.localeCompare(b.date));
  console.log(`Na etapie „Podziękowano”: ${contacts.length}`);
  console.log(`Do utworzenia: ${todo.length}${todo.length ? ` (terminy od ${todo[0].date} do ${todo[todo.length - 1].date})` : ""}`);
  if (!apply) return console.log("Na sucho: nic nie zmieniono. Dodaj --apply, żeby wykonać.");

  let created = 0;
  for (const t of todo) if ((await prisma.$transaction((tx) => syncAskOpenTx(tx, t.id, { thankedAt: t.at }))) === "created") created++;
  console.log(`Utworzono: ${created}`);
}

main().finally(() => prisma.$disconnect());
