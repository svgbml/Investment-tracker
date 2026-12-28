'use strict';
/* Feedback: een link in Instellingen > Updates die op GitHub een bericht klaarzet. De gebruiker leest het daar na en
 * verstuurt het zelf. Er gaat niets uit de tracker mee: alleen naam en versie, browser en systeem, en de taal. */
function feedbackTekst(ua) {
  const nl = LANG === 'nl';
  const browser = [['Edge', /Edg\w*\/(\d+)/], ['Opera', /OPR\/(\d+)/], ['Firefox', /(?:Firefox|FxiOS)\/(\d+)/], ['Chrome', /(?:Chrome|CriOS)\/(\d+)/], ['Safari', /Version\/(\d+).*Safari/]]
    .map(([naam, re]) => { const m = ua.match(/** @type {RegExp} */ (re)); return m ? naam + ' ' + m[1] : ''; }).find(Boolean) || '?';
  const systeem = [['Android', /Android/], ['iPhone/iPad', /iPhone|iPad/], ['Windows', /Windows/], ['macOS', /Macintosh/], ['Linux', /Linux|CrOS/]].find(([, re]) => /** @type {RegExp} */ (re).test(ua));
  return (nl ? '**Wat gaat er mis, of wat mis je?**\n\n\n\n_Iedereen kan dit lezen. Zet er geen bedragen, sleutels of andere gegevens van jezelf in._'
    : '**What goes wrong, or what is missing?**\n\n\n\n_Everyone can read this. Do not include amounts, keys or other data of your own._')
    + '\n\n---\nInvestment-tracker ' + VERSION + '\n' + browser + (systeem ? ', ' + systeem[0] : '') + '\n' + LANG + '\n';
}
if ($('feedback-link')) $('feedback-link').setAttribute('href', 'https://github.com/svgbml/Investment-tracker/issues/new?body=' + encodeURIComponent(feedbackTekst(navigator.userAgent)));
