# li-crm

Prywatny CRM do pracy z kontaktami z LinkedIn. Zastępuje trzy arkusze Google
(lejek kontaktów, dane z rozszerzenia przeglądarki, dziennik czasu pracy).
Jeden użytkownik: właściciel projektu.

Pełna specyfikacja, mapowanie kolumn arkuszy i otwarte pytania: `docs/spec.md`.
Schemat bazy: `prisma/schema.prisma`.

## Stack

- Next.js (App Router, TypeScript) na Vercel, funkcje w regionie `fra1` (ustawia `vercel.json`; ten sam region co baza, `eu-central-1`: inaczej
  każde zapytanie leci między regionami i zapis trwa kilka sekund)
- PostgreSQL: dev w lokalnym Dockerze, produkcja w Prisma Postgres (`db.prisma.io`), dostęp przez Prisma
- Logowanie: własna implementacja dla jednego użytkownika (bez Auth.js): hasło (scrypt) i sesja w podpisanym
  ciasteczku (JWT, `jose`), bramka w `proxy.ts`, klucze dostępu/Touch ID (`@simplewebauthn`)
- n8n (`n8n.dmb24.pl`): webhook z rozszerzenia (dziś zapis do arkusza, przepięcie na bazę otwarte), synchronizacja
  z Kalendarzem Google, powiadomienia Telegram i dzienny raport e-mail przez SMTP (workflowy odpytują aplikację przez `/api/sync/*` i `/api/notify/*`)

## Zasady

- Bez funkcji specyficznych dla Supabase (Auth, RLS z `auth.uid()`, Storage,
  `supabase-js`). Baza ma pozostać zwykłym Postgresem, żeby ewentualna
  migracja do Supabase była tylko `pg_dump`/`pg_restore` + zmianą `DATABASE_URL`.
- Zmiany schematu wyłącznie przez migracje Prismy (`prisma migrate dev`).
- `profileUrl` zawsze normalizowany przed zapisem i wyszukiwaniem (spec 6.1).
  To klucz unikalności kontaktu.
- `Contact.stage` jest pochodną zdarzeń. Każde dodanie/usunięcie
  `ContactEvent` przelicza etap w jednej funkcji (`lib/stage.ts`).
- Wartości liczone (Delay, statystyki, średnie czasu) liczymy w zapytaniach,
  nie przechowujemy.
- Sekrety tylko w zmiennych środowiskowych. Nigdy w repozytorium.
- Każda Server Action zaczyna się od `await requireAccess()` (`lib/access.ts`): proxy nie jest pełną autoryzacją.
  Unieważnienie wszystkich sesji = zmiana `AUTH_SECRET`.
- UI i komunikaty po polsku, identyfikatory w kodzie po angielsku.
- Każdy przycisk zapisujący dane to `SubmitButton` (`components/submit-button.tsx`, nie `<Button type="submit">`), z `pendingLabel` zależnym od akcji
  („Zapisuję…”, „Dodaję…”, „Usuwam…”; przy przyciskach z samą ikoną wystarczy kółko). Do końca akcji blokuje wszystkie przyciski formularza, a kółko
  ma tylko kliknięty (w formularzu z kilkoma przyciskami muszą się różnić `formAction` albo parą `name`/`value`). Przyciski bez formularza (`onClick`)
  blokują się własnym stanem i pokazują `Spinner`. Okno potwierdzenia z zapisem zostaje otwarte do końca akcji: `usePendingDialog`, `PendingWatch`
  i `PendingCancel` (`components/pending-dialog.tsx`) zamiast `AlertDialogAction`/`AlertDialogCancel`. Formularze `method="get"` (filtry) tego nie dotyczą.
- Arkusze Google są tylko źródłem importu. Nie zapisujemy do nich.
- Synchronizacja z Kalendarzem Google "dMb" idzie przez n8n (workflow "li-crm: synchronizacja z Kalendarzem Google", pyta aplikację
  przez `/api/sync/*` z nagłówkiem `x-api-key`). Logika jest w aplikacji: czyste funkcje w `lib/calendar-sync-core.ts` i
  `lib/meeting-sync-core.ts`, baza w `lib/calendar-sync.ts`. Tryb (minuty / `0` ręcznie / `-1` wyłączona) ustawia się w "Ustawienia".
  Każda zmiana przypomnienia i spotkania oznacza wiersz `syncState = PENDING`; nowe operacje na kalendarzu dopisuj tak samo.
- Kierunek (`Contact.direction`) wynika ze zdarzeń zaproszeń (`computeDirection` w `lib/stage.ts`, liczony razem z etapem): „Zaproszenie otrzymane”
  bez ważnego (niewycofanego) `INVITE_SENT` ustawia „Zaprosili mnie”; usunięcie ostatniego `INVITE_RECEIVED` przywraca „Ja zapraszam”. Innych kierunków
  nie rusza (kontakty z arkuszy bywają `INBOUND` bez zdarzenia). Zmiana: wpis `contact.direction_changed`. Przy etapie „Zebrany” są oba przyciski zaproszenia.
  Od kierunku zależy też podpowiedź przy „Podziękowanie wysłane” (`thanksMessage`, `lib/invite-message.ts`): dla „Zaprosili mnie” „Dziękuję za zaproszenie”.
  Nietknięta podpowiedź zapisuje się tylko przy kroku, dla którego powstała (pola `suggestedFor`/`suggestionUntouched` w `addEventAction`).
- Decyzja zamyka kontakt: dodanie `DECISION_YES` / `DECISION_NO` (w `addEventTx`, więc z UI i z kalendarza) archiwizuje kontakt z powodem
  `DECISION_MADE` ("Decyzja podjęta") i anuluje jego otwarte przypomnienia (`setArchivedTx`, wpis `contact.archived` z `auto: true`).
  Już zarchiwizowany zostaje przy swoim powodzie i dacie. Usunięcie zdarzenia decyzji NIE przywraca kontaktu (robi się to ręcznie).
  Tak samo `NOT_INTERESTED` („Nie chce rozmawiać") archiwizuje z powodem `NO_CONVERSATION` („Nie życzy sobie rozmów"); mapa zdarzenie→powód to
  `AUTO_ARCHIVE_REASON` w `lib/contact-events.ts`. Usunięcie takiego zdarzenia też nie przywraca kontaktu. Bez migracji (powód już istniał).
- Przypomnienie po „Podziękowanie wysłane” (`kind = ASK_OPEN`, `syncAskOpenTx`, `lib/reminders.ts`): „Zapytać o otwartość na rozmowę”, 2 dni kalendarzowe
  po dacie zdarzenia, bez pytania Tak/Nie. Istnieje tylko przy etapie „Podziękowano”: po `ASKED_OPEN` / `NOT_NOW` otwarte jest odbyte, po innej zmianie etapu
  (odpowiedź, usunięte podziękowanie) anulowane. Jednorazowe uzupełnienie: `scripts/backfill-ask-open.ts` (na sucho / `--apply`).
- Przypomnienia po "Zapytano o otwartość na rozmowę" (`ASKED_OPEN`, `applyEventAutomations` w `lib/reminders.ts`): trzy automatyczne
  (`source = AUTO`, `kind = REMINDER`) po 7 dniach, 4 tygodniach (28 dni) i 6 miesiącach od daty zdarzenia, z gotową treścią w `note`
  (`followUp*Message` w `lib/invite-message.ts`; zwrot z `salutation` wpisany w chwili utworzenia, bez zwrotu pomijany, forma męska
  przy "Pan…/Panie…"). Powtórne pytanie nie dubluje otwartych. Odpowiedź (`ASKED_OPEN_RESPONSE`, `OPEN_TO_TALK`, `NOT_INTERESTED`)
  albo usunięcie jedynego `ASKED_OPEN` anuluje otwarte (`cancelFollowUps`).
  W UI (karta kontaktu) dodanie `ASKED_OPEN` poprzedza pytanie „Czy dodać standardowe powiadomienia?” Tak/Nie/Anuluj (`components/asked-open-form.tsx`,
  pole `standardReminders` → `skipFollowUps` w `addContactEvent`/`addEventTx`/`applyEventAutomations`); Nie = zdarzenie bez przypomnień. Kalendarz,
  import i skrypty nie pytają (domyślnie przypomnienia powstają).
  Wyjątek: `NOT_NOW` („Nie teraz", odpowiedź na pytanie o rozmowę) nie anuluje przypomnień, nie archiwizuje i nie zmienia etapu (zostaje
  „Zapytano o rozmowę", `lib/stage.ts`); w statystykach to osobny krok `notNow` pod „Zapytano o rozmowę". Bez zmian schematu: rozpoznajemy je po AUTO + REMINDER.
- „Oglądał po zaproszeniu, bez przyjęcia” (`lib/viewed-after-invite.ts`, jedna reguła dla filtra, automatu i skryptu): niezarchiwizowany, etap „Zaproszony” bez
  `INVITE_RECEIVED`, `INVITE_SENT` ze znaną datą po ostatnim wycofaniu i WSZYSTKIE oglądania ze znaną datą późniejszą niż dzień zaproszenia. Kto oglądał profil
  przed zaproszeniem (też w jego dniu), tego nie ruszamy (reakcja przychodzi czasem po miesiącach). Filtr listy `stale=1` + `staleMonths` (1–36, domyślnie 1, od
  pierwszego oglądania). Przypomnienie `kind = INVITE_STALE` (`syncStaleInviteTx`, `lib/reminders.ts`): miesiąc po pierwszym oglądaniu, najwyżej jedno na kontakt
  (także po zamknięciu), nigdy z terminem przed dziś, powstaje tylko po nowym oglądaniu; anulowane, gdy kontakt przestaje spełniać regułę, i zawsze przy
  archiwizacji. Kto zapisuje oglądania przez `createMany` (importy, poczekalnia), musi wołać `syncStaleInvites`. Nic nie archiwizuje się samo; zaproszeń na
  LinkedIn użytkownik nie wycofuje. Uzupełnienie dla istniejących: `scripts/backfill-stale-invites.ts` (na sucho / `--apply`).
- Dziennik aktywności (`/log`, tabela `ActivityLog`): każda zmiana danych, przebieg synchronizacji, powiadomienie i logowanie zostawia wpis
  przez `logActivity` (`lib/activity-log.ts`), wołany z warstwy domenowej, a nie z UI (żeby zmiany z synchronizacji też się logowały).
  Nowe mutacje dopisuj tak samo. Nigdy nie loguj haseł, kluczy, treści wiadomości ani e-maili/telefonów. Retencja 180 dni (automatycznie, raz na dobę).
- Dopisek „(po X dniach)” przy „Zaproszenie zaakceptowane” (`ACCEPTED`): dni kalendarzowe (czas warszawski) od ostatniego `INVITE_SENT` sprzed przyjęcia
  (`acceptDelaySuffix` w `lib/accept-delay.ts`, czysta funkcja; 1 → „po 1 dniu”). Brak dopisku, gdy nie ma zaproszenia, gdy zaproszenie lub przyjęcie ma
  `dateUnknown` (znacznik 2000-01-01) albo różnica jest ujemna. Pokazywany w historii na karcie kontaktu (liczony przy renderze, nie zapisywany) i w wpisach
  dziennika `event.added` / `event.deleted` (`lib/contact-events.ts`; stare wpisy bez zmian). Nowe miejsca pokazujące `ACCEPTED` używają tej funkcji.
- Podpowiedzi czasu pracy (pasek `TimeBar` w `app/layout.tsx`) opierają się na dzienniku aktywności: nowe akcje użytkownika logujesz
  `logActivity` ze źródłem `UI`, a akcje niebędące pracą w CRM dostają prefiks `time.`, `settings.` lub `log.`. Aktywnością są też wpisy `SYNC` z prefiksem
  `ingest.` (każdy import z rozszerzenia, także bez zmian: powstaje przy przeglądaniu LinkedIn); inne wpisy `SYNC` nie. Pasek niczego nie zatrzymuje sam.
- Pauza w czasie pracy (`TimeEntry.pausedAt`, `pausedSeconds`, `lib/time.ts`): sesja w toku może być wstrzymana (nadal `endedAt = null`, więc
  nadal najwyżej jedna). Czas netto = koniec − początek − `pausedSeconds` i tak liczą wszystkie sumy w zapytaniach (`SECS` w `lib/time.ts`,
  z `GREATEST(0, …)`); nowe zapytania o czas pracy też muszą odejmować przerwy. Zatrzymanie w pauzie kończy wpis w chwili jej rozpoczęcia.
  `pauseSession`/`resumeSession` są odporne na podwójne kliknięcie (warunek w `updateMany`). Pasek `TimeBar` (`lib/time-assist-core.ts`):
  po `pauseMinutes` bezczynności (domyślnie 15, 0 = wyłączone) proponuje wstrzymanie; dłuższa bezczynność (`idleMinutes`) ma pierwszeństwo i
  proponuje zakończenie; w pauzie, gdy w aplikacji coś się dzieje, proponuje wznowienie. Wznowienie liczy się jak aktywność (`time.resumed`
  w dzienniku), żeby pasek nie proponował pauzy zaraz po nim.
- Znacznik "Viewed" (lista kontaktów i nagłówek karty) to pochodna zdarzeń `VIEWED_MY_PROFILE` (bez pola w schemacie). Ręczne dodanie z karty
  wymaga potwierdzenia (`markViewedAction`, praktycznie nieodwracalne). Oglądanie bez znanej daty = data 2000-01-01 (`VIEWED_UNKNOWN_DATE`,
  `lib/viewed.ts`) z `dateUnknown = true`; wsteczne uzupełnienie z arkuszy: `scripts/backfill-viewed.ts` (wykonane na prod 2026-11-18).
  Lista kontaktów ma filtr `viewed=1` (pole wyboru „Viewed”, `parseFilters`/`buildWhere`/`filtersQuery`; kryterium: zdarzenie `VIEWED_MY_PROFILE`; spec 13.5).
- Możliwe duplikaty (`lib/duplicate-names.ts`): kontaktów nie rozróżnia nic poza `profileUrl`, więc po zmianie adresu w LinkedIn powstaje drugi. Filtr listy `dup=1`
  („Powtórzone imię i nazwisko”) i ostrzeżenie w imporcie z LinkedIn porównują imię i nazwisko tym samym `nameKey` (bez wielkości liter, spacji, znaków diakrytycznych,
  emoji i dopisku po przecinku lub `|`; min. dwa wyrazy). Filtr pokazuje grupy z co najmniej dwoma niezarchiwizowanymi (liczone z całej bazy, w pamięci);
  bez wybranej kolumny sortuje po kluczu, żeby grupa stała razem. Nic nie łączymy automatycznie; nie ma oznaczenia „to różne osoby”. Spec 13.7.
- Zmieniony adres profilu (`lib/candidate-absorb.ts`, `candidateMatches` / `mergeCandidateIntoContact` w `lib/candidates.ts`): poczekalnia pokazuje w ramce nad listą
  osoby, których `nameKey` ma już kontakt (też zarchiwizowany), z przyciskiem „To ta sama osoba” (potwierdzenie ze starym i nowym adresem): kontakt dostaje nowy adres,
  puste „Zajęcie” i włączone „Open to work” z wpisu, wyświetlenia bez powtórek (okno 36 h), a wpis znika; etap i archiwizacja bez zmian. Nic nie łączy się samo.
  To samo przejęcie wpisu robi zapis „Edytuj dane”, gdy w poczekalni jest wpis pod adresem kontaktu: decyduje sam adres, od razu przy zapisie (nie przy
  otwarciu poczekalni), bez potwierdzenia, porównania nazw i cofania. Tytuły przed imieniem („mgr”, „dr”) NIE są pomijane przez `nameKey`: taki kontakt nie pojawi się
  w ramce, dopóki nie poprawi się nazwy. Dane z poczekalni na kontakt przenosi się tylko przez ten moduł
  (inaczej wyświetlenia giną albo się dublują). Spec 13.8.
- Poprzednie adresy profilu (`ContactPreviousUrl`, `lib/contact-urls.ts`, spec 13.9): każda zmiana adresu („To ta sama osoba”, „Edytuj dane”) zapamiętuje stary
  (`changeProfileUrlTx`), a importy dalej trafiają nim do kontaktu. Kontaktu po adresie szukaj WYŁĄCZNIE przez `resolveContactIds` (aktualny przed poprzednim),
  a zajętość nowego adresu sprawdzaj `urlOwnerId` (aktualny i poprzednie; tej unikalności baza nie wymusza między tabelami). Gołe `prisma.contact` po `profileUrl`
  w nowym kodzie to błąd: zakłada duplikaty i gubi wyświetlenia z poczekalni. Import nigdy sam nie zmienia aktualnego adresu. Poprzedni adres da się usunąć na
  karcie (np. po błędnym połączeniu; `contact.previous_url_removed`); ręcznego dodawania nie ma. Dawne zmiany: `scripts/backfill-previous-urls.ts` (na sucho / `--apply`;
  z dziennika i kopii w `_backups/`). Skrypty jednorazowego importu arkuszy i kalendarza nie uwzględniają poprzednich adresów.
- Szczegóły funkcji są w `.claude/rules/` (kalendarz, statystyki i dashboard, powiadomienia i raport, dane z rozszerzenia, szkic BOM, LinkedIn)
  i ładują się przy pasujących plikach. Przed planowaniem zmian w którejś z nich przeczytaj odpowiedni plik.
- Sekcja „Filtry” na liście kontaktów (`<details>` w `app/contacts/page.tsx`) po zastosowaniu filtrów jest zwinięta (aktywne filtry widać jako plakietki
  w nagłówku), jeśli włączone jest ustawienie „Zwijaj sekcję „Filtry”…” (karta „Lista kontaktów” w „Ustawieniach”, `contacts.collapseFilters` w `AppSetting`,
  `getCollapseFilters`/`setCollapseFilters` w `lib/settings.ts`; brak wpisu = włączone; zmiana: wpis `settings.contacts_list`). Wyłączone = rozwinięta, gdy są filtry.
  Zwijanie robi `key` z filtrami (`filtersKey`) na `<details>`, bo sam `open` nie zwinie sekcji rozwiniętej ręcznie; ponowne „Filtruj” bez zmiany filtrów jej nie zwija.
  Nowy filtr listy dopisz też do `filtersKey`.
- Jeden wynik filtrowania otwiera od razu kartę kontaktu: formularz „Filtry” wysyła `open=1` i tylko z nim `app/contacts/page.tsx` przekierowuje (przy aktywnym
  filtrze). Nie dopisuj `open` do `filtersQuery`: „wróć do listy” na karcie odsyłałoby z powrotem na kartę.
- Sekcje „Przypomnienia” i „Historia” na karcie kontaktu są zwijane i domyślnie zwinięte (`CollapsibleCard` w `app/contacts/[id]/page.tsx`, natywny `<details>`
  bez zapamiętywania stanu; licznik zostaje w tytule). Nowe zwijane karty rób tym samym komponentem. Spec 13.11.
- Zdjęcia profilowe: kopia miniatury w bazie (`ProfilePhoto`, klucz = adres profilu), bo linki LinkedIn wygasają po ok. tygodniu; szczegóły w `.claude/rules/ingest.md`, spec 13.12.
- `cacheComponents` jest włączone: komponent serwerowy, który czyta „teraz” (`new Date()`), musi wcześniej wywołać `await connection()` (`next/server`), jeśli nie czeka
  już na zapytanie do bazy; inaczej Next.js w dev zgłasza „unstable value `new Date()` while prerendering” (tak jest w `TimeBar`, „Ustawieniach”, `lib/stats.ts`).
- Kontaktów nie usuwamy: błędny kontakt się archiwizuje. Powody archiwizacji to enum `ArchiveReason` z etykietami w `ARCHIVE_REASONS` (`lib/labels.ts`);
  nowy powód = migracja (`ALTER TYPE ... ADD VALUE`) + etykieta. `VIEWED_NO_RESPONSE` („Widział(a), ale bez reakcji”) wybiera się tylko ręcznie (nic nie
  archiwizuje z nim samo); Multiwybór podpowiada go przy filtrze `stale=1`, w innych widokach `NO_CONVERSATION`.
- Adresu e-mail raportu dziennego nie wpisywać do repozytorium ani dziennika.
- `_linkedin-probe/` to prawdziwe dane osobowe: nie commitować, nie wypisywać wartości; `LINKEDIN_CLIENT_ID`/`LINKEDIN_CLIENT_SECRET` tylko w `.env.local`.

## Środowiska

- Dev: Postgres w lokalnym Dockerze (`docker compose up -d db`).
- Prod: Prisma Postgres (`db.prisma.io`), połączenie z Vercela przez SSL; klucze w zmiennych środowiskowych Vercela.
  Migracje na produkcji stosuje się ręcznie (`prisma migrate deploy`) **przed** wdrożeniem kodu, który z nich korzysta
  (build na Vercelu ich nie uruchamia).
  Aplikacja łączy się przez pulę: `lib/prisma.ts` bierze `DATABASE_URL_POOLED` (zmienna integracji Prisma na Vercelu), a bez niej `DATABASE_URL`.
  Bezpośrednie połączenia (5 dostępnych) kończyły się przy wdrożeniu błędem P2037 „too many connections”. Zmiennych bazy na Vercelu nie edytuje się
  ręcznie (zarządza nimi integracja; podgląd też dostaje bazę produkcyjną). Migracje idą przez `DIRECT_URL`.

- Kopie zapasowe: dostawca (Prisma Starter) robi je co 3 h, retencja 7 dni; własny zrzut: `npm run backup` (`scripts/backup-db.ts`,
  `pg_dump` w kontenerze `li-crm-db`, do `_backups/`, rotacja 8; produkcja przez `BACKUP_DATABASE_URL`). Spec 2.1.

- Kopia produkcji do dev: `npm run db:pull-prod` (`scripts/pull-prod.ts`, `-- --yes` bez pytania). Robi kopię lokalnej bazy, zrzut produkcji
  (tylko odczyt, adres z `BACKUP_DATABASE_URL` lub `DIRECT_URL` z `.env.production.local`) i NADPISUJE lokalną bazę (`DROP SCHEMA public`);
  odmawia, gdy `DATABASE_URL` nie jest localhost. Lokalnie są wtedy prawdziwe dane osobowe: nie podpinaj kluczy `SYNC_API_KEY`/`INGEST_API_KEY`
  produkcji ani n8n do lokalnej aplikacji (kalendarz, Telegram). Spec 2.1.

## Zmienne środowiskowe

- `DATABASE_URL`, `DIRECT_URL`, na Vercelu też `DATABASE_URL_POOLED` (pula; patrz „Środowiska”)
- `AUTH_SECRET` (klucz podpisu sesji, min. 32 znaki) i `AUTH_PASSWORD_HASH` (skrót hasła z `npm run hash-password`).
  W produkcji bez nich aplikacja nic nie serwuje (503); lokalnie bez nich logowanie jest wyłączone
- `AUTH_RP_ID` i `AUTH_ORIGIN` (np. `li-crm.mydmb.pl` i `https://li-crm.mydmb.pl`): domena kluczy dostępu (Touch ID).
  Klucz jest przypięty do domeny; zmiana domeny wymaga ponownej rejestracji kluczy (hasło działa zawsze)
- `INGEST_API_KEY` – klucz (min. 24 znaki) endpointów `/api/ingest/*` przyjmujących dane z rozszerzenia przez n8n (`x-api-key`); na produkcji trzeba go ustawić na Vercelu
- `SYNC_API_KEY` – klucz (min. 24 znaki) endpointów `/api/sync/*` dla n8n; ta sama wartość w poświadczeniu Header Auth w n8n (`x-api-key`)
- `BOM_DRAFT_WEBHOOK_URL` i `BOM_DRAFT_API_KEY` – adres webhooka n8n (tajna ścieżka) i klucz `x-api-key` dla szkicu e-maila po umówieniu BOM; wartość klucza = poświadczenie n8n "Header Auth account | li-crm bom-draft". Bez adresu aplikacja nie woła n8n (lokalnie zostaw puste: wychodziłyby prawdziwe dane)
