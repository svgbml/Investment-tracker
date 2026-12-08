# Android-app met widgets

Een kleine Android-app (vanaf Android 8) met maar één doel: 26 widgets op je beginscherm met de stand van je portefeuille. De app leest de korte route van je eigen Worker (`GET /api/kort`) met een code die alleen een paar getallen mag lezen. Die code kan niets kopen of verkopen, en je trekt hem in op de site bij *Instellingen, Privacy en veiligheid*.

De app vraagt alleen om internet en om na een herstart weer te mogen verversen. Geen camera, geen locatie, geen analytics.

## De widgets

| Widget | Formaat | Wat je ziet |
|---|---|---|
| Percentage | 1x1 | Het percentage van vandaag |
| Mini-lijn | 1x1 | Vandaag, met de lijn van de week |
| Dividend-aftellen | 1x1 | Over hoeveel dagen het volgende dividend komt |
| Strook | 2x1 | Waarde en vandaag, met de lijn erachter |
| Topbeweger | 2x1 | De grootste beweger van vandaag en de beste |
| Dividend | 2x1 | Het volgende dividend met datum en bedrag |
| Grafiek | 2x2 | Waarde, vandaag en de lijn van de week |
| Bewegers | 2x2 | De 3 hoogste en de 3 laagste van vandaag, met de S&P 500 |
| Vandaag en week | 2x2 | Waarde, met vandaag en de week in twee tegels |
| Lijnbalk | 4x1 | Waarde en vandaag, met de lijn erachter |
| Tickerbalk | 4x1 | Waarde, vandaag, week en dividend in vier kolommen |
| Bewegerschips | 4x1 | De 3 hoogste en de 3 laagste als blokjes, met de S&P 500 |
| Dashboard | 4x2 | Waarde en de lijn links, de 3 hoogste en 3 laagste met de S&P 500 rechts |
| Grote grafiek | 4x2 | Waarde en vandaag boven een grote lijn |
| Overzicht | 4x2 | Zes tegels: waarde, vandaag, week, dividend, beste en slechtste |
| Jij tegen de markt | 2x1 | Jouw resultaat naast de S&P 500 op dezelfde handelsdag, met het verschil in procentpunten |
| Heatmap | 4x2 | Je 12 grootste posities als vlakken: groter is meer gewicht, feller is een grotere beweging vandaag |
| Dividendmaand | 4x2 | De maand als kalender met de betaaldagen, het verwachte totaal en de volgende uitkeringen |
| Dagresultaten | 4x1 | Een staaf per handelsdag voor de laatste 20 dagen, zonder stortingen en aankopen |
| Week in tegels | 4x1 | Maandag tot en met vrijdag als vijf tegels met het resultaat van elke dag |
| Jaar tot nu | 2x1 | Je groei sinds 1 januari zonder stortingen, naast de S&P 500 |
| Spreiding | 2x2 | Een ring met je verdeling over sectoren (of landen) |
| Afstand tot je top | 1x1 | Hoe ver je onder je hoogste stand ooit zit |
| Nieuws | 4x1 | Het nieuwste bericht over een van je posities |
| Bijdrage vandaag | 2x2 | Welke posities je dag het meest bepaalden, in procentpunten |
| Dagenraster | 4x2 | De laatste 13 weken als raster, een vakje per handelsdag |

Het ontwerp van elke widget, met maten, kleuren en plaatjes, staat in [DESIGN.md](DESIGN.md).

De waarde is wat er op je rekening staat: je posities plus het vrije saldo, net als op de site. De S&P 500 is de beweging van de laatste slotkoers (FRED, één keer per dag). De lijn van de week laat alleen de groei zien: een storting of een aankoop geeft geen sprong. Mag de code geen bedragen tonen, dan verdwijnt het bedrag en wordt het percentage van vandaag de grote waarde. Tik op een widget om de site te openen.

De widgets verversen elke 10 minuten als er netwerk is, net zo vaak als de Worker meet. Ze verversen ook na een herstart, als je de app opent en als je op *Nu verversen* tikt. Slaapt je telefoon, dan schuift Android het verversen op tot het volgende moment dat de telefoon even wakker wordt. Daarom vragen de widgets ook zelf elk half uur een update; die haalt de telefoon wel uit de slaapstand. Lukt verversen niet, dan blijft de vorige stand staan en staat er een klein grijs bolletje voor de tijd.

De tijd op een widget is het moment van de laatste meting van de Worker, niet van het laatste ophalen. Buiten de meettijden van de Worker blijft die tijd dus staan.

Ververst een widget op jouw telefoon toch minder vaak? Zet dan bij *Instellingen, Apps, Investeringstracker, Batterij* het batterijgebruik op *Onbeperkt*. Sommige merken (Samsung, Xiaomi, Huawei) stoppen anders werk op de achtergrond.

## Installeren

1. Open op je telefoon de [laatste release](https://github.com/svgbml/Investment-tracker/releases/latest) en download de APK onder *Assets*.
2. Open het bestand. Android vraagt of je browser of bestandsbeheer apps mag installeren: sta dat toe voor die ene app. Daarna kun je het weer uitzetten.
3. Installeer de app.

## Koppelen

1. Open de site op dezelfde telefoon en ga naar *Instellingen, Als app installeren, Android-app met widgets*.
2. Kies hoe lang de code geldig is en of de widgets bedragen mogen tonen, en tik op *Koppel de app*.
3. Tik op *Open in de app*. De app slaat het adres van je Worker en de code op en haalt meteen de getallen op.
4. Houd je beginscherm ingedrukt, kies *Widgets* en zoek *Investeringstracker*.

Je ziet de link maar één keer. Opent de link de app niet, kopieer hem dan en plak het adres van de Worker en de code in de twee velden van de app. Trek je de code in, dan staat er in elke widget *Opnieuw koppelen*.

## Waarom er geen vervaging is

Een widget kan de achtergrond van je beginscherm niet vervagen; Android geeft widgets daar geen toegang toe. De widgets zijn daarom bijna zwart en een beetje doorzichtig (74%).

## Lettertype

De widgets en de app gebruiken [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono) (Regular, Medium en SemiBold), onder de SIL Open Font License 1.1. De licentie staat in [OFL.txt](OFL.txt).

## Zelf bouwen

Je hebt JDK 17 en de Android SDK (platform 36) nodig. Zet het pad naar de SDK in `local.properties` (`sdk.dir=…`) of in `ANDROID_HOME`.

```bash
cd android
./gradlew test assembleRelease
```

De APK staat dan in `app/build/outputs/apk/release/`. Zonder eigen sleutel is hij ondertekend met de debugsleutel.

Om alle widgets als plaatjes te bekijken (in `app/build/voorbeelden/`):

```bash
./gradlew testDebugUnitTest --tests '*VoorbeeldTest' -Pvoorbeelden
```

## Ondertekenen in GitHub Actions

De werkstroom `.github/workflows/android.yml` bouwt en test de app bij elke wijziging in `android/`. Bij een tag `android-v1.0.0` zet hij de APK bij een GitHub Release. Zonder sleutel ondertekent hij met de debugsleutel en zet hij een waarschuwing in de log. Android installeert een update alleen over een versie met dezelfde sleutel, dus maak je eigen sleutel vóór de eerste release die je echt gebruikt.

Maak de sleutel één keer, op je eigen computer (`keytool` hoort bij de JDK):

```bash
keytool -genkeypair -v -keystore investeringstracker.jks -alias tracker -keyalg RSA -keysize 4096 -validity 10000
```

Kies zelf de wachtwoorden. Zet daarna in GitHub bij *Settings, Secrets and variables, Actions* vier secrets:

| Secret | Inhoud |
|---|---|
| `ANDROID_KEYSTORE_B64` | Het bestand als base64: `base64 -w0 investeringstracker.jks` (macOS: `base64 -i investeringstracker.jks`) |
| `ANDROID_KEYSTORE_PASS` | Het wachtwoord van de keystore |
| `ANDROID_KEY_ALIAS` | De alias, hierboven `tracker` |
| `ANDROID_KEY_PASS` | Het wachtwoord van de sleutel |

Bewaar het `.jks`-bestand en de wachtwoorden op een veilige plek buiten de repository. Raak je ze kwijt, dan moet iedereen de app verwijderen en opnieuw installeren. Zet ze nooit in de repository.

Een release maken:

```bash
git tag android-v1.0.0
git push origin android-v1.0.0
```
