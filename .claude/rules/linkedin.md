---
paths:
  - "scripts/*linkedin*.ts"
---

# LinkedIn: API i eksport danych

- Badanie LinkedIn Member Data Portability API (3rd Party): `scripts/linkedin-probe.ts` (`npm run linkedin:probe`, spec 13.6), tylko sonda, nic nie trafia do bazy.
  Wyniki z prawdziwymi danymi osobowymi są w `_linkedin-probe/` (w .gitignore, nie commitować); `LINKEDIN_CLIENT_ID`/`LINKEDIN_CLIENT_SECRET` tylko w `.env.local`.
  `npm run linkedin:compare` (`scripts/linkedin-compare-export.ts`, spec 13.6a) porównuje eksport CSV z LinkedIn z lokalną bazą: tylko odczyt, odmawia poza localhostem, wypisuje same liczby.
  `scripts/import-linkedin-export.ts` (na sucho domyślnie, `--apply` wykonuje, powtarzalny) uzupełnia bazę z eksportu CSV albo, z `--api`, ze snapshotów `CONNECTIONS`/`INVITATIONS` z sondy (usuwa powtórzone rekordy, pusty snapshot = błąd); kontakty z obu mają `Source = LINKEDIN_EXPORT` („Eksport z LinkedIn”), osobno od `IMPORT` (arkusze). Zdarzenia zaproszenia dla osób bez zaproszenia dostają `dateUnknown`. W dzienniku: wpis na każdą zmienioną osobę (`import.linkedin_contact`, z `contactId`, w transakcji tej osoby; treść z `importedPersonText`, bez treści zaproszenia i wartości e-maila) oraz jedno podsumowanie `import.linkedin_export`.
- Procedura ręcznego importu z API na produkcji: `npm run linkedin:probe -- snapshot CONNECTIONS INVITATIONS` (domeny jawnie; `CONTACTS` nie pobieramy)
  → `npm run backup` z `BACKUP_DATABASE_URL` → skrypt importu `--api` na sucho z `DATABASE_URL`/`DIRECT_URL` produkcji (adresów nie wypisywać)
  → po zgodzie `--apply` → ponownie na sucho (powinno być 0). `--apply` to flaga skryptu importu, nie sondy (sonda uzna ją za nazwę domeny: błąd 400).
  Po imporcie podać użytkownikowi, kogo i co zmienił (z wpisów `import.linkedin_contact`).
  Osobę rozpoznajemy po aktualnym albo poprzednim adresie profilu (`ContactPreviousUrl`; rekordy pod oboma łączy `mergeByContact`). Po zmianie adresu, której aplikacja
  nie zna, import nadal założy drugi kontakt. Skrypt (także na sucho) wypisuje wszystkie nowe kontakty z adresami i „PODOBNY w bazie” (`similarNames`: pomija tytuły,
  łapie dopiski; także archiwum); niczego nie blokuje ani nie łączy. Listę nowych (a zwłaszcza ostrzeżenia) pokazać użytkownikowi przed `--apply`. Brak ostrzeżenia
  nie wyklucza duplikatu. Rozwiązanie: pełna historia na kontakcie z aktualnym adresem, stary zarchiwizowany (nie usuwamy).
