import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { reminderLinkAction } from "@/app/reminders/actions";
import { SubmitButton } from "@/components/submit-button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { addDays, todayWarsaw } from "@/lib/dates";
import { getReminder, type ReminderRow } from "@/lib/reminders";

// Strona otwierana linkiem z wydarzenia w Kalendarzu Google. Samo wejście niczego nie zmienia (podgląd linku, prefetch):
// zapis robi dopiero przycisk.

export const metadata: Metadata = { title: "Przypomnienie · li-crm" };

const TITLES = {
  done: "Oznaczyć przypomnienie jako zrobione?",
  cancel: "Anulować przypomnienie?",
  reschedule: "Przesunąć przypomnienie",
};
type Action = keyof typeof TITLES;

const ERRORS: Record<string, string> = {
  notfound: "Nic nie zmieniono: przypomnienie nie jest już otwarte.",
  date: "Niepoprawna data.",
};

const dateFmt = new Intl.DateTimeFormat("pl-PL", { dateStyle: "long", timeZone: "Europe/Warsaw" });
const timeFmt = new Intl.DateTimeFormat("pl-PL", { timeStyle: "short", timeZone: "Europe/Warsaw" });

type Props = {
  params: Promise<{ id: string; action: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

export default function ReminderActionPage(props: Props) {
  return (
    <main className="mx-auto w-full max-w-md px-4 pb-12 pt-6">
      <Suspense fallback={<p className="text-sm text-muted-foreground">Ładuję…</p>}>
        <Content {...props} />
      </Suspense>
    </main>
  );
}

async function Content({ params, searchParams }: Props) {
  const [{ id, action }, sp] = await Promise.all([params, searchParams]);
  if (!Object.hasOwn(TITLES, action)) notFound();
  await connection();
  const r = await getReminder(id);
  if (!r) notFound();

  const error = typeof sp.error === "string" ? ERRORS[sp.error] : undefined;
  const saved = sp.ok === "1";
  const open = r.status === "OPEN";
  const showForm = open && !(saved && action === "reschedule");

  return (
    <Card>
      <CardHeader>
        <CardTitle>{showForm ? TITLES[action as Action] : statusTitle(r, saved)}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {error && (
          <Alert variant="destructive" role="alert">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <div className="text-sm">
          <p className="font-semibold">{r.contact.name}</p>
          <p className="text-muted-foreground">
            Termin: {dateFmt.format(r.dueAt)}
            {!r.allDay && `, ${timeFmt.format(r.dueAt)}`}
          </p>
          {r.note && <p className="mt-2 whitespace-pre-wrap break-words text-muted-foreground">{r.note}</p>}
        </div>
        {showForm && <ActionForm r={r} action={action as Action} />}
        {saved && <p className="text-sm text-muted-foreground">Wydarzenie w kalendarzu zmieni się przy najbliższej synchronizacji.</p>}
        <nav className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
          <Link href={`/contacts/${r.contact.id}`} className="underline">
            Karta kontaktu
          </Link>
          <Link href="/today" className="underline">
            Dziś do zrobienia
          </Link>
        </nav>
      </CardContent>
    </Card>
  );
}

function statusTitle(r: ReminderRow, saved: boolean): string {
  if (r.status === "DONE") return saved ? "Zrobione ✓" : "To przypomnienie jest już zrobione";
  if (r.status === "CANCELED") return saved ? "Przypomnienie anulowane" : "To przypomnienie jest już anulowane";
  return "Termin przesunięty ✓";
}

function ActionForm({ r, action }: { r: ReminderRow; action: Action }) {
  const id = <input type="hidden" name="reminderId" value={r.id} />;
  if (action === "done")
    return (
      <form action={reminderLinkAction}>
        {id}
        <SubmitButton pendingLabel="Zapisuję…" name="op" value="done" size="lg" className="w-full">
          Zrobione
        </SubmitButton>
      </form>
    );
  if (action === "cancel")
    return (
      <form action={reminderLinkAction}>
        {id}
        <SubmitButton pendingLabel="Anuluję…" name="op" value="cancel" variant="destructive" size="lg" className="w-full">
          Anuluj przypomnienie
        </SubmitButton>
      </form>
    );
  return (
    <div className="flex flex-col gap-4">
      <form action={reminderLinkAction} className="grid grid-cols-2 gap-2">
        {id}
        <SubmitButton pendingLabel="Zapisuję…" name="op" value="tomorrow" variant="outline" size="lg">
          Na jutro
        </SubmitButton>
        <SubmitButton pendingLabel="Zapisuję…" name="op" value="week" variant="outline" size="lg">
          Za tydzień
        </SubmitButton>
      </form>
      <form action={reminderLinkAction} className="flex flex-col gap-2">
        {id}
        <input type="hidden" name="op" value="date" />
        <Label htmlFor="dueDate">albo wybrana data</Label>
        <Input id="dueDate" type="date" name="dueDate" defaultValue={addDays(todayWarsaw(), 1)} required />
        <SubmitButton pendingLabel="Zapisuję…" size="lg">
          Przesuń
        </SubmitButton>
      </form>
      {!r.allDay && <p className="text-xs text-muted-foreground">Po przesunięciu przypomnienie będzie całodniowe (bez godziny).</p>}
    </div>
  );
}
