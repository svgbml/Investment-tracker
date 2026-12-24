# Investeringstracker zonder Google Sheets (Cloudflare Worker)

Deze Worker doet hetzelfde als het Apps Script, maar zonder Google Sheet:

- elke 10 minuten op werkdagen, de hele dag (Amsterdamse tijd), je posities ophalen uit de Trading 212 API;
- per uur en per dag open, slot, laagste, hoogste en gemiddelde waarde bewaren;
- metingen per 10 minuten na 3 dagen verwijderen (pas nadat ze per uur zijn samengevat);
- elke zaterdag rond 09:00 een weeksnapshot: accountwaarde, netto stortingen, cash en kostprijs;
- de gegevens via `/api/data` aan de website leveren, alleen met je toegangscode.

De gegevens staan in een eigen Cloudflare D1-database. Het gratis abonnement staat 5 miljoen gelezen en 100.000 geschreven rijen per dag (UTC) toe (heb je Workers Paid, zet dan bij Koppelingen de schakelaar voor het betaalde plan aan; de tracker houdt dan eigen, ruimere grenzen aan, zie `CF_PLANS` in `src/kern.js`); D1 telt elke rij die een query doorloopt. De Worker leest daarom via indexen en bewaart wat zelden verandert (marktgegevens, databasegrootte), en telt het werkelijke gebruik mee (`cf_usage` in `kv`), zichtbaar bij Instellingen > Koppelingen. Je Trading 212-sleutel en je toegangscode staan als geheimen bij Cloudflare, niet in deze repository.

## Installeren

De makkelijkste weg is de knop *Deploy to Cloudflare* in de [hoofd-README](../README.md#zelf-installeren). Met de hand gaat het zo:

1. **Account:** maak een gratis account aan op [dash.cloudflare.com](https://dash.cloudflare.com).
2. **Database:** ga naar *Storage & databases → D1* en maak een database met de naam `investment-tracker`. Zet het **Database ID** in [`wrangler.toml`](wrangler.toml) bij `database_id` (het ID is niet geheim). De tabellen maakt de Worker zelf aan.
3. **Worker koppelen aan GitHub:** ga naar *Workers & Pages → Create → Import a repository*, kies je kopie van deze repository en zet de *root directory* op `worker`. Cloudflare bouwt en publiceert de Worker bij elke push.
4. **Toegangscode:** open de Worker, ga naar *Settings → Variables and Secrets* en voeg `WEB_TOKEN` toe als type *Secret* (niet onder *Build*). Dat is het enige geheim dat bij Cloudflare moet staan.
5. **Website:** open de website, vul bij *Instellingen* het adres van de Worker (eindigt op `/api/data`) en je `WEB_TOKEN` in, en vul daarna onder *Koppelingen en functies* je Trading 212-sleutel in.

Sleutels die je via de website invult, bewaart de Worker in de tabel `kv` van je eigen database en stuurt hij nooit terug, behalve de Finnhub-sleutel aan je ingelogde site als je de snelle modus van een Amerikaans aandeel aanzet (`/api/quotes?fast=`, ook voor een Amerikaans aandeel op je volglijst) of live koersen aan hebt (`/api/quotes?us=1`). Liever bij Cloudflare? Zet ze daar als *Secret* met dezelfde naam (`T212_KEY`, `T212_SECRET`, `FMP_KEY`, `FINNHUB_KEY`, `SEC_CONTACT`); die gaan altijd voor. Let op: een nieuw geheim bij Cloudflare wordt bij een Worker die vanuit GitHub wordt gebouwd pas actief bij de volgende build.

## Handige adressen

Alle adressen vragen je toegangscode, als `?token=…` of als header `Authorization: Bearer …`.

| Wat | Methode en adres |
|---|---|
| Gegevens voor de website, in delen met vingerafdruk (ETag): `core` (posities, weken), `extra` (markt, onderzoek, koersen) en `series` (metingen, per 10 minuten met waarde en aantal stuks, zodat aan- en verkopen niet als koersbeweging tellen). Met `If-None-Match` geeft de Worker 304 als er niets veranderd is. `part=core&split=1` laat de metingen weg; `part=series&since=<ms>` geeft alleen metingen na dat moment (de site bewaart de rest in IndexedDB). Zonder `part` alles samen. De toegangscode gaat in de kop `Authorization: Bearer …` | `GET /api/data?part=core&split=1` / `?part=extra` / `?part=series&since=…` |
| Status: laatste meting, mislukte metingen op rij, gezondheid van de bronnen, budgetten per bron en de geschatte grootte van de database | `GET /api/status` |
| Bronnenpagina: tijdlijn per bron (30 dagen ok/limiet/fout), wanneer een bron weer wordt geprobeerd, budget per bron, databaseruimte, geweigerde waarden, splitsingen en naamswijzigingen, en de reservekopieën in R2 | `GET /api/health` |
| Sleutel testen met één proefvraag aan de bron, zonder op te slaan; zonder `value` test de Worker de sleutel die er al staat. Het antwoord bevat nooit de sleutel zelf | `POST /api/keytest` met `{"name": "FINNHUB_KEY", "value": "…"}` |
| Reservekopieën in R2: lijst, of een voorbeeld van één kopie (zet niets terug); `POST` maakt nu een kopie | `GET /api/r2`, `GET /api/r2?preview=dag/2026-11-18.json`, `POST /api/r2` |
| Gegevens voor de website, in delen met vingerafdruk (ETag): `core` (posities, weken), `extra` (markt, onderzoek, koersen, agenda, orders, peildatum) en `series` (metingen, per 10 minuten met waarde en aantal stuks, zodat aan- en verkopen niet als koersbeweging tellen). Met `If-None-Match` geeft de Worker 304 als er niets veranderd is. `part=core&split=1` laat de metingen weg; `part=series&since=<ms>` geeft alleen metingen na dat moment (de site bewaart de rest in IndexedDB). Zonder `part` alles samen. De toegangscode gaat in de kop `Authorization: Bearer …` | `GET /api/data?part=core&split=1` / `?part=extra` / `?part=series&since=…` |
| Onderzoek van één aandeel (koersdoelen, profiel, meningen van analisten en de cijfers), voor een bedrijfspagina: veel kleiner dan het hele `extra`-deel. Ook met ETag en 304 | `GET /api/data?part=research&tk=AAPL` |
| Status: laatste meting, mislukte metingen op rij, gezondheid van de bronnen | `GET /api/status` |
| Reservekopie (zonder sleutels of toegangscodes), per tabel in pagina's van 2000 rijen; zonder `table` het overzicht | `GET /api/backup?table=weeks&offset=0` |
| Reservekopie terugzetten, per pagina; `done: true` bij de laatste pagina bouwt de gegevens opnieuw op | `POST /api/restore` met `{"table": "weeks", "rows": [[…]], "done": false}` |
| Bedrijf zoeken op naam of symbool (SEC-lijst, ETF's, ruim 1.300 vaste noteringen buiten de VS uit `src/bedrijven.js`, bij weinig treffers de instrumentenlijst van Trading 212 en daarna Finnhub of Twelve Data), tot 30 resultaten | `GET /api/search?q=apple` |
| Ouder nieuws uit het archief (tot een jaar terug, per aandeel of alles, nieuwste eerst) | `GET /api/news?before=<ms>&tk=AAPL&limit=40` |
| Order plaatsen (alleen als *Kopen en verkopen* aanstaat): markt of limiet, met eigen id tegen dubbel versturen; de Worker controleert je grens per order en per dag en of je genoeg stuks hebt om te verkopen. Bij verkopen vraagt de Worker eerst je positie van dit moment op bij Trading 212: met `fraction` (0–1) verkoop je dat deel van wat je nu echt hebt, met `valueEur` (alleen marktorders) zoveel stuks als dat bedrag nu waard is, nooit meer dan je hebt | `POST /api/trade/order` met `{"side": "BUY" \| "SELL", "type": "market" \| "limit", "ticker": "AAPL_US_EQ", "quantity": 0.5, "fraction": 1, "valueEur": 130, "limitPrice": 210, "validity": "DAY" \| "GTC", "estEur": 100, "clientId": "…"}` |
| Openstaande orders, de laatste orders via de app en je gebruik van vandaag | `GET /api/trade/orders` |
| Openstaande order annuleren | `POST /api/trade/cancel` met `{"id": 123}` |
| Instrument van Trading 212 zoeken (voor aandelen die je nog niet hebt) | `GET /api/trade/instruments?q=nvda` |
| Nu controleren: je positie (aantal, waarde in euro, koers) en je vrije saldo van dit moment bij Trading 212, zonder op te slaan; zonder `tk` alleen het saldo | `GET /api/live?tk=AAPL` |
| Live koersen: alle posities van dit moment bij Trading 212 (koers, aantal, waarde in euro), niets opgeslagen, 2 seconden in het geheugen; bij een limiet de vorige stand met `stale: true`. Met `fast` ook het Amerikaanse symbool en de Finnhub-sleutel voor de snelle modus (alleen dollaraandelen op een Amerikaanse beurs). Met `us=1` de Finnhub-sleutel en de Amerikaanse symbolen van alle posities, zodat de site ze per trade volgt | `GET /api/quotes`, `GET /api/quotes?fast=AAPL`, `GET /api/quotes?us=1` |
| Koersen van de volglijst: voor hooguit 15 symbolen die op je volglijst staan de koers en de verandering van vandaag bij Finnhub, een minuut in het geheugen en niets in de database; de site vraagt dit elke minuut zolang Bedrijven open is en de Amerikaanse beurs open is. Zonder Finnhub-sleutel een lege lijst met uitleg | `GET /api/watchquotes?syms=AAPL,KO` |
| Uurregels uit R2: een maand uurregels die ouder zijn dan 60 dagen (de Worker zet ze daar vóór het opruimen), met `tk` alleen die ticker. Zonder R2-binding `on: false` | `GET /api/uren?maand=2026-07&tk=TOTAAL` |
| Fout op de website melden (de site doet dit zelf; hoogstens 30 bewaard, zonder bedragen) | `POST /api/log` met `{"msg": "…", "src": "js/16-analyse.js", "line": 12, "ver": "v41"}` |
| Nu een meting doen (test) | `POST /api/run` |
| Nu een weeksnapshot maken | `POST /api/snapshot` |
| Openstaande opname invoeren | `POST /api/pending` met `{"amount": 154.65}` |
| Openstaande opnames bekijken / wissen | `GET` / `DELETE /api/pending` |
| Agenda nu bijwerken (dividenden, kwartaalcijfers) | `POST /api/events` |
| Orders (aan- en verkopen) nu ophalen | `POST /api/orders` |
| Samenstelling van de indexfondsen nu ophalen / zelf toevoegen | `POST /api/etf` / `POST /api/etf-upload` met `{"key": "SP500" of "NDX", "csv": "…"}` |
| Inloggen op een nieuw apparaat met de Trading 212-sleutel en -secret die al in de Worker staan; geeft alleen een eigen code voor dat apparaat terug, nooit de toegangscode zelf (ook in het veld `token` voor oudere versies van de site) (zonder toegangscode, max. 10 mislukte pogingen per uur) | `POST /api/login` |
| Instellingen van de site (streefverdeling, inleg, doelen `goals`, volglijst, koersalarmen `priceAlerts`, herinnering inleg `depositReminder`, notities bij aankopen `notes`, andere rekeningen `accounts`, meldingsregels `alerts` met stille uren `quietFrom`/`quietTo` en dagbundel `digest`/`digestHour`) | `GET` / `POST /api/settings` |
| Status van koppelingen en functies, met `health`: welke bron tijdelijk uit staat en welke reserve het werk doet | `GET /api/features` (alleen waar een sleutel staat, nooit de sleutel zelf) |
| Meldingen: openbare sleutel en regels, apparaat aan- of afmelden, testmelding | `GET /api/push/key`, `POST /api/push/subscribe` met `{"sub": …}`, `POST /api/push/unsubscribe`, `POST /api/push/test` |
| Weekmail nu als test sturen (optioneel, Resend) | `POST /api/mail/test` |
| Deel-link (alleen lezen) maken, vernieuwen, met of zonder bedragen, einddatum (`days`, 0 = geen), uitzetten | `GET` / `POST /api/share` met `{"action": "on" \| "rotate" \| "off" \| "update", "amounts": false, "days": 30}` |
| Meldingen: logboek van wat er verstuurd is, wat er in de wachtrij staat (stille uren of dagbundel) en de huidige regels | `GET /api/alerts` |
| Logboek van je tracker: sleutelwijzigingen, inlogpogingen, orders, links en apparaatcodes (nooit de waarden zelf) | `GET /api/audit` |
| Apparaten met toegang: lijst, een eigen code voor dit apparaat maken | `GET` / `POST /api/sessions` met `{"label": "Mac", "days": 0}` (de code komt één keer terug en wordt alleen als SHA-256 bewaard) |
| Links en apparaatcodes intrekken | `POST /api/revoke` met `{"links": true, "devices": true}` |
| Vergelijken met de deel-link van iemand anders; geeft alleen percentages terug en bewaart de link niet | `POST /api/friend` met `{"url": "https://…/share/<token>"}` |
| Gedeelde weergave (zonder toegangscode, met geheime link) | `GET /share/<token>` |
| Geschiedenis uit een Trading 212-export inlezen (de site leest de CSV) | `POST /api/import-csv` met `{"orders": […], "dividends": […]}` |
| Sleutel opslaan of wissen | `POST /api/keys` met `{"name": "FINNHUB_KEY", "value": "…"}` (lege waarde wist) |
| Functie aan/uit | `POST /api/features` met `{"features": {"fx": true, "inflation": true, "sec": true, "etfAuto": true, "indices": true, "weeklyMail": false}}` (`weeklyMail` staat standaard uit) |
| Agenda-link (iCal) maken, vernieuwen of uitzetten | `POST /api/calendar` met `{}`, `{"rotate": true}` of `{"off": true}` |
| Agenda als iCal-bestand (zonder toegangscode, met geheime link) | `GET /cal/<token>.ics` |
| Sector- en vergelijkingsgegevens: taken klaarzetten en afwerken | `POST /api/market?plan=1&steps=3` (zonder `plan` alleen afwerken) |
| Eenmalig gegevens uit de sheet overnemen | `POST /api/import` met `{"url": "<Apps Script /exec-adres>", "token": "<code van de sheet>"}` |
| Losse deel-links naar één onderdeel: tonen, maken of intrekken | `GET /api/deel`, `POST /api/deel` met `{"soort": "bedrijf", "id": "AAPL", "result": false, "days": 30}` of `{"weg": "<code>"}` |
| Geschiedenis (CSV) bij Trading 212 aanvragen en ophalen | `POST /api/t212-csv` met `{"jaar": 2026}`, daarna `GET /api/t212-csv` |
| Ontbrekende meetdagen en correcties | `GET /api/dagen`, `POST /api/dagen` met `{"actie": "vullen"}`, `verbeteren`, `uitsluiten` of `terug` |
| Jaararchief en herstelproef (R2) | `GET /api/jaararchief`, `GET /api/jaararchief?jaar=2026`, `POST /api/herstelproef` |
| Apparaat koppelen met een eenmalige QR-code | `POST /api/koppel/nieuw` met `{"soort": "vol"}` (of `lees`, `kort`); openbaar: `POST /api/koppel` met `{"code": "…"}` |
| Codes met alleen leesrechten tonen, maken en intrekken | `GET /api/apparaten`, `POST /api/apparaten`; `POST /api/apparaten/sleutel` kijkt of de Trading 212-sleutel orders mag plaatsen |
| Meekijken met een leescode, en een paar getallen voor een widget (stand, met in `rekening` de posities plus het vrije saldo, altijd de 3 hoogste in `stijgers` en de 3 laagste in `dalers`, de laatste dagbeweging van de S&P 500 in `sp` (`pct` en `dag`), voor de heatmap de 12 grootste posities in `posities` (ticker, deel van het geheel, vandaag; geen bedragen), het resultaat per handelsdag zonder geldstromen in `dagen` (de laatste 65, met vandaag), de uitkeringen van deze maand in `maand` (`maand`, `lijst` met `tk`, `dag` en `eur`, `totaal`; zonder bedragen `null`), de groei sinds 1 januari zonder stortingen in `jaar` (`jaar`, `pct`, de S&P 500 in `sp`), de afstand tot de hoogste stand in `top` (`pct`, `dag`), de verdeling over sectoren en landen in `spreiding` (alleen delen) en het nieuwste bericht over een positie in `nieuws` (`tk`, `t`, `kop`, `bron`), volgend dividend, de lijn van de week zonder stortingen en aankopen als SVG-pad `pad` en `vlak` met de kleur van vandaag in `kleur`, dezelfde lijn als vorm van 0 tot 100 in `reeks` (hoogstens 60 punten, nooit bedragen) en het volgende dividend in delen in `div`: `tk`, `dag`, `dagen` en `eur`, dat zonder bedragen `null` is) | `GET /api/lees`, `GET /api/kort` |
| Samenstelling van een eigen fonds bewaren of weghalen | `POST /api/fonds` met `{ tk, naam, count, rows: [[ticker, naam, sector, gewicht, land]] }` of `{ tk, weg: true }` |
| Meldingen per apparaat en kanaal, dempen en een test naar Discord (`?site=` onthoudt het adres van je site voor links, alleen uit `ALLOWED_ORIGIN`) | `GET /api/kanalen`, `POST /api/kanalen`, `POST /api/kanalen/test`; openbaar, met de code uit een melding: `POST /api/stil` |
| Zoeken in het nieuwsarchief en eigen RSS-bronnen | `GET /api/news/zoek?q=&tk=&dagen=`, `POST /api/rss` met `{"url": "…"}` of `{"del": "<id>"}` |
| Noodrem voor orders | `GET /api/trade/stop`, `POST /api/trade/stop` met `{"on": true}`; uit met `{"on": false, "bevestig": "AANZETTEN"}` |
| Extra gegevens over één bedrijf en beursgangen | `GET /api/bronnen?deel=wiki&sym=…&naam=…` (ook `fda`, `opdrachten`, `10k`, `ipo`) |
| Dividendcijfers bij de SEC ophalen | `POST /api/dividend` |

Voorbeeld in PowerShell:

```powershell
$h = @{ Authorization = "Bearer JOUW_WEB_TOKEN" }
Invoke-RestMethod -Method Post -Headers $h -Uri "https://investment-tracker.JOUWNAAM.workers.dev/api/run"
```

## Agenda: dividenden en kwartaalcijfers

Eén keer per dag (05:17 UTC, tweede cron in `wrangler.toml`) haalt de Worker:

- je ontvangen dividenden uit Trading 212 (`/api/v0/equity/history/dividends`);
- als `FMP_KEY` is ingesteld: per aandeel (fondsen overgeslagen) de volgende datum van kwartaalcijfers met de verwachte winst per aandeel, de vorige cijfers, en aangekondigde dividenden (`/stable/earnings` en `/stable/dividends` van FMP). Dat zijn 2 verzoeken per aandeel; het gratis abonnement staat 250 verzoeken per dag toe.

De website rekent daaruit een verwacht volgend dividend (zelfde tussenpoos als je eerdere uitkeringen, bedrag geschaald naar je huidige aantal). Tickers die bij FMP anders heten staan in `SYMBOL_MAP` in `src/index.js` (bijvoorbeeld `FB` → `META`).

Sleutel toevoegen: maak een gratis account bij FMP, kopieer je API-sleutel uit het dashboard en voeg hem in Cloudflare toe als *Secret* met de naam `FMP_KEY` (*Settings → Variables and Secrets*, type Secret, niet onder Build). Bijwerken zonder te wachten: `POST /api/events`. Let op: bij een Worker die vanuit GitHub wordt gebouwd, wordt een nieuw geheim pas actief bij de volgende build (of als je in *Deployments* de versie met het geheim uitrolt).

## Sector en vergelijkbare bedrijven

Na de agenda zet de Worker elke ochtend taken klaar die hij buiten de handelsuren (08:00–22:30) (per 10 minuten maximaal 30 verzoeken) afwerkt:

- per aandeel het profiel bij FMP (sector, branche, beurswaarde, beta, jaarbereik, koers) en, één keer per week, tot 5 vergelijkbare bedrijven met hun profiel;
- de gemiddelde koersverandering per sector en per branche (eerste keer 20 handelsdagen terug, daarna 1 per dag);
- koershistorie van een jaar voor aandelen waar het gratis abonnement die geeft; voor de rest bouwt de Worker die dag voor dag op uit het profiel.

Gegevens staan in de tabellen `ext_profile`, `ext_peers`, `ext_prices` en `ext_perf` (maakt de Worker zelf aan). Alle FMP-verzoeken samen blijven onder 230 per dag (`fmp_calls` in de tabel `kv`).

## Controle van je cijfers

Na de eerste meting vanaf 8 uur controleert de Worker één keer per dag (kv `controle`) of je rekening sluit, of onderdelen stilstaan en of koersen afwijken van een tweede bron. Meldingen `stil`, `stilweer` en `rek` vallen onder *Storingen van je tracker*. `GET /api/status` geeft de uitkomst, met de geschreven rijen per tabel en per soort kv-sleutel.

## Orders, valuta, peildatum en fondssamenstelling

- **Orders:** buiten de handelsuren (08:00–22:30) haalt de Worker één keer per dag de uitgevoerde orders op (de eerste keer de hele geschiedenis, daarna de nieuwste 100). Verandert tussendoor een aantal stukken, dan haalt hij ze meteen op. Per order: aantal, prijs, wisselkoers, bedrag, gerealiseerd resultaat en kosten (tabel `orders`).
- **Valuta-effect:** bij elke meting bewaart de Worker per positie de gemiddelde aankoopprijs, de valuta en het valuta-effect (`fxImpact`) van Trading 212 (`pos_extra` in `kv`).
- **Verloop van het vrije saldo:** bij elke meting komt het saldo in `cash_now.hist` (`[tijd in ms, saldo]`) als het minstens € 1 veranderde, hoogstens 1000 punten en 400 dagen. De site telt het op bij de grote grafiek (beleggingen plus vrij saldo). Geen extra schrijfacties: het staat in dezelfde kv-regel als het saldo.
- **Stortingen met tijdstip:** de weekmeting haalt de hele transactiegeschiedenis al op voor netto gestort; de stortingen, opnames en overboekingen daaruit komen als `[tijd in ms, bedrag]` in kv `deposits` (hoogstens 1000). Elke meting (en de dagelijkse ordersynchronisatie) bekijkt de nieuwste 50 (één extra aanroep); staat er een nieuwe bij, dan rekent de Worker netto gestort opnieuw uit (kv `net_dep`, voor de site `cashNow.dep`). Alleen geschreven als er iets veranderde. De site zet daarmee de sprong en het speldje van een storting op het goede moment; ze staan in `ext2.deposits`.
- **Daling van de hele portefeuille:** bij elke meting rekent de Worker de winst in euro uit (beleggingen plus vrij saldo min de som van kv `deposits`) en houdt de top bij in `cash_now.dd` (dezelfde kv-regel als het saldo, dus geen extra schrijfactie). Een storting die pas later in `deposits` komt met een tijd vóór de top, verlaagt de top evenveel. Melding vanaf `alerts.pfDip` procent (standaard 10, 0 is uit), één keer per top, en een herstelmelding als de top weer is bereikt.
- **Agenda in porties:** per ronde hoogstens 26 verzoeken voor kwartaalcijfers en dividend, het langst niet bijgewerkte aandeel eerst. De rest volgt in de rondes erna, buiten de handelsuren (kv `events_meer`).
- **Dividend verhoogd of verlaagd, splitsingen en overnamebiedingen:** bij de dagelijkse agenda vergelijkt de Worker een aangekondigd dividend met de vorige uitkering bij FMP (zelfde frequentie; vanaf 1% verschil komen `prevPerShare`, `chgPct` en `chgEur` mee in `events.dividends`). Eén extra FMP-verzoek (`/splits-calendar`, 75 dagen vooruit) geeft `events.splits` voor je posities en volglijst; mislukt het, dan blijven de vorige. De SEC-deponeringen herkennen nu ook `SC TO-T`, `SC TO-I` en `SC 14D9` (overnamebod, bod op eigen aandelen, reactie van het bestuur). Meldingen via `alerts.divChange` en `alerts.corp` (standaard aan).
- **Breaking nieuws:** streng: de kop moet een gebeurtenis beschrijven (vertrek van de topbestuurder, overnamebod of -afspraak, faillissement, verlaagde verwachting, geschrapt dividend, splitsing, handelsstop), en beschouwingen, lijstjes, vragen, claimadvocaten en beschouwende bronnen tellen niet. `buildData` beoordeelt de bewaarde berichten opnieuw (`flashBreakingNow`) met hoogstens één breaking per aandeel per etmaal; meldingen gaan hoogstens één keer per aandeel per dag uit.
- **Peildatum:** op 1 januari legt de Worker de stand van beleggingen en vrij saldo vast (`peil_JAAR` in `kv`).
- **Werkelijke spreiding:** de samenstelling van de S&P 500 en de Nasdaq-100 komt uit de holdings-CSV van iShares (CSPX en CNDX); ETF's op dezelfde index (zoals VUAG en SXRV) worden daarmee doorgerekend. De Worker probeert het bestand wekelijks op te halen; weigert iShares dat, voeg het dan zelf toe op de pagina Plannen (`POST /api/etf-upload`).

## Nieuws, analisten, bedrijfscijfers, valuta en inflatie

Na de agenda zet de Worker elke ochtend taken klaar die hij buiten de handelsuren (08:00–22:30) afwerkt (per 10 minuten maximaal 30 externe verzoeken):

- **Finnhub** (`FINNHUB_KEY`), per aandeel: nieuws van de laatste 10 dagen, aanbevelingen van analisten, de laatste 4 kwartaalverrassingen en insiderhandel van de laatste 6 maanden. Onderdelen die niet in je abonnement zitten (status 403) slaat hij daarna over.
- **SEC EDGAR** (`SEC_CONTACT`, wekelijks): omzet, nettowinst, bedrijfsresultaat en winst per aandeel per kalenderjaar uit de XBRL-gegevens (`companyconcept`). Elk verzoek draagt `investment-tracker (jouw e-mailadres)` als User-Agent, zoals de SEC vraagt. Alleen bedrijven die bij de SEC rapporteren.
- **Euro-dollarkoers** (geen sleutel): ECB-referentiekoersen van 400 dagen via Frankfurter.
- **Inflatie** (geen sleutel): HICP-index (2025 = 100) van de ECB voor Nederland en de eurozone.
- **Indexen**: S&P 500 en Nasdaq-100 (koersindex, zonder dividend) van FRED, zonder sleutel via de downloadlink of met `FRED_KEY` via de officiële API, voor "wat als alles in de index had gezeten" en als koershistorie voor de risicoberekening van indexfondsen.
- **Koersdoel en nieuwsstemming** (Finnhub `price-target` en `news-sentiment`), als je abonnement ze toestaat.
- **Aanvulling zonder Alpha Vantage** (taak `alt:`): ontbreekt iets van Finnhub, dan vult de Worker eerst aan met bronnen met ruime limieten. Nieuws en stemming: Polygon (`/v2/reference/news`, stemming per aandeel uit `insights`), anders Marketaux (`/v1/news/all`, `sentiment_score`). Kwartaalwinst (verwaterd, alleen werkelijk, zonder verwachting) uit SEC `companyconcept/…/EarningsPerShareDiluted` en insiderhandel uit de Form 4-meldingen van het afgelopen half jaar (hoogstens 6 per keer, met `SEC_CONTACT`). Analisten en koersdoel via FMP `grades-consensus` en `price-target-consensus`, hoogstens één keer per week per aandeel; geeft FMP 402 of 403, dan stopt dat (`fmp_opinion_denied`). De bron per onderdeel staat in `src` (`polygon`, `marketaux`, `sec`, `fmp`).
- **Tiingo** (`TIINGO_KEY`, optioneel), reserve voor koershistorie van Amerikaanse symbolen: `/tiingo/daily/<symbool>/prices` met de sleutel in de kop `Authorization: Token …`; gecorrigeerde slotkoers (`adjClose`). Eigen teller `tiingo_calls` in `kv`: 900 per dag en 45 per uur (gratis: 1000 en 50).
- **Polygon / Massive** (`POLYGON_KEY`, optioneel, `api.massive.com` met `Authorization: Bearer …`): dagkoersen (`/v2/aggs`, 2 jaar terug in het gratis plan), nieuws per aandeel en marktnieuws (`/v2/reference/news`) en een profiel (`/v3/reference/tickers/<symbool>`, sector afgeleid uit de SIC-code). Gratis zijn 5 verzoeken per minuut; de Worker doet er hoogstens 4 per stap.
- **Marketaux** (`MARKETAUX_KEY`, optioneel): nieuws per aandeel en marktnieuws met stemmingsscore. Eigen teller `mx_calls` in `kv`: 90 per dag (gratis: 100, met 3 berichten per verzoek). 402 is de daglimiet, 429 te veel per minuut.
- **OpenFIGI** (schakelaar `openfigi`, standaard aan; optioneel `OPENFIGI_KEY`): taak `figi` stuurt de ISIN's uit `pos_extra` naar `POST /v3/mapping` (10 per verzoek zonder sleutel, 100 met), één verzoek per stap, elk ISIN eens per 30 dagen. Per ISIN in `kv` `figi`: beurzen en tickers, de Amerikaanse ticker (beurscode `US` of een Amerikaanse handelsplaats), de Duitse ticker `de` (beurscode `GR`, anders Xetra, Frankfurt of München; dezelfde als op gettex, voor de live grafiek in de snelle modus) en of het een fonds is (`ETP`). Een regel van voor `de` wordt meteen opnieuw gevraagd. De korte vorm per ticker staat in `figi_sym`; `usTicker` gebruikt die zodat Tiingo, Polygon en de SEC alleen effecten krijgen die in de VS noteren, `heldStocks` slaat fondsen over, en de site krijgt de noteringen als `posExtra[tk].figi`. Zonder gegevens (volglijst, schakelaar uit) blijft de oude regel op de vorm van het symbool.
- **GDELT DOC 2.0** (schakelaar `gdelt`, standaard aan, geen sleutel): `api.gdeltproject.org/api/v2/doc/doc?mode=ArtList&format=json&timespan=10d`. Per aandeel op de bedrijfsnaam als vaste woordgroep (Engels of Nederlands), voor het marktnieuws met `theme:ECON_STOCKMARKET`. Hoogstens één verzoek per stap (GDELT vraagt één per 5 seconden); een tekstantwoord over de limiet geeft een korte pauze. Geen stemming per aandeel. In de nieuwsketen na Marketaux en vóór Alpha Vantage; `src` per aandeel wordt dan `gdelt`.
- **Alpha Vantage** (`ALPHAVANTAGE_KEY`, optioneel), laatste reserve voor Finnhub: per aandeel `OVERVIEW` (analisten, gemiddeld koersdoel), `NEWS_SENTIMENT`, `EARNINGS` en `INSIDER_TRANSACTIONS`, alleen voor onderdelen die Finnhub en de aanvulling hierboven niet leveren (geen sleutel, ongeldige sleutel, niet in het abonnement of al twee dagen niet bijgewerkt). Dagbudget 24 verzoeken (`av_calls` in `kv`), één aandeel per stap. Welke onderdelen van Alpha Vantage komen staat in `src` per aandeel.
- **SEC EDGAR, deponeringen en 13F** (met `SEC_CONTACT`): elke dag per stap hoogstens 5 bedrijven uit `data.sec.gov/submissions` (jaar- en kwartaalverslagen, 8-K), en één keer per week de laatste 13F-opgave van vier bekende beleggers (Berkshire Hathaway, Pershing Square, Scion, Bridgewater). Het CIK-nummer komt uit de bedrijvenlijst.
- **FRED, extra reeksen**: naast de S&P 500 en de Nasdaq-100 ook de VIX (`VIXCLS`), de Amerikaanse 10-jaarsrente (`DGS10`) en de ECB-depositorente (`ECBDFR`). Met `FRED_KEY` ook de publicatiedata van inflatie, banen, groei en de Fed voor de economische agenda.
- **Trading 212-pies**: één keer per dag de lijst, en per keer van 4 pies de naam en verdeling (Trading 212 staat 1 verzoek per 5 seconden toe).
- **Maatstaf**: het symbool dat je op de site kiest (`settings.benchmark`) krijgt koershistorie en een profiel zoals een volgaandeel, maar geen meldingen.
- **Rente over je vrije saldo** komt alleen uit de CSV-export (`POST /api/import-csv` met `interest`), want de API geeft die niet.
- **Verbruik**: elk extern verzoek telt per bron en per dag (14 dagen); de statuspagina toont het naast de grenzen van de gratis abonnementen. De Worker houdt ook per dag bij hoeveel metingen lukten (30 dagen).
- **Ochtendmelding**: zet je die op de nieuwspagina aan, dan stuurt de Worker op werkdagen rond 08:00 één melding met het nieuws van de afgelopen dag over je aandelen.
- **Uurgegevens** blijven 180 dagen bewaard (daarna alleen de dagregels); metingen per 10 minuten worden na 3 dagen uren.
- **Twelve Data** (`TWELVEDATA_KEY`, optioneel), reserve voor koershistorie: geeft FMP een 402 (niet in het gratis plan), dan haalt de Worker de dagkoersen bij Twelve Data (hoogstens 6 per stap), daarna bij Tiingo, Polygon en als laatste Alpha Vantage. Wekelijks haalt de Worker ook de bedrijvenlijst van de SEC op voor het zoeken op de volglijst.
- **Marktnieuws** (Finnhub `news?category=general`), één keer per dag, voor de nieuwspagina (`marketNews` in `/api/data`). Per aandeel bewaart de Worker ook wekelijks het gemiddelde koersdoel (`targetHist`), zodat de site later kan nagaan of koersdoelen uitkwamen.
- **Waardering** (FMP `ratios-ttm` en `ratios`, per aandeel één keer per week; `sector-pe-snapshot` één keer per dag): koers-winstverhouding en dividendrendement, in `market.valuation` en `market.sectorPe`. Geeft FMP 402 (niet in het abonnement), dan stopt de Worker ermee (`val_denied`) en rekent de site de K/W uit SEC-cijfers.
- **Reservebronnen**: lukt een bron niet of zit hij aan zijn limiet, dan schakelt de Worker over en houdt hij dat bij in `kv` `src_health` (de site toont het bij Koppelingen). Wisselkoersen: Frankfurter, anders het ECB Data Portal. Inflatie: ECB, anders Eurostat. Indexen: FRED, anders FMP. Profielen (koers, branche, beta, jaarbereik): FMP, anders Finnhub, anders Polygon. Koersgeschiedenis: FMP, Twelve Data, Tiingo, Polygon, Alpha Vantage. Kwartaalcijfers: FMP, anders Finnhub. Nieuws en analisten: Finnhub, dan Polygon of Marketaux, de SEC en FMP, GDELT, als laatste Alpha Vantage. Marktnieuws: Finnhub, Polygon, Marketaux, GDELT, Alpha Vantage. Weekmail: Resend, anders een pushmelding. Na een limiet blijft de bron tot middernacht (UTC) uit; na drie andere fouten zes uur.
- **Politici volgen** (griffie van het Amerikaanse Huis, geen sleutel; uit te zetten met de vlag `congress`): één keer per dag de jaarindex `disclosures-clerk.house.gov/public_disc/financial-pdfs/<jaar>FD.zip` (in januari, en als het nog ontbreekt, ook het vorige jaar). De Worker pakt de index uit, houdt alleen transactiemeldingen (PTR, `FilingType` P) en bewaart ze in `kv` `congress_all` (via `setBig`); `kv` `congress` heeft per gevolgde naam (`settings.prefs.volgPersonen`, hoogstens 20) de meldingen van de laatste 12 maanden met de link naar de PDF, en de 15 nieuwste van iedereen. Na het opslaan van andere namen filtert de Worker opnieuw zonder iets op te halen. Taak `congresspdf` haalt per stap hoogstens drie PDF's op van meldingen van wie je volgt en leest de regels uit (eigen kleine PDF-lezer: Flate-stromen, objectstromen en ToUnicode-tabellen; per regel eigenaar, omschrijving, ticker, soort, P/S/S (partial)/E, datum en bedragklasse) in `kv` `congress_tx` (hoogstens 300 meldingen, via `setBig`). Op papier ingediende meldingen (scans) krijgen alleen de reden. De pushmelding gaat uit na het uitlezen, met de aandelen en of je ze hebt of volgt. Bij een 403 of 429 één poging per dag en een melding onder Koppelingen. Senaat (`fetchSenate`, alleen met `settings.prefs.senaatAkkoord`): eerst één keer per dag `efdsearch.senate.gov/robots.txt` (verbiedt die `/search/`, dan niets), dan de startpagina (CSRF-token en cookie), de verklaring (`prohibition_agreement=1`) en één zoekopdracht naar transactiemeldingen (`report_types=[11]`) van de laatste 90 dagen, hoogstens drie pagina's van 100, in `kv` `senate_all`; de elektronische meldingen (HTML-tabel) leest `congresspdf` uit, meldingen op papier krijgen alleen de reden. Bij 403 of 429 een pauze en een melding onder Koppelingen.
- **Meldingen** (Web Push, zonder externe dienst): de Worker maakt zijn eigen sleutelpaar (VAPID, `kv` `vapid`) en versleutelt elke melding (RFC 8291). Regels in `settings.alerts`: koersbeweging vanaf `move` % (het totaal vanaf de helft), kwartaalcijfers van morgen, aankopen door bestuurders en wijzigingen in 13F-opgaven (`insider`), analisten die van mening veranderen (`ratings`), afwijking van je streefverdeling vanaf `drift` procentpunt (na de weeksnapshot). Elke melding één keer per dag of gebeurtenis.
- **Alleen over je eigen posities**: meldingen over bestuurders, 13F en analisten gaan alleen over aandelen die je hebt (niet over je volglijst) en niet over fondsen. Een analistenmelding gaat pas uit als er minstens zeven dagen geschiedenis in `recHist` staat, bij een verschil van twee of meer positieve analisten, hoogstens één keer per week per aandeel. Een 13F-melding gaat uit bij een nieuwe positie of een wijziging van 20% of meer in het aantal aandelen, één keer per opgave per aandeel.
- **Weekmail** (optioneel): zaterdag na de weeksnapshot, via Resend (`RESEND_KEY`, `MAIL_TO`, optioneel `MAIL_FROM`). Zonder eigen domein mailt Resend alleen naar het adres van je Resend-account. `settings.mailAmounts = false` stuurt alleen procenten.
- **Opruimen**: op de eerste dagelijkse cron van elke maand verdwijnen uurregels ouder dan 400 dagen en koersen en sectordagen ouder dan 420 dagen. Dagregels, weken, posities en orders blijven.
- **Tests**: `npm test` (of `node test/run.mjs`) test de Worker met nep-API's en een database in het geheugen; Cloudflare draait ze vóór elke deploy (`[build]` in `wrangler.toml`).
- **Testversies van takken**: bij een tak buiten `main` draait Cloudflare `npx wrangler preview` met het blok `previews` uit `wrangler.toml`. Zo'n testversie heeft een openbaar adres en krijgt daarom geen database en geen geheimen: hij weigert elk verzoek (401) en laat alleen zien dat de Worker bouwt, de tests slagen en het uploaden lukt.
- **Contracttests**: `node test/contract.mjs` voert de Worker bewaarde voorbeeldantwoorden van Trading 212, Finnhub, FMP, Alpha Vantage, Tiingo, Polygon, Marketaux, de SEC, OpenFIGI en GDELT (`test/fixtures/`, verzonnen getallen, geen sleutels) en controleert of hij elk veld nog goed leest. Verandert een bron de naam van een veld, dan valt deze test om in plaats van dat de site stilletjes lege tegels toont.
- **Volglijst**: symbolen uit `settings.watchlist` (maximaal 20) krijgen dezelfde gegevens als je posities: profiel, koersen, agenda en Finnhub/SEC.

## Agenda in Google Agenda

`POST /api/calendar` maakt een geheime link `…/cal/<token>.ics` met kwartaalcijfers en aangekondigde dividenddata. Voeg hem in Google Agenda toe via *Andere agenda's → Via URL*. Google haalt zo'n agenda zelf op, meestal een paar keer per dag. Met `{"rotate": true}` werkt de oude link niet meer.

## Risico-indicatie

De site rekent de indicatie zelf uit. De indeling volgt de Europese SRRI-klassen (1 tot 7) op basis van de jaarlijkse beweeglijkheid (volatiliteit): onder 0,5%, 2%, 5%, 10%, 15% en 25% en daarboven. Gebruikt worden de dagrendementen in euro van je huidige verdeling over het laatste jaar (koersen van FMP, FRED voor indexfondsen, anders je eigen metingen); is er voor minder dan 60% van je waarde koershistorie, dan je eigen weekrendementen. Het is een indicatie, geen officiële SRRI (die gebruikt 5 jaar weekrendementen).

## Kopen en verkopen (optioneel)

Staat standaard uit. Zet het aan bij *Instellingen, Koppelingen, Kopen en verkopen* en stel daar je grens per order en per dag in (standaard € 500 en € 1.000). Je Trading 212-sleutel moet het recht hebben om orders te plaatsen; maak daarvoor in de Trading 212-app een nieuwe sleutel en sla die op bij Koppelingen.

- Elke order zie je eerst met aantal, geschatte prijs en wisselkosten, en je bevestigt hem zelf. Er zijn geen automatische orders.
- De Worker verstuurt een order nooit twee keer (eigen id per order, geen automatische nieuwe poging bij een fout) en logt elke order (laatste 50).
- Volgens de documentatie van Trading 212 ondersteunt de echte omgeving via de API mogelijk alleen marktorders; een limietorder geeft dan een foutmelding van Trading 212.
- Oefenen kan met een sleutel van de oefenomgeving en `T212_BASE = "https://demo.trading212.com"` in `wrangler.toml` (dan meet de tracker ook die oefenrekening).

## Reservekopie naar Cloudflare R2 (optioneel)

Maak in Cloudflare een R2-bucket (bijvoorbeeld `tracker-backup`) en voeg in `wrangler.toml` toe:

```toml
[[r2_buckets]]
binding = "BACKUP"
bucket_name = "tracker-backup"
```

Elke dag zet de Worker dan een volledige kopie (zonder sleutels of toegangscodes) in de bucket als `dag/JJJJ-MM-DD.json`, en op zondag ook als `week/JJJJ-MM-DD.json`. Bewaard blijven de laatste 7 dagkopieën en 4 weekkopieën; oudere (en kopieën van vóór deze indeling, `backup-…json`) ruimt de Worker zelf op. Op de bronnenpagina (Status) zie je de lijst en kun je per kopie een voorbeeld opvragen: wat erin zit en wat dat zou betekenen tegenover wat er nu in de database staat. Er wordt daarbij niets teruggezet; terugzetten doe je bewust bij Instellingen. Zonder binding gebeurt er niets. Voeg de binding pas toe als de bucket bestaat, anders mislukt de deploy.

## Grenzen

- Cloudflare Workers (gratis) is ruim genoeg: ongeveer 88 korte runs per werkdag.
- De Worker kan oude weken niet terugrekenen met historische koersen, zoals de sheet met Google Finance doet. Neem die weken eenmalig over met `/api/import`.
- De uurgegevens die via `/api/import` binnenkomen zijn die van de laatste 31 dagen, zoals de sheet ze aanbiedt.
