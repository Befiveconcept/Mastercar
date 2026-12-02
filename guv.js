/* Mastercar Finanzen · GuV je Monat – automatisch aus Rechnungsausgang, Rechnungseingang (und optional Zahlungen ohne Beleg)
   Gliederung wie im Blatt „GuV“ der Excel-Mappe. Beträge netto; durchlaufende Posten (z. B. TÜV-Gebühren) bleiben außen vor. */
const OHNE = 'nicht zugeordnet';
// Netto ohne durchlaufende Posten. Fehlt netto: brutto − durchl. Posten − MwSt (MwSt bekannt), ohne MwSt-Pflicht = brutto − durchl. Posten, sonst ÷ 1,19
const nettoAus = r => {
  if (r.netto != null) return +r.netto;
  const b = (+r.brutto || 0) - (+r.durchlaufend || 0);
  if (r.mwst != null) return r2(b - (+r.mwst || 0));
  return r.mwst_pflicht === false ? r2(b) : r2(b / 1.19);
};
// Zahlungen ans Finanzamt (Umsatzsteuer-Vorauszahlung, Lohnsteuer, Säumniszuschläge) sind keine Kosten im Sinne der GuV:
// die Umsatzsteuer ist durchlaufend (Umsatz und Kosten stehen netto drin), sie werden unten separat gezeigt
const istFinanzamt = r => /finanzamt|steuerverwaltung|bundeskasse|steuerkasse/i.test(r.partner || r.gegenpartei || '');
const nettoA = r => nettoAus(r);
// Bei Finanzamt-Zahlungen zählt nur der erfasste Lohnsteuer-Anteil (Feld „lohn“: LSt + Soli + KiSt) – als Personalkosten
const lstVon = r => istFinanzamt(r) ? r2(+r.lohn || 0) : 0;
const nettoE = r => istFinanzamt(r) ? lstVon(r) : nettoAus(r);   // + Ausgabe, − Gutschrift; vom Finanzamt nur die Lohnsteuer
const kostenartE = r => istFinanzamt(r) ? 'Personalkosten' : r.kostenart;

// Liefert {zeilen: Map(schlüssel → {werte[12], items[]}), jahr}
function guvDaten(jahr, mitOhneBeleg) {
  const Z = new Map();
  const put = (key, m, v, item) => { if (!Z.has(key)) Z.set(key, { w: Array(12).fill(0), items: [] }); const z = Z.get(key); z.w[m] += v; z.items.push({ ...item, v, m }); };
  const inJ = d => d && d.slice(0, 4) === String(jahr), mon = d => +d.slice(5, 7) - 1;
  S.rechnungen.forEach(r => {
    if (!inJ(r.datum) || istVJ(r)) return;   /* offene Vorjahres-Rechnung: nur Offene Posten, keine Buchung */
    if (DOK_ARTEN.includes(r.art)) return;   // Avis/Mahnung sind keine Buchungen
    // Umsatzsteuer / Vorsteuer je Monat (für die USt-Übersicht unter der GuV)
    if (r.richtung === 'ausgang') { put('§USt', mon(r.datum), +r.mwst || 0, { t: 'r', id: r.id }); put('Umsatzerlöse', mon(r.datum), nettoA(r), { t: 'r', id: r.id }); return; }
    if (istFinanzamt(r)) {
      put('§FA', mon(r.datum), +r.brutto || 0, { t: 'r', id: r.id });
      const l = lstVon(r); if (l) { put('Personalkosten', mon(r.datum), -l, { t: 'r', id: r.id }); put('§LSt', mon(r.datum), l, { t: 'r', id: r.id }); }
      return;
    }
    put('§VSt', mon(r.datum), -(+r.mwst || 0), { t: 'r', id: r.id });
    const k = KOSTENARTEN.includes(r.kostenart) ? r.kostenart : OHNE, u = r.unterkonto && UNTERKONTEN(k).includes(r.unterkonto) ? r.unterkonto : '';
    put(k + (u ? '|' + u : ''), mon(r.datum), -nettoE(r), { t: 'r', id: r.id });
  });
  if (mitOhneBeleg) {
    buildIdx();
    S.bank.forEach(b => { if (inJ(b.datum) && personalErstattung(b)) { put('Personalkosten', mon(b.datum), +b.betrag, { t: 'b', id: b.id }); return; }   /* AAG-Erstattung der Krankenkasse mindert die Personalkosten */
      if (inJ(b.datum) && b.betrag < 0 && !b.art && restAusKosten(b) && (IDX.zByB.get(b.id) || []).length) { const ra = bStatus(b).restAusgebucht || 0; if (ra > 0.005) put((KOSTENARTEN.includes(b.kostenart) ? b.kostenart : 'sonstige Kosten'), mon(b.datum), -ra, { t: 'b', id: b.id }); return; }   /* ausgebuchter Rest als Kosten (z. B. Mahngebühr) */
      if (!inJ(b.datum) || b.betrag >= 0 || b.art || (IDX.zByB.get(b.id) || []).length || bankNeutral(b)) return;   /* Darlehen/Tilgung, Vorjahr, Rücklastschrift sind keine Kosten */
      if (istFinanzamt(b)) { put('§FA', mon(b.datum), -b.betrag, { t: 'b', id: b.id }); return; } put((KOSTENARTEN.includes(b.kostenart) ? b.kostenart : OHNE), mon(b.datum), +b.betrag, { t: 'b', id: b.id }); });
    S.kasse.forEach(k => { if (!inJ(k.datum) || k.betrag >= 0 || /umbuchung|privat|ignor/i.test(k.kostenart || '') || (IDX.zByK.get(k.id) || []).length) return; /* Bargeld aufs Konto ist kein Aufwand */ put((KOSTENARTEN.includes(k.kostenart) ? k.kostenart : OHNE), mon(k.datum), +k.betrag, { t: 'k', id: k.id }); });
  }
  return Z;
}
function guvRechnen(jahr, mitOhneBeleg) {
  const Z = guvDaten(jahr, mitOhneBeleg), zero = () => Array(12).fill(0), add = (a, b) => a.map((x, i) => x + b[i]);
  const lines = []; let ertrag = zero(), kosten = zero();
  const grpVal = k => { let w = zero(); for (const [key, z] of Z) if (key === k || key.startsWith(k + '|')) w = add(w, z.w); return w; };
  for (const g of GUV) {
    const w = grpVal(g.k);
    lines.push({ typ: 'grp', label: g.k, konto: g.konto || '', w, key: g.k, sub: g.subs.length > 0, art: g.typ });
    if (g.subs.length) {
      g.subs.forEach(([s, konto]) => lines.push({ typ: 'sub', label: s, konto, w: (Z.get(g.k + '|' + s) || { w: zero() }).w, key: g.k + '|' + s }));
      const rest = (Z.get(g.k) || { w: zero() }).w; if (rest.some(x => Math.abs(x) > 0.005)) lines.push({ typ: 'sub', label: 'ohne Unterposition', konto: '', w: rest, key: g.k, nur: true });
    }
    if (g.typ === 'e') ertrag = add(ertrag, w); else kosten = add(kosten, w);
    if (g.k === 'sonstige betriebliche Erträge') lines.push({ typ: 'sum', label: 'Summe Erträge', w: ertrag, calc: 'ertrag' });
  }
  const ohne = (Z.get(OHNE) || { w: zero() }).w;
  if (ohne.some(x => Math.abs(x) > 0.005)) { lines.push({ typ: 'grp', label: 'Kosten ohne Kategorie', konto: '', w: ohne, key: OHNE, warn: true, art: 'k' }); kosten = add(kosten, ohne); }
  const erg = add(ertrag, kosten);
  // Ertragsteuer (30 %, geschätzt) auf das bis dahin AUFGELAUFENE Ergebnis: Verlustmonate werden verrechnet, nicht jeder Gewinnmonat einzeln besteuert
  let kumE = 0, bisher = 0; const steuer = erg.map(x => { kumE += x; const soll = kumE > 0 ? -0.3 * kumE : 0, m = soll - bisher; bisher = soll; return r2(m); });
  const jue = add(erg, steuer);
  let kum = 0; const kumW = jue.map(x => (kum += x));
  lines.push({ typ: 'sum', label: 'Summe Kosten', w: kosten, calc: 'kosten' }, { typ: 'tot', label: 'Ergebnis vor Steuern', w: erg, calc: 'erg' }, { typ: 'sub2', label: 'Steuern vom Einkommen und Ertrag (30 %, geschätzt, auf das aufgelaufene Ergebnis)', w: steuer, calc: 'steuer' }, { typ: 'tot', label: 'Jahresüberschuss / -fehlbetrag', w: jue, calc: 'jue' }, { typ: 'sub2', label: 'Ergebnis kumuliert', w: kumW, kum: true, calc: 'kum' });
  // Umsatzsteuer – nicht Teil der GuV, zur Kontrolle der Voranmeldung
  const g = k => (Z.get(k) || { w: zero() }).w, ust = g('§USt'), vst = g('§VSt').map(x => -x), zl = ust.map((x, i) => r2(x - vst[i]));
  lines.push({ typ: 'grp', label: 'Umsatzsteuer (nicht in der GuV)', w: zero(), info: true },
    { typ: 'sub', label: 'Umsatzsteuer aus Rechnungsausgang', w: ust, key: '§USt', nur: true },
    { typ: 'sub', label: 'Vorsteuer aus Rechnungseingang', w: vst.map(x => -x), key: '§VSt', nur: true },
    { typ: 'sum', label: 'USt-Zahllast (berechnet)', w: zl, calc: 'zl' },
    { typ: 'sub', label: 'Zahlungen ans Finanzamt (USt-Vorauszahlung, Lohnsteuer, Zuschläge)', w: g('§FA'), key: '§FA', nur: true },
    { typ: 'sub', label: 'davon Lohnsteuer (in Personalkosten gebucht)', w: g('§LSt'), key: '§LSt', nur: true },
    { typ: 'sub', label: 'davon Umsatzsteuer und Sonstiges', w: g('§FA').map((x, i) => r2(x - g('§LSt')[i])), calc: 'farest' });
  return { lines, Z };
}
const guvJahre = () => { const s = new Set(S.rechnungen.map(r => (r.datum || '').slice(0, 4)).filter(Boolean)); s.add(todayISO().slice(0, 4)); return [...s].sort().reverse(); };

// Finanzamt-Zahlungen des gewählten Jahres ohne erfassten Lohnsteuer-Anteil
const lstOffen = () => S.rechnungen.filter(r => r.richtung === 'eingang' && istFinanzamt(r) && (+r.brutto || 0) > 0 && !(+r.lohn) && (r.datum || '').startsWith(UI.guvJahr || '')).length;
function viewGuv() {   // Teil der Rubrik „Auswertungen“ (Jahr wählt viewAusw)
  const { lines } = guvRechnen(UI.guvJahr, !!UI.guvOhne);
  const MON = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
  const cur = todayISO().slice(0, 4) === UI.guvJahr ? +todayISO().slice(5, 7) : 12;
  const n = v => Math.abs(v) < 0.005 ? '<span class="muted">–</span>' : Math.round(v).toLocaleString('de-DE');
  const tot = w => w.reduce((a, b) => a + b, 0);
  /* jede Zahl ist anklickbar → Fenster mit Zusammensetzung bzw. Rechenweg (data-l = Zeile, data-m = Monat, 12 = Gesamt) */
  const row = (l, li) => {
    const cls = { grp: 'g-grp', sub: 'g-sub', sum: 'g-sum', tot: 'g-tot', sub2: 'g-sub2' }[l.typ] + (l.warn ? ' g-warn' : '');
    const gesamt = l.kum ? l.w[cur - 1] : tot(l.w), klick = (v, m) => Math.abs(v) > 0.005 && !l.info ? `data-act="guvZelle" data-l="${li}" data-m="${m}" title="Anklicken: wie setzt sich die Zahl zusammen?"` : '';
    return `<tr class="${cls}"><th>${esc(l.label)}${l.konto ? `<small>${esc(l.konto)}</small>` : ''}</th>${l.w.map((v, m) => `<td class="num ${v < -0.005 ? 'neg' : ''} ${m >= cur ? 'fut' : ''}" ${klick(v, m)}>${n(v)}</td>`).join('')}<td class="num g-ges ${gesamt < -0.005 ? 'neg' : ''}" ${klick(gesamt, 12)}>${n(gesamt)}</td></tr>`;
  };
  return { csv: false, knoepfe: `
    <label class="chk inline"><input type="checkbox" data-chg="guvOhne" ${UI.guvOhne ? 'checked' : ''}> Zahlungen ohne Beleg (Bank/Kasse) mitrechnen</label>
    ${lstOffen() ? `<button class="btn primary" data-act="lstErfassen" title="Lohnsteuer-Anteil der Finanzamt-Zahlungen eintragen">Lohnsteuer erfassen <span class="cnt">${lstOffen()}</span></button>` : `<button class="btn" data-act="lstErfassen">Lohnsteuer erfassen</button>`}
    <button class="btn" data-act="guvCsv">CSV</button>`, body: `
  <p class="small muted">Automatisch aus Rechnungsausgang (netto) und Rechnungseingang (netto, nach Kategorie) nach Rechnungsdatum. Durchlaufende Posten (z. B. TÜV) und Zahlungen ans Finanzamt (Umsatzsteuer, Lohnsteuer) sind nicht enthalten – die stehen unten bei „Umsatzsteuer“. Den Lohnsteuer-Anteil dieser Zahlungen über „Lohnsteuer erfassen“ eintragen – er zählt dann als Personalkosten. Jede Zahl anklicken = wie sie sich zusammensetzt und wie gerechnet wurde. Vorläufige Auswertung – ersetzt nicht die BWA vom Steuerberater.</p>
  <div class="tw guv"><table class="tb gtab"><thead><tr><th>Position</th>${MON.map(m => `<th class="num">${m}</th>`).join('')}<th class="num">Gesamt</th></tr></thead><tbody>${lines.map(row).join('')}</tbody></table></div>` };
}
/* Klick auf eine Zahl der GuV: Zusammensetzung (Teilsummen) bzw. Belege mit Rechenweg je Beleg */
function guvZelle(li, m) {
  const { lines, Z } = guvRechnen(UI.guvJahr, !!UI.guvOhne), l = lines[li]; if (!l) return;
  const J = UI.guvJahr, cur = todayISO().slice(0, 4) === J ? +todayISO().slice(5, 7) : 12;
  if (l.kum && m === 12) m = cur - 1;
  const ges = m === 12, wert = x => ges ? x.w.reduce((a, b) => a + b, 0) : x.w[m], zeit = ges ? 'Gesamtjahr ' + J : MONATE[m] + ' ' + J;
  const vz = v => `<span class="${v < -0.005 ? 'neg' : ''}">${fmtE(v)}</span>`;
  const box = t => `<div class="note small" style="margin-bottom:10px"><b>Rechenweg:</b> ${t}</div>`;
  /* Teilsummen-Tabelle: jede Zeile führt weiter zur Herkunft dieser Teilsumme */
  const teile = (rows, formel) => `${box(formel)}<div class="tw"><table class="tb click"><tbody>${rows.filter(r => Math.abs(r[1]) > 0.005).map((r, n) => [r[0], r[1], r[2], n && r[3] !== undefined ? '+' : '']).map(([lbl, v, i, vor]) => `<tr ${i != null ? `data-act="guvZelle" data-l="${i}" data-m="${m}"` : ''}><td>${vor || ''}</td><td>${esc(lbl)}</td><td class="num">${vz(v)}</td></tr>`).join('')}
    <tr class="g-sum"><td>=</td><td><b>${esc(l.label)}</b></td><td class="num"><b>${vz(wert(l))}</b></td></tr></tbody></table></div><p class="small muted">Zeile anklicken = woraus sich diese Teilsumme zusammensetzt.</p>`;
  const idx = pred => lines.map((x, i) => [x, i]).filter(([x]) => pred(x));
  let html = '';
  if (l.calc === 'ertrag' || l.calc === 'kosten') {
    const art = l.calc === 'ertrag' ? 'e' : 'k';
    html = teile(idx(x => x.typ === 'grp' && x.art === art).map(([x, i], n) => [x.label, wert(x), i, n ? '+' : '']), l.calc === 'ertrag' ? 'Summe aller Ertrags-Positionen.' : 'Summe aller Kosten-Positionen (Kosten stehen als Minus).');
  } else if (l.calc === 'erg') {
    html = teile(idx(x => x.calc === 'ertrag' || x.calc === 'kosten').map(([x, i], n) => [x.label, wert(x), i, n ? '+' : '']), 'Summe Erträge + Summe Kosten (die Kosten sind negativ, werden also abgezogen).');
  } else if (l.calc === 'jue') {
    html = teile(idx(x => x.calc === 'erg' || x.calc === 'steuer').map(([x, i], n) => [x.label, wert(x), i, n ? '+' : '']), 'Ergebnis vor Steuern + geschätzte Ertragsteuer (negativ).');
  } else if (l.calc === 'kum') {
    const jl = lines.findIndex(x => x.calc === 'jue'), jw = lines[jl].w;
    html = teile(jw.slice(0, m + 1).map((v, i) => [MONATE[i] + ': Jahresüberschuss / -fehlbetrag', v, null, i ? '+' : '']), `Jahresüberschuss der Monate Januar bis ${MONATE[m]} aufaddiert.`);
  } else if (l.calc === 'steuer') {
    const erg = lines.find(x => x.calc === 'erg').w, bis = ges ? 11 : m;
    const kumBis = i => i < 0 ? 0 : erg.slice(0, i + 1).reduce((a, b) => a + b, 0), soll = i => { const k = kumBis(i); return k > 0 ? -0.3 * k : 0; };
    html = box(`Geschätzt 30 % Ertragsteuer (Körperschaft-, Gewerbesteuer, Soli) auf das <b>bis dahin aufgelaufene</b> Ergebnis. Verlustmonate werden mit Gewinnmonaten verrechnet; je Monat steht nur der Zuwachs der Steuer. Kein Steuerbescheid – nur eine Schätzung.`) +
      `<div class="tw"><table class="tb"><tbody>
      <tr><td>Ergebnis vor Steuern Januar – ${MONATE[bis]}</td><td class="num">${vz(kumBis(bis))}</td></tr>
      <tr><td>davon 30 % (nur wenn positiv) = Steuer bis ${MONATE[bis]}</td><td class="num">${vz(soll(bis))}</td></tr>
      ${ges ? '' : `<tr><td>abzüglich: schon bis ${m ? MONATE[m - 1] : 'Jahresbeginn'} angesetzt</td><td class="num">${vz(soll(m - 1) || 0)}</td></tr>`}
      <tr class="g-sum"><td><b>= Steuer ${zeit}</b></td><td class="num"><b>${vz(wert(l))}</b></td></tr></tbody></table></div>`;
  } else if (l.calc === 'zl') {
    html = teile(idx(x => x.key === '§USt' || x.key === '§VSt').map(([x, i], n) => [x.label, wert(x), i, n ? '+' : '']), 'Umsatzsteuer aus den Ausgangsrechnungen minus Vorsteuer aus den Eingangsrechnungen (Vorsteuer steht als Minus).');
  } else if (l.calc === 'farest') {
    const fa = idx(x => x.key === '§FA')[0], ls = idx(x => x.key === '§LSt')[0];
    html = box('Zahlungen ans Finanzamt minus den Lohnsteuer-Anteil (der steht bei den Personalkosten).') + `<div class="tw"><table class="tb click"><tbody>
      <tr data-act="guvZelle" data-l="${fa[1]}" data-m="${m}"><td></td><td>${esc(fa[0].label)}</td><td class="num">${vz(wert(fa[0]))}</td></tr>
      <tr data-act="guvZelle" data-l="${ls[1]}" data-m="${m}"><td>−</td><td>${esc(ls[0].label)}</td><td class="num">${vz(wert(ls[0]))}</td></tr>
      <tr class="g-sum"><td>=</td><td><b>${esc(l.label)}</b></td><td class="num"><b>${vz(wert(l))}</b></td></tr></tbody></table></div>`;
  } else if (l.typ === 'grp' && l.sub) {
    const subs = []; for (let i = li + 1; i < lines.length && lines[i].typ === 'sub'; i++) subs.push([lines[i].label, wert(lines[i]), i, subs.length ? '+' : '']);
    html = teile(subs, `Summe der Unterpositionen von „${esc(l.label)}“.`);
  } else if (l.key) {
    html = guvBelege(l, Z, m, wert(l));
  }
  openSheet({ title: `${l.label} · ${zeit}`, wide: true, noOk: true, html });
}
/* Belege einer Position mit Rechenweg je Beleg */
function guvBelege(l, Z, m, gesamt) {
  const key = l.key, ges = m === 12;
  let items = []; for (const [k, z] of Z) if (k === key || (!l.nur && k.startsWith(key + '|'))) items.push(...z.items.filter(i => ges || i.m === m));
  items.sort((a, b) => ges ? a.m - b.m || Math.abs(b.v) - Math.abs(a.v) : Math.abs(b.v) - Math.abs(a.v));
  const e = v => fmtE(+v || 0);
  const nettoWeg = r => {
    const dl = +r.durchlaufend || 0, b = +r.brutto || 0;
    if (r.netto != null) return `Netto laut Rechnung ${e(r.netto)}` + (dl ? ` (durchlaufender Posten ${e(dl)} nicht enthalten)` : '');
    if (r.mwst != null) return `Brutto ${e(b)}${dl ? ' − durchl. Posten ' + e(dl) : ''} − MwSt ${e(r.mwst)}`;
    if (r.mwst_pflicht === false) return `Brutto ${e(b)}${dl ? ' − durchl. Posten ' + e(dl) : ''} (ohne MwSt)`;
    return `(Brutto ${e(b)}${dl ? ' − durchl. Posten ' + e(dl) : ''}) ÷ 1,19 – MwSt nicht angegeben, 19 % angenommen`;
  };
  const weg = i => {
    if (i.t === 'r') { const r = S.rechnungen.find(x => x.id === i.id); if (!r) return ['', '', '', ''];
      const kopf = [r.datum, r.partner, r.nummer || r.art || ''];
      if (key === '§USt') return [...kopf, `MwSt der Ausgangsrechnung (Brutto ${e(r.brutto)})`];
      if (key === '§VSt') return [...kopf, `MwSt der Eingangsrechnung = Vorsteuer (Brutto ${e(r.brutto)})`];
      if (key === '§FA') return [...kopf, `Betrag der Finanzamt-Zahlung`];
      if (istFinanzamt(r)) return [...kopf, `Lohnsteuer-Anteil der Finanzamt-Zahlung über ${e(r.brutto)} (eingetragen über „Lohnsteuer erfassen“)`];
      return [...kopf, nettoWeg(r) + (r.richtung === 'eingang' ? ' → als Kosten mit Minus' : '') + (r.art && r.art !== 'Rechnung' ? ` · ${r.art}` : '')];
    }
    if (i.t === 'b') { const b = S.bank.find(x => x.id === i.id); if (!b) return ['', '', '', ''];
      const kopf = [b.datum, b.gegenpartei, b.zweck];
      if (personalErstattung(b)) return [...kopf, 'Erstattung der Krankenkasse (AAG) – mindert die Personalkosten'];
      if (restAusKosten(b)) return [...kopf, 'Ausgebuchter Rest dieser Bankzahlung (z. B. Mahngebühr), Rechnung ist zugeordnet'];
      if (key === '§FA') return [...kopf, 'Bankzahlung ans Finanzamt ohne Beleg'];
      return [...kopf, `Bankzahlung ohne Beleg – voller Betrag ${e(b.betrag)}, keine Vorsteuer abgezogen`];
    }
    const k = S.kasse.find(x => x.id === i.id); return k ? [k.datum, 'Kasse', k.text, `Kassenausgabe ohne Beleg – voller Betrag ${e(k.betrag)}`] : ['', '', '', ''];
  };
  const kat = key.replace('|', ' › ');
  const F = {
    'Umsatzerlöse': 'Summe der Netto-Beträge aller Ausgangsrechnungen (Gutschriften und Stornos als Minus) nach Rechnungsdatum. Durchlaufende Posten (z. B. TÜV) zählen nicht.',
    '§USt': 'Summe der MwSt aller Ausgangsrechnungen nach Rechnungsdatum.',
    '§VSt': 'Summe der MwSt aller Eingangsrechnungen (ohne Finanzamt) nach Rechnungsdatum, als Minus.',
    '§FA': 'Alle Zahlungen ans Finanzamt (Umsatzsteuer-Vorauszahlung, Lohnsteuer, Zuschläge) – keine Kosten in der GuV.',
    '§LSt': 'Lohnsteuer-Anteile, die bei den Finanzamt-Zahlungen eingetragen sind; sie zählen als Personalkosten.'
  }[key] || (key === OHNE ? 'Eingangsrechnungen (und ggf. Zahlungen ohne Beleg) ohne gültige Kategorie, netto als Minus. Bitte Kategorie nachtragen.'
    : `Summe der Netto-Beträge aller Eingangsrechnungen mit Kategorie „${esc(kat)}“${l.nur && !key.includes('|') ? ' ohne Unterposition' : ''} nach Rechnungsdatum, als Minus.` + (key === 'Personalkosten' ? ' Dazu der eingetragene Lohnsteuer-Anteil der Finanzamt-Zahlungen.' : ''));
  const ohneB = (key.startsWith('§') && key !== '§FA') || key === 'Umsatzerlöse' || l.art === 'e' ? '' : UI.guvOhne ? ' Dazu Bank- und Kassenzahlungen ohne Beleg mit dieser Kategorie (Häkchen oben ist an).' : ' Zahlungen ohne Beleg sind nicht dabei (Häkchen „Zahlungen ohne Beleg mitrechnen“ ist aus).';
  const tab = items.slice(0, 500).map(i => { const [d, p, x, w] = weg(i);
    return `<tr data-act="${i.t === 'r' ? 'rechnung' : i.t === 'b' ? 'bank' : 'kasseD'}" data-id="${i.id}">${ges ? `<td class="small">${MONATE[i.m].slice(0, 3)}</td>` : ''}<td>${fmtD(d)}</td><td>${esc(p || '')}<div class="small muted zweck">${esc(String(x || '').slice(0, 90))}</div></td><td class="small">${w}</td><td class="num ${i.v < 0 ? 'neg' : ''}">${fmtE(i.v)}</td></tr>`; }).join('');
  return `<div class="note small" style="margin-bottom:10px"><b>Rechenweg:</b> ${F}${ohneB}</div>
    <div class="sumline">${items.length} Einträge · Summe <b>${fmtE(sum(items, i => i.v))}</b>${Math.abs(sum(items, i => i.v) - gesamt) > 0.5 ? ` <span class="neg">(Anzeige in der GuV: ${fmtE(gesamt)})</span>` : ''}</div>
    <div class="tw"><table class="tb click"><thead><tr>${ges ? '<th>Monat</th>' : ''}<th>Datum</th><th>Partner / Text</th><th>Rechenweg</th><th class="num">Betrag</th></tr></thead><tbody>${tab}</tbody></table></div>
    ${items.length > 500 ? `<p class="small muted">Nur die ersten 500 von ${items.length} Einträgen angezeigt.</p>` : ''}`;
}
/* Lohnsteuer-Anteil je Finanzamt-Zahlung erfassen (aus Lohnabrechnung / Lohnsteuer-Anmeldung) → zählt als Personalkosten,
   der Rest der Zahlung ist Umsatzsteuer (keine Kosten). Gespeichert im Feld „lohn“ der Finanzamt-Buchung. */
function lstErfassen() {
  buildIdx();
  const jahr = UI.guvJahr || todayISO().slice(0, 4);
  const l = S.rechnungen.filter(r => r.richtung === 'eingang' && istFinanzamt(r) && (r.datum || '').startsWith(jahr) && !DOK_ARTEN.includes(r.art)).sort((a, b) => (a.datum || '').localeCompare(b.datum || ''));
  if (!l.length) return toast('Keine Zahlungen ans Finanzamt in ' + jahr + ' gefunden.');
  // Verwendungszweck der zugehörigen Bankbuchung als Hilfe („LSt SoLi KiSt Sep 26 USt Aug 26“)
  const zweck = r => (IDX.zByR.get(r.id) || []).map(z => z.bank_id && S.bank.find(b => b.id === z.bank_id)).filter(Boolean).map(b => String(b.zweck || '').replace(/^.*SVWZ\+/, '').replace(/SecureGo plus$/i, '')).join(' · ') || r.beschreibung || r.notiz || '';
  const d = openSheet({ title: 'Lohnsteuer in den Finanzamt-Zahlungen ' + jahr, wide: true, okLabel: 'Speichern', html: `
    <p class="small muted">Trag je Zahlung ein, wie viel davon <b>Lohnsteuer inkl. Soli und Kirchensteuer</b> ist (steht in der Lohnabrechnung bzw. Lohnsteuer-Anmeldung des Monats). Dieser Teil zählt als Personalkosten, der Rest ist Umsatzsteuer und keine Kosten. Erstattungen mit Minus.</p>
    <div class="tw"><table class="tb"><thead><tr><th>Datum</th><th class="num">Betrag</th><th>Verwendungszweck</th><th class="num">davon Lohnsteuer</th><th class="num">Rest (USt u. a.)</th></tr></thead><tbody>
    ${l.map(r => `<tr><td>${fmtD(r.datum)}</td><td class="num">${fmtE(r.brutto)}</td><td class="zweck" style="white-space:normal;max-width:420px">${esc(zweck(r))}</td>
      <td class="num"><input class="inp num" style="width:110px" data-lst="${r.id}" inputmode="decimal" value="${r.lohn ? String(r.lohn).replace('.', ',') : ''}" placeholder="0,00"></td><td class="num" data-rest="${r.id}">${fmtE((+r.brutto || 0) - (+r.lohn || 0))}</td></tr>`).join('')}
    </tbody></table></div><div class="sumline" id="lstSum"></div>`,
    onOk: async () => {
      const upd = [];
      for (const i of $$('input[data-lst]', d)) {
        const r = l.find(x => x.id === i.dataset.lst), v = i.value.trim() === '' ? 0 : parseNum(i.value);
        if (v == null) { toast('Bitte eine Zahl eintragen (' + fmtD(r.datum) + ').'); return false; }
        if (Math.abs(v) > Math.abs(+r.brutto || 0) + 0.005) { toast('Lohnsteuer ist größer als die Zahlung vom ' + fmtD(r.datum) + '.'); return false; }
        if (!eq(v, +r.lohn || 0)) upd.push([r.id, r2(v)]);
      }
      for (const [id, v] of upd) await DB.update('rechnungen', id, { lohn: v || null });
      toast(upd.length ? `${upd.length} Zahlung${upd.length === 1 ? '' : 'en'} gespeichert – GuV aktualisiert.` : 'Nichts geändert.'); render();
    } });
  const summe = () => { let s = 0, g = 0; $$('input[data-lst]', d).forEach(i => { const r = l.find(x => x.id === i.dataset.lst), v = parseNum(i.value) || 0; s += v; g += +r.brutto || 0; const c = $(`[data-rest="${r.id}"]`, d); if (c) c.textContent = fmtE((+r.brutto || 0) - v); });
    $('#lstSum', d).textContent = `Gezahlt ${fmtE(g)} · davon Lohnsteuer ${fmtE(s)} · Umsatzsteuer u. a. ${fmtE(g - s)}`; };
  $$('input[data-lst]', d).forEach(i => i.oninput = summe); summe();
}
function guvCsv() {
  const { lines } = guvRechnen(UI.guvJahr, !!UI.guvOhne);
  const rows = [['Position', 'Konto', ...MONATE, 'Gesamt']].concat(lines.map(l => [(l.typ === 'sub' ? '  ' : '') + l.label, l.konto || '', ...l.w.map(numDE), numDE(l.kum ? l.w[11] : l.w.reduce((a, b) => a + b, 0))]));
  download(`Mastercar_GuV_${UI.guvJahr}.csv`, rows.map(csvRow).join('\r\n'));
}
