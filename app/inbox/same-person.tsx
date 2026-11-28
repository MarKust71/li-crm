import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import type { candidateMatches } from "@/lib/candidates";
import { STAGE_LABEL } from "@/lib/labels";
import { MergeDialog } from "./merge-dialog";

const SHOWN = 20;
const short = (url: string) => url.replace("https://www.", "");

/** Osoby z poczekalni, których imię i nazwisko ma już jakiś kontakt. Poza formularzem zbiorczym, bo każde potwierdzenie ma własny. */
export function SamePersonList({ matches, back }: { matches: Awaited<ReturnType<typeof candidateMatches>>; back: string }) {
  if (!matches.length) return null;
  return (
    <section aria-labelledby="same-person" className="rounded-lg border border-destructive/40 p-3 text-sm">
      <h2 id="same-person" className="font-semibold">
        Możliwe, że to Twoje kontakty ze zmienionym adresem profilu ({matches.length})
      </h2>
      <p className="mt-1 text-muted-foreground">
        Zgadza się tylko imię i nazwisko, więc przed połączeniem sprawdź oba profile. Jeśli to ta sama osoba, nie dodawaj jej jako nowego kontaktu.
        {matches.length > SHOWN ? ` Pokazuję ${SHOWN} ostatnio widzianych.` : ""}
      </p>
      <ul className="mt-2 divide-y">
        {matches.slice(0, SHOWN).map(({ candidate, contacts }) => (
          <li key={candidate.id} className="py-2">
            <p className="break-words">
              <a href={candidate.profileUrl} target="_blank" rel="noopener noreferrer" className="font-medium underline">
                {candidate.name} ↗
              </a>{" "}
              <span className="text-muted-foreground">(w poczekalni: {candidate.occupation ?? "—"})</span>
            </p>
            <ul className="mt-1 flex flex-col gap-1.5 pl-4">
              {contacts.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span>Kontakt:</span>
                  <Link href={`/contacts/${c.id}`} className="font-medium underline">
                    {c.name}
                  </Link>
                  <Badge variant="outline">{STAGE_LABEL[c.stage]}</Badge>
                  {c.archived && <Badge variant="outline">zarchiwizowany</Badge>}
                  <a href={c.profileUrl} target="_blank" rel="noopener noreferrer" className="break-all text-muted-foreground underline">
                    {short(c.profileUrl)} ↗
                  </a>
                  <span className="min-w-0 break-words text-muted-foreground">{c.occupation ?? "—"}</span>
                  <MergeDialog candidateId={candidate.id} contactId={c.id} name={c.name} oldUrl={short(c.profileUrl)} newUrl={short(candidate.profileUrl)} archived={c.archived} back={back} />
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </section>
  );
}
