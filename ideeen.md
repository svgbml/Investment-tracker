# Ideeën

Nieuwe ideeën voor de tracker, naast wat er al in staat (zie de functietabel in `README.md`). Elk idee houdt rekening met de regels in `AGENTS.md`: de basis werkt met alleen Trading 212, andere bronnen zijn optioneel en vallen zacht weg, geen scraping, binnen de gratis limieten van D1 en de Worker, en demodata voor elke nieuwe functie.

Per idee: wat het is, waarom, waar de gegevens vandaan komen, wat het kost aan D1 of externe aanroepen, en een ruwe inschatting van het werk (S = een middag, M = een paar dagen, L = een week of meer).

Bovenaan staan de vijf die het meest opleveren voor het minste werk.

## Eerst doen

### 1. Stortingen op het juiste moment
- **Wat:** stortingen en opnames met hun echte datum en tijd bewaren, niet alleen per week.
- **Waarom:** de grote grafiek (beleggingen plus vrij saldo) zet een storting van vóór het saldoverloop nu op de weekmeting of vlak vóór de aankoop die hem nodig had. Met de echte tijd staat de sprong precies goed, en de speldjes "storting" ook.
- **Gegevens:** `netDepositsNow` haalt `/api/v0/equity/history/transactions` al op (DEPOSIT, WITHDRAW, TRANSFER met tijd). De lijst kan in dezelfde ronde in kv, zonder extra aanroep.
- **Kosten:** één kv-regel, alleen geschreven als er iets nieuws is.
- **Werk:** S tot M. Site: `cashModel` in `03-model.js` gebruikt de stortingen als gebeurtenissen; `heroMarkers` zet het speldje op het echte tijdstip.

### 2. Vrij saldo door de tijd op Accountwaarde
- **Wat:** een lijn van je vrije saldo naast die van je beleggingen, met per maand het gemiddelde saldo.
- **Waarom:** het verloop wordt sinds v109 bijgehouden (`cashNow.hist`); nu is het alleen een onderdeel van de grote grafiek.
- **Gegevens:** `cashModel()` op de site. Met de rente uit de CSV-import ook: gemiddeld saldo tegenover ontvangen rente per maand.
- **Kosten:** geen.
- **Werk:** S.

### 3. Kalender met dagresultaten
- **Wat:** een jaarkalender met een vakje per handelsdag, gekleurd naar het dagrendement (zonder stortingen en aankopen), zoals een bijdragekalender.
- **Waarom:** in één beeld zie je drukke en rustige periodes, reeksen en uitschieters.
- **Gegevens:** `dailyReturns(TOTAL)`; bij aanwijzen de dag, het percentage en de grootste stijger en daler.
- **Kosten:** geen.
- **Werk:** S. Op de telefoon een strook per maand. Ook als tabel voor schermlezers (bestaande regel: elke grafiek ook als tabel).

### 4. Bereik meten in de grote grafiek
- **Wat:** sleep van punt A naar B en zie het verschil in euro en procent, met apart wat er gestort is en wat de markt deed (TWR over dat venster).
- **Waarom:** de vraag "hoeveel ging het sinds die dag op of neer?" kan nu alleen met hoofdrekenen.
- **Gegevens:** de punten van `heroSeries`, de stortingen (idee 1) en `dailyReturns`.
- **Kosten:** geen.
- **Werk:** M. Zoomen gebruikt al knijpen, Ctrl en scrollen en dubbelklikken; meten kan met slepen terwijl je Shift ingedrukt houdt, of met een knop "Meten".

### 5. Dalingsmelding voor de hele portefeuille
- **Wat:** een melding als je accountwaarde zonder stortingen X% onder het hoogste punt staat (eigen grens, 0 is uit), en een melding als dat punt weer gehaald is.
- **Waarom:** de dip-meldingen gaan nu per aandeel; voor het geheel is er niets.
- **Gegevens:** de reeks van TOTAAL plus het saldoverloop; berekend in de Worker bij de meting, via `alertOnce`.
- **Kosten:** geen extra reeksen lezen als het hoogste punt in `today_state` of een eigen kv-waarde wordt bijgehouden.
- **Werk:** S.

## Overzicht

### 6. Resultaatlijn als vergelijking
- Derde keuze naast "Maatstaf" en "Netto gestort": de lijn van accountwaarde min netto gestort, dus wat je verdiend hebt in euro.
- Gegevens uit `M.weeks` en het saldoverloop. **Werk:** S.

### 7. Dit jaar tegenover vorig jaar
- De lijn van dit jaar en die van vorig jaar over elkaar, beide als procent vanaf 1 januari (zonder stortingen).
- Gegevens: dagreeks van TOTAAL. **Werk:** S tot M.

### 8. Wie bewoog de lijn?
- Bij aanwijzen van een stuk van de grafiek de drie posities die het meest bijdroegen aan de beweging tussen twee punten.
- Gegevens: de reeksen per positie (`marketSeries`). Alleen op de computer en voor perioden tot 30 dagen, zodat het licht blijft. **Werk:** M.

## Bedrijven

### 9. Tijdlijn per positie
- Eén verticale tijdlijn op de bedrijfspagina: aankopen, verkopen, dividend, kwartaalcijfers, analistenwijzigingen, nieuws en je eigen notities, nieuwste bovenaan.
- Alle gegevens zijn er al; nu staan ze verspreid over losse tegels. **Werk:** M (desktop `bdSec` en telefoon `block`).

### 10. "Waarom beweegt dit vandaag?"
- Eén zin bovenaan de bedrijfspagina: beweging tegenover de markt en de sector, en of er in de laatste 24 uur nieuws, cijfers of een analistenwijziging was.
- Gegevens: dagverandering, maatstaf, sectorgegevens, nieuws. Geen nieuwe bron. **Werk:** S.

### 11. Wat als ik niet had verkocht
- Per verkochte positie: wat die stukken nu waard zouden zijn, tegenover wat je met het geld deed (of als vrij saldo).
- Gegevens: orders en koershistorie (`ext_prices`). Neutraal verwoorden, als terugblik, niet als oordeel. **Werk:** M.

### 12. Aangekondigde splitsingen en overnames
- Een melding en een regel in de agenda bij een aangekondigde aandelensplitsing, een overnamebod of een afsplitsing bij een aandeel dat je hebt.
- Gegevens: de splitsingskalender van FMP (binnen het dagbudget) of Finnhub, als optionele bron met reserve. Splitsingen worden nu pas achteraf verwerkt. **Werk:** M (wachtrij in `planMarket`, Worker-test met nagebootste antwoorden).

## Dividend

### 13. Dividend verhoogd of verlaagd
- Melding als het aangekondigde dividend per aandeel hoger of lager is dan het vorige, met het verschil in procent en in euro voor jouw aantal.
- Gegevens: `events.dividends` en `events.received`. **Werk:** S.

### 14. Uitkeringsratio en jaren dividendgroei
- Op de bedrijfspagina het deel van de winst dat wordt uitgekeerd en hoeveel jaar het dividend op rij steeg, als feitelijke kerncijfers.
- Gegevens: bestaande bedrijfscijfers (winst per aandeel) en dividendhistorie; zonder gegevens verdwijnt de regel. **Werk:** M.

## Analyse

### 15. Rendement per maand als tabel
- Een tabel met jaren als rijen en maanden als kolommen, elk vakje het maandrendement zonder stortingen, met het jaartotaal rechts.
- `monthResults()` bestaat al voor de rustige modus. **Werk:** S.

### 16. Rendement tegenover risico per positie
- Een spreidingsgrafiek: per positie het rendement sinds aankoop tegenover de beweeglijkheid, met de grootte van de stip naar het gewicht.
- Gegevens zijn er (`statsFor`, `companyRisk`). **Werk:** S tot M.

### 17. Stijl van je portefeuille
- Hoe je dagrendementen meebewegen met groei of waarde en met grote of kleine bedrijven, geschat met een regressie op een paar indexfondsen.
- Gegevens: dagkoersen van een handvol fondsen via de bestaande wachtrij voor marktgegevens. Pas na een paar maanden metingen betrouwbaar; tot die tijd uitleg in plaats van cijfers. **Werk:** M tot L.

## Meldingen

### 18. Melding via ntfy
- Naast web-push een optioneel tweede kanaal: ntfy (eigen onderwerp of eigen server), handig op apparaten waar web-push niet werkt.
- De gebruiker vult het onderwerp en eventueel een token zelf in. Via dezelfde `alertOnce`- en bundelregels. **Werk:** M, met een Worker-test.

### 19. Weekafsluiting als pushmelding
- Zaterdag na de weekmeting één melding: resultaat van de week zonder stortingen, de grootste stijger en daler, en wat er volgende week op de agenda staat.
- Er is al een weekoverzicht per e-mail; dit is de variant zonder e-mailsleutel. **Werk:** S.

## Nieuws

### 20. Week per aandeel in drie zinnen
- Per aandeel de drie belangrijkste koppen van de week, gekozen op aantal bronnen, toon en officiële status, zonder AI-dienst.
- Gegevens: het nieuwsarchief en de bundeling die er al is. **Werk:** S.

## Weergave

### 21. Grafiek als afbeelding opslaan
- De grote grafiek of een bedrijfsgrafiek als PNG of SVG downloaden, met of zonder bedragen (volgt "bedragen verbergen").
- **Werk:** S.

### 22. Schermmodus voor een tv of tweede scherm
- Volledig scherm zonder bediening, dat elke minuut wisselt tussen de grote grafiek, de warmtekaart en het nieuws. Groot lettertype, donker thema.
- **Werk:** S tot M.

## Onderhoud

### 23. Cloudflare-build op PR-takken
- Bij PR #23, #24, #26 en #27 faalt de check "Workers Builds" op de tak, terwijl hij op `main` slaagt en de tests lokaal slagen. Nakijken in het Cloudflare-dashboard (Workers → investment-tracker → Builds) wat er misgaat, bijvoorbeeld bij previews van takken die niet `main` zijn.
- **Werk:** S zodra de log bekend is.
- **Stand (v115):** via de GitHub API geeft de check alleen een link naar het build-log in het Cloudflare-dashboard, geen tekst. In dezelfde PR faalde ook de GitHub-check `check` (stylelint: een dubbele selector in `ontwerp.css`, opgelost in v115); de Cloudflare-build draait `node test/run.mjs && node test/contract.mjs` en die slagen lokaal. Wat Cloudflare zelf meldt, staat alleen in dat log.

### 24. Vaste demodata voor schermvergelijking
- De vergelijking van schermafbeeldingen tegenover `main` toont ook verschillen op pagina's die een PR niet raakt. Nagaan of de demo afhangt van de klok of van niet-vaste willekeur, en zo ja: een vaste datum en een vast startgetal in de demo, zodat alleen echte veranderingen opvallen.
- **Werk:** S tot M.
- **Stand (v115):** gedaan. De demo hing niet van de klok af (die stond al vast), wel van `Math.random`, de live koersen die elke seconde tikken, de rondleiding, en van een eindeloze lus in de toegankelijkheidsronde op Bedrijven. `tools/lib-browser.mjs` zet bij een vaste tijd ook de willekeur vast en live en de rondleiding uit, `tools/visual.mjs` wacht tot de pagina stilstaat, en de lus is weg. Twee runs van dezelfde code geven nu 24 van 24 gelijke afbeeldingen.

### 25. Test voor het saldoverloop
- Een test die willekeurige aankopen, verkopen en stortingen maakt en controleert dat de lijn van beleggingen plus vrij saldo bij een aan- of verkoop niet springt, dat het saldo nooit onder nul komt en dat stortingen wel als sprong zichtbaar zijn.
- **Werk:** S.
- **Stand (v115):** gedaan, in `tools/test-reken.mjs` (3 × 500 gevallen, draait in CI). De test vond een randgeval: een storting die de orders niet verklaren, kwam pas vóór de aankoop die het saldo meer dan € 0,50 onder nul bracht; een eerdere aankoop die het saldo net onder nul bracht, gaf een kleine sprong. `cashModel` zet zo'n storting nu vóór de eerste aankoop waarbij het saldo onder nul komt.

## Bronnen

- `README.md`: functietabel, gebruikt om dubbele ideeën te vermijden.
- `AGENTS.md`: regels voor bronnen, D1-limieten, meldingen (`alertOnce`), demodata en toegankelijkheid.
- `worker/src/index.js`: `netDepositsNow`, `cashOf`, `cashHistNext`, `planMarket`.
- `docs/js/03-model.js` en `docs/js/04-grafieken.js`: `cashModel`, `dailyReturns`, `heroSeries`, `heroMarkers`.
- Trading 212 Public API, transactiegeschiedenis: https://t212public-api-docs.redoc.ly/
- ntfy-documentatie (berichten versturen): https://docs.ntfy.sh/publish/
- Financial Modeling Prep, API-documentatie (onder meer de splitsingskalender): https://site.financialmodelingprep.com/developer/docs
- De check runs van PR #23, #24, #26 en #27 via de GitHub API (idee 23).
