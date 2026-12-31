/* Investeringstracker – Tooltip, grafieken en bouwstenen (tegels, lijsten, kerncijfers)
 * Gewoon script (geen module): alle bestanden in docs/js/ delen één bereik en laden op volgorde (zie index.html). */
'use strict';

// ---------- Tooltip ----------
const tip = $('tip');
function showTip(html, x, y) {
  tip.innerHTML = html;
  tip.hidden = false;
  const w = tip.offsetWidth, h = tip.offsetHeight;
  let left = x - w / 2, top = y - h - 14;
  left = Math.max(8, Math.min(window.innerWidth - w - 8, left));
  if (top < 8) top = y + 18;
  tip.style.transform = 'translate(' + Math.round(left) + 'px,' + Math.round(top) + 'px)';
}
function hideTip() { tip.hidden = true; }
document.addEventListener('pointerover', (e) => {
  const el = e.target.closest && e.target.closest('[data-tip]');
  if (!el || !el.dataset.tip) return;
  const r = el.getBoundingClientRect();
  showTip(esc(el.dataset.tip).replace(/\n/g, '<br>'), r.left + r.width / 2, r.top);
});
document.addEventListener('pointerout', (e) => { if (e.target.closest && e.target.closest('[data-tip]')) hideTip(); });
window.addEventListener('scroll', hideTip, { passive: true, capture: true });

// ---------- Grafieken ----------
function nearestIdx(pts, t) {
  if (!pts.length) return null;
  let lo = 0, hi = pts.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (pts[mid].t < t) lo = mid + 1; else hi = mid; }
  if (lo > 0 && Math.abs(pts[lo - 1].t - t) < Math.abs(pts[lo].t - t)) lo--;
  return lo;
}

const xFmt = (range, pts) => { const span = pts && pts.length > 1 ? pts[pts.length - 1].t - pts[0].t : DAY * 9; return (t) => (span < 20 * HOUR ? fHM : span < 6 * DAY ? fWH : fDM).format(t); };
const tFmt = (range, pts) => { const daily = pts && pts.length > 1 && (pts[1].t - pts[0].t) >= 20 * HOUR; return (t) => (daily ? fD : fDT).format(t); };

/* Lijngrafiek op een vaste 1000×100-schaal die meerekt met de breedte.
 * sets: [{ pts: [{t, v}], color, area, dash, label, fmt }]; de eerste reeks bepaalt de tijdas. */
// Lange reeksen uitdunnen tot wat het scherm kan tonen; per stukje blijven het hoogste en laagste punt
// (en punten met een markering) behouden, zodat de vorm van de lijn gelijk blijft
function thinSets(host, sets, o) {
  const main = (sets[0] && sets[0].pts) || [];
  const max = Math.max(200, Math.min(900, Math.round((host.clientWidth || 600) * 1.5)));
  if (main.length <= max) return { sets, o };
  const keep = new Set([0, main.length - 1]);
  const buckets = Math.floor(max / 2), size = main.length / buckets;
  for (let b = 0; b < buckets; b++) {
    const from = Math.floor(b * size), to = Math.min(main.length, Math.floor((b + 1) * size));
    let lo = -1, hi = -1;
    for (let i = from; i < to; i++) { const v = main[i].v; if (!isNum(v)) continue; if (lo < 0 || v < main[lo].v) lo = i; if (hi < 0 || v > main[hi].v) hi = i; }
    if (lo >= 0) keep.add(lo); if (hi >= 0) keep.add(hi);
  }
  (o.markers || []).forEach((m) => { if (m.i != null) keep.add(m.i); });
  const idx = [...keep].sort((a, b) => a - b);
  const remap = new Map(idx.map((i, j) => [i, j]));
  const ts = new Set(idx.map((i) => main[i].t));
  return {
    sets: sets.map((s) => Object.assign({}, s, { pts: s.pts.filter((p) => ts.has(p.t)) })),
    o: Object.assign({}, o, { markers: (o.markers || []).map((m) => (m.i != null ? Object.assign({}, m, { i: remap.get(m.i) }) : m)) }),
  };
}

function lineChart(host, sets, o) {
  o = o || {};
  // Telefoon: alleen de kale lijn, zonder speldjes (hoogste punt, stortingen, eigen aan- en verkopen, nieuws)
  if (mode === 'm' && o.markers && o.markers.length) o = Object.assign({}, o, { markers: [] });
  // Inzoomen: de volledige reeks blijft bewaard, getekend wordt alleen het gekozen stuk
  if (o.zoom !== false) {
    host._lc = { sets, o };
    // Andere reeks (andere periode of nieuwe gegevens): niet ingezoomd beginnen
    const key = sets[0] && sets[0].pts.length ? sets[0].pts[0].t + ':' + sets.length : '';
    if (host._zoomFor !== key) host._zoom = null;
    host._zoomFor = key;
    const z = host._zoom;
    if (z && sets[0] && sets[0].pts.length) {
      const full = sets[0].pts;
      const cut = sets.map((s) => Object.assign({}, s, { pts: s.pts.filter((p) => p.t >= z[0] && p.t <= z[1]) }));
      const zMarkers = () => (o.markers || []).map((mk) => (mk.i != null ? Object.assign({}, mk, { t: full[mk.i] && full[mk.i].t, i: null }) : mk)).filter((mk) => mk.t >= z[0] && mk.t <= z[1]);
      // Fijnere punten voor een kort venster (o.fine, bijvoorbeeld uurpunten uit R2; idee 49): dan alleen de hoofdlijn
      const fine = o.fine && z[1] - z[0] <= 45 * DAY ? o.fine(z[0], z[1]) : null;
      if (fine && fine.length >= 3) {
        sets = [Object.assign({}, sets[0], { pts: fine })];
        o = Object.assign({}, o, { markers: zMarkers(), tfmt: o.fineTfmt || o.tfmt });
      } else if (cut[0].pts.length >= 3) {
        sets = cut;
        o = Object.assign({}, o, { markers: zMarkers() });
      } else host._zoom = null;
    }
  }
  ({ sets, o } = thinSets(host, sets, o));
  host.innerHTML = '';
  const main = (sets[0] && sets[0].pts) || [];
  if (main.length < 2) {
    host.innerHTML = '<p class="chart-empty">' + esc(o.empty || 'Nog te weinig metingen voor deze periode.') + '</p>';
    if (o.xl) o.xl.innerHTML = '';
    chartAltText(host, o.empty || 'Nog te weinig metingen voor deze periode.');
    return;
  }
  const n = main.length;
  const pos = new Map(main.map((p, i) => [p.t, i]));
  let lo = Infinity, hi = -Infinity;
  const ser = sets.map((s) => {
    const m = new Map();
    s.pts.forEach((p) => { if (isNum(p.v) && pos.has(p.t)) { m.set(pos.get(p.t), p.v); lo = Math.min(lo, p.v); hi = Math.max(hi, p.v); } });
    return m;
  });
  if (o.zero) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
  if (!(hi > lo)) { const pad = Math.abs(hi) * 0.01 || 1; hi += pad; lo -= pad; }
  const top = o.top == null ? 0.16 : o.top, bot = o.bottom == null ? 0.06 : o.bottom;
  const X = (i) => (i / (n - 1)) * 1000;
  // Logaritmische schaal (idee 174): alleen voor een reeks van een jaar of langer met enkel positieve waarden
  const canLog = !o.zero && lo > 0 && main[n - 1].t - main[0].t >= 364 * DAY;
  const log = canLog && !!host._log;
  const sc = log ? Math.log : (v) => v;
  const Y = (v) => 100 * (top + (1 - top - bot) * (sc(hi) - sc(v)) / (sc(hi) - sc(lo)));
  // De schaal van deze tekening, voor de afbeelding (chartSvgExport)
  host._ax = { Y, vals: [hi, log ? Math.sqrt(hi * lo) : (hi + lo) / 2, lo] };

  let svg = '<svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true"' + (o.animate && !reduceMotion() ? ' class="reveal"' : '') + '>';
  if (o.zero) svg += '<line x1="0" x2="1000" y1="' + Y(0).toFixed(2) + '" y2="' + Y(0).toFixed(2) + '" stroke="' + C.grid + '" stroke-width="1" stroke-dasharray="3 4" vector-effect="non-scaling-stroke"/>';
  sets.forEach((s, k) => {
    const idx = [...ser[k].keys()].sort((a, b) => a - b);
    if (idx.length < 2) return;
    const d = idx.map((i, j) => (j ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(ser[k].get(i)).toFixed(2)).join('');
    // Geen gekleurde vlakken onder lijnen (rustig ontwerp); 'area' wordt genegeerd. Alleen de grote grafiek
    // van Overzicht vraagt met 'fill' om een heel licht vlak in de kleur van de lijn
    if (s.fill) svg += '<path class="lc-fill" d="' + d + 'L' + X(idx[idx.length - 1]).toFixed(1) + ' 100L' + X(idx[0]).toFixed(1) + ' 100Z" fill="' + s.color + '" stroke="none"/>';
    svg += '<path d="' + d + '" fill="none" stroke="' + s.color + '" stroke-width="' + (s.width || 2.5) + '" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"' + (s.dash ? ' stroke-dasharray="6 5"' : '') + '/>';
  });
  host.innerHTML = svg + '</svg>';

  (o.markers || []).forEach((mk) => {
    const i = mk.i != null ? mk.i : nearestIdx(main, mk.t);
    const v = i == null ? null : ser[0].get(i);
    if (!isNum(v)) return;
    // Een storting kun je aanklikken: wat deed dat geld sindsdien (moDepShow in js/55-momenten.js)
    const el = document.createElement(mk.deps ? 'button' : 'div');
    const xp = X(i) / 10;
    // dn: speldje in het bovenste deel; op de grote grafiek komt het label dan onder het steeltje,
    // zodat het niet over de tekst boven de grafiek valt
    el.className = 'marker' + (xp > 82 ? ' r' : xp < 18 ? ' l' : '') + (Y(v) < 70 ? ' dn' : '') + (mk.kind ? ' mk-' + mk.kind : '');
    el.style.left = xp + '%';
    el.style.top = Y(v) + '%';
    el.innerHTML = '<span></span><i></i>';
    el.firstChild.textContent = mk.label;
    if (mk.kind) el.title = mk.label;
    if (mk.deps) {
      el.setAttribute('type', 'button');
      el.dataset.heroDep = mk.deps.map((x) => x.t + ':' + x.v).join();
      el.setAttribute('aria-label', mk.label + '. ' + T('Wat deed dit geld sindsdien?'));
    }
    host.appendChild(el);
  });

  // Alle knoppen van de grafiek op één rij: Tabel, Meten, Log, Opslaan, Zoom terug
  const tools = document.createElement('div');
  tools.className = 'chart-tools';
  if (o.hover !== false) {
    const lay = document.createElement('div');
    lay.className = 'chart-hover';
    const cur = document.createElement('div');
    cur.className = 'cursor';
    cur.hidden = true;
    lay.appendChild(cur);
    const curH = document.createElement('div');
    curH.className = 'cursor-h';
    curH.hidden = true;
    lay.appendChild(curH);
    const dots = sets.map((s) => { const d = document.createElement('div'); d.className = 'cursor-dot'; d.style.background = s.color; d.hidden = true; lay.appendChild(d); return d; });
    const move = (e) => {
      const r = lay.getBoundingClientRect();
      const i = Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left) / r.width) * (n - 1))));
      const x = X(i) / 10;
      host.dataset.hoverT = String(main[i].t);   // voor aantekeningen (rechtsklik, js/21-overzicht.js)
      cur.hidden = false;
      cur.style.left = x + '%';
      let html = '<b>' + esc(o.tfmt ? o.tfmt(main[i].t) : '') + '</b>', yTop = null;
      sets.forEach((s, k) => {
        const v = ser[k].get(i), d = dots[k];
        if (!isNum(v)) { d.hidden = true; return; }
        d.hidden = false; d.style.left = x + '%'; d.style.top = Y(v) + '%';
        if (yTop == null) yTop = Y(v);
        // Een punt met een bedrag (a, de groeilijn van Overzicht) toont dat bedrag erachter
        const am = k === 0 && main[i] && isNum(main[i].a) ? ' · ' + eur(main[i].a) : '';
        html += '<br>' + (sets.length > 1 ? esc(s.label) + ': ' : '') + esc((s.fmt || o.fmt || eur)(v) + am);
      });
      if (yTop != null) { curH.hidden = false; curH.style.top = yTop + '%'; } else curH.hidden = true;
      showTip(html, r.left + (x / 100) * r.width, r.top + ((yTop || 0) / 100) * r.height);
    };
    lay.addEventListener('pointermove', move);
    lay.addEventListener('pointerdown', move);
    lay.addEventListener('pointerleave', () => { cur.hidden = true; curH.hidden = true; dots.forEach((d) => { d.hidden = true; }); hideTip(); });
    host.appendChild(lay);
    // Een grafiek met een eigen naam om op te slaan (groot genoeg) kan ook meten
    if (o.measure || o.download) chartMeasure(host, tools, lay, main, ser, X, Y, Object.assign({}, o, { fmt: o.fmt || sets[0].fmt }));
    if (canLog && o.table !== false) chartLogBtn(host, tools, sets, o, log);
    if (o.table !== false) chartSaveBtn(host, tools, sets, o, main);
    if (o.zoom !== false && host._lc) chartZoom(host, tools, lay, main);
  }

  if (o.xl && o.xfmt) {
    const k = Math.min(o.xcount || 4, n);
    const labs = [];
    // xpos: elk label staat precies onder zijn punt (de labelstrook is dan even breed als de grafiek)
    for (let j = 0; j < k; j++) {
      const i = Math.round((j * (n - 1)) / (k - 1));
      const xp = X(i) / 10;
      labs.push(o.xpos ? '<span class="xp' + (j === 0 ? ' l' : j === k - 1 ? ' r' : '') + '" style="left:' + xp.toFixed(2) + '%">' + esc(o.xfmt(main[i].t)) + '</span>'
        : '<span>' + esc(o.xfmt(main[i].t)) + '</span>');
    }
    o.xl.classList.toggle('xpos', !!o.xpos);
    o.xl.innerHTML = labs.join('');
  }
  chartAlt(host, tools, sets, o, main, ser);
  if (tools.firstChild) host.appendChild(tools);
}

// De schakelaar voor de logaritmische schaal: even grote procentuele stappen zijn dan even hoog
function chartLogBtn(host, tools, sets, o, on) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'chart-tool log-btn';
  b.textContent = 'Log';
  b.title = 'Logaritmische schaal: een stijging van 10% is overal even hoog, handig voor lange periodes';
  b.setAttribute('aria-label', 'Logaritmische schaal');
  b.setAttribute('aria-pressed', String(on));
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    host._log = !on;
    const L = host._lc;
    lineChart(host, (L && L.sets) || sets, Object.assign({}, (L && L.o) || o, { animate: false }));
    const again = /** @type {HTMLElement|null} */ (host.querySelector('.log-btn'));
    if (again) again.focus({ preventScroll: true });
  });
  tools.appendChild(b);
}

/* ---------- Grafiek in woorden en als tabel ----------
 * Elke lijngrafiek krijgt een samenvatting als aria-label (voor wie de grafiek niet ziet) en een knop
 * die dezelfde cijfers als tabel toont. Bedragen lopen door eur of de eigen fmt, dus "bedragen verbergen" geldt ook hier.
 * Geen tabel: lineChart(..., { table: false }). */
const chartAltOpen = new WeakSet();
// De vaste omschrijving uit index.html bewaren, zodat de samenvatting ervoor kan worden gezet
function chartAltBase(host) {
  if (host.dataset.altBase == null) {
    host.dataset.altBase = host.getAttribute('aria-label') || '';
    // De omhullende zelf krijgt geen role="img": daarin staan knoppen (tabel, zoom terug) en die mogen niet in een afbeelding zitten
    host.removeAttribute('aria-label');
    host.removeAttribute('role');
  }
  return host.dataset.altBase;
}
// De samenvatting hoort bij de tekening zelf (de svg), of bij de omhullende als er niets te tekenen is
function chartAltText(host, text) {
  const base = chartAltBase(host);
  const el = host.querySelector('svg') || host;
  el.setAttribute('role', 'img');
  el.setAttribute('aria-label', (base ? base + '. ' : '') + text);
  el.removeAttribute('aria-hidden');
}
// "Accountwaarde steeg van € 10.200 naar € 11.050 in 30 dagen (laagste …, hoogste …, 42 metingen)"
function chartAltSummary(sets, o, main, ser) {
  const span = main[main.length - 1].t - main[0].t;
  const period = span >= 2 * DAY ? ' in ' + days(Math.round(span / DAY))
    : span >= 2 * HOUR ? ' in ' + Math.round(span / HOUR) + ' uur' : '';
  const when = (o.tfmt || tFmt(null, main));
  const parts = sets.map((s, k) => {
    const idx = [...ser[k].keys()].sort((a, b) => a - b);
    if (idx.length < 2) return null;
    const f = s.fmt || o.fmt || eur;
    const a = ser[k].get(idx[0]), b = ser[k].get(idx[idx.length - 1]);
    const vals = idx.map((i) => ser[k].get(i));
    const lo = Math.min(...vals), hi = Math.max(...vals);
    const word = b > a ? 'steeg' : b < a ? 'daalde' : 'bleef gelijk';
    return (s.label ? s.label + ' ' : k === 0 ? 'waarde ' : '') + word + ' van ' + f(a) + ' naar ' + f(b) +
      (k === 0 ? period + ' (laagste ' + f(lo) + ', hoogste ' + f(hi) + ', ' + idx.length + ' metingen)' : '');
  }).filter(Boolean);
  const head = 'Lijngrafiek van ' + when(main[0].t) + ' tot ' + when(main[main.length - 1].t) + ': ';
  return head + (parts.length ? parts.join('; ') + '.' : 'nog geen reeks met twee metingen.');
}
function chartAltTable(sets, o, main, ser) {
  const when = (o.tfmt || tFmt(null, main));
  const rows = thin(main.map((p, i) => i), 60);
  const cols = sets.map((s, k) => ({ s, k, f: s.fmt || o.fmt || eur }));
  return '<table class="tbl alt-tbl"><caption>' + esc(chartAltSummary(sets, o, main, ser)) + '</caption><thead><tr><th scope="col">Moment</th>' +
    cols.map((c) => '<th scope="col" class="num">' + esc(c.s.label || 'Waarde') + '</th>').join('') + '</tr></thead><tbody>' +
    rows.map((i) => '<tr><th scope="row">' + esc(when(main[i].t)) + '</th>' +
      cols.map((c) => '<td class="num">' + esc(isNum(ser[c.k].get(i)) ? c.f(ser[c.k].get(i)) : '–') + '</td>').join('') + '</tr>').join('') +
    '</tbody></table>' + (rows.length < main.length ? '<p class="sub">' + rows.length + ' van ' + main.length + ' metingen, gelijkmatig verdeeld.</p>' : '');
}
function chartAlt(host, tools, sets, o, main, ser) {
  chartAltText(host, chartAltSummary(sets, o, main, ser));
  if (o.table === false) return;
  const open = chartAltOpen.has(host);
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'chart-tool chart-alt-btn';
  b.textContent = open ? 'Grafiek' : 'Tabel';
  b.title = open ? 'Terug naar de grafiek' : 'Dezelfde cijfers als tabel';
  b.setAttribute('aria-expanded', String(open));
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    if (open) chartAltOpen.delete(host); else chartAltOpen.add(host);
    const L = host._lc;
    lineChart(host, (L && L.sets) || sets, (L && L.o) || o);
    const again = host.querySelector('.chart-alt-btn');
    if (again) /** @type {HTMLElement} */ (again).focus({ preventScroll: true });
  });
  tools.prepend(b);
  if (!open) return;
  const t = document.createElement('div');
  t.className = 'chart-alt-tbl';
  t.innerHTML = chartAltTable(sets, o, main, ser);
  host.appendChild(t);
}

// Knijpen (twee vingers), Ctrl + scrollen of knijpen op het touchpad om in te zoomen; dubbelklik of de knop om terug te gaan
function chartZoom(host, tools, lay, main) {
  const redraw = () => { hideTip(); lineChart(host, host._lc.sets, host._lc.o); };
  const zoomTo = (cx, f) => {
    const full = host._lc.sets[0].pts;
    if (!full || full.length < 4) return;
    const r = lay.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (cx - r.left) / (r.width || 1)));
    const t0 = main[0].t, t1 = main[main.length - 1].t, c = t0 + frac * (t1 - t0);
    const a = c - (c - t0) * f, b = c + (t1 - c) * f;
    const fa = full[0].t, fb = full[full.length - 1].t;
    host._zoom = b - a >= (fb - fa) * 0.98 ? null : [Math.max(fa, a), Math.min(fb, b)];
    redraw();
  };
  lay.addEventListener('wheel', (e) => { if (!e.ctrlKey) return; e.preventDefault(); zoomTo(e.clientX, e.deltaY < 0 ? 0.75 : 1.33); }, { passive: false });
  lay.addEventListener('dblclick', () => { if (host._zoom) { host._zoom = null; redraw(); } });
  const ptrs = new Map();
  let d0 = 0, scale = 1, mid = 0;
  const spread = () => { const v = [...ptrs.values()]; return [Math.abs(v[0] - v[1]), (v[0] + v[1]) / 2]; };
  lay.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'touch') return; ptrs.set(e.pointerId, e.clientX); if (ptrs.size === 2) { [d0, mid] = spread(); scale = 1; } });
  lay.addEventListener('pointermove', (e) => { if (!ptrs.has(e.pointerId)) return; ptrs.set(e.pointerId, e.clientX); if (ptrs.size === 2 && d0 > 20) { const [d, m] = spread(); scale = d0 / Math.max(10, d); mid = m; } });
  const up = (e) => { if (!ptrs.has(e.pointerId)) return; ptrs.delete(e.pointerId); if (d0 && Math.abs(scale - 1) > 0.15) { const s = scale; d0 = 0; scale = 1; zoomTo(mid, Math.max(0.2, Math.min(5, s))); } else if (ptrs.size < 2) d0 = 0; };
  lay.addEventListener('pointerup', up);
  lay.addEventListener('pointercancel', up);
  if (host._zoom) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'chart-tool zoom-reset'; b.textContent = 'Zoom terug';
    b.addEventListener('click', (e) => { e.stopPropagation(); host._zoom = null; redraw(); });
    tools.appendChild(b);
  }
}

// ---------- Bereik meten (ideeën 4 en 8 uit ideeen.md) ----------
// Sleep met Shift ingedrukt (of na de knop Meten, ook op de telefoon) van punt A naar punt B: het verschil in euro en
// procent komt onder de grafiek. o.measure is true (alleen het verschil) of een functie (a, b, klaar) die de tekst
// maakt; klaar is false zolang je nog sleept, zodat zwaar rekenwerk pas na het loslaten gebeurt.
function chartMeasure(host, tools, lay, main, ser, X, Y, o) {
  const n = main.length;
  // Een licht vlak alleen over het deel waar de lijn loopt (niet over de tekst boven de grote grafiek), met een stip op
  // beide punten van de lijn en een label met het verschil
  const band = document.createElement('div');
  band.className = 'measure-band';
  band.hidden = true;
  band.style.top = Math.max(0, (o.top == null ? 0.16 : o.top) * 100 - 6) + '%';
  const dots = [0, 1].map(() => { const d = document.createElement('i'); d.className = 'measure-dot'; d.hidden = true; lay.appendChild(d); return d; });
  const pill = document.createElement('span');
  pill.className = 'measure-pill';
  band.appendChild(pill);
  lay.appendChild(band);
  const delta = (i, j) => {
    const va = ser[0].get(i), vb = ser[0].get(j);
    if (!isNum(va) || !isNum(vb)) return { txt: '', cls: '' };
    const d = vb - va, n = Math.round((main[j].t - main[i].t) / DAY);
    return { txt: (o.fmt ? o.fmt(d) : seur(d)) + (!o.fmt && !o.zero && va ? ' · ' + spct(vb / va - 1) : '') + (n ? ' · ' + days(n) : ''), cls: tone(d) };
  };
  const out = o.measureEl || null;
  const idxAt = (e) => { const r = lay.getBoundingClientRect(); return Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left) / (r.width || 1)) * (n - 1)))); };
  const text = (a, b, done) => {
    if (typeof o.measure === 'function') return o.measure(main[a], main[b], done, main.slice(a, b + 1).map((p, k) => ({ t: p.t, v: ser[0].get(a + k), a: p.a, s: p.s })).filter((p) => isNum(p.v)));
    const va = ser[0].get(a), vb = ser[0].get(b);
    if (!isNum(va) || !isNum(vb)) return '';
    const f = o.fmt || eur, when = o.tfmt || tFmt(null, main);
    return String(tpl`<b>${when(main[a].t)} – ${when(main[b].t)}</b>: ${f(vb)} tegenover ${f(va)}`) + (o.fmt ? '' : String(tpl`, <span class="${tone(vb - va)}">${seur(vb - va)}${va && !o.zero ? ' (' + spct(vb / va - 1) + ')' : ''}</span>`));
  };
  const show = (a, b, done) => {
    const i = Math.min(a, b), j = Math.max(a, b);
    band.hidden = false;
    band.style.left = (X(i) / 10) + '%';
    band.style.width = Math.max(0.3, (X(j) - X(i)) / 10) + '%';
    [i, j].forEach((k, q) => {
      const v = ser[0].get(k);
      dots[q].hidden = !isNum(v) || i === j;
      if (isNum(v)) { dots[q].style.left = (X(k) / 10) + '%'; dots[q].style.top = Y(v) + '%'; }
    });
    const dl = i === j ? { txt: '', cls: '' } : delta(i, j);
    pill.textContent = dl.txt;
    pill.className = 'measure-pill ' + dl.cls;
    pill.hidden = !dl.txt;
    if (!out) return;
    const html = i === j ? '' : String(text(i, j, done));
    out.innerHTML = html ? html + ' <button type="button" class="linklike measure-x">Wissen</button>' : '';
    out.hidden = !html;
  };
  const clear = () => { band.hidden = true; dots.forEach((d) => { d.hidden = true; }); host._measureAt = null; if (out) { out.innerHTML = ''; out.hidden = true; } };
  let start = null;
  lay.addEventListener('pointerdown', (e) => {
    if (!(e.shiftKey || host._measureOn) || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    start = idxAt(e);
    try { lay.setPointerCapture(e.pointerId); } catch (err) { /* niet erg */ }
    show(start, start, false);
  });
  lay.addEventListener('pointermove', (e) => { if (start != null) show(start, idxAt(e), false); });
  const end = (e) => {
    if (start == null) return;
    const b = idxAt(e), a = start;
    start = null;
    if (a === b) { clear(); return; }
    host._measureAt = [main[Math.min(a, b)].t, main[Math.max(a, b)].t];
    show(a, b, true);
  };
  lay.addEventListener('pointerup', end);
  lay.addEventListener('pointercancel', () => { start = null; });
  if (out) out.onclick = (e) => { if (e.target.closest && e.target.closest('.measure-x')) { clear(); } };
  // Opnieuw getekend (thema, nieuwe meting): het gemeten stuk blijft staan als beide punten er nog zijn
  if (host._measureAt) {
    const a = main.findIndex((p) => p.t === host._measureAt[0]), b = main.findIndex((p) => p.t === host._measureAt[1]);
    if (a >= 0 && b > a) show(a, b, true); else clear();
  } else if (out) { out.innerHTML = ''; out.hidden = true; }
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'chart-tool measure-btn';
  btn.textContent = 'Meten';
  btn.title = 'Sleep over de grafiek om het verschil tussen twee punten te zien (op de computer kan het ook met Shift ingedrukt)';
  btn.setAttribute('aria-pressed', String(!!host._measureOn));
  lay.style.touchAction = host._measureOn ? 'none' : '';
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    host._measureOn = !host._measureOn;
    btn.setAttribute('aria-pressed', String(host._measureOn));
    lay.style.touchAction = host._measureOn ? 'none' : '';
    if (!host._measureOn) clear();
  });
  tools.appendChild(btn);
}
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  document.querySelectorAll('.measure-x').forEach((b) => /** @type {HTMLElement} */ (b).click());
});

// ---------- Grafiek als afbeelding opslaan (idee 21) ----------
// Een losse SVG met titel, periode, waarden langs de as en de lijnen zoals ze nu staan (ingezoomd of niet), of een PNG
// daarvan. Bedragen lopen door eur of de eigen fmt van de grafiek, dus "bedragen verbergen" geldt ook voor de afbeelding.
function chartSvgExport(host, sets, o, main) {
  const css = getComputedStyle(document.documentElement);
  const v = (k, d) => (css.getPropertyValue(k) || '').trim() || d;
  const page = v('--page', '#ffffff'), ink = v('--ink', '#14181f'), ink2 = v('--ink-2', '#5b6472'), rule = v('--rule', '#e3e6eb');
  const W = 1200, H = 600, L = 110, R = 40, T = 110, B = 80;
  const svg = host.querySelector('svg');
  const inner = svg ? svg.innerHTML.replace(/class="lc-fill"/g, 'fill-opacity="0.1"') : '';
  const f = sets[0].fmt || o.fmt || eur;
  const ax = host._ax, top = o.top == null ? 0.16 : o.top;
  const when = o.tfmt || tFmt(null, main);
  const ph = H - T - B;
  // De lijnen staan in een viewBox van 1000 × 100; waarden liggen tussen top en 1 − bot daarvan. De ruimte boven de lijn
  // (op het scherm voor de grote waarde) valt in de afbeelding weg
  const vy0 = Math.max(0, top * 100 - 4), vh = 100 - vy0;
  const yOf = (val) => T + ph * ((ax.Y(val) - vy0) / vh);
  let out = '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '" font-family="system-ui, -apple-system, Segoe UI, sans-serif">' +
    '<rect width="100%" height="100%" fill="' + page + '"/>' +
    '<text x="' + L + '" y="48" font-size="26" font-weight="700" fill="' + ink + '">' + esc(o.download) + '</text>' +
    '<text x="' + L + '" y="78" font-size="16" fill="' + ink2 + '">' + esc(when(main[0].t) + ' – ' + when(main[main.length - 1].t) + (sets.length > 1 ? ' · ' + sets.map((x) => x.label).filter(Boolean).join(', ') : '')) + '</text>';
  ax.vals.forEach((val) => {
    const y = yOf(val);
    out += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + y.toFixed(1) + '" y2="' + y.toFixed(1) + '" stroke="' + rule + '" stroke-width="1"/>' +
        '<text x="' + (L - 10) + '" y="' + (y + 5).toFixed(1) + '" font-size="14" text-anchor="end" fill="' + ink2 + '">' + esc(f(val)) + '</text>';
  });
  out += '<svg x="' + L + '" y="' + T + '" width="' + (W - L - R) + '" height="' + ph + '" viewBox="0 ' + vy0 + ' 1000 ' + vh + '" preserveAspectRatio="none">' + inner + '</svg>';
  const n = main.length;
  [0, 0.25, 0.5, 0.75, 1].forEach((q) => {
    const i = Math.round(q * (n - 1));
    out += '<text x="' + (L + q * (W - L - R)).toFixed(1) + '" y="' + (H - B + 30) + '" font-size="14" text-anchor="' + (q === 0 ? 'start' : q === 1 ? 'end' : 'middle') + '" fill="' + ink2 + '">' + esc((o.xfmt || when)(main[i].t)) + '</text>';
  });
  out += '<text x="' + (W - R) + '" y="' + (H - 18) + '" font-size="13" text-anchor="end" fill="' + ink2 + '">' + esc('Investeringstracker · ' + fD.format(Date.now()) + ' ' + new Date().getFullYear()) + '</text></svg>';
  return out;
}
function chartFileName(o, ext) {
  const slug = String(o.download || 'grafiek').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'grafiek';
  const d = new Date();
  return slug + '-' + d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0') + '.' + ext;
}
function saveBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
// Iets uitrekenen of tekenen alsof "bedragen verbergen" aanstaat
function withoutAmounts(fn) {
  const was = hideAmounts;
  hideAmounts = true;
  try { return fn(); } finally { hideAmounts = was; }
}
function chartSaveBtn(host, tools, sets, o, main) {
  // Zonder eigen naam heet de afbeelding naar de kop van de tegel
  const h = o.download ? null : host.closest('.tile') && host.closest('.tile').querySelector('h3');
  o = Object.assign({}, o, { download: o.download || (h && (h.textContent || '').trim()) || 'Grafiek' });
  const f = sets[0].fmt || o.fmt || eur;
  const euros = withoutAmounts(() => f(1)) !== f(1);   // alleen dan is er iets weg te laten
  const wrap = document.createElement('div');
  wrap.className = 'save-chart';
  wrap.innerHTML = '<button type="button" class="save-btn" aria-expanded="false" title="De grafiek als afbeelding opslaan">Opslaan</button>' +
    '<div class="save-menu" hidden><button type="button" data-save="png">Als PNG</button>' +
    (euros ? '<button type="button" data-save="png-hide">PNG zonder bedragen</button>' : '') + '<button type="button" data-save="svg">Als SVG</button></div>';
  const btn = /** @type {HTMLElement} */ (wrap.firstElementChild), menu = /** @type {HTMLElement} */ (wrap.lastElementChild);
  btn.addEventListener('click', (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; btn.setAttribute('aria-expanded', String(!menu.hidden)); });
  menu.addEventListener('click', (e) => {
    e.stopPropagation();
    const b = /** @type {HTMLElement|null} */ (/** @type {Element} */ (e.target).closest('[data-save]'));
    if (!b) return;
    menu.hidden = true; btn.setAttribute('aria-expanded', 'false');
    const make = () => chartSvgExport(host, sets, o, main);
    const svg = b.dataset.save === 'png-hide' ? withoutAmounts(make) : make();
    const blob = new Blob([svg], { type: 'image/svg+xml' });
    if (b.dataset.save === 'svg') { saveBlob(blob, chartFileName(o, 'svg')); return; }
    const img = new Image();
    const url = URL.createObjectURL(blob);
    img.onload = () => {
      const cv = document.createElement('canvas');
      cv.width = img.width * 2; cv.height = img.height * 2;
      const ctx = cv.getContext('2d');
      if (!ctx) return;
      ctx.scale(2, 2); ctx.drawImage(img, 0, 0);
      URL.revokeObjectURL(url);
      cv.toBlob((png) => { if (png) saveBlob(png, chartFileName(o, 'png')); }, 'image/png');
    };
    img.src = url;
  });
  tools.appendChild(wrap);
}

function thin(a, max) {
  if (a.length <= max) return a;
  const out = [], step = (a.length - 1) / (max - 1);
  for (let i = 0; i < max; i++) out.push(a[Math.round(i * step)]);
  return out;
}

function spark(pts, color, cls) {
  const a = thin((pts || []).filter((p) => isNum(p.v)), 140);
  cls = cls || 'spark';
  if (a.length < 2) return '<div class="' + cls + '"></div>';
  let lo = Infinity, hi = -Infinity;
  a.forEach((p) => { lo = Math.min(lo, p.v); hi = Math.max(hi, p.v); });
  if (!(hi > lo)) { hi += 1; lo -= 1; }
  const X = (i) => ((i / (a.length - 1)) * 200).toFixed(1);
  const Y = (v) => (6 + ((hi - v) / (hi - lo)) * 50).toFixed(2);
  const d = a.map((p, i) => (i ? 'L' : 'M') + X(i) + ' ' + Y(p.v)).join('');
  return '<svg class="' + cls + '" viewBox="0 0 200 60" preserveAspectRatio="none" aria-hidden="true">' +
    '<path d="' + d + '" fill="none" stroke="' + color + '" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>';
}

function bars(items, single) {
  const mx = Math.max(1e-12, ...items.map((it) => (isNum(it.v) ? Math.abs(it.v) : 0)));
  const h = (v) => (isNum(v) ? ((Math.abs(v) / mx) * 100).toFixed(1) : 0);
  if (single) {
    return '<div class="bars single">' + items.map((it) =>
      '<div class="col" data-tip="' + esc(it.tip) + '"><div class="b" style="height:' + h(it.v) + '%;background:' + it.color + '"></div></div>').join('') + '</div>';
  }
  // Boven en onder de nullijn krijgen ruimte naar verhouding, zodat er geen lege helft overblijft
  const mxP = Math.max(0, ...items.map((it) => (isNum(it.v) && it.v > 0 ? it.v : 0)));
  const mxN = Math.max(0, ...items.map((it) => (isNum(it.v) && it.v < 0 ? -it.v : 0)));
  const fu = Math.max(0.08, mxP / mx), fd = Math.max(0.08, mxN / mx);
  const hu = (v) => (mxP ? (v / mxP * 100).toFixed(1) : 0), hd = (v) => (mxN ? (-v / mxN * 100).toFixed(1) : 0);
  return '<div class="bars">' + items.map((it) => {
    const v = it.v, vg = it.vaag ? ' vaag' : '';   // open staaf: kan toeval zijn (meanCi)
    return '<div class="col" data-tip="' + esc(it.tip) + '">' +
      '<div class="half up" style="flex:' + fu.toFixed(3) + '"><div class="b' + (isNum(v) && v > 0 ? vg : ' none') + '" style="height:' + (v > 0 ? hu(v) : 0) + '%"></div></div>' +
      '<div class="half down" style="flex:' + fd.toFixed(3) + '"><div class="b' + (isNum(v) && v < 0 ? vg : ' none') + '" style="height:' + (v < 0 ? hd(v) : 0) + '%"></div></div></div>';
  }).join('') + '</div>';
}

const barLabels = (labels) => '<div class="bar-labels">' + labels.map((l) => '<span>' + esc(l) + '</span>').join('') + '</div>';

function heatCls(p) {
  const a = Math.abs(p);
  return (p >= 0 ? 'heat-g' : 'heat-l') + (a < 0.005 ? 1 : a < 0.015 ? 2 : 3);
}

// Dagrendement van de S&P 500 in euro, per dag. De slotkoers van vandaag volgt morgen; tot dan telt je eigen S&P 500-fonds.
function spDays() {
  const p = indexEur('SP500'), m = new Map(p.slice(1).map((x, i) => [dayKey(x.t), x.v / p[i].v - 1]));
  const b = M.bench, k = M.lastT == null ? null : dayKey(M.lastT);
  if (k != null && !m.has(k) && b && b.label === 'S&P 500' && isNum(b.c.changePct)) m.set(k, b.c.changePct);
  return m;
}
function calendar(returns) {
  const map = new Map(returns.map((d) => [dayKey(d.t), d]));
  const sp = spDays();
  let beat = 0, n = 0;
  const end = returns.length ? new Date(returns[returns.length - 1].t) : new Date();
  const mon = new Date(end); mon.setHours(0, 0, 0, 0); mon.setDate(mon.getDate() - ((mon.getDay() + 6) % 7));
  const start = new Date(mon); start.setDate(start.getDate() - 7 * 12);
  let cells = '';
  for (let w = 0; w < 13; w++) {
    for (let d = 0; d < 5; d++) {
      const day = new Date(start); day.setDate(start.getDate() + w * 7 + d);
      const k = dayKey(day.getTime()), r = map.get(k), s = sp.get(k);
      // Een dag waarvan de orders nog niet binnen zijn, is nog niet te vergelijken
      const cmp = r && !r.open && isNum(s), win = cmp && r.pct > s;
      if (cmp) { n++; if (win) beat++; }
      if (r) cells += '<span class="' + heatCls(r.pct) + (win ? ' heat-win' : '') + '" data-tip="' + esc(fD.format(day) + ': ' + spct(r.pct) + (cmp ? ', S&P 500 ' + spct(s) + (win ? ' (beter)' : '') : '')) + '"></span>';
      else if (day > end) cells += '<span style="visibility:hidden"></span>';
      else cells += '<span data-tip="' + esc(fD.format(day) + ': geen meting') + '"></span>';
    }
  }
  return '<div class="cal-wrap"><div class="cal-days" aria-hidden="true"><span>ma</span><span>di</span><span>wo</span><span>do</span><span>vr</span></div>' +
    '<div class="cal" role="img" aria-label="Resultaat per dag over de laatste 13 weken' + (n ? '; ' + beat + ' van ' + n + ' dagen beter dan de S&amp;P 500' : '') + '">' + cells + '</div></div>' +
    '<div class="heat-key" aria-hidden="true">gedaald <i class="heat-l3"></i><i class="heat-l2"></i><i class="heat-l1"></i><i class="heat-g1"></i><i class="heat-g2"></i><i class="heat-g3"></i> gestegen</div>' +
    (n ? '<div class="heat-key" aria-hidden="true"><i class="heat-win"></i> beter dan de S&amp;P 500 (' + beat + ' van ' + n + ' dagen)</div>' : '');
}

// ---------- Bouwstenen ----------
const stag = (html, i) => html.replace(/^<(\w+)/, '<$1 style="--i:' + i + '"');
const fill = (id, items) => { $(id).innerHTML = items.map(stag).join(''); };

// ---------- Lange lijsten: eerst een deel, de rest met "Meer tonen" ----------
// moreRows('sleutel', regels, 20, 'plan') geeft de eerste 20 regels (rows) en een knop (btn) die de rest toont.
// De keuze geldt tot je de pagina herlaadt; de knop tekent alleen de genoemde weergave opnieuw.
const moreOpen = new Set();
function moreRows(key, rows, n, view) {
  const all = moreOpen.has(key);
  const shown = all || rows.length <= n ? rows : rows.slice(0, n);
  const btn = rows.length <= n ? '' : '<button type="button" class="btn ghost more-rows" data-more="' + esc(key) + '" data-more-view="' + esc(view) + '" aria-expanded="' + all + '">' +
    (all ? '<span>Minder tonen</span>' : '<span>Meer tonen</span> <span class="muted">(' + NI.format(rows.length - n) + ')</span>') + '</button>';
  return { rows: shown.join(''), btn };
}
document.addEventListener('click', (e) => {
  const t = /** @type {Element} */ (e.target);
  const b = /** @type {HTMLElement|null} */ (t && t.closest ? t.closest('[data-more]') : null);
  if (!b) return;
  const key = b.dataset.more || '';
  if (moreOpen.has(key)) moreOpen.delete(key); else moreOpen.add(key);
  refresh(b.dataset.moreView || '');
  if (ui.detail) renderDetail(false);
  const again = /** @type {HTMLElement|null} */ (document.querySelector('[data-more="' + (window.CSS && CSS.escape ? CSS.escape(key) : key) + '"]'));
  if (again) again.focus({ preventScroll: true });
});

// Kerncijfer als tegel (desktop) of kaart (telefoon)
function stat(k, v, sub, cls, extra) {
  const flush = !!extra && extra.indexOf('spark') !== -1;
  const base = mode === 'm' ? 'm-stat' : 'tile';
  return '<section class="' + base + (flush ? '' : ' pad') + '"><span class="k">' + esc(k) + '</span>' +
    '<span class="v ' + (cls || '') + '">' + esc(v) + '</span>' + (sub ? '<span class="sub">' + esc(sub) + '</span>' : '') + (extra || '') + '</section>';
}

const split = (a, b) => '<div class="meter split" aria-hidden="true"><div style="flex:' + a + ';background:' + C.gain + '"></div><div style="flex:' + b + ';background:' + C.loss + '"></div></div>';

function kvList(rows) {
  return '<dl class="kv">' + rows.map(([k, v, c]) => '<div><dt>' + esc(k) + '</dt><dd' + (c ? ' class="' + c + '"' : '') + '>' + esc(v) + '</dd></div>').join('') + '</dl>';
}

function rangeStrip(c) {
  let lo = Math.min(isNum(c.atl) ? c.atl : c.low, c.low);
  let hi = Math.max(isNum(c.ath) ? c.ath : c.high, c.high);
  if (!isNum(lo) || !isNum(hi)) return '<p class="muted">Nog geen metingen van vandaag.</p>';
  if (!(hi > lo)) { const pad = Math.max(Math.abs(hi) * 0.005, 0.01); lo -= pad; hi += pad; }
  const p = (v) => (((v - lo) / (hi - lo)) * 100).toFixed(2) + '%';
  return '<div class="range" role="img" aria-label="' + esc('Vandaag tussen ' + eur(c.low) + ' en ' + eur(c.high) + ', nu ' + eur(c.value) + '. Laagste gemeten ' + eur(lo) + ', hoogste gemeten ' + eur(hi)) + '">' +
    '<div class="rail"></div><div class="today" style="left:' + p(c.low) + ';width:calc(' + p(c.high) + ' - ' + p(c.low) + ')"></div>' +
    (isNum(c.avg) ? '<div class="avg" style="left:' + p(c.avg) + '"></div>' : '') +
    '<div class="now" style="left:' + p(c.value) + '"></div></div>' +
    '<div class="range-labels"><span>Laagste gemeten ' + esc(eur(lo)) + '</span><span>Hoogste gemeten ' + esc(eur(hi)) + '</span></div>';
}

function patternTiles(tk, s) {
  const hp = hourPattern(tk);
  const wp = weekdayPattern(s.returns);
  const edges = [-Infinity, -0.03, -0.02, -0.01, -0.005, 0, 0.005, 0.01, 0.02, 0.03, Infinity];
  const names = ['< −3%', '−3 tot −2%', '−2 tot −1%', '−1 tot −0,5%', '−0,5 tot 0%', '0 tot 0,5%', '0,5 tot 1%', '1 tot 2%', '2 tot 3%', '> 3%'];
  const hist = names.map((nm, i) => {
    const c = s.returns.filter((d) => d.pct >= edges[i] && d.pct < edges[i + 1]).length;
    return { v: c, color: i < 5 ? C.loss : C.gain, tip: nm + ': ' + days(c) };
  });
  const maxN = (L) => Math.max(0, ...L.map((x) => x.n));
  // Wat er echt uitspringt, in woorden; bij zoveel staven is er af en toe één die dat door toeval doet
  const out = (L, nm) => {
    const z = L.filter((x) => !x.vaag);
    return (z.length ? 'Alleen ' + z.map(nm).join(', ') + (z.length === 1 ? ' wijkt' : ' wijken') + ' duidelijk af van nul (dichte staaf); ook dat kan bij zoveel staven nog toeval zijn. Een open staaf kan toeval zijn.' : 'Niets wijkt duidelijk af van nul: dit kan allemaal toeval zijn (open staven).');
  };
  const note = (t) => '<p class="sub" style="margin-top:8px">' + esc(t) + '</p>';
  const few = (min) => '<p class="muted">' + esc(tooFew(s.n, min)) + '.</p>';
  return [
    '<section class="tile pad"><h3>Resultaat per dag</h3>' + (s.n ? calendar(s.returns) : '<p class="muted">Nog geen dagen gemeten.</p>') + '</section>',
    '<section class="tile pad"><h3>Wanneer beweegt het?</h3>' +
      (maxN(hp) >= OBS_MIN ? bars(hp.map((h) => ({ v: h.v, vaag: h.vaag, tip: h.hr + ':00–' + (h.hr + 1) + ':00: ' + (isNum(h.v) ? spct(h.v) + ' gemiddeld over ' + days(h.n) + '; ' + ciText(h) : 'te weinig metingen (' + h.n + ')') }))) +
        barLabels(hp.map((h) => (h.hr % 2 === 0 ? String(h.hr) : ''))) + note('Gemiddelde verandering per uur van de dag. ' + out(hp, (h) => h.hr + ' tot ' + (h.hr + 1) + ' uur'))
        : '<p class="muted">Een gemiddelde per uur zegt pas iets na ' + OBS_MIN + ' dagen met metingen; je hebt er nu ' + maxN(hp) + '.</p>') + '</section>',
    '<section class="tile pad"><h3>Per weekdag</h3>' +
      (maxN(wp) >= OBS_MIN ? bars(wp.map((d) => ({ v: d.v, vaag: d.vaag, tip: d.nm + ': ' + (isNum(d.v) ? spct(d.v) + ' gemiddeld over ' + days(d.n) + '; ' + ciText(d) : 'te weinig metingen (' + d.n + ')') }))) +
        barLabels(wp.map((d) => d.short)) + note('Gemiddeld dagresultaat per weekdag. ' + out(wp, (d) => d.nm))
        : '<p class="muted">Een gemiddelde per weekdag zegt pas iets na ' + OBS_MIN + ' weken; je hebt er nu ' + maxN(wp) + '.</p>') + '</section>',
    '<section class="tile pad"><h3>Hoe groot zijn de dagbewegingen?</h3>' +
      (s.n >= MIN_DAYS_SD ? bars(hist, true) + barLabels(['−3%', '', '', '', '', '0', '', '', '', '+3%']) + note('Aantal dagen per grootte van de beweging.') : few(MIN_DAYS_SD)) + '</section>',
  ];
}

// Kerncijfers van de portefeuille (kaarten), gedeeld door desktop en telefoon
function kpiCards() {
  const W = M.weeks, newDep = depositsBetween(Date.now() - 7 * DAY, Date.now());
  const wk = (f) => W.filter((w) => isNum(w[f])).map((w) => ({ t: w.t, v: w[f] }));
  const unreal = sum(M.companies.map((c) => (isNum(c.unreal) ? c.unreal : 0)));
  const none = M.canImport ? 'Nog geen weekmeting' : 'De eerste weekmeting volgt zaterdag';
  return [
    clickable(stat('Accountwaarde', eur(M.accountNow), M.cash != null ? 'beleggingen ' + eur(M.totalValue) + ' + ' + eur(M.cash) + ' vrij saldo' : 'alleen beleggingen; vrij saldo volgt na een weekmeting', '',
      spark(wk('accountValue').concat(M.lastT ? [{ t: M.lastT, v: M.accountNow }] : []), C.accent)), '@account', 'Accountwaarde: bekijk waar je geld zit'),
    isNum(M.netDep) ? clickable(stat('Netto gestort', eur(M.netDep), Math.abs(newDep) >= 0.01 ? seur(newDep) + ' in de laatste week' : 'geen storting in de laatste week', '', spark(wk('netDeposits').concat(M.lastT ? [{ t: M.lastT, v: M.netDep }] : []), C.ink2)), DEP, 'Netto gestort: bekijk je stortingen', 'Stortingen')
      : stat('Netto gestort', '–', none, '', ''),
    isNum(M.result) ? clickable(stat('Totaal resultaat', seur(M.result), spct(M.resultPct) + ' op je inleg', tone(M.result), spark(wk('totalResult').concat(M.lastT ? [{ t: M.lastT, v: M.result }] : []), toneColor(M.result))), RES, 'Totaal resultaat: bekijk waar het vandaan komt', 'Opbouw')
      : stat('Totaal resultaat', '–', none, '', ''),
    clickable(stat('Ongerealiseerd', seur(unreal), 'open posities, nu', tone(unreal), spark(wk('unrealized'), toneColor(unreal))), RES, 'Ongerealiseerd: bekijk het per positie', 'Per positie'),
  ];
}

// Maak van een kaart een knop die inzoomt
function clickable(html, key, label, more) {
  return html.replace(/^<section class="([^"]*)">/, '<button type="button" class="$1 clickable" data-ticker="' + key + '" aria-label="' + esc(label) + '">')
    .replace(/<\/section>$/, '<span class="more" aria-hidden="true">' + esc(more || 'Verdeling') + ' ›</span></button>');
}

function statCards(S) {
  const W = M.weeks, last = W[W.length - 1];
  const wr = W.filter((w) => isNum(w.weekResultPct));
  let idx = 1;
  const chain = wr.map((w) => { idx *= 1 + w.weekResultPct; return { t: w.t, v: idx - 1 }; });
  const twr = wr.length ? idx - 1 : null;
  const posW = wr.filter((w) => w.weekResultPct > 0).length;
  const T = M.tot;
  const dd = isNum(T.ath) && T.ath > 0 ? (T.value - T.ath) / T.ath : null;
  const top3 = M.companies.slice().sort((a, b) => b.value - a.value).slice(0, 3);
  const top3w = sum(top3.map((c) => c.weight || 0));
  const noWeeks = M.canImport ? 'Neem je weken over via Instellingen' : 'Na de tweede weekmeting';
  return [
    stat('Rendement zonder stortingen', twr == null ? '–' : spct1(twr), wr.length ? 'tijdgewogen, over ' + wr.length + (wr.length === 1 ? ' week' : ' weken') : noWeeks, tone(twr), chain.length > 1 ? spark([{ t: 0, v: 0 }].concat(chain), toneColor(twr)) : ''),
    stat('Weken met winst', wr.length ? posW + ' van ' + wr.length : '–', wr.length ? P1.format(posW / wr.length) + ' van de weken' : noWeeks, '', wr.length ? split(posW, wr.length - posW) : ''),
    stat('Dagen gestegen', S.n ? S.up + ' van ' + S.n : '–', S.n ? streakText(S) : 'Nog geen dagen gemeten', '', S.n ? split(S.up, S.down) : ''),
    stat('Beste dag', S.best ? spct(S.best.pct) : '–', S.best ? fD.format(S.best.t) + '. Slechtste: ' + spct(S.worst.pct) + ' op ' + fD.format(S.worst.t) + (S.returns.some((d) => d.open) ? '. ' + openNote() : '') : tooFew(S.n, MIN_DAYS_BEST), tone(S.best && S.best.pct)),
    clickable(stat('Beweeglijkheid', isNum(S.sd) ? '± ' + P1.format(S.sd) + ' per dag' : '–', isNum(S.sd) ? 'gemiddelde afwijking van het dagresultaat' : tooFew(S.n, MIN_DAYS_SD)), RISK, 'Beweeglijkheid: bekijk je risico en wat het verlaagt', 'Risico'),
    stat('Tot hoogste gemeten', dd == null ? '–' : dd >= -0.0005 ? 'Op het hoogste punt' : spct1(dd), isNum(T.ath) ? 'hoogste ' + eur(T.ath) + ' sinds ' + fDM.format(M.since) : '', dd != null && dd < -0.0005 ? 'loss' : ''),
    stat('Grootste 3 posities', top3.length ? P1.format(top3w) : '–', top3.map((c) => c.tk).join(', ') + ' samen', '', '<div class="meter" aria-hidden="true"><div style="width:' + (top3w * 100).toFixed(1) + '%"></div></div>'),
    stat('Vrij saldo', last && isNum(last.cash) ? eur(last.cash) : '–', last && isNum(last.cash) && last.accountValue ? P1.format(last.cash / last.accountValue) + ' van je accountwaarde' : noWeeks),
  ].concat(moreStatCards(S, wr));
}

// Extra kerncijfers: terugval, markt, spreiding, weken en dividend
function moreStatCards(S, wr) {
  const out = [];
  // Grootste terugval: van een piek naar het laagste punt daarna, op de dagresultaten (aankopen tellen niet mee)
  let idx = 1, peak = 1, mdd = 0, peakT = null, ddFrom = null, ddTo = null;
  const ddPts = [];
  S.returns.forEach((d) => {
    idx *= 1 + d.pct;
    if (idx > peak) { peak = idx; peakT = d.t; }
    const dd = idx / peak - 1;
    if (dd < mdd) { mdd = dd; ddFrom = peakT; ddTo = d.t; }
    ddPts.push({ t: d.t, v: dd });
  });
  out.push(stat('Grootste terugval', S.n >= MIN_DAYS_SD ? (mdd < -0.0005 ? spct1(mdd) : 'Geen') : '–',
    S.n < MIN_DAYS_SD ? tooFew(S.n, MIN_DAYS_SD) : mdd < -0.0005 ? 'van piek tot dal' + (ddFrom ? ', ' + fDM.format(ddFrom) + ' tot ' + fDM.format(ddTo) : ' vanaf de start') : 'nog geen daling na een piek',
    S.n >= MIN_DAYS_SD && mdd < -0.0005 ? 'loss' : '', S.n >= MIN_DAYS_SD ? spark(ddPts, C.loss) : ''));

  // Jij tegenover de markt over dezelfde dagen
  const b = M.bench;
  if (b) {
    const bm = new Map(dailyReturns(b.c.tk).map((d) => [dayKey(d.t), d.pct]));
    const pairs = S.returns.filter((d) => bm.has(dayKey(d.t)));
    let mine = 1, mkt = 1;
    const diffPts = pairs.map((d) => { mine *= 1 + d.pct; mkt *= 1 + bm.get(dayKey(d.t)); return { t: d.t, v: mine - mkt }; });
    const diff = mine - mkt;
    out.push(stat('Jij tegenover de markt', pairs.length >= MIN_DAYS_BEST ? sgn(diff * 100, N2) + ' pp' : '–',
      pairs.length >= MIN_DAYS_BEST ? 'jij ' + spct1(mine - 1) + ', ' + b.label + ' ' + spct1(mkt - 1) + ' over ' + days(pairs.length) : tooFew(pairs.length, MIN_DAYS_BEST),
      pairs.length >= MIN_DAYS_BEST ? tone(diff) : '', pairs.length >= MIN_DAYS_BEST ? spark([{ t: pairs[0].t - DAY, v: 0 }].concat(diffPts), toneColor(diff)) : ''));
  }

  // Spreiding: met hoeveel even grote posities je portefeuille overeenkomt
  const ws = M.companies.map((c) => c.weight || 0);
  const hhi = sum(ws.map((w) => w * w));
  const eff = hhi > 0 ? 1 / hhi : null;
  out.push(stat('Spreiding', eff ? '≈ ' + N1.format(eff) + ' posities' : '–',
    eff ? 'zo gespreid als ' + Math.round(eff) + ' even grote posities; je hebt er ' + M.companies.length : '', '',
    eff ? '<div class="meter" aria-hidden="true"><div style="width:' + Math.min(100, (eff / M.companies.length) * 100).toFixed(1) + '%"></div></div>' : ''));

  // Posities in de plus
  const withRes = M.companies.filter((c) => isNum(c.unreal));
  const plus = withRes.filter((c) => c.unreal > 0).length;
  const bestP = withRes.slice().sort((x, y) => (y.resultPct || 0) - (x.resultPct || 0))[0];
  out.push(stat('Posities in de plus', withRes.length ? plus + ' van ' + withRes.length : '–',
    bestP ? 'beste ' + bestP.tk + ' ' + spct1(bestP.resultPct) : '', '', withRes.length ? split(plus, withRes.length - plus) : ''));

  // Beste en slechtste week in euro
  const best = wr.reduce((x, w) => (!x || w.weekResult > x.weekResult ? w : x), null);
  const worst = wr.reduce((x, w) => (!x || w.weekResult < x.weekResult ? w : x), null);
  out.push(stat('Beste week', best ? seur(best.weekResult) : '–',
    best ? 'tot ' + fDM.format(best.t) + '. Slechtste ' + seur(worst.weekResult) + ' tot ' + fDM.format(worst.t) : 'Na de tweede weekmeting', best ? tone(best.weekResult) : ''));

  // Gemiddelde dag
  const day1 = meanCi(S.returns.map((d) => d.pct)), avg = day1.v;
  out.push(stat('Gemiddelde dag', isNum(avg) ? spct(avg) : '–', isNum(avg) ? '≈ ' + seur(avg * M.totalValue) + ' bij je huidige waarde, over ' + days(S.n) + (day1.vaag ? '; kan toeval zijn' : '') : tooFew(S.n, OBS_MIN), day1.vaag ? '' : tone(avg)));

  // Dividend
  const E = M.ev;
  out.push(stat('Dividend, 12 maanden', E.loaded ? eur(E.last12) : '–',
    !E.loaded ? 'na de eerste dagelijkse ophaalronde' : E.received.length ? (isNum(E.yieldOnCost) ? P2.format(E.yieldOnCost) + ' op je inleg' : '') : 'nog geen uitkering ontvangen', E.last12 > 0 ? 'gain' : ''));
  const T = M.tx;
  out.push(stat('Gerealiseerd resultaat', T.has ? seur(T.realised) : '–', T.has ? T.sells.length + ' verkopen, ' + eur(T.fees) + ' kosten betaald' : 'na het ophalen van je orders', T.has ? tone(T.realised) : ''));
  out.push(stat('Valuta-effect', isNum(T.fx) ? seur(T.fx) : '–', isNum(T.fx) ? 'door de wisselkoers, in je ongerealiseerde resultaat' : 'volgt bij de volgende meting', tone(T.fx)));
  out.push(stat('Dividend komende 90 dagen', E.loaded ? '≈ ' + eur(E.next90) : '–',
    E.loaded ? E.divs.filter((d) => d.t <= dayStart(Date.now()) + 90 * DAY).length + ' uitkeringen aangekondigd of verwacht' : 'na de eerste dagelijkse ophaalronde'));
  return out;
}

function statsNote(S) {
  return S.n ? 'Op basis van ' + days(S.n) + ' sinds ' + fD.format(S.returns[0].t) + '.' : '';
}

function weekCards() {
  const W = M.weeks;
  if (!W.length) {
    return ['<p class="empty">Nog geen weekmetingen. ' + (M.canImport
      ? '<button type="button" class="linklike" data-act="import">Neem je weken over uit de Google Sheet</button>, of wacht op de eerste meting zaterdag.'
      : 'De eerste volgt zaterdag rond 09:00.') + '</p>'];
  }
  const wr = W.filter((w) => isNum(w.weekResult));
  const best = wr.reduce((b, w) => (!b || w.weekResult > b.weekResult ? w : b), null);
  const worst = wr.reduce((b, w) => (!b || w.weekResult < b.weekResult ? w : b), null);
  const sorted = M.companies.slice().sort((a, b) => b.value - a.value);
  const shades = ['#1E3A8A', '#2B5BD7', '#5B86E5', '#8FAEF0', '#BFD0F7'];
  const topN = sorted.slice(0, 5), rest = sorted.slice(5);
  const restVal = sum(rest.map((c) => c.value));
  const pctOf = (v) => (M.totalValue ? P1.format(v / M.totalValue) : '–');
  return [
    '<section class="tile pad"><h3>Accountwaarde en inleg</h3><div class="chart" data-chart="weeks" style="height:150px"></div>' +
      '<div class="xlabels" data-x="weeks"></div><div class="legend" style="margin-top:8px"><span><i style="background:' + C.accent + '"></i>Accountwaarde</span><span><i class="dash"></i>Netto gestort</span></div></section>',
    '<section class="tile pad"><h3>Resultaat per week</h3>' +
      (wr.length ? bars(wr.map((w) => ({ v: w.weekResult, tip: 'Week tot ' + fDM.format(w.t) + ': ' + seur(w.weekResult) + ' (' + spct(w.weekResultPct) + ')' }))) +
        '<div class="bar-labels"><span style="text-align:left">' + esc(fDM.format(wr[0].t)) + '</span><span style="text-align:right">' + esc(fDM.format(wr[wr.length - 1].t)) + '</span></div>' +
        '<p class="sub" style="margin-top:8px">Zonder stortingen. Beste week ' + esc(seur(best.weekResult)) + ', slechtste ' + esc(seur(worst.weekResult)) + '.</p>'
        : '<p class="muted">Na de tweede weekmeting zie je hier het resultaat per week.</p>') + '</section>',
    '<section class="tile pad"><h3>Verdeling</h3><div class="stack" role="img" aria-label="Verdeling van de portefeuille">' +
      topN.map((c, i) => '<div style="flex:' + c.value + ';background:' + shades[i] + '" data-tip="' + esc(c.tk + ': ' + pctOf(c.value)) + '"></div>').join('') +
      (rest.length ? '<div style="flex:' + restVal + ';background:#CDD3DD" data-tip="' + esc('Overig: ' + pctOf(restVal)) + '"></div>' : '') + '</div>' +
      '<div class="legend-list">' + topN.map((c, i) =>
        '<button type="button" data-ticker="' + esc(c.tk) + '"><i style="background:' + shades[i] + '"></i><span class="nm">' + esc(c.tk) + ' <span class="muted">' + esc(c.name) + '</span></span><b>' + esc(pctOf(c.value)) + '</b></button>').join('') +
      (rest.length ? '<button type="button" data-goto="bedrijven"><i style="background:#CDD3DD"></i><span class="nm">Overig (' + rest.length + ')</span><b>' + esc(pctOf(restVal)) + '</b></button>' : '') + '</div></section>',
  ];
}

function drawWeekChart(root) {
  const host = root.querySelector('[data-chart="weeks"]');
  if (!host) return;
  const W = M.weeks;
  lineChart(host, [
    { pts: W.map((w) => ({ t: w.t, v: w.accountValue })), color: C.accent, area: true, label: 'Accountwaarde' },
    { pts: W.filter((w) => isNum(w.netDeposits)).map((w) => ({ t: w.t, v: w.netDeposits })), color: C.ink2, dash: true, width: 2, label: 'Netto gestort' },
  ], { top: 0.08, bottom: 0.08, xl: root.querySelector('[data-x="weeks"]'), xcount: 2, xfmt: (t) => fDM.format(t), tfmt: (t) => 'Week tot ' + fDM.format(t), empty: 'Na de tweede weekmeting zie je hier het verloop.' });
}

// Speldjes op de grote grafiek (alleen op de computer; de telefoon toont de kale lijn): het hoogste punt,
// stortingen en je eigen aan- en verkopen in de gekozen periode. kind bepaalt de kleur (zie ontwerp.css).
const HERO_PIN_KINDS = [['high', 'Hoogste punt'], ['dep', 'Storting of opname'], ['buy', 'Jij kocht'], ['sell', 'Jij verkocht'], ['note', 'Aantekening']];
// Een dagpunt staat op middernacht en toont de stand aan het eind van die dag: dan telt alleen de dag
function pinAt(pts) {
  const daily = ptSpan(pts) === DAY;
  return (t) => nearestIdx(pts, daily ? dayStart(t) : t);
}
function heroMarkers(pts, range) {
  const at = pinAt(pts);
  /** @type {any[]} */
  const markers = [];
  if (pts.length > 2) {
    // Het hoogste gemeten punt (een teruggerekend deel telt niet mee)
    let mi = Math.max(0, pts.findIndex((p) => !p.est));
    pts.forEach((p, i) => { if (!p.est && p.v > pts[mi].v) mi = i; });
    markers.push({ i: mi, label: 'hoogste ' + eur(pts[mi].v), kind: 'high' });
    // Stortingen en opnames: met hun echte tijdstip als de Worker ze kent, anders bij de weekmeting
    const D = (M.deposits || []).filter((x) => x.t >= pts[0].t && x.t <= pts[pts.length - 1].t + (ptSpan(pts) || HOUR));
    if (D.length && range !== 'detail') {
      D.slice(-4).forEach((x) => {
        const i = at(x.t);
        const label = (x.v > 0 ? 'storting ' : 'opname ') + eur(Math.abs(x.v));
        const same = markers.find((m) => m.i === i);
        if (same) { same.label += ' · ' + label; same.deps = (same.deps || []).concat(x); } else markers.push({ i, label, kind: 'dep', deps: [x] });
      });
    } else if (!(M.deposits || []).length && (range === 'all' || range === '1m')) {
      M.weeks.filter((w) => isNum(w.newDeposits) && w.newDeposits > 0 && w.t >= pts[0].t && w.t <= pts[pts.length - 1].t + DAY)
        .slice(-3).forEach((w) => { const i = at(w.t); if (i !== mi) markers.push({ i, label: 'storting ' + eur(w.newDeposits), kind: 'dep', deps: [{ t: w.t, v: w.newDeposits }] }); });
    }
    if (range !== 'detail' && M.tx && M.tx.trades) {
      // Kocht je op de dag van een storting, dan staat dat bij de storting: anders ligt het ene speldje over het andere
      heroTradePins(pts).forEach((x) => { const d = markers.find((m) => m.i === x.i && m.deps); if (d) d.label += ' · ' + x.label; else markers.push(x); });
    }
  }
  // Eigen aantekeningen (idee 21)
  if (pts.length > 1 && typeof chartNoteMarkers === 'function') {
    chartNoteMarkers(pts).concat(ddMerk(pts)).forEach((n) => {
      const i = nearestIdx(pts, n.t);
      const same = markers.find((m) => m.i === i && m.kind === 'note');
      if (same) same.label += ' · ' + n.label; else markers.push({ i, label: n.label, kind: 'note' });
    });
  }
  // Rentebesluiten komen achteraan en schuiven aan bij een speldje dat er al staat (js/55-momenten.js)
  if (range !== 'detail' && pts.length > 1) {
    moRatePins(pts).forEach((r) => {
      const i = at(r.t), same = markers.find((m) => m.i === i);
      if (same) same.label += ' · ' + r.label; else markers.push({ i, label: r.label, kind: 'rate' });
    });
  }
  return markers;
}

// Aan- en verkopen als speldjes: alle orders in de periode, per punt van de lijn en per kant gebundeld (bij dagpunten
// dus één speldje voor alle aankopen van die dag en één voor de verkopen). Bij heel veel punten de nieuwste HERO_TRADE_MAX.
const HERO_TRADE_MAX = 40;
function heroTradePins(pts) {
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t + (ptSpan(pts) || HOUR);
  const groups = new Map(), at = pinAt(pts);
  M.tx.trades.filter((x) => isNum(x.t) && x.t >= t0 && x.t <= t1).forEach((x) => {
    const i = at(x.t);
    if (i == null) return;
    const kind = x.side === 'SELL' ? 'sell' : 'buy';
    const k = i + kind;
    if (!groups.has(k)) groups.set(k, { i, kind, list: [] });
    groups.get(k).list.push(x);
  });
  return [...groups.values()].sort((a, b) => a.i - b.i).slice(-HERO_TRADE_MAX).map((g) => {
    const word = g.kind === 'sell' ? 'verkoop' : 'koop';
    const sum = g.list.reduce((s, x) => s + Math.abs(x.net || 0), 0);
    const tks = [...new Set(g.list.map((x) => x.tk))];
    const label = g.list.length === 1 ? word + ' ' + g.list[0].tk + ' ' + eur(sum)
      : g.list.length + (g.kind === 'sell' ? ' verkopen' : ' aankopen') + ' (' + (tks.length > 3 ? tks.slice(0, 3).join(', ') + ' en ' + (tks.length - 3) + ' meer' : tks.join(', ')) + ') ' + eur(sum);
    return { i: g.i, label, kind: g.kind };
  });
}

// Legenda onder de grote grafiek: alleen de soorten speldjes die er nu staan
function heroLegend(p, markers) {
  const host = $(p + 'hero-legend');
  if (!host) return;
  const has = new Set(mode === 'm' ? [] : markers.map((m) => m.kind));
  host.innerHTML = HERO_PIN_KINDS.filter(([k]) => has.has(k)).map(([k, l]) => '<span class="mk-' + k + '"><i aria-hidden="true"></i>' + esc(l) + '</span>').join('') + (mode === 'm' ? '' : moRateBtn());
}

function segButtons(host, opts, current, onPick) {
  host.innerHTML = opts.map(([k, l]) => '<button type="button" data-k="' + k + '" aria-pressed="' + (k === current) + '">' + esc(l) + '</button>').join('');
  host.onclick = (e) => { const b = e.target.closest('button[data-k]'); if (b) onPick(b.dataset.k); };
}

// Groei in procent vanaf het eerste punt, stap voor stap zonder stortingen (met vrij saldo) of zonder aan- en verkopen
// (zonder saldo; clean: de reeks heeft ze er al uit). Elk punt houdt het bedrag in a, voor de tooltip en het meten.
// Een uur- of dagpunt toont de stand aan het eind ervan, dus geld dat toen bijkwam valt in de stap naar dat punt.
function heroGrowth(pts, clean) {
  const cash = !!cashModel(), sh = ptSpan(pts) === DAY ? DAY : 0, end = (x) => (isNum(x.s) ? x.s : x.t + sh);
  const trades = (M.tx && M.tx.trades) || [];
  const flow = (a, b) => (cash ? depositsBetween(a, b) : clean ? 0
    : trades.reduce((s, x) => (isNum(x.t) && x.t > a && x.t <= b ? s + (x.side === 'SELL' ? -1 : 1) * Math.abs(x.net || 0) : s), 0));
  let f = 1, prev = null;
  return pts.map((x) => {
    if (!isNum(x.v)) return { t: x.t, v: null, a: x.v };
    if (prev && prev.v > 0) { const r = (x.v - flow(end(prev), end(x))) / prev.v; if (r > 0) f *= r; }
    prev = x;
    return { t: x.t, v: f - 1, a: x.v, est: x.est, s: x.s };
  });
}

function drawHero(p, animate) {
  const r = heroRangeNow();
  const pts = heroSeries(r);
  viewHashSync();   // periode in de link (idee 37)
  // Periodekeuze (bewaard per apparaat) en de keuze voor een vergelijkingslijn: zie js/21-overzicht.js
  segButtons($(p + 'hero-ranges'), heroRangeList(), r, (k) => { ui.heroRange = k; saveHeroRange(k); if (typeof heroCmpFitRange === 'function') heroCmpFitRange(k); drawHero(p, true); });
  heroCmpButtons(p);
  const cmp = heroCmpSets(pts, r);
  const alt = cmp.main || null;   // Resultaat of Vorig jaar: de hoofdlijn zelf is dan een andere reeks
  const pins = alt ? [] : heroMarkers(pts, r);
  // Op de computer staat de waarde over de grafiek heen: de lijn blijft in het onderste deel
  // Teruggerekend deel (vóór de eerste meting): een lichtere streeplijn, het gemeten deel de gewone lijn
  const nEst = alt ? 0 : pts.filter((x) => x.est).length;
  const cash = !!cashModel();
  const raw = seriesFor(TOTAL, r);
  // De lijn toont de groei in procent (het bedrag staat in de tooltip); alleen naast de streeplijn Netto gestort blijft hij in euro
  const growth = !alt && heroCmp !== 'dep';
  const G = growth ? heroGrowth(pts, !cash && pts !== raw && !nEst) : pts;
  const gfmt = growth ? spct : alt && alt.fmt;
  const mainPts = alt ? alt.pts : nEst ? G.map((x) => (x.est ? { t: x.t, v: null, a: x.a, s: x.s } : x)) : G;
  const estSet = nEst ? [{ pts: G.slice(0, nEst + 1).map((x) => ({ t: x.t, v: x.v })), color: C.accent, dash: true, width: 2, label: 'Teruggerekend', fmt: gfmt }] : [];
  // De maatstaf staat op het eerste punt gelijk aan jouw waarde: als groei is dat zijn eigen procent vanaf dat punt
  const cmpSets = growth && pts[0] && pts[0].v > 0 ? cmp.sets.map((s) => Object.assign({}, s, { fmt: spct, pts: s.pts.map((x) => ({ t: x.t, v: isNum(x.v) ? x.v / pts[0].v - 1 : null })) })) : cmp.sets;
  const tf = tFmt(r, pts);
  const label = alt ? alt.label : growth ? 'Groei' : cash ? 'Beleggingen + vrij saldo' : 'Jouw beleggingen';
  // Meten rekent in euro: de groeipunten geven hun bedrag mee
  const amt = (x) => (growth ? { t: x.t, v: x.a, s: x.s } : x);
  lineChart($(p + 'hero-chart'), /** @type {any[]} */ ([{ pts: mainPts, color: C.accent, width: 2.5, label, fill: !alt, fmt: gfmt }]).concat(estSet, cmpSets), {
    animate, markers: pins, xl: $(p + 'hero-x'), xpos: true, xcount: p ? 3 : 5, xfmt: xFmt(r, pts), tfmt: tf, top: p ? undefined : 0.44,
    fmt: gfmt, zero: growth || !!(alt && alt.zero), download: label,
    fine: alt ? undefined : (a, b) => {
      const f = withCash(heroFine(a, b, p), HOUR);
      if (!growth || f.length < 2) return f;
      // Uurpunten bij inzoomen: verder vanaf de groei op het eerste uurpunt
      const base = priceOn(G.filter((x) => isNum(x.v)), f[0].t), g0 = base ? 1 + base.v : 1;
      return heroGrowth(f, false).map((x) => Object.assign(x, { v: isNum(x.v) ? g0 * (1 + x.v) - 1 : null }));
    },
    fineTfmt: (t) => fDT.format(t),
    measure: alt ? true : (a, b, done, seg) => heroMeasure(amt(a), amt(b), done, r, tf, seg && seg.map(amt)), measureEl: $(p + 'hero-measure'),
    empty: 'Nog te weinig metingen voor deze periode. De tracker meet op werkdagen de hele dag, elke 10 minuten.',
  });
  // Zei de lijn iets anders dan de waarde zelf, dan staat erbij dat aan- en verkopen eruit zijn gehaald
  heroLegend(p, pins);
  moDepShow();
  const tradesOut = !alt && !cash && !nEst && pts !== raw && pts.some((x, i) => raw[i] && Math.abs(x.v - raw[i].v) > 0.5);
  const cashNote = cash && !alt ? 'De lijn is je beleggingen plus je vrije saldo: een aan- of verkoop geeft geen sprong, een storting of opname wel.' : '';
  const H = nEst && typeof heroHistory === 'function' ? heroHistory() : null;
  const estNote = nEst ? 'Streeplijn tot ' + fD.format(pts[nEst].t) + ': teruggerekend uit je orders en de slotkoersen van die dagen' +
    (H && H.fallback ? '; waar geen koers bekend is, telt de aankoopprijs' : '') + '. Een schatting, geen meting.' : '';
  const depTip = mode !== 'm' && pins.some((x) => x.deps) ? 'Klik op een storting om te zien wat dat geld sindsdien deed.' : '';
  const measureTip = mode === 'm' ? 'Tik op Meten en sleep over de grafiek om twee momenten te vergelijken.' : 'Sleep met Shift ingedrukt (of na Meten) over de grafiek om twee momenten te vergelijken.';
  const growthNote = growth ? 'De lijn toont je groei in procent sinds het begin van de periode, zonder stortingen en opnames. Beweeg over de grafiek voor het bedrag; de speldjes laten zien waar het bedrag door een storting of order veranderde.' : '';
  $(p + 'hero-note').textContent = [growthNote, cmp.note, estNote || coverageNote(r, pts), tradesOut ? 'Aan- en verkopen tellen niet mee: de lijn toont de koersbeweging van je huidige posities.' : cashNote, depTip, measureTip].filter(Boolean).join(' ');
  setMini();
}

// Tekst bij een gemeten stuk van de grote grafiek: verschil, wat er gestort is en wat de markt deed (TWR), en na het
// loslaten de posities die het meest bijdroegen (idee 8): elk met zijn koersbeweging, zonder aan- en verkopen
function heroMeasure(a, b, done, range, tf, seg) {
  const d = b.v - a.v;
  const cash = !!cashModel();
  let html = String(tpl`<b>${tf(a.t)} – ${tf(b.t)}</b>: <span class="${tone(d)}">${seur(d)}${a.v ? ' (' + spct(d / a.v) + ')' : ''}</span>`);
  if (cash) {
    const dep = depositsBetween(cashSeen(a), cashSeen(b));
    if (Math.abs(dep) >= 0.01) html += String(tpl`, waarvan ${dep > 0 ? 'gestort' : 'opgenomen'} ${eur(Math.abs(dep))} en door de markt <span class="${tone(d - dep)}">${seur(d - dep)}</span>`);
  }
  // Rendement zonder stortingen (TWR): met het vrije saldo erbij punt voor punt langs de lijn, elke storting uit de stap
  // waarin hij valt; zonder saldo uit de dagrendementen (die laten aan- en verkopen al weg)
  let twr = null;
  if (cash && seg && seg.length >= 2) {
    let f = 1;
    for (let k = 1; k < seg.length; k++) { const p0 = seg[k - 1], p1 = seg[k]; if (p0.v > 0) f *= (p1.v - depositsBetween(cashSeen(p0), cashSeen(p1))) / p0.v; }
    twr = f - 1;
  } else {
    const R = dailyReturns(TOTAL).filter((x) => x.t > dayStart(a.t) && x.t <= dayStart(b.t));
    if (R.length) twr = R.reduce((x, y) => x * (1 + y.pct), 1) - 1;
  }
  if (isNum(twr)) html += String(tpl`. Rendement zonder stortingen <span class="${tone(twr)}">${spct(twr)}</span>`);
  html += '.';
  if (!done) return html;
  const top = heroContrib(a.t, b.t, range);
  if (top.length) html += String(tpl` Meeste invloed: ${top.map((x, i) => tpl`${i ? ', ' : ''}<button type="button" class="linklike" data-ticker="${x.tk}">${x.tk}</button> <span class="${tone(x.d)}">${seur(x.d)}</span>`)}.`);
  return html;
}
// Per huidige positie de koersbeweging tussen twee tijdstippen (alsof je de positie van nu al die tijd had), de drie grootste
function heroContrib(t0, t1, range) {
  const cache = M._mser || (M._mser = new Map());
  const at = (pts, t) => { let p = null; for (const x of pts) { if (x.t <= t) p = x; else break; } return p; };
  return M.companies.map((c) => {
    const k = range + '|' + c.tk;
    if (!cache.has(k)) cache.set(k, marketSeries(c.tk, range));
    const pts = cache.get(k);
    if (!pts.length || pts[0].t > t0 + DAY) return null;
    const pa = at(pts, t0) || pts[0], pb = at(pts, t1);
    return pb && isNum(pa.v) && isNum(pb.v) ? { tk: c.tk, d: pb.v - pa.v } : null;
  }).filter((x) => x && Math.abs(x.d) >= 0.01).sort((x, y) => Math.abs(y.d) - Math.abs(x.d)).slice(0, 3);
}

function changeLine(o) {
  if (!isNum(o.change)) return 'Nog geen metingen van vandaag';
  return seur(o.change) + ' (' + spct(o.changePct) + ') ' + M.dayWord;
}

// Kerncijfers van één bedrijf
function companyInfo(c) {
  const S = statsFor(c.tk);
  const dAll = seriesFor(c.tk, 'all');
  const tMap = new Map(seriesFor(TOTAL, 'all').map((p) => [dayKey(p.t), p.v]));
  const weightHist = dAll.map((p) => { const t = tMap.get(dayKey(p.t)); return t ? { t: p.t, v: p.v / t } : null; }).filter(Boolean);
  const monthAgo = weightHist.filter((p) => p.t <= (M.lastT || Date.now()) - 30 * DAY).pop();
  const dMkt = withoutTrades(c.tk, dAll).pts; // zonder de sprongen van aan- en verkopen
  let runMax = -Infinity;
  const ddHist = dMkt.map((p) => { runMax = Math.max(runMax, p.v); return { t: p.t, v: p.v / runMax - 1 }; });
  const dd = isNum(c.ath) && c.ath > 0 ? (c.value - c.ath) / c.ath : null;
  const price = c.qty ? c.value / c.qty : null;
  const avgBuy = c.qty && isNum(c.cost) ? c.cost / c.qty : null;
  const todayRangePct = isNum(c.high) && isNum(c.low) && c.avg ? (c.high - c.low) / c.avg : null;
  let rangeNote = '';
  if (isNum(todayRangePct) && isNum(c.avgRangePct) && c.avgRangePct > 0 && c.histDays > 2) {
    const ratio = todayRangePct / c.avgRangePct;
    rangeNote = M.dayWord.charAt(0).toUpperCase() + M.dayWord.slice(1) + ' ' + P1.format(todayRangePct) + ' tussen laag en hoog, ' +
      (ratio > 1.3 ? 'drukker dan' : ratio < 0.7 ? 'rustiger dan' : 'ongeveer zoals') + ' gemiddeld (' + P1.format(c.avgRangePct) + ').';
  }
  const T = M.tot;
  const contrib = isNum(c.change) && isNum(T.change) ? seur(c.change) + ' van ' + seur(T.change) : '–';
  const kpis = [
    stat(M.isToday ? 'Vandaag' : 'Laatste handelsdag', seur(c.change), spct(c.changePct) + ' ' + baseText(c), tone(c.change), spark(marketSeries(c.tk, 'today'), toneColor(c.change))),
    stat('Sinds aankoop', spct1(c.resultPct), isNum(c.unreal) ? seur(c.unreal) + ' op ' + eur(c.cost) + ' inleg' : 'geen aankoopgegevens', tone(c.resultPct), spark(dMkt, toneColor(c.resultPct))),
    stat('Deel van portefeuille', isNum(c.weight) ? P1.format(c.weight) : '–', monthAgo ? 'was ' + P1.format(monthAgo.v) + ' op ' + fDM.format(monthAgo.t) : 'van ' + eur(M.totalValue), '', spark(weightHist, C.accent)),
    stat('Tot hoogste gemeten', dd == null ? '–' : dd >= -0.0005 ? 'Op het hoogste punt' : spct1(dd), isNum(c.ath) ? 'hoogste ' + eur(c.ath) + ' sinds ' + fDM.format(M.since) : '', dd != null && dd < -0.0005 ? 'loss' : '', spark(ddHist, C.loss)),
  ];
  const rangeTile = '<section class="tile pad"><h3>Dagbereik binnen de historie</h3>' + rangeStrip(c) +
    '<p class="sub" style="margin-top:10px">Balk: laag tot hoog ' + esc(M.dayWord) + '. Streep: gemiddelde. Punt: nu. ' + esc(rangeNote) + '</p>' +
    '<div style="margin-top:12px">' + kvList([
      ['Opening', eur(c.open)],
      ['Laagste en hoogste', isNum(c.low) ? eur(c.low) + ' – ' + eur(c.high) : '–'],
      ['Gemiddelde', eur(c.avg)],
      ['Boven laagste gemeten', isNum(c.atl) && c.atl > 0 ? spct1((c.value - c.atl) / c.atl) : '–'],
    ]) + '</div></section>';
  const posTile = '<section class="tile pad"><h3>Positie</h3>' + kvList([
    ['Waarde nu', eur(c.value)],
    ['Aantal', c.qty ? N4.format(c.qty) : '–'],
    ['Koers in euro', eur(price)],
    ['Gemiddelde aankoopprijs', eur(avgBuy)],
    ['Ingelegd', eur(c.cost)],
    ['Ongerealiseerd', isNum(c.unreal) ? seur(c.unreal) + ' (' + spct1(c.resultPct) + ')' : '–', tone(c.unreal)],
    ['Bijdrage aan dagresultaat', contrib, tone(c.change)],
  ]) + liveCheckBlock(c.tk) + tradeButtons(c) + '</section>';
  const histTile = '<section class="tile pad"><h3>Historie</h3>' + kvList([
    ['Gemeten dagen', S.n ? S.n + ' sinds ' + fDM.format(S.returns[0].t) : '–'],
    ['Gestegen en gedaald', S.n ? S.up + ' en ' + days(S.down) : '–'],
    ['Huidige reeks', streakText(S)],
    ['Beste dag', S.best ? spct(S.best.pct) + ', ' + fD.format(S.best.t) : 'na ' + MIN_DAYS_BEST + ' dagen', S.best ? 'gain' : ''],
    ['Slechtste dag', S.worst ? spct(S.worst.pct) + ', ' + fD.format(S.worst.t) : 'na ' + MIN_DAYS_BEST + ' dagen', S.worst ? 'loss' : ''],
    ['Gemiddeld dagbereik', isNum(c.avgRange) && c.histDays > 1 ? eur(c.avgRange) + ' (' + P1.format(c.avgRangePct || 0) + ')' : 'na 2 dagen'],
    ['Beweeglijkheid', isNum(S.sd) ? '± ' + P1.format(S.sd) + ' per dag' : 'na ' + MIN_DAYS_SD + ' dagen'],
    ['Beweegt mee met portefeuille', corrText(S.corr, S.n)],
    ['Gevoeligheid', isNum(S.beta) ? N2.format(S.beta) + '× de portefeuille' : 'na ' + MIN_DAYS_CORR + ' dagen'],
  ].concat((() => { const r = companyRisk(c); return r ? [['Risicoklasse (1–7)', r.cls + ', ' + RISK_WORDS[r.cls] + ' (' + P1.format(r.vol) + ' per jaar)', r.cls >= 6 ? 'loss' : r.cls <= 4 ? 'gain' : ''],
    ['Aandeel in je risico', isNum(r.contrib) ? P1.format(r.contrib) + ' bij ' + P1.format(c.weight || 0) + ' van de waarde' : '–']] : [['Risicoklasse (1–7)', 'te weinig koershistorie']]; })())) + '</section>';
  return { S, kpis, rangeTile, posTile, histTile, riskTile: companyWhyTile(c), agendaTile: companyAgenda(c), tradeTile: companyTrades(c), market: companyMarket(c), research: companyResearch(c), patterns: patternTiles(c.tk, S) };
}

const FOOT = 'Dagresultaten zijn de verandering ten opzichte van het slot van de vorige handelsdag (of de eerste meting als die er niet is). Dagen die meer dan 25% bewegen, tellen niet mee: dat is bijna altijd een aankoop of verkoop. ' +
  '“Hoogste” en “laagste” zijn gemeten sinds de tracker meet. Koers en aankoopprijs zijn in euro en volgen uit waarde, inleg en aantal. “Beweegt mee” is de correlatie van de dagresultaten met die van je hele portefeuille; “gevoeligheid” geeft aan hoeveel sterker of zwakker het bedrijf meestal beweegt.';
