// Osoby o tym samym imieniu i nazwisku, ale (z unikalności `profileUrl`) o różnych adresach profilu. Czyste funkcje, bez bazy:
// używa ich filtr listy kontaktów (`dup=1`) i ostrzeżenie przy imporcie z LinkedIn. Spec 13.7.

/**
 * Klucz porównania imienia i nazwiska: bez wielkości liter, nadmiarowych spacji, polskich i innych znaków diakrytycznych, emoji
 * i innych symboli oraz bez dopisku po przecinku lub `|` („Jan Kowalski, MBA”). null = mniej niż dwa wyrazy (samo imię to za mało).
 */
export function nameKey(name: string): string | null {
  const key = name
    .split(/[,|]/)[0]
    .toLowerCase()
    .replaceAll("ł", "l") // „ł” nie rozkłada się w NFD
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\s-]/gu, " ")
    .replace(/\s*-[\s-]*/g, "-") // „Nowak - Kowalska” = „Nowak-Kowalska”
    .replace(/\s+/g, " ")
    .replace(/^[ -]+|[ -]+$/g, "");
  return key.includes(" ") ? key : null;
}

/** Kontakty pogrupowane po kluczu; kontakty bez klucza są pomijane. */
export function groupByNameKey<T extends { name: string }>(rows: T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const r of rows) {
    const k = nameKey(r.name);
    if (k) groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  return groups;
}

/**
 * Członkowie grup do przejrzenia: co najmniej dwa niezarchiwizowane kontakty o tym samym kluczu (zarchiwizowanie starego duplikatu
 * usuwa parę z filtra). Zwraca też zarchiwizowanych z takiej grupy, żeby filtr „Zarchiwizowane” mógł ich pokazać. Mapa id → klucz.
 */
export function duplicateNameIds(rows: { id: string; name: string; archived: boolean }[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, members] of groupByNameKey(rows)) {
    if (members.filter((m) => !m.archived).length < 2) continue;
    for (const m of members) out.set(m.id, key);
  }
  return out;
}

const TITLES = new Set(["mgr", "inz", "dr", "prof", "lic", "hab"]);

const words = (name: string): string[] => (nameKey(name)?.split(" ") ?? []).filter((w) => !TITLES.has(w));

const contains = (long: string[], short: string[]) => long.some((_, i) => short.every((w, j) => long[i + j] === w));

/**
 * Luźniejsze porównanie, tylko do ostrzeżenia w imporcie (nie do filtra ani do „To ta sama osoba”): pomija tytuły przed nazwiskiem
 * i łapie dopiski bez przecinka („Jan Kowalski Księgowość”): jedna nazwa zawiera się w drugiej albo dwa pierwsze wyrazy są te same.
 */
export function similarNames<T extends { name: string }>(rows: T[], name: string): T[] {
  const a = words(name);
  if (a.length < 2) return [];
  return rows.filter((r) => {
    const b = words(r.name);
    if (b.length < 2) return false;
    if (a[0] === b[0] && a[1] === b[1]) return true;
    return a.length <= b.length ? contains(b, a) : contains(a, b);
  });
}
