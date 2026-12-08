# Ontwerp van de widgets

Dit is het ontwerp van de 26 widgets in de Android-app: de stijl die ze delen en per widget wat erop staat. De code volgt dit document: `Widgets.kt` (maten, kleuren en wat waar komt), `Grafiek.kt` (de lijn), `Vlakken.kt` (heatmap, kalender en staven) en de layouts `res/layout/w_*.xml`.

De plaatjes hieronder zijn gemaakt met voorbeeldgetallen, niet met een echte portefeuille. Opnieuw maken kan met:

```bash
./gradlew testDebugUnitTest --tests '*VoorbeeldTest' -Pvoorbeelden
```

De plaatjes komen dan in `app/build/voorbeelden/`. Ze tonen een widget zoals op een gewoon toestel (ongeveer 80 dp per rij), dus kleiner dan de referentiegrootte.

## Stijl: mono

Alle widgets hebben dezelfde stijl: bijna zwart, een beetje doorzichtig, met JetBrains Mono. Er zijn twee varianten:

- **Mono groot** (b): geen rand, een stevige lijn.
- **Terminal** (c): een dunne rand, een fijne lijn en wat lichtere labels. Dat zijn E, I en L.

### Kleuren

| Rol | Waarde |
|---|---|
| Achtergrond | `#BD08090B` (bijna zwart, 74% dekking) |
| Tekst | `#FFFFFF` |
| Label | `#9EFFFFFF` (wit 62%); terminal `#94FFFFFF` (58%) |
| Stijgen | `#4CD995` |
| Dalen | `#FF7B66` |
| Geen beweging | `#B4B2A9` |
| Scheidingslijn | `#24FFFFFF` (wit 14%) |
| Tegel en blokje | `#1AFFFFFF` (wit 10%); terminal `#0DFFFFFF` (5%) |
| Rand (terminal) | `#3DFFFFFF` (wit 24%), 1 dp |

Er is geen vervaging. Een widget kan de achtergrond van het beginscherm niet vervagen, alleen doorzichtig zijn.

### Lettertype

JetBrains Mono, meegeleverd in `res/font/` (licentie in [OFL.txt](OFL.txt)):

- bedragen en tickers: SemiBold (600);
- bij de terminal-varianten: Medium (500);
- labels: Regular (400), 11 px.

### Percentages

Een percentage heeft geen plus- of minteken, maar een pijltje in dezelfde kleur:

- `▲ 2,40%` bij stijgen, in groen;
- `▼ 1,61%` bij dalen, in rood;
- `0,00%` zonder pijltje en in grijs als er niets bewoog (weekend, feestdag);
- `–` in grijs als er geen waarde is.

Bedragen staan in hele euro's met een punt per duizendtal: `€ 1.728`. Het dividend heeft centen: `€ 1,84`. Een datum is kort: `12 feb.`.

### Hoeken

| Onderdeel | Hoek op referentiegrootte |
|---|---|
| Widget 2x2 en 4x2 | 22 |
| Widget 1x1, 2x1 en 4x1 | 19 |
| Tegels (I, O) | 11 |
| Blokjes (L) | 8 |

De terminal-varianten hebben dezelfde ronde hoeken als de rest. Vanaf Android 12 gebruikt de widget de hoek van het systeem (`system_app_widget_background_radius`) als die kleiner is. Tegels en blokjes schalen mee.

### Maten en schalen

Alle maten in dit document zijn in px op een referentiegrootte:

| Formaat | Referentie |
|---|---|
| 1x1 | 110 × 110 |
| 2x1 | 240 × 110 |
| 2x2 | 240 × 240 |
| 4x1 | 500 × 110 |
| 4x2 | 500 × 240 |

Op het toestel wordt alles (tekst, marges, hoeken, lijndikte) vermenigvuldigd met een factor:

```
factor = kleinste van (breedte in dp / referentiebreedte, hoogte in dp / referentiehoogte)
```

De kleinste van de twee, zodat een brede maar lage widget niet uit zijn hoogte loopt. Tekst is nooit kleiner dan 11 sp. Zou een terminal-variant daaronder komen, dan wordt al zijn tekst samen groter, zodat de verhoudingen blijven.

Past een tekst niet in de breedte, dan kiest de widget een kortere vorm. Hij rekent daarvoor met 0,6 em per teken, de breedte van JetBrains Mono:

- `AAPL 12 feb.` wordt `AAPL 12/2`;
- `67 dagen` wordt `67 d`;
- `AAPL · 12 feb.` wordt `AAPL`.

### De grafiek

De lijn is de week van de portefeuille, alleen de groei: een storting of aankoop geeft geen sprong. De Worker stuurt hem als `reeks`: hoogstens 60 getallen van 0 tot 100, zonder bedragen.

- Een vloeiende lijn (Catmull-Rom omgezet naar Bézier) met ronde uiteinden. De bochten schieten niet boven het hoogste of onder het laagste punt uit.
- Kleur: die van vandaag (groen, rood of grijs).
- Van rand tot rand: geen marge links, rechts en onder. Het laagste punt ligt op 12% van de grafiekhoogte boven de onderrand. De ronde hoeken van de widget snijden de grafiek af.
- Onder de lijn een vulling die van boven naar onder verloopt.

| | Mono groot | Terminal |
|---|---|---|
| Lijndikte | 2,2 | 1,2 |
| Vulling | 30% naar 0% | 14% naar 0% |

**Doorlopend met verloop** (D, E, J en K): de grafiek beslaat de hele breedte en ligt achter de tekst. Lijn en vulling krijgen samen een horizontaal verloop in dekking: 6% links, 55% op de helft en 100% vanaf 80% van de breedte. Zo komt de lijn van links op en blijft de tekst leesbaar.

Met minder dan 2 punten blijft de grafiek leeg. De rest van de widget blijft staan.

### Opbouw

Elke widget is één `FrameLayout` met twee lagen:

1. een `ImageView` met één bitmap op de echte grootte: het afgeronde vlak, de rand, de scheidingslijnen (K, M) en de grafiek;
2. daarboven de tekst in gewone `TextView`'s, zodat het lettertype van het systeem de tekst tekent.

Tegels en blokjes zijn vormen uit `res/drawable/` (`tegel_4` tot `tegel_16`), gekozen op de geschaalde hoek.

### Algemeen gedrag

- Tik op een widget: de site opent. Is de app niet gekoppeld: het koppelscherm.
- `1W` betekent 1 week. De tijd (`16:20`) is het moment van de laatste meting.
- Mislukt verversen, dan blijft de vorige stand staan. Voor de tijd staat dan een klein grijs bolletje: `• 16:20`.
- Elke widget heeft in de widgetkiezer een eigen naam, zoals *Tracker · Grafiek (2x2)*, en een voorbeeld.

## De widgets

"Lab" is een label: 11 px Regular in labelkleur. Marges staan als boven/zijkant.

### 1x1

#### A · Percentage

![A · Percentage](ontwerp/a-met.png)

- In het midden `▼ 1,61%`, 23 SemiBold, in kleur.
- Daaronder lab `vandaag`, 2 ruimte.

#### B · Mini-lijn

![B · Mini-lijn](ontwerp/b-met.png)

- Linksboven (12 van boven, 13 van links) `▼ 1,61%`, 15 SemiBold, in kleur.
- De grafiek over de onderste 52%.

#### C · Dividend-aftellen

![C · Dividend-aftellen](ontwerp/c-met.png)

- 12 marge rondom, drie regels verdeeld over de hoogte:
  1. lab `Dividend`;
  2. `5` in 32 SemiBold met ` dagen` in 15 SemiBold op dezelfde regel;
  3. lab `AAPL · 12 feb.`.
- Bij 1 dag staat er `dag`, op de dag zelf alleen `vandaag`.
- De app rekent de dagen zelf uit de datum, zodat het aftellen na middernacht klopt.
- Zonder dividend: lab `Dividend` en in het midden `geen` (15).

### 2x1

#### D · Strook (doorlopend)

![D · Strook](ontwerp/d-met.png)

- Grafiek over de hele breedte, onderste 78%, met het horizontale verloop.
- Erboven (14/16), onder elkaar met 2 ruimte:
  - lab `Portefeuille · 1W`;
  - `€ 1.728`, 25 SemiBold;
  - `▼ 1,61% vandaag`, 13 SemiBold, in kleur.

#### E · Topbeweger (terminal, doorlopend)

![E · Topbeweger](ontwerp/e-met.png)

- Rand 1, lijn 1,2, vulling 14%.
- Grafiek over de hele breedte, onderste 70%, met het horizontale verloop.
- Marge 14/16, drie regels verdeeld over de hoogte:
  1. lab `Grootste beweger`;
  2. `TSLA` (19 Medium) en `▼ 2,15%` (12, in kleur) op één basislijn, 10 ertussen;
  3. `Beste: NVDA ▲ 2,41%`: het woord in labelkleur, de ticker wit, het percentage in kleur.
- De grootste beweger is de eerste uit `bewegers`; de beste is de hoogste stijger. Zonder stijger valt regel 3 weg.

#### F · Dividend

![F · Dividend](ontwerp/f-met.png)

- Marge 14/16, drie regels verdeeld over de hoogte:
  1. lab `Volgend dividend`;
  2. `AAPL`, 25 SemiBold;
  3. `12 feb. · € 1,84`, 13.
- Rechtsboven (14/16) een kalendericoon van 22, lijndikte 1,8, in labelkleur.
- Zonder bedrag alleen de datum. Zonder dividend: `Geen dividend aangekondigd`.

### 2x2

#### G · Grafiek

![G · Grafiek](ontwerp/g-met.png)

- 18 van boven, links en rechts, onder elkaar met 4 ruimte:
  - lab `Portefeuille · 1W` links en lab `16:20` rechts;
  - `€ 1.728`, 34 SemiBold;
  - `▼ 1,61% vandaag`, 15 SemiBold, in kleur.
- Grafiek over de onderste 44%.

#### H · Bewegers

![H · Bewegers](ontwerp/h-met.png)

- Marge 18. Bovenaan links de kop met de S&P 500 (zie *Kop met de S&P 500* hieronder) en lab `16:20` rechts, dan 8 ruimte.
- De 3 hoogste, een scheidingslijn van 1, de 3 laagste (laagste eerst). 5 ruimte tussen de regels.
- Per regel de ticker links (16 SemiBold) en het percentage rechts (15, in kleur).
- Stijgt alles, dan staan onderaan toch 3 regels: de 3 kleinste stijgers, in groen. Pas bij minder dan 6 posities worden het er minder; zonder onderste regels valt de scheidingslijn weg.

**Kop met de S&P 500 (H, L en M).** Achter de kop staat de laatste dagbeweging van de S&P 500, in kleur: `Bewegers vandaag · S&P ▲ 0,42%`. Past dat niet, dan `Bewegers · S&P ▲ 0,42%`, en anders alleen `S&P ▲ 0,42%`. De koers komt één keer per dag van FRED: het is de beweging van de laatste slotkoers, niet live. Zonder indexreeks blijft alleen de kop staan.

#### I · Vandaag en week (terminal)

![I · Vandaag en week](ontwerp/i-met.png)

- Rand 1, marge 18. Boven- en onderkant tegen de randen.
- Boven: lab `Portefeuille` en `€ 1.728` in 27 Medium.
- Onder: twee tegels naast elkaar, 8 ertussen. Wit 5%, hoek 11, binnenmarge 10/12.
- In elke tegel een lab (`Vandaag`, `Week`) met daaronder het percentage (13, in kleur).

### 4x1

#### J · Lijnbalk (doorlopend)

![J · Lijnbalk](ontwerp/j-met.png)

- Grafiek over de hele breedte, onderste 86%, met het horizontale verloop.
- Erboven (14/16), onder elkaar met 2 ruimte:
  - lab `Portefeuille · 1W · 16:20`;
  - `€ 1.728`, 28 SemiBold;
  - `▼ 1,61% vandaag`, 14 SemiBold, in kleur.

#### K · Tickerbalk (doorlopend)

![K · Tickerbalk](ontwerp/k-met.png)

- Grafiek over de hele breedte, onderste 70%, met het horizontale verloop, achter de cijfers.
- Vier even brede kolommen, verticaal gecentreerd, 8 binnenmarge links en rechts.
- Tussen de kolommen een scheidingslijn van 1, van 25% tot 75% van de hoogte. Elke kolom 12 binnenmarge.

| Kolom | Waarde |
|---|---|
| Waarde | `€ 1.728`, 21 SemiBold |
| Vandaag | `▼ 1,61%`, 19, in kleur |
| Week | `▲ 2,40%`, 19, in kleur |
| Dividend | `AAPL 12 feb.`, 15 SemiBold (of `AAPL 12/2` als dat niet past) |

#### L · Bewegerschips (terminal)

![L · Bewegerschips](ontwerp/l-met.png)

- Rand 1, marge 12/16.
- Bovenaan de kop met de S&P 500 links en lab `16:20` rechts, dan 8 ruimte.
- Een raster van 3 kolommen bij 2 rijen, 6 ertussen, met zes blokjes.
- Elk blokje: wit 5%, hoek 8, 10 binnenmarge links en rechts, verticaal gecentreerd. De ticker links (Medium), het percentage rechts (in kleur), beide 11.
- Bovenste rij de 3 hoogste, onderste rij de 3 laagste. Een ontbrekende beweger laat een lege plek.
- De kop krijgt de S&P 500 erachter, zoals bij H.
- Afwijking: de handoff noemt 5 binnenmarge boven en onder. Op een gewone hoogte van 80 dp past 11 sp tekst dan niet, dus het blokje centreert de tekst zonder marge boven en onder.

### 4x2

#### M · Dashboard

![M · Dashboard](ontwerp/m-met.png)

- **Links, 58% van de breedte:**
  - 18 van boven en links, onder elkaar met 4 ruimte: lab `Portefeuille · 1W · 16:20`, `€ 1.728` in 34 SemiBold en `▼ 1,61% vandaag` in 15, in kleur;
  - de grafiek over de onderste 44% van dit deel.
- **Rechts, 42%:**
  - een scheidingslijn van 1 ervoor, binnenmarge 18/18/18/16;
  - de kop (`Bewegers · S&P ▲ 0,42%`, of alleen `S&P ▲ 0,42%`), 4 ruimte, dan tot 6 regels met 5 ertussen: ticker 15 SemiBold links, percentage 14 in kleur rechts;
  - eerst de 3 hoogste, dan de 3 laagste, zonder scheidingslijn.

#### N · Grote grafiek

![N · Grote grafiek](ontwerp/n-met.png)

- Bovenaan, 18 van boven en 20 van links en rechts:
  - links `€ 1.728` (34 SemiBold) en `▼ 1,61%` (16, in kleur) op één basislijn, 10 ertussen;
  - rechts lab `1W · 16:20`.
- Grafiek over de onderste 62%.

#### O · Overzicht

![O · Overzicht](ontwerp/o-met.png)

- Marge 14. Een raster van 3 kolommen bij 2 rijen, 8 ertussen, met zes tegels.
- Elke tegel: wit 10%, hoek 11, binnenmarge 10/12, verticaal gecentreerd, een lab met daaronder de waarde.

| Tegel | Waarde |
|---|---|
| Waarde | `€ 1.728`, 21 SemiBold |
| Vandaag | `▼ 1,61%`, 19, in kleur |
| Week | `▲ 2,40%`, 19, in kleur |
| Dividend | `AAPL 12 feb.`, 16 SemiBold |
| Beste | `NVDA` (16 SemiBold) met `▲ 2,41%` (14, in kleur), 6 ertussen |
| Slechtste | `TSLA` (16 SemiBold) met `▼ 2,15%` (14, in kleur), 6 ertussen |

### Getekende widgets

Elf widgets kwamen later. Q, T, V, AA, AG en AJ tekenen hun inhoud in de achtergrond (`Vlakken.kt`), met dezelfde letters en kleuren als de rest. Ze hebben een beschrijving voor schermlezers.

#### P · Jij tegen de markt (2x1)

![P · Jij tegen de markt](ontwerp/p-met.png)

- Marge 12/16. Bovenaan lab `Jij tegen de markt` links en rechts de dag van de vergelijking.
- Regel 1: lab `Jij` (13) links, je resultaat rechts (22 SemiBold, in kleur).
- Regel 2, 4 eronder: `S&P ▲ 0,42%` links (13, het percentage in kleur), het verschil rechts: `+0,29 pt` in kleur, met `beter` of `slechter` erachter als dat past.
- Jij en de S&P staan altijd op dezelfde handelsdag. De S&P komt één keer per dag (FRED, slotkoers). Is die van vandaag, dan staat rechts in de kop de tijd en is het je resultaat van vandaag; anders staat er de dag (`4 dec.`) en is het je resultaat van die dag. Zit die dag niet in de laatste 20, dan staan alleen de twee percentages, zonder verschil.

#### Q · Heatmap (4x2)

![Q · Heatmap](ontwerp/q-met.png)

- Marge 14/16/16. Bovenaan lab `Vandaag per positie` links en lab `16:20` rechts, dan 8 ruimte.
- De 12 grootste posities als vlakken, 3 ertussen, hoek 6. De grootte is het deel van je portefeuille; de vlakken komen uit een treemap die steeds in twee helften van gelijk gewicht splitst, langs de lange kant.
- De kleur is groen of rood met 16% tot 66% dekking: fellere kleur bij een grotere beweging, vol vanaf 3%. Onbekend of 0: wit 8%.
- In elk vlak de ticker (13 Medium, wit) en het percentage eronder (11 Medium, wit 85%), 8 binnenmarge. Past dat niet, dan de ticker op 11; past ook dat niet, dan alleen het vlak.
- Zonder bedragen hetzelfde: de Worker stuurt alleen delen van het geheel, geen bedragen.

#### T · Dividendmaand (4x2)

![T · Dividendmaand](ontwerp/t-met.png)

- **Links, 36%:** marge 18. Lab met de maand (`December`), het verwachte totaal (`€ 5,46`, 26 SemiBold), lab `verwacht · 4 uitkeringen` (korter als het niet past). Onderaan tot drie uitkeringen (ticker 12 SemiBold, dag 12 in labelkleur): de eerstvolgende, of de laatste drie als de maand voorbij is.
- **Rechts, 64%:** de maand als kalender met maandag eerst. Een kopregel `ma` tot `zo` (wit 50%), dan een rij per week. Betaaldagen: groen vlak (55%), hoek 6, het getal SemiBold wit. Voorbije dagen wit 38%, de rest 75%. Vandaag krijgt een rand van 1 (wit 70%).
- Zonder bedragen staat het aantal (`4`) in plaats van het totaal, met `uitkeringen deze maand`. Geen uitkeringen: `geen`.

#### V · Dagresultaten (4x1)

![V · Dagresultaten](ontwerp/v-met.png)

- Marge 12/16. Bovenaan lab `Laatste 20 handelsdagen` links en rechts `13 ▲ · 7 ▼ · 16:20`, de aantallen in kleur.
- Daaronder een middenlijn (scheidingskleur) en een staaf per handelsdag: boven de lijn groen, eronder rood, hoek 2, 3 ertussen, hoogstens 18 breed, rechts uitgelijnd zodat vandaag rechts staat. De hoogste staaf vult de halve hoogte; de rest naar verhouding, minstens 1,5.
- Een dag is van slot tot slot, zonder stortingen en aankopen (zoals de lijn van de week). De laatste staaf is vandaag tot nu.

#### Y · Week in tegels (4x1)

![Y · Week in tegels](ontwerp/y-met.png)

- Marge 10/16. Bovenaan lab `Deze week` links en rechts `week ▲ 1,42% · 16:20` (de week in kleur), dan 6 ruimte.
- Vijf tegels, maandag tot en met vrijdag, 6 ertussen: wit 10%, hoek 8, binnenmarge 4/10. Lab met de dag, daaronder het resultaat (14 SemiBold, in kleur). Dagen die nog komen: `–` in labelkleur.
- Vandaag heeft een rand van 1 (wit 60%) en, als het past, `· nu` achter de dag.
- De week is het product van de dagresultaten (zonder stortingen), dus niet het weekcijfer van Trading 212.

#### Z · Jaar tot nu (2x1)

![Z · Jaar tot nu](ontwerp/z-met.png)

- Marge 14/16. Bovenaan lab `2026 tot nu` links en lab `16:20` rechts.
- In het midden de groei sinds 1 januari, zonder stortingen (24 SemiBold, in kleur).
- Onderaan `S&P ▲ 11,80% · +2,40 pt`: de S&P 500 sinds zijn laatste slotkoers van vorig jaar, en het verschil als dat past. Zonder S&P: lab `zonder stortingen`.

#### AA · Spreiding (2x2)

![AA · Spreiding](ontwerp/aa-met.png)

- Marge 18. Bovenaan lab `Spreiding · sector` (of kort `Sector`) en rechts het aantal posities.
- Links, 40%: een ring in grijstinten (wit 92%, 62%, 38%, 18%), dikte een derde van de straal, 2 graden tussen de delen, het grootste deel bovenaan met de klok mee. In het midden het grootste deel (13 SemiBold).
- Rechts, 60%: tot vier regels met een korte naam en het deel (12), in dezelfde volgorde en steeds zwakker wit.
- Onderaan `Grootste: Technologie` als dat past.
- Geen groen of rood: die kleuren zijn voor richting. Zijn de sectoren grotendeels onbekend (geen profielen), dan toont de widget de landen.

#### AB · Afstand tot je top (1x1)

![AB · Afstand tot je top](ontwerp/ab-met.png)

- Marge 12. Lab `Onder je top` (of `Onder top`), in het midden de afstand (20 SemiBold, rood), onderaan de dag van de top.
- Op een nieuwe top: lab `Op je top`, `top` in groen en `sinds` met de dag.
- De top is de hoogste stand van de groei zonder stortingen, over de hele geschiedenis.

#### AE · Nieuws (4x1)

![AE · Nieuws](ontwerp/ae-met.png)

- Marge 12/16. Bovenaan lab `Nieuws over je posities` links en de tijd (vandaag) of de dag van het bericht rechts.
- De kop van het nieuwste bericht over een van je posities van de afgelopen week, 13 Medium, hoogstens twee regels.
- Onderaan de ticker in wit en de bron in labelkleur. Geen bericht: `Geen nieuws deze week`.

#### AG · Bijdrage vandaag (2x2)

![AG · Bijdrage vandaag](ontwerp/ag-met.png)

- Marge 18. Bovenaan lab `Bijdrage vandaag` links en lab `16:20` rechts.
- Tot zes regels: de posities die je dag het meest bepaalden, als deel van het geheel maal de beweging, in procentpunten. Grootste eerst, ongeacht de richting.
- Per regel de ticker (12 Medium) links, een balk vanaf een middenlijn (naar rechts groen, naar links rood, hoogstens 8 dik) en de punten rechts (`+0,58 pt`, in kleur). De grootste balk vult de halve breedte.
- Onderaan `Samen ▼ 1,61%`, met `· meest: NVDA` als dat past.

#### AJ · Dagenraster (4x2)

![AJ · Dagenraster](ontwerp/aj-met.png)

- Marge 16/18. Bovenaan lab `Laatste 13 weken` links en rechts `29 ▲ · 36 ▼ · 16:20`.
- Dertien kolommen (weken, oudste links) en vijf rijen (maandag tot en met vrijdag), 4 ertussen, hoek 3. Een vakje per handelsdag: groen of rood met 18% tot 78% dekking, vol vanaf 2%. Geen meting (feestdag): wit 5%. Dagen na vandaag blijven leeg.
- Vandaag heeft een rand van 1 (wit 70%).
- Onder de kolommen de maand (lab), bij de eerste week van elke maand.

## Lege toestanden

### Zonder bedragen

Mag de code geen bedragen tonen, dan verdwijnt het bedrag en wordt het percentage van vandaag de grote waarde, in dezelfde grootte. De regel eronder wordt lab `vandaag`. Waar het bedrag een eigen vak had, staat de tijd van de laatste meting (`Gemeten`), zodat er geen leeg vak overblijft:

| Widget | Met bedragen | Zonder bedragen |
|---|---|---|
| I | `Portefeuille`, tegels Vandaag en Week | `Vandaag` groot, tegels Gemeten en Week |
| K | Waarde, Vandaag, Week, Dividend | Vandaag, Week, Dividend, Gemeten |
| O | Waarde, Vandaag, Week in de bovenste rij | Vandaag, Week, Gemeten in de bovenste rij |

Het dividend toont dan geen bedrag, alleen de datum.

![Zonder bedragen: G](ontwerp/g-zonder.png) ![Zonder bedragen: O](ontwerp/o-zonder.png)

### Overige toestanden

| Toestand | Wat de widget toont |
|---|---|
| Minder dan 6 bewegers | Wat er is; lege regels vallen weg, in L blijft een lege plek |
| Geen beweging vandaag | Het percentage in grijs, zonder pijltje |
| Minder dan 2 punten in `reeks` | Geen grafiek; de rest blijft staan |
| Verversen mislukt | De vorige stand, met `• ` grijs voor de tijd |
| Niet gekoppeld | `Koppel de app`; tik opent het koppelscherm |
| Code ingetrokken (401) | `Opnieuw koppelen`; tik opent het koppelscherm |
| Gekoppeld, nog geen gegevens | `Nog geen gegevens` |

![Opnieuw koppelen](ontwerp/koppel.png)

De meldingen staan in het midden, 13 SemiBold. Op de widgets van 2 en 4 breed staat er lab `Investeringstracker` boven.

## Afwijkingen van het oorspronkelijke ontwerp

- **Schalen:** de factor is de kleinste van breedte en hoogte, niet alleen de breedte. Anders loopt een brede, lage widget uit zijn hoogte.
- **Te lange tekst:** krijgt een kortere vorm (zie [Maten en schalen](#maten-en-schalen)) in plaats van af te breken.
- **Blokjes van L:** zonder binnenmarge boven en onder, zie L.
- **Zonder bedragen:** in I, K en O staat de meettijd op de plek van het bedrag.
