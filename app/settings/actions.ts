"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAccess } from "@/lib/access";
import { logActivity } from "@/lib/activity-log";
import { scheduleBomDraftsForLinkChange } from "@/lib/bom-draft";
import { markUpcomingMeetingsPending } from "@/lib/contact-events";
import {
  getReportSettings, requestManualSync, requestNotifyTest, requestReportTest, setIntervalMinutes, setMeetingLink, setNotifySettings, setReportSettings,
  setCollapseFilters, setTimeSettings,
} from "@/lib/settings";

export async function saveIntervalAction(formData: FormData) {
  await requireAccess();
  const mode = formData.get("mode");
  let minutes: number;
  if (mode === "off") minutes = -1;
  else if (mode === "manual") minutes = 0;
  else minutes = Number(formData.get("minutes"));
  const ok = await setIntervalMinutes(minutes);
  if (ok) {
    const label = minutes === -1 ? "wyłączona" : minutes === 0 ? "tylko ręcznie" : `co ${minutes} min`;
    await logActivity({ source: "UI", action: "settings.sync_interval", summary: `Synchronizacja kalendarza: ${label}`, details: { minutes } });
  }
  revalidatePath("/settings");
  redirect(ok ? "/settings?saved=1" : "/settings?error=interval");
}

export async function syncNowAction() {
  await requireAccess();
  await requestManualSync();
  await logActivity({ source: "UI", action: "settings.sync_now", summary: "Zażądano synchronizacji kalendarza" });
  revalidatePath("/settings");
  redirect("/settings?requested=1");
}

export async function saveNotifyAction(formData: FormData) {
  await requireAccess();
  const hourRaw = formData.get("digestHour");
  const leadRaw = formData.get("lead");
  const digestHour = hourRaw === "off" ? -1 : Number(hourRaw);
  const ok = await setNotifySettings({
    digestHour,
    meetingLeadMinutes: Number(leadRaw),
    errorAlerts: formData.get("errorAlerts") === "on",
  });
  if (ok) {
    await logActivity({
      source: "UI",
      action: "settings.notify",
      summary: "Zmieniono ustawienia powiadomień Telegram",
      details: { digestHour, meetingLeadMinutes: Number(leadRaw), errorAlerts: formData.get("errorAlerts") === "on" },
    });
  }
  revalidatePath("/settings");
  redirect(ok ? "/settings?notifySaved=1" : "/settings?error=notify");
}

export async function notifyTestAction() {
  await requireAccess();
  await requestNotifyTest();
  await logActivity({ source: "UI", action: "settings.notify_test", summary: "Zażądano wiadomości testowej Telegram" });
  revalidatePath("/settings");
  redirect("/settings?notifyTest=1");
}

export async function saveReportAction(formData: FormData) {
  await requireAccess();
  const hourRaw = formData.get("reportHour");
  const sendHour = hourRaw === "off" ? -1 : Number(hourRaw);
  const recipient = String(formData.get("reportRecipient") ?? "");
  const ok = await setReportSettings({ recipient, sendHour });
  if (ok) {
    // adresu nie logujemy
    await logActivity({
      source: "UI",
      action: "settings.report",
      summary: `Raport dzienny e-mailem: ${sendHour < 0 ? "wyłączony" : !recipient.trim() ? "bez adresu (nie wychodzi)" : `od ${String(sendHour).padStart(2, "0")}:00`}`,
      details: { sendHour, hasRecipient: Boolean(recipient.trim()) },
    });
  }
  revalidatePath("/settings");
  redirect(ok ? "/settings?reportSaved=1" : "/settings?error=report");
}

export async function reportTestAction() {
  await requireAccess();
  if (!(await getReportSettings()).recipient) redirect("/settings?error=reportRecipient");
  await requestReportTest();
  await logActivity({ source: "UI", action: "settings.report_test", summary: "Zażądano testowego raportu e-mailem" });
  revalidatePath("/settings");
  redirect("/settings?reportTest=1");
}

export async function saveTimeSettingsAction(formData: FormData) {
  await requireAccess();
  const idleMinutes = Number(formData.get("idleMinutes"));
  const pauseMinutes = Number(formData.get("pauseMinutes"));
  const suggestStart = formData.get("suggestStart") === "on";
  const ok = await setTimeSettings({ idleMinutes, pauseMinutes, suggestStart });
  if (ok) {
    await logActivity({
      source: "UI",
      action: "settings.time",
      summary: `Czas pracy: próg pauzy ${pauseMinutes > 0 ? `${pauseMinutes} min` : "wyłączony"}, próg zakończenia ${idleMinutes > 0 ? `${idleMinutes} min` : "wyłączony"}, podpowiedź włączenia ${suggestStart ? "włączona" : "wyłączona"}`,
      details: { idleMinutes, pauseMinutes, suggestStart },
    });
  }
  revalidatePath("/settings");
  redirect(ok ? "/settings?timeSaved=1" : "/settings?error=time");
}

export async function saveMeetingLinkAction(formData: FormData) {
  await requireAccess();
  const raw = String(formData.get("meetingLink") ?? "");
  const ok = await setMeetingLink(raw);
  if (ok) {
    // nowy link trafia do lokalizacji nadchodzących spotkań, które już są w kalendarzu
    const count = await markUpcomingMeetingsPending();
    scheduleBomDraftsForLinkChange(); // nowy szkic dla BOM, które już dostały szkic ze starym linkiem
    await logActivity({
      source: "UI",
      action: "settings.meeting_link",
      summary: `Zmieniono „Domyślny link BOM”${raw.trim() ? "" : " (usunięto)"}; spotkań do aktualizacji w kalendarzu: ${count}`,
      details: { count },
    });
  }
  revalidatePath("/settings");
  redirect(ok ? "/settings?meetingLinkSaved=1" : "/settings?error=meetingLink");
}

/** "Synchronizuj kalendarz" z paska u góry strony: jak w Ustawieniach, ale bez przekierowania (zostajesz na bieżącej stronie). */
export async function syncNowFromBarAction() {
  await requireAccess();
  await requestManualSync();
  await logActivity({ source: "UI", action: "settings.sync_now", summary: "Zażądano synchronizacji kalendarza (z paska)" });
  revalidatePath("/", "layout");
}

export async function saveContactsListAction(formData: FormData) {
  await requireAccess();
  const collapseFilters = formData.get("collapseFilters") === "on";
  await setCollapseFilters(collapseFilters);
  await logActivity({
    source: "UI",
    action: "settings.contacts_list",
    summary: `Lista kontaktów: zwijanie sekcji „Filtry” po filtrowaniu ${collapseFilters ? "włączone" : "wyłączone"}`,
    details: { collapseFilters },
  });
  revalidatePath("/settings");
  revalidatePath("/contacts");
  redirect("/settings?contactsSaved=1");
}
