// Czyste reguły przenoszenia danych z poczekalni na kontakt (bez bazy).

/** Okno, w którym wyświetlenie z poczekalni uznajemy za już zapisane na kontakcie (zaokrąglenia „1d ago” z LinkedIn, jak w parseViewedAgo). */
export const VIEW_DUPLICATE_MS = 36 * 60 * 60 * 1000;

/**
 * Momenty wyświetleń z poczekalni, których kontakt jeszcze nie ma. Porównujemy tylko z tym, co kontakt już ma:
 * wyświetlenia w samej poczekalni zostały odsiane z powtórek przy imporcie.
 */
export function newViewDates(existing: Date[], incoming: Date[]): Date[] {
  return incoming.filter((v) => !existing.some((e) => Math.abs(e.getTime() - v.getTime()) <= VIEW_DUPLICATE_MS));
}
