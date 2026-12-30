---
paths:
  - "lib/ingest*.ts"
  - "lib/candidates.ts"
  - "lib/contacts*.ts"
  - "lib/profile-url.ts"
  - "app/api/ingest/**"
  - "app/inbox/**"
  - "app/contacts/**"
---

# Dane z rozszerzenia i poczekalnia

- Dane z rozszerzenia wchodzą przez `/api/ingest/*` (`lib/ingest-core.ts`, `lib/ingest.ts`): aplikacja normalizuje adres profilu, zapisuje poczekalnię,
  uzupełnia kontakty i zdarzenia, składa raport dla Telegrama; n8n tylko przekazuje i wysyła. Wpisy dziennika ze źródłem `SYNC`, nie `UI`; wpisy `ingest.*` liczą się jednak jako aktywność dla paska czasu pracy (`lib/time-assist.ts`), bo powstają tylko przy przeglądaniu LinkedIn.
  Profil ze strony `/in/` (`content6.js`, `source = profile_page`): `/api/ingest/profile`; nowa osoba też idzie przez poczekalnię (`source = PROFILE`, z lokalizacją w `Candidate.location`; już czekająca zachowuje źródło; odrzucona WRACA do oczekujących, tylko w tym imporcie: `reviveRejected`). Znanemu kontaktowi uzupełnia tylko puste pola, "Open to work" ustawia wg odczytu w obie strony (`PRAWDA`/`false`; brak pola = bez zmiany; spec 13.2). Żaden import z rozszerzenia nie zakłada sam kontaktu.
  Miniatura zdjęcia (z profilu 200 px, z list 100 px przez `saveListPhotos`, tylko gdy pod adresem nie ma zdjęcia; poczekalnia serwuje `app/inbox/[id]/photo`; lista kontaktów pokazuje je z trasy kontaktu, daty przez `contactPhotoDates`; pole `photo` = `data:image/jpeg;base64,…`, JPEG do 100 kB, błędne pomijane) leży w `ProfilePhoto` pod ADRESEM profilu
  (`lib/profile-photo.ts`), bez relacji z kontaktem ani poczekalnią, więc „Dodaj” i „To ta sama osoba” niczego nie przenoszą; kontakt szuka pod aktualnym, potem
  poprzednimi adresami (`findContactPhoto`). Brak zdjęcia w imporcie niczego nie usuwa; odrzucenie w poczekalni usuwa. Serwuje `app/contacts/[id]/photo` (za logowaniem). Spec 13.12.
  Popup "People you may know" (`content4.js`, `source = people_you_may_know`): `/api/ingest/people-you-may-know`; nowe osoby NIE są kontaktami, trafiają do
  poczekalni (`Candidate`, `lib/candidates.ts`, strona `/inbox`), skąd użytkownik dodaje wybranych jako kontakty (`source = PYMK`) albo odrzuca (odrzuceni nie wracają).
  „More profiles” (`content7.js`, `source = more_profiles`): `/api/ingest/more-profiles`, ten sam przebieg i poczekalnia (`source = MORE_PROFILES`; spec 13.3a); „Open to work” po `alt` zdjęcia jak w PYMK (rozszerzenie od 2.6.9; wcześniej `content7.js` go nie wysyłał). W n8n (`li-contact-data`) czwarta gałąź po `body.source`.
  Wyniki wyszukiwania (`content2.js`, `source = search_results`): `/api/ingest/search-results` (`source = SEARCH`, z lokalizacją, którą dostaje też znany kontakt z pustym polem);
  sugestie zaproszeń (`content5.js`, `source = invitation_suggestions`): `/api/ingest/invitation-suggestions` (`source = SUGGESTIONS`). Ten sam przebieg co PYMK
  (`ingestPymk`, nazwy w `PEOPLE_LISTS`), bez straży imienia. Spec 13.3b.
  Lista oglądających też idzie przez poczekalnię (wpis `source = VIEWERS` + `CandidateView`, po dodaniu kontaktu stają się zdarzeniami `VIEWED_MY_PROFILE`; spec 13.1).
  Straż imienia (`nameMatchesProfile` w `lib/ingest-core.ts`: żaden człon imienia w slugu adresu → nowej osoby nie zapisujemy) działa TYLKO przy liście oglądających
  (dawny błąd `content3.js` brał imię z innej karty). Import profilu jej nie ma: imię bierze z tytułu strony tego profilu, a adres bywa skrótem bez imienia
  (np. `/in/paukuz90/`); PYMK i More profiles też nie (imię z tej samej karty). Nie dokładaj jej do importów, które biorą imię z samego profilu.
  "Open to work" znanym kontaktom ustawiamy wg odczytu w obie strony we wszystkich trzech importach (`syncOpenToWork` w `lib/ingest.ts`; brak pola = bez zmiany). Kontaktów nie usuwamy: błędny kontakt się archiwizuje. Adres profilu da się poprawić w „Edytuj dane” (`updateDetailsAction`: `normalizeProfileUrl`, błąd przy niepoprawnym i przy zajętym przez inny kontakt, bo `profileUrl` jest unikalny; przy zajętym komunikat ma link do kontaktu, który go ma: parametr URL `taken`). Lista kontaktów filtruje po źródle i dacie dodania i sortuje po "Dodano" (spec 13.5); filtr to parametry URL, nowe filtry dopisuj w `parseFilters`/`buildWhere`/`filtersQuery`. Kontakt założony inną drogą czyści swój wpis w poczekalni (`dropCandidates`; w imporcie oglądających PRZED dopisaniem wyświetleń z importu, żeby kontrola powtórek je widziała). Zmiana i poprzednie adresy profilu: CLAUDE.md, spec 13.8 i 13.9; importy szukają kontaktów przez `knownContacts` (`lib/ingest.ts`), a przy dwóch adresach tej samej osoby w jednej paczce pola bierze się spod aktualnego (`onePerContact`). Spec 13.3 i 13.4.
  Dziennik masowych importów (oglądający i listy osób) mówi, kogo dotyczy zmiana (`logPeople` w `lib/ingest.ts`, treść `contactChangeText` w `lib/ingest-core.ts`):
  jeden wpis `ingest.contact_updated` na zmieniony kontakt (z `contactId`; wyświetlenie, zajęcie, „Open to work” razem, zamiast osobnego `contact.open_to_work`) i `ingest.candidate_queued`
  na nową osobę w poczekalni; osoby bez zmian, już czekające i odrzucone zostają tylko w liczbach wpisu zbiorczego. Telegram zawiera jak dotąd liczby i do 10 nowych nazwisk.
