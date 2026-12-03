// Bediening met één hand: het oog en het tandwiel verhuizen (nooit dubbel op de pagina) en gaan weer terug
const abWas = abDuim(), abTel = () => [document.querySelectorAll('#mshell .btn-hide').length, document.querySelectorAll('#mshell .btn-settings').length, document.querySelectorAll('#ab-duim button').length];
localStorage.setItem('tracker.duim', 'links'); abDuimZet(); abDuimZet();
T('één hand: knoppen onderaan, elk één keer', abTel(), [1, 1, 4]);
localStorage.setItem('tracker.duim', 'uit'); abDuimZet();
T('één hand uit: knoppen terug in de kop', abTel().concat(document.querySelectorAll('.m-top-actions button').length), [1, 1, 0, 2]);
localStorage.setItem('tracker.duim', abWas); abDuimZet();
