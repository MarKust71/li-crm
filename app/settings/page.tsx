import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { SiteNav } from "@/components/site-nav";
import { SubmitButton } from "@/components/submit-button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { syncStatus } from "@/lib/calendar-sync";
import { MAX_IDLE_MINUTES, MAX_INTERVAL_MINUTES, MAX_LEAD_MINUTES, MAX_MEETING_LINK_LENGTH, getCollapseFilters, getMeetingLink, getNotifySettings, getReportSettings, getTimeSettings } from "@/lib/settings";
import { MAX_RECIPIENT_LENGTH } from "@/lib/report-core";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import {
  notifyTestAction, reportTestAction, saveIntervalAction, saveMeetingLinkAction, saveNotifyAction, saveReportAction, saveContactsListAction, saveTimeSettingsAction, syncNowAction,
} from "./actions";

export const metadata: Metadata = { title: "Ustawienia · li-crm" };

const dateFmt = new Intl.DateTimeFormat("pl-PL", { dateStyle: "medium", timeStyle: "medium", timeZone: "Europe/Warsaw" });

export default function SettingsPage({ searchParams }: { searchParams: Promise<{ saved?: string; requested?: string; error?: string; notifySaved?: string; notifyTest?: string; timeSaved?: string; meetingLinkSaved?: string; reportSaved?: string; reportTest?: string; contactsSaved?: string }> }) {
  return (
    <main className="mx-auto w-full max-w-3xl px-4 pb-12 pt-4">
      <header className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Ustawienia</h1>
        <SiteNav current="settings" />
      </header>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Ładuję…</p>}>
        <SettingsContent searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function SettingsContent({ searchParams }: { searchParams: Promise<{ saved?: string; requested?: string; error?: string; notifySaved?: string; notifyTest?: string; timeSaved?: string; meetingLinkSaved?: string; reportSaved?: string; reportTest?: string; contactsSaved?: string }> }) {
  await connection();
  const sp = await searchParams;
  const { settings: s, counts } = await syncStatus();
  const n = await getNotifySettings();
  const r = await getReportSettings();
  const t = await getTimeSettings();
  const meetingLink = await getMeetingLink();
  const collapseFilters = await getCollapseFilters();
  const mode = s.intervalMinutes < 0 ? "off" : s.intervalMinutes === 0 ? "manual" : "interval";
  const waiting = s.manualRequestedAt && (!s.lastRunAt || s.manualRequestedAt > s.lastRunAt);
  const errors = counts.ERROR ?? 0;
  return (
    <>
    <Card>
      <CardHeader>
        <CardTitle>Synchronizacja z Kalendarzem Google</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">
          Przypomnienia są dwustronnie synchronizowane z kalendarzem „dMb” przez n8n. Workflow co minutę pyta aplikację, czy ma teraz
          synchronizować; decyduje poniższe ustawienie.
        </p>
        {sp.saved && <Alert><AlertDescription>Zapisano ustawienie.</AlertDescription></Alert>}
        {sp.requested && <Alert><AlertDescription>Zgłoszono synchronizację. Ruszy przy najbliższym sprawdzeniu (do minuty).</AlertDescription></Alert>}
        {sp.error === "interval" && <Alert variant="destructive"><AlertDescription>Niepoprawna liczba minut (1–{MAX_INTERVAL_MINUTES}).</AlertDescription></Alert>}
        {sp.error === "notify" && <Alert variant="destructive"><AlertDescription>Niepoprawne ustawienia powiadomień (minuty przed spotkaniem: 0–{MAX_LEAD_MINUTES}).</AlertDescription></Alert>}
        {sp.notifySaved && <Alert><AlertDescription>Zapisano ustawienia powiadomień.</AlertDescription></Alert>}
        {sp.notifyTest && <Alert><AlertDescription>Zgłoszono wiadomość testową. Przyjdzie na Telegram przy najbliższym sprawdzeniu (do minuty).</AlertDescription></Alert>}

        <form action={saveIntervalAction} className="flex flex-col gap-3 rounded-lg border p-3">
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">Tryb</legend>
            <label className="flex items-center gap-2 text-sm"><input type="radio" name="mode" value="off" defaultChecked={mode === "off"} /> Wyłączona</label>
            <label className="flex items-center gap-2 text-sm"><input type="radio" name="mode" value="manual" defaultChecked={mode === "manual"} /> Tylko ręcznie (przycisk poniżej)</label>
            <label className="flex flex-wrap items-center gap-2 text-sm">
              <input type="radio" name="mode" value="interval" defaultChecked={mode === "interval"} /> Automatycznie co
              <Label htmlFor="minutes" className="sr-only">Liczba minut</Label>
              <Input id="minutes" name="minutes" type="number" min={1} max={MAX_INTERVAL_MINUTES} defaultValue={s.intervalMinutes > 0 ? s.intervalMinutes : 5} className="w-24" /> min
            </label>
          </fieldset>
          <div><SubmitButton pendingLabel="Zapisuję…">Zapisz</SubmitButton></div>
        </form>

        {sp.meetingLinkSaved && <Alert><AlertDescription>Zapisano link. Nadchodzące spotkania w kalendarzu dostaną go przy najbliższej synchronizacji.</AlertDescription></Alert>}
        {sp.error === "meetingLink" && <Alert variant="destructive"><AlertDescription>Niepoprawny link (adres http(s), maks. {MAX_MEETING_LINK_LENGTH} znaków).</AlertDescription></Alert>}
        <form action={saveMeetingLinkAction} className="flex flex-col gap-3 rounded-lg border p-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="meetingLink">Domyślny link BOM</Label>
            <Input id="meetingLink" name="meetingLink" type="url" maxLength={MAX_MEETING_LINK_LENGTH} defaultValue={meetingLink ?? ""} placeholder="https://…" />
            <p className="text-xs text-muted-foreground">Trafia do lokalizacji wydarzeń BOM i FU w kalendarzu. Puste pole = bez lokalizacji.</p>
          </div>
          <div><SubmitButton pendingLabel="Zapisuję…">Zapisz</SubmitButton></div>
        </form>

        <div className="flex flex-wrap items-center gap-3 rounded-lg border p-3">
          <form action={syncNowAction}>
            <SubmitButton pendingLabel="Zgłaszam…" variant="secondary" disabled={mode === "off"}>Synchronizuj teraz</SubmitButton>
          </form>
          {waiting && <Badge variant="secondary">oczekuje na uruchomienie</Badge>}
          {mode === "off" && <span className="text-sm text-muted-foreground">Synchronizacja jest wyłączona.</span>}
        </div>

        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-muted-foreground">Ostatnie uruchomienie</dt>
          <dd>{s.lastRunAt ? dateFmt.format(s.lastRunAt) : "jeszcze nie było"}</dd>
          <dt className="text-muted-foreground">Zmiany z kalendarza odczytane do</dt>
          <dd>{s.pullCursor ? dateFmt.format(s.pullCursor) : "-"}</dd>
          <dt className="text-muted-foreground">Oczekujące na wysłanie</dt>
          <dd>{counts.PENDING ?? 0}</dd>
          <dt className="text-muted-foreground">Z błędem</dt>
          <dd>{errors > 0 ? <Badge variant="destructive">{errors}</Badge> : 0}</dd>
          {s.lastError && (<><dt className="text-muted-foreground">Ostatni błąd</dt><dd>{s.lastError}</dd></>)}
        </dl>
      </CardContent>
    </Card>
      <Card className="mt-4">
        <CardHeader>
          <CardTitle>Powiadomienia Telegram</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <p className="text-sm text-muted-foreground">
            Wiadomości wysyła n8n (workflow „li-crm: powiadomienia Telegram”, sprawdza co minutę). Godziny w czasie warszawskim.
          </p>
          <form action={saveNotifyAction} className="flex flex-col gap-3 rounded-lg border p-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="digestHour">Poranny przegląd dnia (przypomnienia i spotkania)</Label>
              <NativeSelect id="digestHour" name="digestHour" defaultValue={n.digestHour < 0 ? "off" : String(n.digestHour)}>
                <NativeSelectOption value="off">Wyłączony</NativeSelectOption>
                {Array.from({ length: 24 }, (_, h) => (
                  <NativeSelectOption key={h} value={String(h)}>{`od ${String(h).padStart(2, "0")}:00`}</NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="lead">Przypomnienie o spotkaniu (BOM, FU) na tyle minut przed (0 = wyłączone)</Label>
              <Input id="lead" name="lead" type="number" min={0} max={MAX_LEAD_MINUTES} defaultValue={n.meetingLeadMinutes} className="w-28" />
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="errorAlerts" defaultChecked={n.errorAlerts} /> Powiadamiaj o błędach synchronizacji z kalendarzem
            </label>
            <div><SubmitButton pendingLabel="Zapisuję…">Zapisz</SubmitButton></div>
          </form>
          <form action={notifyTestAction}>
            <SubmitButton pendingLabel="Zgłaszam…" variant="secondary">Wyślij wiadomość testową</SubmitButton>
          </form>
        </CardContent>
      </Card>
    <Card className="mt-4">
      <CardHeader>
        <CardTitle>Raport dzienny e-mailem</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">
          Podsumowanie poprzedniego dnia i zaległości (kto czeka na podziękowanie i na pytanie o otwartość). Wysyła n8n przez SMTP, raz za każdy dzień.
        </p>
        {sp.reportSaved && <Alert><AlertDescription>Zapisano ustawienia raportu.</AlertDescription></Alert>}
        {sp.reportTest && <Alert><AlertDescription>Zgłoszono testowy raport (za wczoraj). Przyjdzie e-mailem przy najbliższym sprawdzeniu (do minuty).</AlertDescription></Alert>}
        {sp.error === "report" && <Alert variant="destructive"><AlertDescription>Niepoprawny adres e-mail (podaj jeden adres) albo godzina.</AlertDescription></Alert>}
        {sp.error === "reportRecipient" && <Alert variant="destructive"><AlertDescription>Najpierw zapisz adres odbiorcy.</AlertDescription></Alert>}
        <form action={saveReportAction} className="flex flex-col gap-3 rounded-lg border p-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="reportRecipient">Adres odbiorcy (puste = raport nie wychodzi)</Label>
            <Input id="reportRecipient" name="reportRecipient" type="email" maxLength={MAX_RECIPIENT_LENGTH} defaultValue={r.recipient} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="reportHour">Wysyłaj raport za poprzedni dzień</Label>
            <NativeSelect id="reportHour" name="reportHour" defaultValue={r.sendHour < 0 ? "off" : String(r.sendHour)}>
              <NativeSelectOption value="off">Wyłączony</NativeSelectOption>
              {Array.from({ length: 24 }, (_, h) => (
                <NativeSelectOption key={h} value={String(h)}>{`od ${String(h).padStart(2, "0")}:00`}</NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          <div><SubmitButton pendingLabel="Zapisuję…">Zapisz</SubmitButton></div>
        </form>
        <form action={reportTestAction}>
          <SubmitButton pendingLabel="Zgłaszam…" variant="secondary">Wyślij testowy raport</SubmitButton>
        </form>
      </CardContent>
    </Card>
    <Card className="mt-4">
      <CardHeader>
        <CardTitle>Czas pracy: podpowiedzi</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">
          Aplikacja zna tylko swoje zmiany (dziennik), więc tylko ich używa do podpowiedzi. Zatrzymanie sesji zawsze zatwierdzasz sam.
        </p>
        {sp.timeSaved && <Alert><AlertDescription>Zapisano ustawienia czasu pracy.</AlertDescription></Alert>}
        {sp.error === "time" && <Alert variant="destructive"><AlertDescription>Niepoprawny próg: 0 (wyłączone), pauza 5–{MAX_IDLE_MINUTES} minut, zakończenie 15–{MAX_IDLE_MINUTES} minut.</AlertDescription></Alert>}
        <form action={saveTimeSettingsAction} className="flex flex-col gap-3 rounded-lg border p-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="pauseMinutes">Zaproponuj wstrzymanie sesji po tylu minutach bez zmian w aplikacji (0 = wyłączone)</Label>
            <Input id="pauseMinutes" name="pauseMinutes" type="number" min={0} max={MAX_IDLE_MINUTES} defaultValue={t.pauseMinutes} className="w-28" />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="idleMinutes">Zaproponuj zakończenie sesji po tylu minutach bez zmian w aplikacji (0 = wyłączone)</Label>
            <Input id="idleMinutes" name="idleMinutes" type="number" min={0} max={MAX_IDLE_MINUTES} defaultValue={t.idleMinutes} className="w-28" />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="suggestStart" defaultChecked={t.suggestStart} /> Podpowiadaj włączenie rejestrowania, gdy pracuję w aplikacji bez włączonego czasu
          </label>
          <div><SubmitButton pendingLabel="Zapisuję…">Zapisz</SubmitButton></div>
        </form>
      </CardContent>
    </Card>
    <Card className="mt-4">
      <CardHeader>
        <CardTitle>Lista kontaktów</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {sp.contactsSaved && <Alert><AlertDescription>Zapisano ustawienia listy kontaktów.</AlertDescription></Alert>}
        <form action={saveContactsListAction} className="flex flex-col gap-3 rounded-lg border p-3">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="collapseFilters" defaultChecked={collapseFilters} /> Zwijaj sekcję „Filtry” po zastosowaniu filtrów (aktywne filtry widać w jej nagłówku)
          </label>
          <div><SubmitButton pendingLabel="Zapisuję…">Zapisz</SubmitButton></div>
        </form>
      </CardContent>
    </Card>
    </>
  );
}
