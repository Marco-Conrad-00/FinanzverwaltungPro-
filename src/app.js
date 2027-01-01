// ── PDF.js ────────────────────────────────────────────────────────────────
if (typeof pdfjsLib !== 'undefined') {
  pdfjsLib.GlobalWorkerOptions.workerSrc =
    'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
}

// ── HELPERS ───────────────────────────────────────────────────────────────
const el = (id) => document.getElementById(id);
const fmt = (n, decimals = 2) => (+n || 0).toLocaleString('de-DE', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
// Currency symbol mapping
const CURRENCY_SYMBOLS = { EUR: '€', USD: '$', CHF: 'CHF', GBP: '£', JPY: '¥' };
function currencySymbol() {
  return CURRENCY_SYMBOLS[state?.meta?.waehrung || 'EUR'] || '€';
}
const fmtEur = (n) => fmt(n) + ' ' + currencySymbol();
const today = () => new Date().toISOString().slice(0, 10);
const nowTime = () => { const d = new Date(); return String(d.getHours()).padStart(2,'0') + ':' + String(d.getMinutes()).padStart(2,'0'); };
const thisMonth = () => new Date().toISOString().slice(0, 7);
const monthLabel = (m) => { const [y, mo] = m.split('-'); return ['Jan','Feb','Mär','Apr','Mai','Jun','Jul','Aug','Sep','Okt','Nov','Dez'][+mo-1] + ' ' + y; };
const monthsBetween = (from, to) => {
  // Timezone-safe: parse YYYY-MM directly without Date()
  const [fy, fm] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  const r = [];
  let y = fy, m = fm;
  while (y < ty || (y === ty && m <= tm)) {
    r.push(y + '-' + String(m).padStart(2, '0'));
    m++;
    if (m > 12) { m = 1; y++; }
  }
  return r;
};
let allMonths2026 = ['2026-01','2026-02','2026-03','2026-04','2026-05','2026-06','2026-07','2026-08','2026-09','2026-10','2026-11','2026-12'];
let chartInstances = {};

// ── DEFAULT DATA ──────────────────────────────────────────────────────────
// ── DATA STRUCTURE WITH YEAR-PARTITIONING ──────────────────────────────────
// V3 schema: per-year data partitioned into state.years[year]
// Old code still accesses state.einkaeufe etc. - these are proxied via Object.defineProperty

const YEAR_FIELDS = ['incomeByMonth','einkaeufe','ausgaben','einnahmen','regelEinnahmen','spesen','erstattungen','fixkosten','sparen','zaehler','tabellen','finanzprodukte','umbuchungen'];

function emptyIncomeByMonth(year) {
  const obj = {};
  for (let m = 1; m <= 12; m++) {
    obj[year + '-' + String(m).padStart(2,'0')] = { gehalt: 0, nebenjob: 0 };
  }
  return obj;
}
// Jahres-Zuordnung Gehalt/Nebenjob → Konto (einmal gewählt, gilt fürs ganze Jahr).
function getGehaltKonto(yr) {
  const c = (state.config && state.config.incomeKonten) || {};
  return (c[(yr||getSelectedYear())] || {}).gehalt || defaultKontoId(yr);
}
function getNebenjobKonto(yr) {
  const c = (state.config && state.config.incomeKonten) || {};
  return (c[(yr||getSelectedYear())] || {}).nebenjob || defaultKontoId(yr);
}
function setIncomeKonto(field, kontoId, yr) {
  yr = yr || getSelectedYear();
  if (!state.config) state.config = {};
  if (!state.config.incomeKonten) state.config.incomeKonten = {};
  if (!state.config.incomeKonten[yr]) state.config.incomeKonten[yr] = {};
  state.config.incomeKonten[yr][field] = kontoId;
}

// ── SPARZIEL ────────────────────────────────────────────────────────────────
function getSparziel() {
  const c = state.config || {};
  return { aktiv: !!c.sparzielAktiv, summe: +c.sparzielSumme || 0 };
}
function setSparziel(field, val) {
  if (!state.config) state.config = {};
  if (field === 'aktiv')  state.config.sparzielAktiv = !!val;
  if (field === 'summe')  state.config.sparzielSumme = +val || 0;
}
function updateSparzielSumme(val) {  setSparziel('summe', val);
  saveData(); renderPage();
}
// Tatsächlich Gespartes im laufenden Jahr, kumuliert bis einschl. aktuellem Monat.
// ── ERINNERUNGEN ────────────────────────────────────────────────────────────
// Struktur je Erinnerung:
// { id, title, when:'monthEnd'|'monthStart'|'day', day:1-31,
//   repeatMonths:1, active:true, notify:false, lastDone:'YYYY-MM' }
function getReminders() { return state.reminders || (state.reminders = []); }

function reminderDueDay(r, year, month1) {
  // liefert den konkreten Tag (1..31) im gegebenen Monat, an dem r fällig ist
  const daysInMonth = new Date(year, month1, 0).getDate();
  if (r.when === 'monthStart') return 1;
  if (r.when === 'monthEnd')   return daysInMonth;
  const d = Math.max(1, Math.min(31, +r.day || 1));
  return Math.min(d, daysInMonth); // 31 in einem 30-Tage-Monat -> letzter Tag
}

// Ist die Erinnerung heute (oder überfällig) im aktuellen Zyklus fällig und noch nicht erledigt?
function reminderIsDue(r, now) {
  if (!r.active) return false;
  now = now || new Date();
  const year = now.getFullYear();
  const month1 = now.getMonth() + 1;        // 1..12
  const ym = year + '-' + String(month1).padStart(2, '0');
  // Wiederholungs-Rhythmus: nur in passenden Monaten fällig
  const rep = Math.max(1, +r.repeatMonths || 1);
  if (rep > 1) {
    // Anker: erster fälliger Monat = anchorYm (oder Erstellung). Wir nutzen anchorYm falls vorhanden.
    const anchor = r.anchorYm || ym;
    const [ay, am] = anchor.split('-').map(Number);
    const diff = (year - ay) * 12 + (month1 - am);
    if (diff < 0 || (diff % rep) !== 0) return false;
  }
  // Schon in diesem Zyklus erledigt?
  if (r.lastDone === ym) return false;
  // Fällig ab dem Zieltag des Monats
  const dueDay = reminderDueDay(r, year, month1);
  return now.getDate() >= dueDay;
}

function dueReminders(now) {
  return getReminders().filter(r => reminderIsDue(r, now));
}

function addReminder() {
  const r = { id: uid(), title: 'Neue Erinnerung', when: 'monthEnd', day: 1,
    repeatMonths: 1, active: true, notify: false, lastDone: '',
    anchorYm: new Date().toISOString().slice(0,7) };
  getReminders().push(r);
  saveData(); renderPage();
}
function updateReminder(id, field, val) {
  const r = getReminders().find(x => String(x.id) === String(id));
  if (!r) return;
  if (field === 'day' || field === 'repeatMonths') val = +val || 1;
  if (field === 'active' || field === 'notify') val = !!val;
  r[field] = val;
  saveData();
  if (field === 'notify') { try { initReminders(); } catch {} }
  // Nach jeder Änderung neu zeichnen, damit die Schalter sofort ihren
  // neuen Zustand zeigen (notify und active sind unabhängig voneinander).
  renderPage();
}
async function deleteReminder(id) {
  if (!await uiConfirm({ title: 'Erinnerung löschen', icon: '🗑', message: 'Diese Erinnerung wirklich löschen?' })) return;
  state.reminders = getReminders().filter(x => String(x.id) !== String(id));
  saveData(); renderPage();
}
function reminderDone(id) {
  const r = getReminders().find(x => String(x.id) === String(id));
  if (!r) return;
  r.lastDone = new Date().toISOString().slice(0,7); // aktueller Monat als erledigt
  saveData(); renderPage();
}
function reminderSnooze(id) {
  // "Später" – blendet den Banner für diese Sitzung aus (nicht persistent)
  _snoozedReminders[id] = true;
  renderPage();
}
let _snoozedReminders = {};

// ── AUTO-ABLAUF: Versicherungen & befristete Fixkosten vor Ablauf erinnern ───
// 'YYYY-MM' um delta Monate verschieben
function monthShift(ym, delta) {
  const [y, m] = ym.split('-').map(Number);
  const idx = (y * 12 + (m - 1)) + delta;
  return Math.floor(idx / 12) + '-' + String((idx % 12) + 1).padStart(2, '0');
}
// Beim App-Start: bald ablaufende Verträge finden und (einmal je Vertrag) eine
// Erinnerung anlegen. Kennzeichen autoAblauf verhindert Duplikate.
function checkAblaufReminders() {
  const nowYm = new Date().toISOString().slice(0, 7);
  const vorlauf = Math.max(1, +((state.config && state.config.ablaufVorlauf)) || 2);
  const rems = getReminders();
  const fix = (getYearData().fixkosten) || [];
  fix.forEach(f => {
    // Echtes Vertragsende bevorzugt (laufzeitEnde); sonst „Gültig bis", aber nicht die
    // Dezember-Jahresgrenze (die ist kein echter Ablauf).
    const real = (f.laufzeitEnde && /^\d{4}-\d{2}$/.test(f.laufzeitEnde)) ? f.laufzeitEnde
               : ((f.end && /^\d{4}-\d{2}$/.test(f.end) && !f.end.endsWith('-12')) ? f.end : '');
    if (!real) return;                               // kein echtes Enddatum → keine Erinnerung
    if (real < nowYm) return;                         // bereits abgelaufen
    if (nowYm < monthShift(real, -vorlauf)) return;   // Vorwarnzeit noch nicht erreicht
    const istVers = (f.category === 'Versicherungen' || f.cat === 'Versicherungen' || f.category === 'Versicherung' || f.cat === 'Versicherung');
    const marker = (istVers ? 'versicherung' : 'fixkosten') + ':' + f.id;
    if (rems.some(r => r.autoAblauf === marker)) return; // schon angelegt
    rems.push({
      id: uid(),
      title: '⏳ ' + (istVers ? 'Versicherung' : 'Vertrag') + ' läuft aus: ' + (f.name || 'Unbenannt') + ' (Ende ' + monthLabel(real) + ')',
      when: 'monthStart', day: 1, repeatMonths: 1, active: true, notify: true,
      lastDone: '', anchorYm: nowYm, autoAblauf: marker, autoEnd: real,
    });
  });
  // Auch die eigenständig verwalteten Versicherungen/Verträge prüfen
  (state.versicherungen || []).forEach(v => {
    const end = (v.end || '').trim();
    if (v.gekuendigtZum) return;                   // selbst gekündigt – keine Ablauf-Erinnerung
    if (!/^\d{4}-\d{2}$/.test(end)) return;
    if (end.endsWith('-12')) return;
    if (end < nowYm) return;
    if (nowYm < monthShift(end, -vorlauf)) return;
    const marker = 'police:' + v.id;
    if (rems.some(r => r.autoAblauf === marker)) return;
    rems.push({
      id: uid(),
      title: '⏳ ' + (vtArt(v) === 'versicherung' ? 'Versicherung' : 'Vertrag') + ' läuft aus: ' + (v.name || 'Unbenannt') + ' (Ende ' + monthLabel(end) + ')',
      when: 'monthStart', day: 1, repeatMonths: 1, active: true, notify: true,
      lastDone: '', anchorYm: nowYm, autoAblauf: marker, autoEnd: end,
    });
  });
  // Kündigungsfrist und Preisgarantie (Verträge mit Laufzeit/Frist)
  const heuteIso = new Date().toISOString().slice(0, 10);
  (state.versicherungen || []).forEach(v => {
    const fi = vtFristInfo(v, heuteIso);
    if (fi && fi.kuendBis && nowYm >= monthShift(fi.kuendBis.slice(0, 7), -vorlauf)) {
      const marker = 'frist:' + v.id + ':' + fi.kuendBis;
      if (!rems.some(r => r.autoAblauf === marker)) rems.push({
        id: uid(),
        title: '✂️ Kündigungsfrist: ' + (v.name || 'Vertrag') + ' – kündigen bis ' + datumDE(fi.kuendBis) +
          (fi.verl ? ', sonst Verlängerung um ' + fi.verl + ' Monat' + (fi.verl === 1 ? '' : 'e') : '') + ' (Ende ' + datumDE(fi.ende) + ')',
        when: 'monthStart', day: 1, repeatMonths: 1, active: true, notify: true,
        lastDone: '', anchorYm: nowYm, autoAblauf: marker, autoEnd: fi.kuendBis.slice(0, 7),
      });
    }
    const pg = v.preisgarantieBis;
    if (!v.gekuendigtZum && /^\d{4}-\d{2}-\d{2}$/.test(pg || '') && pg >= heuteIso && nowYm >= monthShift(pg.slice(0, 7), -vorlauf)) {
      const marker = 'preis:' + v.id + ':' + pg;
      if (!rems.some(r => r.autoAblauf === marker)) rems.push({
        id: uid(),
        title: '💶 Preisgarantie endet am ' + datumDE(pg) + ': ' + (v.name || 'Vertrag') + ' – Tarif prüfen',
        when: 'monthStart', day: 1, repeatMonths: 1, active: true, notify: true,
        lastDone: '', anchorYm: nowYm, autoAblauf: marker, autoEnd: pg.slice(0, 7),
      });
    }
  });
  // Aufräumen: abgelaufene Auto-Erinnerungen entfernen
  state.reminders = rems.filter(r => !(r.autoAblauf && r.autoEnd && r.autoEnd < nowYm));
  saveData();
}
function setAblaufVorlauf(v) {
  state.config = state.config || {};
  state.config.ablaufVorlauf = Math.max(1, +v || 2);
  saveData();
  try { checkAblaufReminders(); } catch (e) { console.error('checkAblaufReminders:', e); }
  renderPage();
}
// Wiederkehrende Einnahmen: am hinterlegten Stichtag eine Meldung „Geld ist
// eingegangen" zeigen – einmal pro Monat je Einnahme (Dedupe via _eingangNotified).
async function checkGeldEingang() {
  const now = new Date();
  const nowYm = now.toISOString().slice(0, 7);
  const tag = now.getDate();
  const due = (state.regelEinnahmen || []).filter(r => {
    if (r.startMonth && r.startMonth > nowYm) return false;   // noch nicht aktiv
    if (r.endMonth && r.endMonth < nowYm) return false;       // schon ausgelaufen
    const st = Math.max(1, +r.startTag || 1);
    if (tag < st) return false;                               // Stichtag noch nicht erreicht
    if (r._eingangNotified === nowYm) return false;           // diesen Monat schon gemeldet
    return true;
  });
  if (!due.length) return;
  due.forEach(r => { r._eingangNotified = nowYm; });
  saveData();
  // Windows-Benachrichtigung (nur bei laufender App)
  try {
    if (window.EA && window.EA.notify) window.EA.notify({
      title: '💶 Geld ist eingegangen',
      body: due.map(r => (r.source || 'Einnahme') + ': ' + fmtEur(+r.amount || 0)).join('\n'),
    });
  } catch (e) { /* ignore */ }
  const lines = due.map(r => '• <strong>' + String(r.source || 'Einnahme').replace(/</g, '&lt;') + '</strong>: ' + fmtEur(+r.amount || 0) + (r.startTag ? ' <span style="color:var(--muted)">(Stichtag ' + (+r.startTag) + '.)</span>' : ''));
  try {
    await uiAlert({
      title: 'Geld ist eingegangen', icon: '💶',
      message: (due.length > 1 ? 'Diese wiederkehrenden Einnahmen sind' : 'Diese wiederkehrende Einnahme ist') +
        ' laut Stichtag eingegangen:<br><br>' + lines.join('<br>'),
    });
  } catch (e) { /* ignore */ }
}

// ── "WAS IST NEU" / CHANGELOG ───────────────────────────────────────────────
// ▼▼▼ CHANGELOG – wird bei jedem Update gepflegt. Neueste Version ZUERST. ▼▼▼
// Format je Eintrag: { v: 'Version', date: 'YYYY-MM-DD', changes: ['...','...'] }
// Änderungen dürfen mit **Fett** Markierung versehen werden.
const CHANGELOG = [
  { v: '1.0.93', date: '2027-01-01', changes: [
    '**Neu: Guthabenzinsen.** Unter Einstellungen → Konten je Konto einen Zinssatz eintragen (jederzeit änderbar). Die Kachel zeigt die geschätzten Zinsen des Monats.',
    '**Neu: Gutschrift buchen.** Im Bank-Abgleich den echten Zinsbetrag eintragen – erst dann zählt er zum Kontostand.',
  ] },
  { v: '1.0.92', date: '2027-01-01', changes: [
    '**Konto-Kacheln neu:** Der heutige Kontostand steht groß, Monatsende und Cashflow klein darunter.',
  ] },
  { v: '1.0.91', date: '2027-01-01', changes: [
    '**Neu: Einmalige Einnahmen im Bank-Abgleich.** Ist das Geld noch nicht da, auf „noch offen“ stellen – es zählt dann erst am Monatsende, nicht im heutigen Stand.',
  ] },
  { v: '1.0.90', date: '2027-01-01', changes: [
    '**Neu: Bank-Abgleich** (Dashboard „✅ Abgleich“). Geplante Zahlungen lassen sich als gebucht bestätigen oder als „schon im Startstand“ markieren. Stand laut Bank eingeben und die Differenz sehen.',
    '**Neu: Nur Bestätigtes zählen.** Auf Wunsch ändert im laufenden Monat erst eine bestätigte Zahlung den Kontostand.',
    '**Neu: Monatsende.** Die Konto-Kacheln zeigen im laufenden Monat auch den Stand am Monatsende.',
  ] },
  { v: '1.0.89', date: '2027-01-01', changes: [
    '**Behoben:** Umbuchungen zählen im laufenden Monat erst ab ihrem Buchungstag in den Kontostand – wie Fixkosten. Vorher waren sie schon am 1. enthalten.',
    '**Behoben:** Die Saldo-Diagnose rechnet wiederkehrende Umbuchungen für jeden Monat.',
    '**Behoben:** Beim Jahreswechsel behalten wiederkehrende Umbuchungen ihren Buchungstag.',
  ] },
  { v: '1.0.88', date: '2026-12-30', changes: [
    '**Behoben:** Das Buchungsfenster öffnet immer leer. Vorher stand der zuletzt gespeicherte Eintrag noch drin und ließ sich leicht doppelt buchen.',
    '**Behoben:** Die Trefferliste der Wertpapiersuche hat einen Hintergrund und ist lesbar.',
    '**Behoben:** Bei der Suche nach einer ISIN wird diese beim Wertpapier gespeichert.',
  ]},
  { v: '1.0.87', date: '2026-12-30', changes: [
    '**Nur noch einmal geöffnet:** Ein zweiter Start holt das vorhandene Fenster nach vorn. Vorher konnten zwei Instanzen sich gegenseitig Einträge überschreiben.',
  ]},
  { v: '1.0.86', date: '2026-12-30', changes: [
    '**Behoben: Datum von Hand eintippen.** Die Liste baut sich nicht mehr nach jeder Ziffer neu auf – übernommen wird beim Verlassen des Feldes oder mit Enter.',
    '**Behoben:** Eine neue Umbuchung landet im ausgewählten Monat und Jahr, nicht mehr beim heutigen Datum.',
    '**Fixkosten übersichtlicher:** längere Bezeichnungen und der Rhythmus sind lesbar, die Knöpfe brechen um, und bei einer Betragsänderung steht der gültige Betrag im Feld.',
    '**Kleinigkeiten:** Überschrift „Umbuchungen“, Summenzeilen bündig mit ihren Spalten, deutsches Datum in den Listen, kein Umbruch vor dem €-Zeichen auf dem Dashboard.',
  ]},
  { v: '1.0.85', date: '2026-12-28', changes: [
    '**Behoben:** Der Haken „Ganze Position verkauft“ wird beim Verkauf jetzt angezeigt.',
  ]},
  { v: '1.0.84', date: '2026-12-28', changes: [
    '**Neu: Verkaufserlös aufs Konto.** Beim Verkauf wählst du das Zielkonto, beim Kauf das bezahlende Konto.',
    '**Neu: „Ganze Position verkauft“** – nur den ausgezahlten Betrag eintragen.',
    '**Geändert:** Verkäufe und Wiederanlagen zählen nicht mehr bei „Gespart“; komplett verkaufte Positionen verschwinden aus dem Depot.',
  ]},
  { v: '1.0.83', date: '2026-12-28', changes: [
    '**Neu: Dashboard anpassen.** Kacheln und Blöcke per Ziehen verschieben oder ausblenden („⚙ Anpassen“).',
    '**Neu: Kacheln** „Noch verfügbar“, „Nächste Abbuchungen“, „Vermögen gesamt“ und „Offen“.',
    '**Neu: Kacheln anklickbar** – ein Klick öffnet die passende Seite.',
  ]},
  { v: '1.0.82', date: '2026-12-28', changes: [
    '**Behoben: Überlappende Schrift in den Kacheln.** Lange Namen brechen sauber um, große Beträge werden kleiner statt über den Rand zu laufen.',
  ]},
  { v: '1.0.81', date: '2026-12-28', changes: [
    '**Neu: Seite „👥 Gemeinsam“.** Gemeinsame Konten zählen nicht zu deinem Vermögen. Einzahlungen und gemeinsame Ausgaben (mit Hinweis) buchst du dort, Überweisungen unter „Umbuchungen“. Ersetzt den Haken „Gemeinsam“ aus 1.0.80.',
    '**Behoben: Monatliche Umbuchungen** zählen beim Monats-Cashflow in jedem Monat, nicht nur im ersten.',
  ]},
  { v: '1.0.80', date: '2026-12-28', changes: [
    '**Neu: Gemeinschaftskonto.** Unter Einstellungen → Konten den Haken „Gemeinsam“ setzen. Dein Saldo bleibt dein Anteil; der Anteil der zweiten Person wird dazu angezeigt, ohne in Vermögen oder Einnahmen zu zählen.',
    '**Behoben: Leeres Dashboard nach dem Start.** Der Monat passt jetzt zum gewählten Jahr.',
    '**Behoben: Sparziel und Auswertungen** zählen auch Sparposten mit Zielkonto „Extern“.',
  ]},
  { v: '1.0.79', date: '2026-12-28', changes: [
    '**Behoben: „Gespart (Monat)“ im Dashboard.** Sparposten mit Zielkonto „Extern“ (z. B. ein externes Depot) zählen jetzt mit.',
  ]},
  { v: '1.0.78', date: '2026-12-28', changes: [
    '**Behoben: Sparplan unter Fixkosten anlegen.** Bei Kategorie „Sparen" erscheinen jetzt die Spar-Details mit Wertpapiersuche. Bisher wurde alles als Bargeld-Sparen gespeichert.',
  ]},
  { v: '1.0.77', date: '2026-12-23', changes: [
    '**Wartungsversion.** Gleicher Funktionsumfang wie 1.0.76, mit neutraleren Beispieltexten.',
  ]},
  { v: '1.0.76', date: '2026-12-23', changes: [
    '**Geteilte Ausgaben.** Über 👥 bei Einkäufen und Ausgaben eintragen, was du zurückbekommst (z. B. 20,00 €). Offen zählt der volle Betrag, nach „✓ erhalten“ nur noch dein Anteil.',
    '**Ist-Stände zum 01.01.** Konten und Depot (Stückzahl) mit den echten Ständen abgleichen – im Jahreswechsel-Assistenten, per Abfrage im Januar oder jederzeit über Einstellungen → Konten.',
    '**Jahreswechsel:** Zählerablesung schließt das alte Jahr sauber ab, offene Pauschalen und Anteile werden angezeigt, Beträge wiederkehrender Einnahmen sind anpassbar, und die App wechselt einmalig auf das neue Jahr.',
    '**Behoben:** Übernommener Depotbestand verhinderte den Sparplan-Kauf im Januar; dasselbe Wertpapier in mehreren Depots wurde zusammengelegt; ein Sondermonat wurde als Gehalt fortgeschrieben; Startfehler beim allerersten Öffnen.',
  ]},
  { v: '1.0.75', date: '2026-11-25', changes: [
    '**Wartungsversion.** Gleicher Funktionsumfang wie 1.0.74. Das Projekt-Repository enthält jetzt nur noch die App selbst; Beispiele im Änderungsprotokoll wurden vereinheitlicht.',
  ]},
  { v: '1.0.74', date: '2026-11-24', changes: [
    '**Arbeitszeit: Pausenregel statt Verschieben.** In den Arbeitszeit-Einstellungen gibt es „Pausenregel ab". Ab diesem Datum wird nichts mehr auf den Vortag geschoben: Bist du länger als 6 Stunden da, kommen in der Liste 30 Minuten Pause dazu (z. B. 09:00–15:30 → dokumentiert 09:00–16:00, Pause 0:30, Bemerkung „30 min Pause"). Bezahlt wird weiterhin die echte Zeit.',
    '**Rückwirkend zusammenführen.** Beim Setzen des Datums findet die App bereits verschobene Stunden (Vortag bis 20:00 + 6 h am Tag) und schlägt vor, sie wieder zu einem Eintrag mit der echten Zeit zusammenzuführen – mit Vorschau und Häkchen je Tag. Danach lassen sich die Monate neu als Excel exportieren.',
    '**Excel mit Pause.** Die DATEV-Liste bekommt die Pause in der Spalte „Pause"; beim Import wird sie wieder herausgerechnet.',
  ]},
  { v: '1.0.73', date: '2026-11-23', changes: [
    '**Wartungsversion.** Gleicher Funktionsumfang wie 1.0.72 (inkl. „Mein Anteil" bei Verträgen), nur mit überarbeiteten Texten im Änderungsprotokoll.',
  ]},
  { v: '1.0.72', date: '2026-11-23', changes: [
    '**„Mein Anteil" bei Verträgen.** Zahlst du einen Vertrag nur anteilig, weil jemand anderes einen Teil erstattet, trägst du beim Vertrag „Mein Anteil (%)" ein. Der Vertrag zeigt den vollen Beitrag laut Versicherer, die verknüpfte Fixkost deinen Anteil. Betragsänderungen werden in beide Richtungen passend umgerechnet (z. B. 20,00 € voll bei 50 % = 10,00 € für dich).',
  ]},
  { v: '1.0.71', date: '2026-11-23', changes: [
    '**„Verträge" statt „Versicherungen".** Die Seite verwaltet jetzt alle Verträge – mit Filter nach Art: 🛡️ Versicherungen, ⚡ Energie, 📱 Telefon & Internet, 🔁 Abos, 📄 Sonstige. Bestehende Einträge werden automatisch eingeordnet (z. B. „Strom" → Energie) und lassen sich im Feld „Art" umstellen. Die Fixkosten bleiben die Übersicht über alle Abbuchungen.',
    '**Laufzeit, Kündigungsfrist, Preisgarantie.** Je Vertrag: Laufzeit bis, ob er sich danach verlängert (z. B. um 12 Monate) oder jederzeit kündbar ist, Kündigungsfrist in Wochen oder Monaten, Preisgarantie bis, Kunden- und Zählernummer. Die App rechnet aus, **bis wann du kündigen musst**, zeigt es in der Liste und in den Fixkosten (✂️) und erinnert rechtzeitig – ebenso vor dem Ende einer Preisgarantie. „Kündigen zum …" schlägt automatisch das passende Vertragsende vor.',
    '**Vertrag direkt aus den Fixkosten anlegen.** Neuer 📄-Knopf in der Fixkosten-Zeile: übernimmt Name, Betrag, Zahlweise, Beginn und bisherige Betragsänderungen und verknüpft beides. Danach nur noch Anbieter, Nummer und Kündigungsfrist ergänzen.',
  ]},
  { v: '1.0.70', date: '2026-11-23', changes: [
    '**Versicherungen und Fixkosten sind jetzt gekoppelt.** Änderst du den Betrag an einer Stelle – in „Verträge prüfen", über ✏️ in den Fixkosten oder direkt bei der Versicherung –, wird er in der anderen Tabelle mit demselben „gilt ab"-Datum übernommen. Die App rechnet dabei um (z. B. 480 €/Jahr bei der Versicherung = 40 €/Monat in den Fixkosten). Bereits eingetragene Änderungen werden beim ersten Start einmalig abgeglichen. Die Verknüpfung bleibt jetzt auch über den Jahreswechsel erhalten.',
    '**„Geändert am" und „neu ab".** Bei Versicherung und Fixkost steht jetzt, ab wann ein neuer Betrag gilt und wann er eingetragen wurde; die Versicherung zeigt den kompletten Beitragsverlauf. Weichen Versicherung und Fixkost voneinander ab, weist die App darauf hin und gleicht auf Knopfdruck an.',
    '**Kündigen zum Datum – optional mit neuem Tarif.** Über 🚫 in den Fixkosten oder „Kündigen zum …" bei der Versicherung trägst du das Kündigungsdatum ein. Die App berechnet die letzte Abbuchung und beendet Versicherung und Fixkost gemeinsam. Auf Wunsch legt sie direkt den Folgetarif an (z. B. Stromwechsel): neuer Name, Anbieter, Betrag und Beginn – Kategorie, Konto, Rhythmus und Fälligkeitstag werden übernommen. Danach kann das Kündigungsschreiben mit dem konkreten Datum erstellt werden.',
  ]},
  { v: '1.0.69', date: '2026-11-16', changes: [
    '**Vertragsbetrag ändern ab Datum.** In der Fixkosten-Tabelle hat jeder Vertrag einen ✏️-Knopf: neuen Betrag und „gilt ab" eintragen – fertig. Der Vertrag läuft weiter, frühere Monate behalten den alten Betrag, Kontostand und Auswertungen bleiben richtig. Du musst ihn nicht mehr beenden und neu anlegen. Mehrere Änderungen sind möglich, der Verlauf steht im Dialog. Eine ⚡ Dynamik rechnet ab ihrem nächsten Termin auf den neuen Betrag auf.',
    '**„Verträge prüfen" – jederzeit und auf Wunsch automatisch.** Neuer Knopf „🔍 Verträge prüfen" auf der Fixkosten-Seite: alle laufenden Verträge mit aktuellem Betrag in einer Liste, neue Beträge samt „gilt ab" direkt eintragen. Im selben Dialog stellst du ein, ob die App dich automatisch erinnert (jeden Monat, alle 3, 6 oder 12 Monate).',
  ]},
  { v: '1.0.68', date: '2026-11-15', changes: [
    '**Neu: Jahreswechsel-Assistent.** Ab dem 1. Januar fragt die App beim Start, ob das neue Jahr angelegt werden soll, und führt dich in drei Schritten durch: **(1) Verträge prüfen** – alle Fixkosten, Sparpläne, wiederkehrenden Einnahmen und Umbuchungen mit Betrag „zuletzt" und „ab neuem Jahr"; abhaken oder Betrag anpassen. **(2) Kontostände, Depot & Zähler** – echten Kontostand zum 31.12. eintragen (die Differenz wird als Abgleich in den Dezember gebucht), Depot-Bestand mit Wert und Gewinn/Verlust, Zählerstände, Gehalt fürs neue Jahr. **(3) Zusammenfassung des Vorjahres** – Einnahmen, Ausgaben, Überschuss, Konten, Depot, größte Kategorien; auf Wunsch als PDF. Erst „Jahr anlegen" ändert etwas. „+ Neues Jahr…" öffnet denselben Assistenten.',
    '**Jahreswechsel: Fehler behoben.** Verträge mit Rhythmus (vierteljährlich, halbjährlich, jährlich) bleiben jetzt in ihrem Monat – bisher rutschte z.B. eine Jahresrechnung vom Juni auf den Januar. Unterjährig beendete Fixkosten, Einnahmen und Umbuchungen werden nicht mehr wiederbelebt. Neu übernommen werden Gehalt, Finanzprodukte (samt Verknüpfung zum Vertrag), eigene Tabellen und offene Auslagen. Beim Depot bleibt das ursprünglich eingesetzte Geld erhalten, sodass Gewinn/Verlust über den Jahreswechsel hinweg stimmt.',
    '**Startstände bleiben aktuell.** Änderst du nachträglich etwas im Vorjahr, bietet die App beim Start an, die Startstände des neuen Jahres anzupassen.',
    '**Arbeitszeit: Erinnerung und Schnellerfassung.** An deinen Arbeitstagen (Standard: Samstag ab 18:00, einstellbar) erinnert die App ans Eintragen – auch beim nächsten Start, falls der Tag noch fehlt. Im Dialog ist deine übliche Zeit vorausgefüllt: „Eintragen", „Nicht gearbeitet" oder „Später". Auf der Arbeitszeit-Seite gibt es dazu Ein-Klick-Knöpfe „⚡ Heute 08:40–14:40".',
  ]},
  { v: '1.0.67', date: '2026-11-11', changes: [
    '**Arbeitszeit: Sonntags- und Feiertagszuschlag.** Unter „Stundenlohn" legst du einen Zuschlag in % für Sonntage und für gesetzliche Feiertage (Baden-Württemberg) fest – z.B. 50 % für den verkaufsoffenen Sonntag. Die betroffenen Tage zeigen den Zuschlag in der Tabelle, Lohn und Nebenjob-Einnahme rechnen ihn automatisch ein. Fällt Sonntag und Feiertag zusammen, gilt der höhere Satz.',
    '**Import sicherer.** Beim Import früherer Listen werden Monate, für die noch kein Stundenlohn hinterlegt ist, nicht mehr vorab zum Berechnen angehakt – so kann ein bisheriger Nebenjob-Wert nicht versehentlich durch 0 € ersetzt werden. Wer es trotzdem anhakt, bekommt vorher eine Rückfrage.',
  ]},
  { v: '1.0.66', date: '2026-11-11', changes: [
    '**Arbeitszeit: frühere Monate aus den Excel-Listen übernehmen.** Neuer Knopf „📥 Frühere Listen importieren" (Arbeitszeit → Export & Mail): Du wählst eine oder mehrere bereits ausgefüllte DATEV-Listen, und die App übernimmt die Tage so, wie sie dokumentiert sind. Bereits erfasste Tage bleiben unverändert; Abweichungen werden angezeigt.',
    '**Vergleich vor dem Übernehmen.** Je Lohnmonat zeigt die Vorschau Stunden, den aus Stunden × Stundenlohn berechneten Betrag, den **bisherigen Nebenjob-Wert** in der App, die Differenz und den daraus folgenden Stundenlohn. Per Haken entscheidest du, ob der Monat künftig aus den Stunden berechnet wird oder seinen bisherigen Wert fest behält (Standard: fest bei nur teilweise abgedeckten Zeiträumen). Der laufende Zeitraum (z.B. 20.10.–heute) wird sofort berechnet.',
    '**Fester Nebenjob-Wert je Monat.** Unter Einnahmen kannst du einen Monat mit „festen Wert eintragen" von der Berechnung ausnehmen und mit „aus Stunden berechnen" wieder zurückholen.',
  ]},
  { v: '1.0.65', date: '2026-11-07', changes: [
    '**Arbeitszeit: Betreff & Mailtext passen sich jeden Monat an – mit Vorschau.** Neue Platzhalter **{monat}** (laufender Monat, z.B. „November 2026") und **{vormonat}** zusätzlich zu {zeitraum} („Oktober und November 2026"), {name}, {stunden} und {dateien}. Sie werden bei jedem Versand automatisch ersetzt. In den Einstellungen der Arbeitszeit-Seite zeigt eine **Vorschau**, wie Betreff und Text beim nächsten Versand aussehen.',
  ]},
  { v: '1.0.64', date: '2026-11-07', changes: [
    '**Arbeitszeit: Lohnzeitraum einstellbar.** Ab welchem Tag ein Lohnzeitraum beginnt, legst du jetzt selbst fest – in der Einführung beim ersten Aktivieren und jederzeit in den Einstellungen der Arbeitszeit-Seite. Standard bleibt der **20.** (Lohn November = 20.10.–19.11.); mit **1** gilt der normale Kalendermonat. Eine Vorschau zeigt sofort, welche Tage ein Monatslohn umfasst, und die Nebenjob-Einnahmen werden direkt neu berechnet.',
  ]},
  { v: '1.0.63', date: '2026-11-07', changes: [
    '**Arbeitszeit: Lohn nach Abrechnungszeitraum.** Der Nebenjob-Lohn eines Monats umfasst jetzt die Stunden vom **20. des Vormonats bis zum 19.** – z.B. Lohn November = 20.10.–19.11. Die Kachel „Lohn" auf der Arbeitszeit-Seite zeigt Zeitraum, Stunden und Betrag; in der Tabelle markiert eine Trennlinie, ab wann die Tage zum Lohn des Folgemonats zählen. Die DATEV-Listen bleiben wie bisher je Kalendermonat.',
  ]},
  { v: '1.0.62', date: '2026-11-07', changes: [
    '**Neu: Arbeitszeit für den Nebenjob (⏱️).** Unter Einstellungen → „Arbeitszeit (Nebenjob)" aktivierbar – wie die PV-Anlage erscheint der Reiter erst danach. Du trägst je Arbeitstag Datum, Von, Bis und optional Kürzel/Notiz ein. Die **Nebenjob-Einnahme** des Monats ergibt sich automatisch aus **Stunden × Stundenlohn** (netto, Minijob) und wächst mit jedem Tag; der Schalter „Nebenjob erhalten?" bleibt wie gewohnt. Der Stundenlohn hat eine Historie mit „gültig ab".',
    '**6-Stunden-Regel automatisch.** Pro Tag werden höchstens 6 h dokumentiert – der Rest wandert auf den Vortag: auf einen freien Vortag mit Ende 20:00, sonst an dessen Zeiten angehängt (nie nach 20:00). Beispiel: Samstag 08:40–17:40 → Samstag 08:40–14:40 + Freitag 17:00–20:00 „Mehrstunden von Samstag". Wird der Vortag dadurch länger als 6 h, markiert die App die Zeile ⚠.',
    '**DATEV-Stundenliste + Mail-Entwurf.** Die App füllt deine eigene DATEV-Vorlage (einmal auswählen) und legt je Monat „Arbeitszeitdokumentation <Monat Jahr>.xlsx" im Zielordner ab. Am **Stichtag (20.)** – oder wahlweise am Sonntag nach dem letzten Samstag davor – passiert das automatisch, sobald die App läuft: Vormonat + laufender Monat, der Ordner öffnet sich und ein Mail-Entwurf an deinen Empfänger (mit CC, Betreff und Text aus den Einstellungen). Die Dateien ziehst du in die Mail – gesendet wird nie automatisch. Jederzeit auch per Knopf „Excel + Mail jetzt vorbereiten".',
  ]},
  { v: '1.0.61', date: '2026-10-11', changes: [
    '**Dynamik: automatische Erhöhung für Fixkosten & Sparpläne.** Jede Fixkost/jeder Sparplan hat jetzt einen ⚡-Knopf: Lege fest, dass sich der Betrag ab einem Stichtag automatisch erhöht – wahlweise um einen **festen Betrag (€)** oder um **Prozent (%)**, einmalig oder wiederkehrend (z.B. jährlich). Beispiel: +20,00 € ab dem nächsten Stichtag. Die Erhöhung wirkt überall automatisch: Abbuchung/Kontostand, automatischer Sparplan-Kauf und alle Summen. Der im Eingabefeld gepflegte Wert bleibt der **Grundbetrag**; der aktuell gültige Betrag wird mit ⚡ daneben angezeigt.',
    '**Aussetzen – ganz oder einzeln.** Im Dynamik-Dialog kannst du die Dynamik komplett pausieren (Schalter „aktiv") oder **einzelne Termine abhaken** (z.B. wenn du eine jährliche Erhöhung einmal nicht mitmachen willst, wie bei den Versicherungs-Dynamiken). Eine Vorschau zeigt je Termin den dann gültigen Betrag; Prozent-Erhöhungen wirken zusammengesetzt. Beim Jahreswechsel wird die Dynamik mit übernommen.',
  ]},
  { v: '1.0.60', date: '2026-09-16', changes: [
    '**Spesen-Schalter präzisiert: Ausgaben zählen sofort, nur die Pauschale wartet auf „erhalten".** Deine (privaten) Ausgaben auf einer Reise mindern jetzt sofort dein Konto – unabhängig vom Schalter. Erst die Spesen-**Pauschale** (z.B. 40 €) kommt hinzu, sobald du die Reise auf „✓ erhalten" stellst. Beispiel: Kontostand 1.000,00 €, Ausgaben 10,00 € → sofort 990,00 €; nach Erhalt der Pauschale (40 €) → 1.030,00 €.',
  ]},
  { v: '1.0.59', date: '2026-09-16', changes: [
    '**Spesen: „erhalten"-Schalter je Reise** – Wie beim Gehalt kannst du jetzt pro Reise festlegen, ob die Spesen schon ausgezahlt wurden. Erst wenn du auf „✓ erhalten" stellst, zählt der Spesen-Saldo zum ausgewählten Konto. Bis dahin steht die Reise auf „⏳ offen" und beeinflusst deinen Kontostand nicht (der Saldo wird ausgegraut). Standard: vergangene Monate gelten als erhalten, der laufende/kommende Monat erst nach deiner Bestätigung – so stimmen die Kontostände, obwohl die Spesen meist erst zum Monatsende kommen.',
    '**Auslagen & Erstattungen jetzt voll abgebildet** – Verauslagtes Geld wirkt sich jetzt auf deinen Kontostand aus: Die Auslage mindert ab ihrem Datum das zugeordnete Konto, und sobald du sie auf „🟢 erstattet" stellst, kommt der Betrag am Erstattungsdatum wieder herein. So siehst du die Delle im Kontostand, bis dir das Geld zurückgezahlt wurde. Neu: pro Eintrag ein Konto wählbar (🏦-Knopf). Hinweis: Bereits erfasste offene Auslagen mindern damit rückwirkend den Kontostand – für schon längst erledigte Posten einfach auf „erstattet" mit Datum setzen.',
    '**Reiter der Seitenleiste frei anordnen** – Unter Einstellungen → Darstellung → „Reiter-Reihenfolge" kannst du die Menüpunkte je Gruppe (Übersicht/Monatsauswertung/Planung/Verwaltung) mit ▲/▼ in deine Wunschreihenfolge bringen. Die Gruppen selbst bleiben fest. Mit „Auf Standard zurücksetzen" holst du die ursprüngliche Reihenfolge zurück.',
  ]},
  { v: '1.0.58', date: '2026-09-16', changes: [
    '**„Geld ist eingegangen"-Meldung** – Wiederkehrende Einnahmen melden sich jetzt: Ab dem hinterlegten Stichtag zeigt die App beim Start eine Meldung „Geld ist eingegangen" mit Quelle und Betrag (einmal pro Monat je Einnahme, plus optional Windows-Benachrichtigung). So siehst du, wenn z.B. die monatlichen 5 € eingegangen sein sollten.',
    '**Versicherungen: Betrag immer mit 2 Nachkommastellen** – Das Betragsfeld zeigt jetzt auch eine abschließende Null (z.B. 79,90 statt 79,9).',
  ]},
  { v: '1.0.57', date: '2026-09-16', changes: [
    '**Behoben: manuelle Verknüpfung Versicherung ↔ Fixkost hielt nicht.** Beim manuellen Auswählen einer Fixkost aus der Liste erschien zwar „verknüpft", die grüne Verknüpfung blieb aber nicht bestehen. Ursache war ein Typ-Vergleich der Fixkosten-ID (Text vs. Zahl). Jetzt bleibt die Verknüpfung dauerhaft bestehen und wird grün angezeigt – wie bei automatischen Namens-Treffern. (Erinnerung: Deine Absenderadresse fürs Kündigungsschreiben pflegst du unter Einstellungen → Profil.)',
  ]},
  { v: '1.0.56', date: '2026-09-16', changes: [
    '**Wechselkurs-Anzeige** – Im Depot wird bei Fremdwährungs-Positionen jetzt das Datum des zuletzt geholten Wechselkurses als Tooltip angezeigt. (Technisch löst dieses Update zugleich den Release-Build der Euro-Umrechnung aus 1.0.55 aus.)',
  ]},
  { v: '1.0.55', date: '2026-09-16', changes: [
    '**Depotwerte in Euro (Währungsumrechnung)** – Kurse von US-Aktien (USD), australischen Werten (AUD) usw. werden jetzt automatisch in **Euro** umgerechnet. Bisher wurde z.B. der USD-Kurs direkt genommen, wodurch Positionen wie NVIDIA, Take-Two oder SpaceX zu hoch angezeigt wurden. Der Wechselkurs wird live geholt (EZB-Referenzkurs) mit Fallback auf einen hinterlegten Standardkurs. In der Depot-Karte steht bei Fremdwährungen ein kleines Kürzel (z.B. „USD") am Kurs. Euro-Positionen bleiben unverändert.',
  ]},
  { v: '1.0.54', date: '2026-09-16', changes: [
    '**Sparplan mit Depot verknüpfen** – Wertpapier-Sparpläne (Fixkosten der Kategorie „Sparen") haben in der Fixkosten-Tabelle jetzt einen 🎯-Knopf, mit dem du ein **Ziel-Depot in „Sparen & Depot"** zuordnest. Dann wird zum Fälligkeitstag automatisch das Geld vom Konto abgebucht und der Sparbetrag (z.B. 50 €) landet in genau diesem Depot – statt in einem separaten „Auto (…)"-Eintrag. Bestehende Auto-Einträge werden beim Zuordnen ins gewählte Depot umgehängt.',
    '**Versicherung kündigen** – Sind Name, Anbieter und Policennummer gepflegt, gibt es auf der Versicherungs-Seite einen Knopf „✉️ Kündigen": Er erzeugt ein fertiges Kündigungsschreiben (ordentliche Kündigung zum nächstmöglichen Zeitpunkt, hilfsweise zum Vertragsende) – als **PDF**, zum **Kopieren** oder direkt als **E-Mail** (wenn eine Kontakt-Mail hinterlegt ist). Den Text kannst du vor dem Speichern noch anpassen.',
    '**Kontaktfelder & Absender** – Versicherungen haben jetzt Felder für **Kontakt Telefon und E-Mail**. Im Profil kannst du **Straße, PLZ und Ort** hinterlegen – diese werden als Absender im Kündigungsschreiben verwendet.',
  ]},
  { v: '1.0.53', date: '2026-09-15', changes: [
    '**Versicherung manuell mit Fixkost verknüpfen** – Beim „Verknüpfen" einer Versicherung sucht die App weiterhin automatisch eine gleichnamige Fixkost. Findet sie keine, kannst du jetzt aus einer Liste **eine bestehende Fixkost auswählen** und manuell verknüpfen – oder wie gehabt eine neue anlegen. So lassen sich Versicherungen auch mit anders benannten Fixkosten verbinden.',
  ]},
  { v: '1.0.52', date: '2026-09-15', changes: [
    '**Lohn erst nach Bestätigung** – Gehalt und Nebenjob zählen jetzt erst dann zum Kontostand und Cashflow, wenn du sie als „erhalten" markierst. Im Einnahmen-Bereich gibt es dafür je einen Schalter „Gehalt erhalten?" und „Nebenjob erhalten?" für den laufenden Monat. Vergangene Monate gelten automatisch als erhalten. So steht das Geld nicht schon am Monatsanfang im Saldo, obwohl es noch gar nicht da ist (besonders praktisch für den Nebenjob, der oft erst Anfang des Folgemonats kommt).',
  ]},
  { v: '1.0.51', date: '2026-09-14', changes: [
    '**Vorlagen & CSV-Import** – Unter Einstellungen → „Daten & Sicherheit" gibt es jetzt „Vorlagen & CSV-Import" für Fixkosten, Finanzprodukte und Versicherungen. Du kannst eine leere Vorlage erzeugen, sie in Excel pflegen (Semikolon-getrennt, UTF-8 – Umlaute bleiben korrekt) und wieder importieren. „Export" lädt bestehende Daten herunter, damit du sie außerhalb bearbeiten und zurückspielen kannst. Beim Import werden neue Einträge hinzugefügt (vorhandene bleiben unverändert) und du siehst vorher eine Vorschau.',
    '**Versicherung aus PDF anlegen** – Auf der Seite „Versicherungen" gibt es „📄 Aus PDF anlegen": Du wählst das PDF und die App füllt Name, Anbieter, Policennummer, Beginn/Ende, Betrag und Zahlweise so gut wie möglich vor (läuft komplett lokal, ohne Internet). Du prüfst und korrigierst nur noch – das Dokument wird gleich mit angehängt. Manuelles Anlegen bleibt natürlich weiter möglich. Hinweis: eingescannte PDFs ohne Textebene können nicht ausgelesen werden.',
  ]},
  { v: '1.0.50', date: '2026-09-14', changes: [
    '**Reise-Zusammenfassung in der Gesamt-Zeile** – Die Gesamt-Zeile der Spesen-Tabelle zeigt jetzt zusätzlich, wie viele Reisen erfasst sind und wie viele Tage du insgesamt unterwegs warst (Summe der An-/Abreise- und Vor-Ort-Tage; die beiden Tagesspalten werden zusätzlich einzeln aufsummiert).',
    '**Kennzahl „Unterwegs" mit % der Arbeitstage** – Eine neue Kachel oben zeigt die Tage unterwegs, die Anzahl der Reisen und wie viel Prozent der Arbeitstage das sind. Die Arbeitstage werden für Baden-Württemberg berechnet (Mo–Fr ohne die gesetzlichen BW-Feiertage inkl. der beweglichen Oster-Feiertage). Im Monats-Ansicht bezieht sich der Wert auf den Monat, mit „Alle anzeigen" auf das ganze Jahr.',
  ]},
  { v: '1.0.49', date: '2026-09-13', changes: [
    '**Positionen bei Spesen** – Die aus Einkäufen/Ausgaben bekannte Aufteilung in Unterpositionen gibt es jetzt auch bei Geschäftsreisen: Sowohl die Spalte „Ausgaben" (Kosten für mich auf Reise, +/−) als auch „Auslagen" lassen sich pro Reise über das ⊞-Symbol in einzelne Positionen mit Beschreibung, Datum und Betrag aufteilen. Die Spalte zeigt dann die Summe und lässt sich auf-/zuklappen (▸/▾); Saldo, „Zu überweisen" und alle Summen bleiben automatisch korrekt. Positionen dürfen auch negativ sein (z.B. eine Erstattung gegenrechnen). Über „Aufteilung entfernen" wird wieder ein einzelner Betrag daraus.',
  ]},
  { v: '1.0.48', date: '2026-09-12', changes: [
    '**Vertragsende bei Fixkosten** – Fixkosten haben jetzt ein optionales Feld „Vertragsende / läuft aus" (z.B. Finanzierung über 2 Jahre). Dieses echte Enddatum wird beim **Jahreswechsel übernommen**, der Vertrag bleibt bis dahin aktiv und **läuft danach automatisch aus** – du musst nicht mehr daran denken. Verträge, deren Ende bereits vorbei ist, werden beim Jahreswechsel nicht mehr mitgenommen.',
    '**Ablauf-Erinnerung** nutzt jetzt dieses Vertragsende, sodass du rechtzeitig gewarnt wirst. Beim Verknüpfen einer Versicherung mit Fixkosten wird das Enddatum automatisch übernommen. (Behebt zugleich, dass beim Jahreswechsel bisher jedes Enddatum auf Dezember gesetzt wurde.)',
  ]},
  { v: '1.0.47', date: '2026-09-12', changes: [
    '**Neuer Bereich „Versicherungen & Verträge"** – Verwalte deine Versicherungen und Verträge mit Name, Typ (z.B. Zusatzversicherung), Anbieter, Policennummer, Betrag, Zahlweise (monatlich/vierteljährlich/halbjährlich/jährlich/einmalig), Beginn und Ende. Zu jedem Vertrag lässt sich ein **PDF-Dokument** hinterlegen: rechts erscheint eine **Vorschau direkt in der App** (Split-Screen), zusätzlich „Extern öffnen" im Standardprogramm.',
    '**Verknüpfung mit Fixkosten** – Beim „Verknüpfen" prüft die App, ob es bereits eine Fixkost mit gleichem Namen gibt (dann wird verbunden) oder bietet an, sie direkt als Fixkost anzulegen (Betrag automatisch auf Monatsbasis umgerechnet).',
    '**Ablauf-Erinnerung** greift auch für diese Verträge: Läuft ein befristeter Vertrag bald aus, legt die App rechtzeitig eine Erinnerung an (Vorlaufzeit wie bei den Fixkosten einstellbar).',
  ]},
  { v: '1.0.46', date: '2026-09-12', changes: [
    '**Ablauf-Erinnerung für Verträge** – Beim Start prüft die App, welche Versicherungen und befristeten Fixkosten bald enden, und legt automatisch rechtzeitig eine Erinnerung an (je Vertrag nur eine). Die Vorwarnzeit ist in den Einstellungen wählbar (1/2/3/6 Monate, Standard 2). Fixkosten mit Ende im Dezember gelten als Jahresgrenze und lösen bewusst keine Erinnerung aus. Der Hinweis erscheint als In-App-Banner und – wenn aktiviert – als Windows-Benachrichtigung (nur bei laufender App).',
  ]},
  { v: '1.0.45', date: '2026-09-12', changes: [
    '**Ersteinrichtung mit mehreren Konten** – Im Willkommens-Dialog legst du jetzt direkt beliebig viele Konten an (z.B. Girokonto, Tagesgeld, Bargeld) und trägst je Konto den Anfangsstand ein. Pro Konto lässt sich festlegen, ob es zum monatlichen Cashflow zählt („CF") oder ein Reserve-/Sparkonto ist. Das Startguthaben ergibt sich automatisch aus der Summe.',
  ]},
  { v: '1.0.44', date: '2026-09-11', changes: [
    '**Jahreswechsel-Assistent stark erweitert** – Beim Anlegen eines neuen Jahres kannst du jetzt zusätzlich übernehmen: **Konten** (mit Endständen), **Zählerstände** (letzter Stand je Typ als Startpunkt), **Sparen & Depot** (aktueller Bestand als Snapshot, zählt nicht als neuer Cashflow) und **wiederkehrende Umbuchungen**. Fixkosten und wiederkehrende Einnahmen wie gehabt.',
    '**Abfragen nach dem Jahreswechsel** – auf Wunsch: aktuelle **Zählerstände** direkt eintragen, je **Sparplan** bestätigen ob er weiterläuft, und am Ende die **Jahresübersicht des Vorjahres als PDF** erstellen.',
    '**Behoben:** Das Vorjahres-Startguthaben wird beim Jahreswechsel jetzt immer korrekt aus dem Endstand berechnet – auch wenn das Vorjahr gerade nicht ausgewählt ist.',
    '**Behoben:** Das bei der Ersteinrichtung eingegebene Startgeld wird jetzt tatsächlich als Startguthaben gespeichert (wurde vorher verworfen).',
  ]},
  { v: '1.0.43', date: '2026-09-11', changes: [
    '**Viele neue Kategorien** – Die Auswahl bei Ausgaben, Einnahmen und Verkauf wurde deutlich erweitert (z.B. Tanken, Strom/Gas/Wasser, Internet & Telefon, Reisen, Sport & Fitness, Geschenke, Bankgebühren; bei Einnahmen u.a. Bonus, Zinsen & Dividenden, Cashback, Erstattung; bei Verkauf u.a. Facebook Marketplace, momox/reBuy, Flohmarkt). Eigene Kategorien kannst du weiterhin unter Einstellungen → „Kategorien verwalten" ergänzen.',
    '**Positionen direkt beim Erfassen** – Im „Was ist neu?"-Dialog gibt es bei Ausgaben und Einkäufen jetzt „⊞ In Positionen aufteilen": du legst eine Buchung samt Unterpositionen in einem Schritt an, der Betrag ergibt sich automatisch aus der Summe. Kein Umweg mehr über die Liste.',
  ]},
  { v: '1.0.42', date: '2026-09-11', changes: [
    '**Ausgaben & Einkäufe in Positionen aufteilen** – große Buchungen (z.B. „Urlaub") lassen sich in einzelne Unterpositionen (Datum, Bezeichnung, Betrag) zerlegen. Über den ⊞-Knopf in der Betrag-Spalte aufteilen; der Gesamtbetrag ist automatisch die Summe. Aufgeteilte Zeilen zeigen einen Pfeil ▸/▾ zum Auf-/Einklappen (Standard: eingeklappt).',
    '**Gleiche zusammenfassen** – mehrere Buchungen anhaken und über „Ausgewählte zusammenfassen" zu einer Sammel-Buchung verbinden: du vergibst einen Titel, die Einzelbuchungen werden zu Positionen (mit ihrem Datum). Bereits aufgeteilte Buchungen werden dabei übernommen. Über „Wieder trennen" wird eine Sammel-Buchung jederzeit zurück in einzelne Buchungen zerlegt.',
    '**Autovervollständigung** in den Namensfeldern von Ausgaben und Einkäufen: Während du tippst, schlägt die App passende frühere Einträge vor (aus allen Jahren); bei Einkäufen zusätzlich gängige Handelsketten.',
    '**Depot-Analyse: Aufteilung nach Anlageklasse** – Die Analyse-Seite zeigt jetzt, wie sich dein Depotwert auf ETF, Einzelaktien, Fonds und Krypto verteilt (Balken + Tabelle mit Anteil und Gewinn/Verlust je Klasse).',
  ]},
  { v: '1.0.41', date: '2026-09-02', changes: [
    '**Neuer Bereich „Auslagen & Erstattungen"** unter Spesen & Reisen – für verauslagtes Geld, das dir erstattet wird (z.B. Öl oder Tanken für den Firmenwagen). Erfasse Datum, Beschreibung, Kategorie und Betrag und markiere je Eintrag „offen" oder „erstattet" (mit Erstattungsdatum).',
    '**Kennzahl „Offene Erstattungen"**: zeigt auf einen Blick, wie viel Geld dir noch erstattet werden muss. Diese Auslagen sind reine Durchlaufposten und verfälschen deine Einnahmen/Ausgaben nicht.',
  ]},
  { v: '1.0.40', date: '2026-09-02', changes: [
    '**Änderungsverlauf korrigiert** – Der „Was ist neu"-Dialog zeigt jetzt wieder die tatsächliche App-Version. Die zuvor fehlenden Einträge zu den Versionen 1.0.38 und 1.0.39 wurden nachgetragen und werden ab sofort bei jedem Update mitgepflegt.',
  ]},
  { v: '1.0.39', date: '2026-09-02', changes: [
    '**Neue Zählerstände lassen sich wieder löschen und bearbeiten** – ein Fehler verhinderte das Löschen und Ändern frisch angelegter Einträge; jetzt behoben (betrifft Datum, Uhrzeit, Typ, Wert, Einheit und Notiz)',
    '**Schnell-Eingabezeile am Ende jeder Zählerstand-Tabelle**: neuen Stand direkt unten eintragen – Datum und Uhrzeit sind vorbelegt, Typ und Einheit werden automatisch übernommen. Kein Scrollen nach oben mehr; Speichern per Enter oder „+"-Knopf.',
  ]},
  { v: '1.0.38', date: '2026-07-30', changes: [
    '**Uhrzeit bei Zählerständen** – neben dem Datum lässt sich jetzt auch eine Uhrzeit erfassen (automatisch vorbelegt) und in der Tabelle direkt bearbeiten',
    '**Taschenrechner bei Spesen** – neben „Ausgaben" und „Auslagen" sowie im Reise-Dialog öffnet ein 🧮-Knopf den Rechner, übernimmt den Feldwert als Startwert und schreibt das Ergebnis zurück',
  ]},
  { v: '1.0.37', date: '2026-07-24', changes: [
    '**Finanzprodukte lassen sich jetzt bearbeiten** – bisher konnte man Einträge nur anlegen oder löschen',
    '**Neuer Knopf „+ Stand"**: erfasst einen neuen Stichtag für ein bestehendes Produkt. Die Stammdaten werden übernommen, nur Datum und Werte sind neu einzutragen – so wächst die Historie',
    'Beim Bearbeiten bleiben hinterlegte Fonds und die Verknüpfung zu den Beiträgen erhalten',
    '**Die Jahresübersicht hat jetzt fünf umschaltbare Diagramme**: Cashflow, Einnahmen gegen Ausgaben, Vermögensverlauf, Ausgaben nach Kategorie und Sparleistung',
    '**Vergleich mit Vorjahren**: Per Häkchen lassen sich beliebige andere Jahre als Vergleichslinie einblenden',
    'Die zuletzt gewählte Ansicht und die Vergleichsjahre bleiben erhalten',
  ]},
  { v: '1.0.36', date: '2026-07-23', changes: [
    '**Finanzprodukte lassen sich mit Fixkosten verknüpfen**: Die eingezahlten Beiträge werden dann automatisch fortgeschrieben – ausgehend vom Stichtag der letzten Standmitteilung',
    '**Fondsgebundene Verträge können mit ihren Fonds hinterlegt werden.** Der Vertragswert wird dann aus den Anteilen und aktuellen Kursen berechnet statt aus dem veralteten Stichtagswert',
    'Der Vertragswert wird bewusst nicht einfach um die Beiträge hochgezählt – davon gehen Abschluss- und Verwaltungskosten ab, und die Fonds schwanken',
    'Ist die letzte Standmitteilung älter als ein Jahr, weist die App darauf hin',
    'Neuer Knopf „↻ Kurse" je Produkt holt die Fondskurse über die ISIN',
  ]},
  { v: '1.0.35', date: '2026-07-23', changes: [
    '**Fehler behoben: „Stand setzen" stapelte Korrekturen.** Bei mehrfacher Nutzung blieben alte Abgleich-Buchungen stehen und summierten sich – der Saldo entfernte sich dadurch immer weiter vom echten Kontostand. Eine neue Korrektur ersetzt jetzt die vorherige desselben Monats',
    'Stimmt der Saldo bereits, wird eine überflüssige alte Korrektur entfernt statt eine neue angelegt',
  ]},
  { v: '1.0.34', date: '2026-07-23', changes: [
    '**Schwerwiegender Fehler behoben: Wertpapierkäufe wurden doppelt gezählt.** Kaufte man über ein Verrechnungskonto einen ETF, blieb das Kontoguthaben unverändert – dasselbe Geld erschien gleichzeitig auf dem Konto und im Depot. Käufe mindern jetzt das Verrechnungskonto',
    '**Fehler behoben: Die Kontoauswahl bei Fixkosten öffnete sich nicht mehr.** Ein Programmierfehler ließ das Auswahlfenster stillschweigend abbrechen – „Von Konto" und „Zielkonto" lassen sich wieder ändern',
    '**Sparen & Depot neu gegliedert**: Buchungen sind jetzt nach Jahren und Monaten gruppiert und einzeln aufklappbar. Standardmäßig ist nur der laufende Monat geöffnet',
    '**Umbuchungen können jetzt monatlich wiederkehren** und ein Enddatum haben. Abgelaufene Umbuchungen werden ausgegraut – genau wie Fixkosten',
    'Wiederkehrende Umbuchungen werden im Kontosaldo für jeden aktiven Monat gezählt',
  ]},
  { v: '1.0.33', date: '2026-07-23', changes: [
    '**Neue Übersicht nach Depot** unter „Sparen & Depot": zeigt für jedes Depot den investierten Betrag, den aktuellen Wert und Gewinn/Verlust – darunter aufgeklappt die einzelnen Positionen',
    'Jede Position lässt sich einem Depot zuordnen; auf den Positionskarten steht jetzt, wo das Papier liegt',
    'Der Anteil jedes Depots am gesamten Einsatz wird in Prozent angezeigt',
    'Positionen ohne aktuellen Kurs werden gesondert ausgewiesen, damit die Summen nicht stillschweigend unvollständig sind',
  ]},
  { v: '1.0.32', date: '2026-07-23', changes: [
    '**Kurse für Fonds können jetzt automatisch geladen werden.** Klassische Investmentfonds werden nicht an der Börse gehandelt und waren über die bisherige Kursquelle nicht abrufbar – für sie wird nun ersatzweise die ISIN verwendet',
    'Findet die übliche Quelle ein Wertpapier nicht, versucht die App automatisch den Abruf über die ISIN, statt aufzugeben',
    'Damit lassen sich auch Depots bei Fondsbanken laufend mitverfolgen, ohne die Anteilwerte von Hand einzutragen',
  ]},
  { v: '1.0.31', date: '2026-07-23', changes: [
    '**Fehler behoben: Bestandsübernahmen verfälschten die Sparquote.** Wer vorhandenes Vermögen einträgt, das über Jahre angespart wurde, sah es als Sparleistung des laufenden Monats – aus 400 € tatsächlicher Sparrate wurden so über 14.000 €. Bestandsübernahmen zählen jetzt nur noch zum Depotwert, nicht zur Sparleistung',
    '**Neuer Bereich „Analyse"** (optional aktivierbar): wertet die eigenen Buchungen aus',
    'Ausgaben je Kategorie mit Gesamtsumme, Anteil, Monatsschnitt, aktuellem Monat, Abweichung und Verlauf über alle Monate',
    'Fixkostenquote, Sparquote und verbleibender Überschuss auf einen Blick',
    'Wertpapiere mit investiertem Betrag, aktuellem Wert, Gewinn/Verlust, jährlicher Wertentwicklung, Haltedauer und Anteil am Depot',
    'Auffällige Einzelbuchungen: Posten, die deutlich über dem üblichen Betrag ihrer Kategorie liegen',
    'Beobachtungen in Worten – etwa wenn eine Kategorie stark über dem eigenen Schnitt liegt oder eine einzelne Depotposition sehr schwer wiegt',
    'Die Analyse rechnet ausschließlich mit den eigenen Zahlen und gibt keine Finanz- oder Anlageberatung',
  ]},
  { v: '1.0.30', date: '2026-07-23', changes: [
    '**Fehler behoben: „Desktop-Verknüpfung erstellen" legte zwei unbrauchbare Dateien an.** Statt einer Verknüpfung entstanden eine Batch- und eine Skriptdatei mit fremden Symbolen, die die App gar nicht starten konnten – sie stammten noch aus der Entwicklungszeit und verwiesen auf einen Projektordner, den es auf einem installierten System nicht gibt',
    'Jetzt wird eine richtige Windows-Verknüpfung mit dem App-Symbol erstellt',
    'Die beiden alten Dateien werden dabei automatisch vom Desktop entfernt',
  ]},
  { v: '1.0.29', date: '2026-07-23', changes: [
    '**Der Jahresbericht ist jetzt ein vollständiger dreiseitiger PDF-Bericht** im Design der App – mit Kennzahlen, Monatsübersicht, Konten, Ausgaben nach Kategorie, Depot, Zählerständen, PV-Anlage und Geschäftsreisen',
    '**Neue Abfrage vor dem Erstellen**: Du wählst zwischen einem Zwischenstand zum heutigen Tag und dem Jahresabschluss. Der Zwischenstand verändert nichts – er erzeugt nur das PDF',
    'Bisher enthielt der Bericht ausschließlich eine Monatstabelle; Zählerstände, Konten und Kategorien fehlten vollständig',
    'Ausgaben nach Kategorie werden mit Anteil und Balken dargestellt, Zählerstände nach Typ getrennt samt Verbrauch zwischen den Ablesungen',
    'In den Einstellungen unter „Konten & Jahre" gibt es jetzt beide Schaltflächen direkt nebeneinander',
  ]},
  { v: '1.0.28', date: '2026-07-23', changes: [
    '**Der PDF-Import liest Kontoauszüge jetzt zuverlässig.** Bisher wurde der gesamte Seiteninhalt zu einer einzigen Zeile zusammengezogen, sodass meist nur eine einzige Buchung ankam – die Zeilen werden jetzt korrekt anhand ihrer Position rekonstruiert',
    '**Neue Vorschau vor dem Import**: Erkannte Buchungen werden mit Datum, Beschreibung, Kategorie und Betrag angezeigt; du wählst aus, was übernommen wird. Nichts landet mehr ungeprüft in den Daten',
    '**Fehler behoben: Bei Auszügen mit Saldo-Spalte wurde der Kontostand als Buchungsbetrag übernommen** – aus einer Ausgabe von 52,30 € wurde so eine Buchung über 1.234,56 €',
    'Zusätzliche Formate werden erkannt: Beträge mit „EUR" oder „€", Soll-/Haben-Kennzeichen (S/H), zweistellige Jahreszahlen und Auszüge mit Valuta-Datum',
    'Kopf- und Fußzeilen wie IBAN, Seitenzahlen oder Saldo-Angaben werden übersprungen',
    'Der Import ist jetzt über die Einstellungen unter „Daten & Sicherheit" erreichbar und nicht mehr in der Seitenleiste',
  ]},
  { v: '1.0.27', date: '2026-07-23', changes: [
    '**Fehler behoben: Der Speicherort wurde falsch angezeigt** – statt des Pfads erschien „%APPDATA%⬆inanzverwaltung-prodata.json", weil die Schrägstriche im Text verschluckt wurden',
    '**Die Reiter in den Einstellungen schneiden den Inhalt beim Scrollen nicht mehr an.** Bisher verschwanden Schaltflächen und Texte halb hinter der Leiste – sie deckt den durchlaufenden Inhalt jetzt vollständig ab',
  ]},
  { v: '1.0.26', date: '2026-07-22', changes: [
    '**Fehler behoben: Reisen rechneten mit veralteten Spesensätzen weiter.** Beim Anlegen einer Reise wurde der damals gültige Satz fest gespeichert und nie wieder angepasst – eine Reise zeigte dadurch noch den alten statt des ab 2026 gültigen Satzes',
    'Die Sätze richten sich jetzt nach Land und Reisedatum statt nach dem Zeitpunkt der Erfassung',
    'Bestehende Reisen ab 2026 werden beim nächsten Start einmalig neu berechnet; Reisen aus früheren Jahren behalten bewusst ihre damals gültigen Sätze',
    '**Die Reiter in den Einstellungen überdecken beim Scrollen keine Texte mehr** – die Leiste ist jetzt vollständig deckend und hebt sich sichtbar vom Inhalt ab',
  ]},
  { v: '1.0.25', date: '2026-07-22', changes: [
    '**Fehler behoben: Die ETF-Automatik hat nie funktioniert.** „Automatisch beim Start aktualisieren" und das Intervall wurden zwar gespeichert und als aktiv angezeigt, aber nirgends ausgewertet – Kurse kamen ausschließlich per Knopfdruck. Beides läuft jetzt tatsächlich',
    'Die Aktualisierung im Hintergrund stört nicht mehr beim Arbeiten: Neu gezeichnet wird nur, wenn die Depot-Seite gerade offen ist',
    'Nach einem Neustart wird nicht erneut geladen, wenn die letzte Aktualisierung keine 10 Minuten her ist',
    'In den Einstellungen stehen jetzt der Zeitpunkt der letzten Aktualisierung und der laufende Timer',
    '**Spesensätze lassen sich nachladen**: In den Einstellungen unter „Spesensätze" prüft die App auf neue Pauschbeträge, sobald das Bundesfinanzministerium sie veröffentlicht',
    'Vor der Übernahme siehst du eine Übersicht aller Änderungen – übernommen wird nichts ohne deine Bestätigung',
    'Auf Wunsch sieht die App wöchentlich im Hintergrund nach und meldet sich nur, wenn es wirklich etwas Neues gibt',
    'Geladene Sätze lassen sich jederzeit wieder auf die mitgelieferten zurücksetzen',
  ]},
  { v: '1.0.24', date: '2026-07-22', changes: [
    '**Spesensätze auf den aktuellen Stand gebracht**: alle Länder nach dem BMF-Schreiben vom 5. Dezember 2025, gültig ab 1. Januar 2026',
    'Von den bisherigen Sätzen haben sich 187 geändert – darunter Belgien (42→59 €), Dänemark (58→75 €), Schweden (50→66 €), die Niederlande (47→58 €) und die Schweiz (64→70 €). Deutschland und Österreich bleiben unverändert',
    'Neu aufgenommen: unter anderem Bern, Ankara, Osaka, Bhutan und Liberia',
    'Für Länder, die im BMF-Schreiben nicht aufgeführt sind, gilt jetzt automatisch der Satz für Luxemburg – so wie es das Schreiben vorsieht',
    'Auf der Spesen-Seite steht nun, welcher Rechtsstand verwendet wird',
    '**Wiederkehrende Einnahmen**: Die Spalte für den Tag des Geldeingangs hat endlich eine eigene Überschrift',
    '**Eigene Tabellen lassen sich jetzt aus- und einblenden** – wie schon die PV-Anlage. Zu finden in den Einstellungen unter „Funktionen"; vorhandene Tabellen bleiben beim Ausblenden erhalten',
  ]},
  { v: '1.0.23', date: '2026-07-22', changes: [
    '**Fehler behoben: Beim Klick auf das Kreisdiagramm blieb das Dashboard leer.** Eine intern fehlende Hilfsfunktion brach den Seitenaufbau ab – das Aufklappen der Einzelposten funktioniert jetzt wie vorgesehen',
    'Sonderzeichen in Beschreibungen (etwa „&" oder spitze Klammern) werden jetzt korrekt dargestellt statt das Layout zu zerlegen',
    'Zusätzlich abgesichert: Ein Problem im Diagramm kann das Dashboard nicht mehr unbenutzbar machen',
  ]},
  { v: '1.0.22', date: '2026-07-22', changes: [
    '**Diagramm auf dem Dashboard ist jetzt anklickbar**: Ein Klick auf ein Tortenstück, einen Balken oder einen Eintrag in der Legende klappt darunter alle einzelnen Buchungen dieser Kategorie auf – mit Datum, Beschreibung, Betrag und Gesamtsumme',
    '**Fünf Diagramme statt einem**, umschaltbar über Pfeile links und rechts: Ausgaben nach Kategorie, nach Konto, im Jahresverlauf, Einnahmen gegen Ausgaben sowie die größten Einzelposten',
    'Punkte unter dem Diagramm zeigen, wo man sich befindet, und erlauben den direkten Sprung',
    'Die zuletzt gewählte Ansicht bleibt erhalten',
    'Das ausgewählte Segment wird hervorgehoben, die übrigen treten zurück',
    'Die Diagrammfarben richten sich jetzt nach der eingestellten Akzentfarbe; die Beschriftungen sind im dunklen Modus wieder gut lesbar',
  ]},
  { v: '1.0.21', date: '2026-07-22', changes: [
    '**Fehler behoben: Farbänderungen wirkten im dunklen Modus nicht.** Die Einstellung wurde zwar gespeichert, aber sofort wieder vom Design überschrieben – jetzt schlagen alle Farben korrekt durch',
    '**Hintergrundfarbe frei wählbar**: Karten, Seitenleiste, Rahmen und Eingabefelder werden automatisch passend dazu abgestuft',
    'Die Textfarbe wird automatisch auf den Hintergrund abgestimmt, damit alles lesbar bleibt',
    'Warnung, wenn ein gewählter Hintergrund zu wenig Kontrast zum Text hat (mittelhelle Grautöne sind hier ungünstig)',
    'Eigener Hintergrund lässt sich einzeln auf den Standard zurücksetzen',
  ]},
  { v: '1.0.20', date: '2026-07-22', changes: [
    '**Farben frei anpassbar**: In den Einstellungen unter „Darstellung" lassen sich Akzentfarbe, Zweitfarbe sowie die Farben für positive und negative Beträge einstellen',
    '**Zehn fertige Farbwelten** (Türkis, Blau, Indigo, Violett, Beere, Rot, Bernstein, Grün, Oliv, Grafit) für die schnelle Auswahl – oder ein freier Farbwähler für jeden beliebigen Ton',
    '**Heller und dunkler Modus getrennt einstellbar**: dieselbe Farbe wirkt auf hellem und dunklem Grund unterschiedlich, daher merkt sich die App für beide Modi eigene Werte',
    '**Farbanpassung im dunklen Modus jetzt überhaupt erst möglich** – bisher war die Akzentfarbe dort fest vorgegeben',
    '**Vier Grundtöne** für den dunklen Modus: Slate, Neutralgrau, Marineblau und Anthrazit',
    '**Automatische Lesbarkeitsprüfung**: Die Schriftfarbe auf Buttons wird passend zur gewählten Farbe auf Schwarz oder Weiß gesetzt; bei zu geringem Kontrast erscheint ein Hinweis',
    'Live-Vorschau beim Ziehen im Farbwähler, Vorschau-Leiste mit Beispiel-Elementen und ein Knopf zum Zurücksetzen auf die Standardfarben',
  ]},
  { v: '1.0.19', date: '2026-07-22', changes: [
    '**Einstellungen komplett neu gegliedert**: statt einer langen Seite gibt es jetzt sechs Reiter – Profil, Konten & Jahre, Darstellung, Funktionen, Daten & Sicherheit, Über',
    'Zusammengehöriges steht endlich beisammen: „Jahr archivieren" sitzt jetzt bei der Jahres-Verwaltung statt unter „System", und „Backup vor Update" direkt neben den Update-Einstellungen',
    'Alle aktivierbaren Funktionen (Sparziel, ETF-Live-Daten, PV-Anlage, Erinnerungen, Kategorien) liegen gebündelt unter „Funktionen"',
    'Der zuletzt geöffnete Reiter wird gemerkt',
    '**Gefahrenzone sachlicher gestaltet**: ohne Symbole, mit klarem Hinweis auf ein Backup vor unwiderruflichen Aktionen',
    'Sämtliche Einstellungen und Schaltflächen sind unverändert erhalten – nur die Anordnung ist neu',
  ]},
  { v: '1.0.18', date: '2026-07-22', changes: [
    '**Neuer Bereich „PV-Anlage"** (optional): erfasst je Monat Produktion, Verbrauch, Netzbezug und Einspeisung',
    '**Autarkie** wird automatisch berechnet ((Verbrauch − Bezug) ÷ Verbrauch) und farblich bewertet – ab 80 % grün, ab 50 % gelb, darunter rot',
    '**Eigenverbrauchsquote** ((Produktion − Einspeisung) ÷ Produktion) je Monat und im Jahresschnitt',
    '**Drei Auswertungen**: Jahresproduktion als Balken, Ø Autarkie im Jahresverlauf als Linie und ein Monatsvergleich mehrerer Jahre übereinander',
    'Der Menüpunkt erscheint erst nach Aktivierung in den Einstellungen – wer keine PV-Anlage hat, sieht ihn gar nicht',
    'Jahre lassen sich frei anlegen (auch vor dem Startjahr der App, z.B. ab Inbetriebnahme) und sind vom Finanzjahr unabhängig',
    'Ausblenden des Bereichs löscht keine Daten',
  ]},
  { v: '1.0.17', date: '2026-07-22', changes: [
    '**Konten sind jetzt vor versehentlichem Löschen geschützt**: Vor dem Löschen erscheint immer eine Rückfrage mit Kontoname, aktuellem Saldo und dem Hinweis, dass Buchungen umgehängt werden',
    '**Optionaler PIN-Schutz**: In den Einstellungen unter „Konto-Löschschutz" lässt sich eine PIN festlegen, die beim Löschen eines Kontos abgefragt wird (3 Versuche)',
    'Die PIN wird nur als Prüfsumme (SHA-256) gespeichert, niemals im Klartext',
    'Ist der Schutz aktiv, zeigt der Löschen-Button ein Schloss-Symbol statt des roten ×',
    'PIN lässt sich jederzeit ändern oder wieder entfernen (jeweils nur mit Kenntnis der aktuellen PIN)',
  ]},
  { v: '1.0.13', date: '2026-07-13', changes: [
    '**Erinnerungen-Fix**: Der Schalter „System-Hinweis" lässt sich jetzt unabhängig vom „Aktiv"-Schalter umlegen und zeigt seinen Zustand sofort korrekt an',
  ]},
  { v: '1.0.12', date: '2026-07-10', changes: [
    '**Darstellung bei breitem Fenster korrigiert**: Namen in den Tabellen (z.B. „Unfallversicherung", „Miete/Nebenkosten") werden nicht mehr abgeschnitten',
    '**Sparen & Depot**: Bearbeiten- und Löschen-Button erscheinen jetzt in jeder Zeile sauber untereinander (vorher fehlte bei manchen Einträgen der Stift)',
  ]},
  { v: '1.0.11', date: '2026-07-10', changes: [
    '**Jahr archivieren überarbeitet**: erstellt PDF-Bericht + Backup und führt danach in den Neues-Jahr-Dialog mit Übernahme-Optionen (Endsaldo, Fixkosten, wiederkehrende Einnahmen, Konten)',
    'Wichtiger Fix: Der alte Archivieren-Ablauf stammte aus der Zeit vor der Mehrjahres-Verwaltung und hätte bestehende Jahre und Einstellungen überschreiben können',
    'Das JSON-Backup beim Archivieren landet jetzt direkt im Backup-Ordner (falls eingerichtet) statt über einen Download-Dialog',
    'Übernommene Fixkosten behalten ihren Fälligkeitstag im neuen Jahr',
  ]},
  { v: '1.0.10', date: '2026-07-09', changes: [
    '**Tagesgenauer Saldo mit Fälligkeitstag**: Fixkosten und wiederkehrende Einnahmen zählen in jedem Monat erst ab ihrem Fälligkeitstag in den Saldo (z.B. Miete fällig am 16. → vom 01.–15. noch nicht abgezogen, ab dem 16. schon)',
    'Der Saldo zeigt damit das real verfügbare Geld zum heutigen Tag; vergangene Monate und Zukunfts-Projektionen zählen weiterhin voll',
    'Wiederkehrende Einnahmen haben jetzt ein eigenes Tag-Feld (Tag des Geldeingangs) neben dem Startmonat',
    '**Feedback**: Versandweg wählbar – Standard-Mailprogramm oder Gmail direkt im Browser',
    '**Einstellungen aufgeräumt**: Die drei Kategorien-Bereiche sind jetzt aufklappbar und zeigen zugeklappt die Anzahl eigener Einträge',
  ]},
  { v: '1.0.9', date: '2026-07-08', changes: [
    '**Feedback-Bereich** in den Einstellungen: Fehler melden, Wünsche und Erweiterungen direkt per E-Mail senden – mit vorbereiteter Nachricht und automatischer Versions-Angabe',
  ]},
  { v: '1.0.8', date: '2026-07-08', changes: [
    '**Zähler-Grafik umschaltbar**: Zählerstand (Linie) oder Verbrauch (Balken)',
    '**Vorjahre einblendbar** per Checkbox – durchgehend oder Jahre im Vergleich übereinander',
    '**Grafik bei den Zählerständen**: pro Zählertyp (Strom, Wasser …) zeigt eine Linie den Verlauf der Zählerstände über die Zeit',
    'Die Grafik erscheint automatisch, sobald mindestens zwei Werte erfasst sind, und passt sich dem Design an',
  ]},
  { v: '1.0.7', date: '2026-07-06', changes: [
    '**Neues Dark-Mode-Design in Türkis/Blau** – passend zum Logo, modern und hochwertig',
    'Aktiver Menüpunkt jetzt dezent blau/türkis hervorgehoben statt vollflächig',
    'Buttons, Eingabefelder und Karten im neuen kontrastreichen Blau-Schema',
    'Der helle Modus bleibt unverändert',
  ]},
  { v: '1.0.6', date: '2026-07-06', changes: [
    '**Nutzungsbedingungen** überarbeitet und erweitert (Zweck, keine Beratung, Datenschutz, Datensicherung, Haftung)',
    'In den Einstellungen ist jetzt sichtbar, dass die Bedingungen bestätigt wurden (mit Datum)',
    'Bedingungen lassen sich jederzeit erneut ansehen, ohne die Bestätigung zu verlieren',
  ]},
  { v: '1.0.5', date: '2026-07-06', changes: [
    '**Mehr Datensicherheit**: Speichern erfolgt jetzt absturzsicher (die Hauptdatei kann bei einem Absturz nicht mehr beschädigt werden)',
    '**Automatische Wiederherstellung**: Ist die Datendatei doch einmal defekt, greift die App automatisch auf die letzte gültige Sicherung zurück',
    '**Backup beim Beenden**: Beim Schließen der App wird automatisch ein Backup in deinen Backup-Ordner geschrieben (nur die 5 neuesten werden behalten)',
  ]},
  { v: '1.0.4', date: '2026-07-05', changes: [
    '**Änderungsverlauf** ("Was ist neu") wird jetzt automatisch in der App gepflegt und zeigt auch ältere Versionen',
    '**Backup-Aufräumen**: es werden automatisch nur die 5 neuesten Backups behalten',
    '**Taschenrechner** neben den Betragsfeldern (Einkäufe, Fixkosten, Sparen, Einnahmen)',
    '**Erinnerungen** an wiederkehrende Aufgaben mit In-App-Banner und optionaler Windows-Benachrichtigung',
    '**Onboarding**: Nutzungsbedingungen und geführte App-Tour beim ersten Start (jederzeit erneut aufrufbar)',
    'Release-Notes werden nach einem Update im Modal angezeigt',
    'Fehlerbehebung: Erinnerungen bleiben nach dem Neustart erhalten',
  ]},
];
// ▲▲▲ ENDE CHANGELOG ▲▲▲

function changelogToNotes(entry) {
  if (!entry) return '';
  return entry.changes.map(c => '- ' + c).join('\n');
}

async function sendFeedback(kind) {
  const FEEDBACK_EMAIL = 'Marco.Conrad00@gmail.com';
  let version = '';
  try { if (window.EA && window.EA.getVersion) version = await window.EA.getVersion(); } catch {}
  if (!version) { const el2 = document.getElementById('appVersion'); version = el2 ? el2.textContent : ''; }

  const map = {
    bug:         { subj: 'Fehlermeldung', intro: 'Ich habe folgenden Fehler entdeckt:' },
    wunsch:      { subj: 'Wunsch / Idee',  intro: 'Ich hätte folgenden Wunsch bzw. folgende Idee:' },
    erweiterung: { subj: 'Erweiterung',    intro: 'Ich schlage folgende Erweiterung vor:' },
  };
  const m = map[kind] || map.wunsch;
  const subject = 'Finanzverwaltung Pro – ' + m.subj + (version ? ' (' + version + ')' : '');
  const bodyLines = [
    m.intro,
    '',
    '',
    '────────────────────',
    'App: Finanzverwaltung Pro',
    'Version: ' + (version || 'unbekannt'),
    'Betriebssystem: ' + (navigator.platform || 'unbekannt'),
  ];
  if (kind === 'bug') {
    bodyLines.splice(3, 0, 'Was ist passiert?', '', 'Was hattest du erwartet?', '', 'Schritte zum Nachstellen:', '');
  }
  const body = bodyLines.join('\n');
  // Versandweg: Standard-Mailprogramm (mailto) oder Gmail im Browser (config.feedbackVia)
  const via = (state.config && state.config.feedbackVia) || 'mailto';
  let url;
  if (via === 'gmail') {
    // Öffnet direkt das Gmail-Verfassen-Fenster im Browser (zuverlässig, wenn
    // kein Mail-Programm eingerichtet ist und Gmail im Browser genutzt wird).
    url = 'https://mail.google.com/mail/?view=cm&fs=1&to=' + encodeURIComponent(FEEDBACK_EMAIL)
        + '&su=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body);
  } else {
    url = 'mailto:' + FEEDBACK_EMAIL + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body);
  }
  try {
    if (window.EA && window.EA.openExternal) { window.EA.openExternal(url); }
    else { window.location.href = url; }
  } catch { window.location.href = url; }
}

async function checkWhatsNew() {
  try {
    let version = null;
    if (window.EA && window.EA.getVersion) { try { version = await window.EA.getVersion(); } catch {} }
    // Fallback: neueste Changelog-Version, falls keine App-Version verfügbar (Dev-Modus)
    if (!version) version = CHANGELOG[0] ? CHANGELOG[0].v : null;
    if (!version) return;
    const seen = (state.config && state.config.lastSeenVersion) || '';
    if (!seen) { state.config.lastSeenVersion = version; saveData(); return; }
    if (seen === version) return;
    state.config.lastSeenVersion = version;
    saveData();
    showWhatsNewModal();  // zeigt neueste Version + Verlauf aus CHANGELOG
  } catch (e) { console.error('checkWhatsNew:', e); }
}

function mdToHtml(md) {
  if (!md) return '<p style="color:var(--muted-text)">Keine Detailinfos für diese Version hinterlegt.</p>';
  const esc = s => s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  const lines = md.split('\n');
  let html = '', inList = false;
  for (let line of lines) {
    line = line.replace(/\r/g,'');
    if (/^\s*[-*]\s+/.test(line)) {
      if (!inList) { html += '<ul style="margin:6px 0 6px 18px;padding:0">'; inList = true; }
      let item = esc(line.replace(/^\s*[-*]\s+/, '')).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
      html += '<li style="margin:3px 0">' + item + '</li>';
    } else {
      if (inList) { html += '</ul>'; inList = false; }
      const t = line.trim();
      if (!t) continue;
      if (/^#{1,6}\s/.test(t)) {
        html += '<div style="font-weight:700;font-size:14px;margin:10px 0 4px">' + esc(t.replace(/^#{1,6}\s/, '')) + '</div>';
      } else {
        html += '<p style="margin:5px 0">' + esc(t).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>') + '</p>';
      }
    }
  }
  if (inList) html += '</ul>';
  return html;
}

function showWhatsNewModal() {
  if (!CHANGELOG.length) return;
  const newest = CHANGELOG[0];
  const older = CHANGELOG.slice(1);
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  const newestHtml =
    '<div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--accent);margin-bottom:8px">Neu in Version ' + newest.v + '</div>' +
    mdToHtml(changelogToNotes(newest));
  const olderHtml = older.length ? (
    '<div style="margin-top:18px;border-top:1px solid var(--border);padding-top:14px">' +
    '<div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--muted-text);margin-bottom:8px">Frühere Versionen</div>' +
    older.map(e =>
      '<details style="margin-bottom:6px">' +
        '<summary style="cursor:pointer;font-weight:600;font-size:13px;color:var(--text);padding:4px 0">Version ' + e.v + (e.date ? ' <span style="color:var(--muted-text);font-weight:400">· ' + e.date + '</span>' : '') + '</summary>' +
        '<div style="padding:4px 0 8px 4px">' + mdToHtml(changelogToNotes(e)) + '</div>' +
      '</details>'
    ).join('') +
    '</div>'
  ) : '';
  overlay.innerHTML =
    '<div class="modal" style="max-width:500px;padding:0;animation:fadeIn .2s ease-out" onclick="event.stopPropagation()">' +
      '<div style="padding:20px 24px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:14px;background:linear-gradient(135deg,color-mix(in srgb,var(--accent) 14%,var(--paper)),var(--paper))">' +
        '<div style="font-size:30px;line-height:1">🎉</div>' +
        '<div><h3 style="margin:0;font-size:17px;font-weight:700;color:var(--text)">Was ist neu</h3>' +
        '<div style="font-size:13px;color:var(--muted-text)">Du nutzt jetzt Version ' + newest.v + '</div></div>' +
      '</div>' +
      '<div style="padding:18px 24px;max-height:400px;overflow-y:auto;font-size:13px;line-height:1.55;color:var(--text)">' +
        newestHtml + olderHtml +
      '</div>' +
      '<div style="padding:14px 24px;border-top:1px solid var(--border);display:flex;justify-content:flex-end;background:var(--surface);border-radius:0 0 14px 14px">' +
        '<button class="btn btn-primary" onclick="this.closest(\'.modal-overlay\').remove()">Alles klar</button>' +
      '</div>' +
    '</div>';
  document.body.appendChild(overlay);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
}

// Beim Start: Tray-Betrieb aktivieren, wenn eine Erinnerung System-Hinweise nutzt,
// und für fällige Erinnerungen mit notify=true eine Windows-Benachrichtigung zeigen.
async function initReminders() {
  try {
    if (!window.EA) return; // nur in der installierten App
    const anyNotify = getReminders().some(r => r.active && r.notify);
    // Tray nur einschalten, wenn wirklich System-Hinweise gewünscht sind.
    if (window.EA.setTrayEnabled) {
      try { await window.EA.setTrayEnabled(!!anyNotify); } catch {}
    }
    // Fällige Erinnerungen mit System-Hinweis einmalig melden.
    if (window.EA.notify) {
      for (const r of dueReminders()) {
        if (!r.notify) continue;
        // pro Zyklus nur einmal benachrichtigen
        const ym = new Date().toISOString().slice(0,7);
        if (r.notifiedYm === ym) continue;
        try {
          await window.EA.notify({ title: '🔔 ' + (r.title || 'Erinnerung'),
            body: 'Fällig ' + whenLabel(r) + ' · ' + repeatLabel(r) });
          r.notifiedYm = ym;
        } catch {}
      }
      saveData();
    }
  } catch (e) { console.error('initReminders:', e); }
}

function whenLabel(r) {
  if (r.when === 'monthStart') return 'Monatsanfang';
  if (r.when === 'monthEnd')   return 'Monatsende';
  return 'am ' + (Math.max(1, Math.min(31, +r.day||1))) + '.';
}
function repeatLabel(r) {
  const n = Math.max(1, +r.repeatMonths || 1);
  return n === 1 ? 'monatlich' : ('alle ' + n + ' Monate');
}

// Neues Sparen: kein Altbestand, kein Verkauf, keine Wiederanlage eines Erlöses.
function zaehltAlsSparen(s) {
  return !(s.skipCashflow || s.txType === 'bestand' || s.txType === 'verkauf' || s.umschichtung);
}
// Komplett verkaufte Position (nichts mehr im Bestand).
function positionVerkauft(trades, units) {
  return Math.abs(units) < 1e-4 && trades.some(t => t.txType === 'verkauf');
}

// Netto in Wertpapiere geflossenes Geld eines Kontos (Verkäufe zählen negativ).
function wertpapierFluss(kontoId, imZeitraum) {
  return (state.sparen || []).reduce((sum, s) => {
    const wp = s && (s.wertpapier || s.etf);
    if (!wp || !(wp.symbol || wp.ticker) || s.txType === 'bestand' || s.skipCashflow) return sum;
    if ((s.vonKonto || s.kontoId) !== kontoId) return sum;
    return imZeitraum(s.month || (s.date || '').slice(0, 7)) ? sum + (+s.amount || 0) : sum;
  }, 0);
}

function sparenKumuliertBisMonat(month) {
  const yr = (month || currentMonth).slice(0,4);
  let summe = 0;
  (state.sparen||[]).forEach(s => {
    const m = s.month || (s.date ? s.date.slice(0,7) : '');
    if (!m) return;
    if (m.slice(0,4) !== yr) return;     // nur laufendes Jahr
    if (m > month) return;               // nur bis aktueller Monat
    // Bestandsübernahmen sind bereits vorher angespartes Vermögen und dürfen
    // die Sparleistung des laufenden Jahres nicht aufblähen. Das Kennzeichen
    // wurde zwar gesetzt, bisher aber nirgends ausgewertet.
    if (!zaehltAlsSparen(s)) return;
    summe += (+s.amount||0);
  });
  // Externes Sparen erzeugt keine Spareinträge – fällige Beiträge direkt mitzählen.
  const heute = thisMonth();
  (state.fixkosten||[]).forEach(f => {
    if ((f.category||f.cat) !== 'Sparen' || !f.sparenLink || !f.sparenLink.extern) return;
    monthsBetween(yr + '-01', month || currentMonth).forEach(m => {
      if (m > heute || !fixkostenAktivImMonat(f, m) || !faelligkeitstagErreicht(f.day, m, heute)) return;
      // Früher angelegte Einträge (vor dem Umstellen auf „Extern“) nicht doppelt zählen.
      if ((state.sparen||[]).some(s => String(s.autoFromFixkostenId) === String(f.id)
          && (s.month || (s.date||'').slice(0,7)) === m)) return;
      summe += fixkostBetrag(f, m);
    });
  });
  return Math.round(summe * 100) / 100;
}

// ── Gemeinschaftskonto ──────────────────────────────────────────────────────
// Gemeinsames Geld liegt getrennt in state.gemeinsamKonten (außerhalb der
// Jahresdaten) und zählt weder zum Vermögen noch zu Einnahmen/Ausgaben.
// Überweisungen von eigenen Konten sind normale Umbuchungen mit diesem Ziel.
function gemeinsamKonten() {
  if (!Array.isArray(state.gemeinsamKonten)) state.gemeinsamKonten = [];
  return state.gemeinsamKonten;
}
function gemeinsamById(id) {
  return gemeinsamKonten().find(k => String(k.id) === String(id)) || null;
}
// Überweisungen aus allen Jahren bis einschließlich month, Monat für Monat.
function gemeinsamUeberweisungen(k, month) {
  const out = [];
  Object.keys(state.years || {}).forEach(y => {
    (state.years[y].umbuchungen || []).forEach(u => {
      if (String(u.nachKonto) !== String(k.id)) return;
      const start = u.month || (u.date || '').slice(0, 7);
      if (!start || start > month) return;
      let monate = [start];
      if (u.wiederkehrend) {
        let ende = y + '-12';
        if (month < ende) ende = month;
        if (u.endMonth && u.endMonth < ende) ende = u.endMonth;
        monate = ende >= start ? monthsBetween(start, ende) : [];
      }
      monate.forEach(m => out.push({ date: m + (u.date || '').slice(7, 10), betrag: +u.amount || 0, von: u.vonKonto, note: u.note || '', jahr: y }));
    });
  });
  return out;
}
function gemeinsamSaldo(k, month) {
  let s = +k.start || 0;
  (k.buchungen || []).forEach(b => {
    if ((b.date || '').slice(0, 7) <= month) s += (b.art === 'aus' ? -1 : 1) * (+b.betrag || 0);
  });
  gemeinsamUeberweisungen(k, month).forEach(u => { s += u.betrag; });
  return Math.round(s * 100) / 100;
}
// Eigenes Geld, das im Monat aufs Gemeinschaftskonto ging (nur von Cashflow-Konten,
// die übrigen Konten sind über kontoNetBis schon berücksichtigt).
function gemeinsamAbgang(month) {
  const cf = getCashflowKontoIds();
  return (state.umbuchungen || [])
    .filter(u => gemeinsamById(u.nachKonto) && cf.includes(u.vonKonto) && umbuchungAktivImMonat(u, month))
    .reduce((s, u) => s + (+u.amount || 0), 0);
}
// Konten mit Haken „Gemeinsam“ aus Version 1.0.80 umziehen.
function gemeinsamMigrieren() {
  Object.keys(state.years || {}).forEach(y => {
    const yd = state.years[y];
    if (!Array.isArray(yd.konten) || !yd.konten.some(k => k.gemeinsam)) return;
    yd.konten.filter(k => k.gemeinsam).forEach(k => {
      if (!gemeinsamById(k.id)) gemeinsamKonten().push({ id: k.id, name: k.name,
        start: Math.round(((+k.start || 0) + (+k.partnerStart || 0)) * 100) / 100, buchungen: [] });
    });
    yd.konten = yd.konten.filter(k => !k.gemeinsam);
    yd.startBalance = Math.round(yd.konten.reduce((s, k) => s + (+k.start || 0), 0) * 100) / 100;
  });
}
function gemeinsamNeu() {
  gemeinsamKonten().push({ id: 'g_' + uid(), name: 'Gemeinschaftskonto', start: 0, buchungen: [] });
  saveData(); renderPage();
}
function gemeinsamAendern(id, feld, wert) {
  const k = gemeinsamById(id);
  if (!k) return;
  k[feld] = feld === 'start' ? (+wert || 0) : wert;
  saveData(); renderPage();
}
async function gemeinsamLoeschen(id) {
  const k = gemeinsamById(id);
  if (!k) return;
  const ok = await uiConfirm({ title: 'Gemeinsames Konto löschen', icon: '🗑', danger: true,
    message: 'Konto „' + escapeHtml(k.name) + '" mit allen Einzahlungen und Ausgaben löschen?' });
  if (!ok) return;
  state.gemeinsamKonten = gemeinsamKonten().filter(x => x !== k);
  saveData(); renderPage();
}
async function gemeinsamBuchungLoeschen(id, buchungId) {
  const k = gemeinsamById(id);
  if (!k || !await uiConfirm({ title: 'Löschen', icon: '🗑', message: 'Eintrag löschen?' })) return;
  k.buchungen = (k.buchungen || []).filter(b => String(b.id) !== String(buchungId));
  saveData(); renderPage();
}
function gemeinsamBuchen(id, art) {
  const k = gemeinsamById(id);
  if (!k) return;
  const aus = art === 'aus';
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML =
    '<div class="modal" style="max-width:420px">' +
      '<h3 style="margin:0 0 12px">' + (aus ? '💸 Gemeinsame Ausgabe' : '➕ Einzahlung') + '</h3>' +
      (aus ? '<div style="padding:10px 12px;margin-bottom:12px;border:1px solid var(--border);border-radius:8px;background:var(--surface-2);font-size:13px">' +
        '👥 <strong>Wird vom gemeinsamen Geld bezahlt.</strong> Zählt nicht zu deinen Ausgaben.</div>' : '') +
      '<label class="field">Datum<input type="date" id="gk_datum" value="' + today() + '"/></label>' +
      '<label class="field">Betrag (' + currencySymbol() + ')<input type="number" step="0.01" min="0" id="gk_betrag"/></label>' +
      '<label class="field">' + (aus ? 'Wofür?' : 'Von wem / Notiz') + '<input type="text" id="gk_text"/></label>' +
      '<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px">' +
        '<button class="btn btn-ghost" id="gk_ab">Abbrechen</button>' +
        '<button class="btn btn-primary" id="gk_ok">Speichern</button>' +
      '</div>' +
    '</div>';
  document.body.appendChild(overlay);
  overlay.querySelector('#gk_ab').addEventListener('click', () => overlay.remove());
  overlay.querySelector('#gk_ok').addEventListener('click', () => {
    const betrag = +overlay.querySelector('#gk_betrag').value || 0;
    const date = overlay.querySelector('#gk_datum').value;
    if (betrag <= 0 || !date) { showToast('Bitte Datum und Betrag angeben', 'info'); return; }
    (k.buchungen = k.buchungen || []).push({ id: uid(), date, art: aus ? 'aus' : 'ein', betrag, text: overlay.querySelector('#gk_text').value.trim() });
    overlay.remove();
    saveData(); renderPage();
    showToast(aus ? 'Vom gemeinsamen Geld gebucht' : 'Einzahlung gebucht');
  });
  overlay.querySelector('#gk_betrag').focus();
}
function gemeinsam() {
  const karten = gemeinsamKonten().map(k => {
    const zeilen = (k.buchungen || []).map(b => ({ date: b.date, art: b.art === 'aus' ? 'Ausgabe' : 'Einzahlung',
        text: b.text || '', wert: (b.art === 'aus' ? -1 : 1) * (+b.betrag || 0), id: b.id }))
      .concat(gemeinsamUeberweisungen(k, currentMonth).map(u => ({ date: u.date, art: 'Überweisung',
        text: 'Von ' + jwMitJahr(u.jahr, () => kontoName(u.von)) + (u.note ? ' · ' + u.note : ''), wert: u.betrag, id: null })))
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
      .map(z => '<tr><td>' + escapeHtml(datumDE(z.date)) + '</td><td>' + z.art + '</td><td>' + escapeHtml(z.text) + '</td>' +
        '<td style="text-align:right;color:' + (z.wert < 0 ? 'var(--red)' : 'var(--green)') + '">' + fmtEur(z.wert) + '</td>' +
        '<td>' + (z.id ? '<button class="btn-icon danger" onclick="gemeinsamBuchungLoeschen(\'' + k.id + '\',\'' + z.id + '\')">×</button>'
                       : '<span title="Unter Umbuchungen ändern" style="color:var(--muted)">🔒</span>') + '</td></tr>').join('');
    return '<div class="card mb-2">' +
      '<div class="card-header"><input type="text" value="' + escapeHtml(k.name || '') + '" onchange="gemeinsamAendern(\'' + k.id + '\',\'name\',this.value)" style="max-width:320px;font-weight:700"/>' +
        '<div class="actions">' +
          '<button class="btn btn-ghost btn-sm" onclick="gemeinsamBuchen(\'' + k.id + '\',\'ein\')">+ Einzahlung</button>' +
          '<button class="btn btn-primary btn-sm" onclick="gemeinsamBuchen(\'' + k.id + '\',\'aus\')">+ Ausgabe</button>' +
          '<button class="btn-icon danger" onclick="gemeinsamLoeschen(\'' + k.id + '\')" title="Konto löschen">×</button>' +
        '</div></div>' +
      '<div style="font-size:26px;font-weight:700">' + fmtEur(gemeinsamSaldo(k, currentMonth)) + '</div>' +
      '<div style="font-size:12px;color:var(--muted);margin:2px 0 12px">Stand ' + monthLabel(currentMonth) + ' · gemeinsames Geld, zählt nicht zu deinem Vermögen</div>' +
      '<label class="field" style="max-width:220px">Startstand (' + currencySymbol() + ')<input type="number" step="0.01" value="' + (+k.start || 0).toFixed(2) + '" onchange="gemeinsamAendern(\'' + k.id + '\',\'start\',this.value)"/></label>' +
      (zeilen ? '<div class="table-wrap"><table><thead><tr><th>Datum</th><th>Art</th><th>Notiz</th><th style="text-align:right">Betrag</th><th></th></tr></thead><tbody>' + zeilen + '</tbody></table></div>' : '') +
    '</div>';
  }).join('');
  return '<div class="card mb-2"><div class="card-header"><h3>👥 Gemeinsame Konten</h3>' +
    '<div class="actions"><button class="btn btn-primary btn-sm" onclick="gemeinsamNeu()">+ Gemeinsames Konto</button></div></div>' +
    '<p style="font-size:12px;color:var(--muted);margin:0">Überweisungen von deinen Konten legst du unter „Umbuchungen“ an und wählst hier das gemeinsame Konto als Ziel.</p></div>' + karten;
}
window.gemeinsamNeu = gemeinsamNeu;
window.gemeinsamAendern = gemeinsamAendern;
window.gemeinsamLoeschen = gemeinsamLoeschen;
window.gemeinsamBuchen = gemeinsamBuchen;
window.gemeinsamBuchungLoeschen = gemeinsamBuchungLoeschen;

function createEmptyYearData(year) {
  return {
    status: 'active',           // 'active' | 'closed' | 'planned'
    startBalance: 0,
    konten: null,  // [{id,name,start,cashflow}] – wird lazy migriert
    closedAt: null,
    incomeByMonth: emptyIncomeByMonth(Number(year)),
    einkaeufe: [],
    ausgaben: [],
    einnahmen: [],
    regelEinnahmen: [],
    spesen: [],
    erstattungen: [],
    fixkosten: [],
    sparen: [],
    zaehler: [],
    tabellen: [],
    finanzprodukte: [],
    umbuchungen: [],
  };
}

const DEFAULT_DATA_RAW = {
  dataVersion: 4,
  abgleich: { aktiv: false, status: {} },
  gemeinsamKonten: [],
  currentYear: new Date().getFullYear(),
  selectedYear: new Date().getFullYear(),
  years: { },
  meta: { year: new Date().getFullYear(), startgeld: 0, userName: '', email: '', paypal: '', setupDone: false, waehrung: 'EUR' },
  config: { theme:'light', accent:'#0f766e', startPage:'dashboard', dateFormat:'de', compactMode:false, autoBackup:false, etfLiveDaten:false, etfAutoRefresh:false, etfInterval:0, lastBackup:'', showStartupModal:true },
  customCats: { ausgabe: [], einnahme: [], einkauf: [] },
  trash: [],
  imports: [],
  etfKurse: {},
  transactions: [],
  yearEditUnlocked: false,
  backupHistory: [],
  reminders: [],
  versicherungen: [],
  arbeitszeit: [],
};

// Year-data accessors
function getSelectedYear() {
  return String(state.selectedYear || state.currentYear || state.meta?.year || new Date().getFullYear());
}
function getYearData(year) {
  year = String(year || getSelectedYear());
  if (!state.years) state.years = {};
  if (!state.years[year]) state.years[year] = createEmptyYearData(Number(year));
  // Ensure all year-fields exist (forward-compat)
  YEAR_FIELDS.forEach(f => {
    if (state.years[year][f] === undefined) {
      state.years[year][f] = f === 'incomeByMonth' ? emptyIncomeByMonth(Number(year)) : [];
    }
  });
  return state.years[year];
}
// Monat beim Start, passend zum gewählten Jahr: laufendes Jahr = heutiger Monat,
// künftiges Jahr = Januar, vergangenes Jahr = Dezember.
function startMonat(jahr, heute) {
  const j = String(jahr);
  if (j > heute.slice(0, 4)) return j + '-01';
  if (j < heute.slice(0, 4)) return j + '-12';
  return heute;
}
function setSelectedYear(year) {
  year = String(year);
  state.selectedYear = Number(year);
  if (!state.years[year]) state.years[year] = createEmptyYearData(Number(year));
  // Sync legacy fields
  state.meta.year = Number(year);
  state.meta.startgeld = state.years[year].startBalance;
  // Rebuild monthly cache
  const months = monthsBetween(year + '-01', year + '-12');
  if (typeof allMonths2026 !== 'undefined') {
    allMonths2026.splice(0, allMonths2026.length, ...months);
  }
  currentMonth = year + '-' + (new Date().getMonth()+1+'').padStart(2,'0');
  if (!months.includes(currentMonth) || Number(year) > new Date().getFullYear()) currentMonth = months[0];
  saveData();
  if (typeof buildMonthSelector === 'function') buildMonthSelector();
  renderPage();
  // Trigger auto-eintragung for newly selected year
  setTimeout(() => runSparenAutoEintragung().catch(e => console.error(e)), 500);
}

function requireUnlocked(action) {
  if (isSelectedYearLocked()) {
    showToast('Jahr ist abgeschlossen. Bitte in Einstellungen entsperren.', 'error');
    return false;
  }
  return true;
}

function lockAttr() {
  // Returns 'disabled' attribute string if year is locked
  return isSelectedYearLocked() ? 'disabled' : '';
}

function lockBanner() {
  // Returns HTML banner shown above tables for locked years
  if (!isSelectedYearLocked()) return '';
  return '<div style="background:rgba(220,38,38,.08);border:1px solid rgba(220,38,38,.3);border-radius:8px;padding:10px 14px;margin-bottom:14px;font-size:13px;display:flex;align-items:center;gap:10px">' +
    '<span style="font-size:18px">🔒</span>' +
    '<span style="flex:1">Dieses Jahr ist abgeschlossen und schreibgeschützt.</span>' +
    '<button class="btn btn-ghost btn-sm" onclick="reopenYear()">Entsperren</button>' +
    '</div>';
}

function isSelectedYearLocked() {
  return getYearData().status === 'closed' && !state.yearEditUnlocked;
}
function listYears() {
  return Object.keys(state.years || {}).map(Number).sort((a,b) => a - b).map(String);
}

// Create state with year-data proxies for legacy access
function createState() {
  const raw = JSON.parse(JSON.stringify(DEFAULT_DATA_RAW));
  raw.years[String(raw.selectedYear)] = createEmptyYearData(raw.selectedYear);
  // Add legacy proxy properties: state.einkaeufe → state.years[selectedYear].einkaeufe
  YEAR_FIELDS.forEach(field => {
    Object.defineProperty(raw, field, {
      get() { return getYearData()[field]; },
      set(val) { getYearData()[field] = val; },
      enumerable: true,
      configurable: true,
    });
  });
  // Legacy: meta.startgeld is the SELECTED year's startBalance
  return raw;
}

const DEFAULT_DATA = createState();

// ── STATE ─────────────────────────────────────────────────────────────────
let state = createState();
let currentPage = 'dashboard';
let currentMonth = thisMonth();
let quickAddType = 'ausgabe';
// Stable unique IDs - never collide, never need re-init
function uid() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  // Fallback for older environments
  return 'id_' + Date.now() + '_' + Math.random().toString(36).slice(2, 11);
}

// ── PAPIERKORB ──────────────────────────────────────────────────────────────
function moveToTrash(collection, id, label) {
  const arr = state[collection];
  if (!arr) return false;
  const sid = String(id);
  const idx = arr.findIndex(x => String(x.id) === sid);
  if (idx === -1) {
    console.error('moveToTrash: id not found', { collection, id, available: arr.slice(0,3).map(x => x.id) });
    return false;
  }
  const item = arr.splice(idx, 1)[0];
  state.trash = state.trash || [];
  state.trash.push({
    id: uid(),
    year: getSelectedYear(),
    originalType: collection,
    label: label || '',
    deletedAt: new Date().toISOString(),
    data: item
  });
  saveData();
  return true;
}

function restoreFromTrash(trashId) {
  state.trash = state.trash || [];
  const sid = String(trashId);
  const idx = state.trash.findIndex(t => String(t.id) === sid);
  if (idx === -1) { console.error('restoreFromTrash: not found', trashId); return; }
  const entry = state.trash.splice(idx, 1)[0];
  // Restore to ORIGINAL year if known, else current year
  const targetYear = entry.year || getSelectedYear();
  const targetYd = getYearData(targetYear);
  if (!targetYd[entry.originalType]) targetYd[entry.originalType] = [];
  targetYd[entry.originalType].push(entry.data);
  saveData();
  renderPage();
  showToast('Eintrag in ' + targetYear + ' wiederhergestellt');
}

async function deleteFromTrashForever(trashId) {
  if (!await uiConfirm({ message: 'Eintrag endgültig löschen? Kann nicht rückgängig gemacht werden!', title: 'Endgültig löschen', icon: '🗑' })) return;
  const sid = String(trashId);
  state.trash = (state.trash||[]).filter(t => String(t.id) !== sid);
  saveData(); renderPage();
}

async function emptyTrash() {
  if (!await uiConfirm({ message: 'Papierkorb komplett leeren? Alle Einträge werden endgültig gelöscht!', title: 'Papierkorb leeren', icon: '🗑' })) return;
  state.trash = [];
  saveData(); renderPage();
  showToast('Papierkorb geleert');
}

// ── GLOBALE SUCHE ───────────────────────────────────────────────────────────
let _searchTimer = null;
function doGlobalSearch(query) {
  clearTimeout(_searchTimer);
  const box = document.getElementById('searchResults');
  if (!box) return;
  if (!query || query.trim().length < 2) { box.classList.add('hidden'); return; }
  _searchTimer = setTimeout(() => {
    const q = query.trim().toLowerCase();
    const results = [];
    const check = (txt) => (txt||'').toString().toLowerCase().includes(q);
    const push = (icon, bereich, page, date, desc, amount) => results.push({icon, bereich, page, date, desc, amount});
    (state.einkaeufe||[]).forEach(e => { if (check(e.store)||check(e.note)) push('🛒','Einkauf','einkaeufe',e.date,e.store,e.amount); });
    (state.ausgaben||[]).forEach(a => { if (check(a.desc)||check(a.category)||check(a.note)) push('💸','Ausgabe','ausgaben',a.date,a.desc,a.amount); });
    (state.einnahmen||[]).forEach(e => { if (check(e.source)||check(e.note)) push('💰','Einnahme','einnahmen',e.date,e.source,e.amount); });
    (state.regelEinnahmen||[]).forEach(r => { if (check(r.source)||check(r.note)) push('🔁','Wiederkehrend','einnahmen','',r.source,r.amount); });
    (state.spesen||[]).forEach(s => { if (check(s.kunde)||check(s.land)||check(s.note)) push('✈️','Reise','spesen',s.dateFrom||s.date,s.kunde||s.land,s.allowance); });
    (state.fixkosten||[]).forEach(f => { if (check(f.name)||check(f.category)) push('📌','Fixkosten','fixkosten','',f.name,f.amount); });
    (state.sparen||[]).forEach(s => { if (check(s.depot)||check(s.kategorie)||check(s.note)||check(s.etf?.name)) push('🏦','Sparen','sparen',s.date,s.kategorie||s.depot,s.amount); });
    (state.zaehler||[]).forEach(z => { if (check(z.type)||check(z.note)) push('⚡','Zähler','zaehler',z.date,z.type,z.value); });
    (state.finanzprodukte||[]).forEach(fp => { if (check(fp.name)||check(fp.anbieter)||check(fp.typ)) push('📋','Finanzprodukt','finanzprodukte',fp.datum,fp.name,fp.wert); });

    if (!results.length) {
      box.innerHTML = '<p style="padding:14px;font-size:13px;color:var(--muted);text-align:center">Keine Treffer für „' + query + '"</p>';
    } else {
      box.innerHTML = results.slice(0, 20).map(r =>
        '<div onclick="navigate(\'' + r.page + '\');document.getElementById(\'searchResults\').classList.add(\'hidden\');document.getElementById(\'globalSearch\').value=\'\'" ' +
        'style="display:flex;align-items:center;gap:10px;padding:9px 12px;border-radius:8px;cursor:pointer;transition:background .1s" ' +
        'onmouseover="this.style.background=\'var(--surface-2)\'" onmouseout="this.style.background=\'\'" >' +
        '<span style="font-size:16px">' + r.icon + '</span>' +
        '<div style="flex:1;min-width:0">' +
          '<div style="font-size:13px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + (r.desc||'–') + '</div>' +
          '<div style="font-size:11px;color:var(--muted)">' + r.bereich + (r.date ? ' · ' + r.date : '') + '</div>' +
        '</div>' +
        (r.amount !== undefined ? '<span style="font-size:13px;font-weight:600;white-space:nowrap">' + fmtEur(r.amount) + '</span>' : '') +
        '</div>'
      ).join('') + (results.length > 20 ? '<p style="padding:8px;font-size:11px;color:var(--muted);text-align:center">+ ' + (results.length-20) + ' weitere Treffer</p>' : '');
    }
    box.classList.remove('hidden');
  }, 200);
}

// ── AUTOMATISCHES BACKUP SETUP ──────────────────────────────────────────
function onToggleAutoBackup() {
  state.config = state.config || {};
  if (state.config.autoBackup) {
    // Turning OFF
    state.config.autoBackup = false;
    saveData();
    renderPage();
    return;
  }
  // Turning ON - require path + interval
  if (!state.config.backupPath || !state.config.backupInterval) {
    if (!state.config.backupPath) {
      uiAlert('Bitte zuerst einen Backup-Ordner auswählen.');
      selectBackupPath(true); // pass flag to enable autoBackup after path is set
      return;
    }
    if (!state.config.backupInterval) {
      uiAlert('Bitte ein Backup-Intervall wählen (täglich/wöchentlich/monatlich).');
      // open the section anyway
      state.config.autoBackup = true; // show config block so user can pick
      saveData();
      renderPage();
      return;
    }
  }
  state.config.autoBackup = true;
  scheduleNextBackup();
  saveData();
  renderPage();
  showToast('Automatisches Backup aktiviert');
}

async function selectBackupPath(enableAfter) {
  try {
    if (!window.EA || !window.EA.selectFolder) {
      // Fallback for environments without API
      const path = await uiPrompt({ title: 'Backup-Ordner', message: 'Backup-Ordner-Pfad eingeben:', value: state.config.backupPath || '' });
      if (path) {
        state.config = state.config || {};
        state.config.backupPath = path;
        saveData();
        renderPage();
        if (enableAfter) onToggleAutoBackup();
      }
      return;
    }
    const result = await window.EA.selectFolder();
    if (result && result.path) {
      state.config = state.config || {};
      state.config.backupPath = result.path;
      saveData();
      try { window.EA.setBackupDir && window.EA.setBackupDir(result.path); } catch {}
      renderPage();
      showToast('Backup-Ordner gespeichert');
      if (enableAfter) onToggleAutoBackup();
    }
  } catch (e) {
    console.error('selectBackupPath:', e);
    uiAlert('Ordner konnte nicht ausgewählt werden: ' + e.message);
  }
}

async function openBackupFolder() {
  if (!state.config?.backupPath) { uiAlert('Kein Backup-Ordner gesetzt.'); return; }
  try {
    if (window.EA && window.EA.openFolder) await window.EA.openFolder(state.config.backupPath);
  } catch (e) { console.error(e); }
}

function scheduleNextBackup() {
  const intervalDays = { daily: 1, weekly: 7, monthly: 30 }[state.config?.backupInterval] || 0;
  if (!intervalDays) return;
  const next = new Date();
  next.setDate(next.getDate() + intervalDays);
  state.config.nextBackupAt = next.toISOString();
}

async function checkAutoBackup() {
  const cfg = state.config || {};
  if (!cfg.autoBackup || !cfg.backupPath || !cfg.backupInterval) return;
  const now = new Date();
  const nextAt = cfg.nextBackupAt ? new Date(cfg.nextBackupAt) : null;
  if (nextAt && now < nextAt) return; // not due yet
  try {
    if (!window.EA || !window.EA.writeBackup) return;
    const result = await window.EA.writeBackup(cfg.backupPath, JSON.stringify(state, null, 2));
    if (result && result.ok) {
      cfg.lastBackup = new Date().toLocaleString('de-DE');
      cfg.lastBackupAt = new Date().toISOString();
      scheduleNextBackup();
      saveData();
      console.log('Auto-Backup erstellt:', result.fileName);
    } else {
      console.error('Auto-Backup fehlgeschlagen:', result?.error);
    }
  } catch (e) {
    console.error('checkAutoBackup error:', e);
  }
}

function updateYearField(field, val) {
  const yd = getYearData();
  yd[field] = val;
  if (field === 'startBalance') state.meta.startgeld = val;
  saveData();
  showToast('Jahr ' + getSelectedYear() + ': ' + field + ' aktualisiert');
}

async function closeYear() {
  const sy = getSelectedYear();
  const ok = await uiConfirm({
    title: 'Jahr ' + sy + ' abschließen?',
    icon: '🔒',
    message: 'Das Jahr wird auf <strong>schreibgeschützt</strong> gesetzt. Bearbeiten, Hinzufügen und Löschen werden gesperrt.',
    details: ['Daten bleiben weiterhin sichtbar', 'Suche und Statistiken funktionieren', 'Entsperren ist jederzeit möglich', 'Backup vor dem Abschließen wird empfohlen'],
    okLabel: 'Jahr abschließen',
    cancelLabel: 'Abbrechen',
  });
  if (!ok) return;
  const yd = getYearData();
  yd.status = 'closed';
  yd.closedAt = new Date().toISOString();
  state.yearEditUnlocked = false;
  saveData();
  renderPage();
  showToast('Jahr ' + sy + ' abgeschlossen');
}

async function deleteYear() {
  const sy = getSelectedYear();
  const years = listYears();
  if (years.length <= 1) {
    await uiAlert({ title: 'Nicht möglich', icon: '⚠', message: 'Mindestens ein Jahr muss bestehen bleiben.' });
    return;
  }
  const yd = getYearData();
  // Count actual data
  const counts = {
    'Einkäufe':       (yd.einkaeufe||[]).length,
    'Ausgaben':       (yd.ausgaben||[]).length,
    'Einnahmen':      (yd.einnahmen||[]).length,
    'Fixkosten':      (yd.fixkosten||[]).length,
    'Spesen/Reisen':  (yd.spesen||[]).length,
    'Sparen/Depot':   (yd.sparen||[]).length,
    'Zähler':         (yd.zaehler||[]).length,
    'Finanzprodukte': (yd.finanzprodukte||[]).length,
    'Eigene Tabellen':(yd.tabellen||[]).length,
  };
  const details = Object.entries(counts).filter(([_,c]) => c > 0).map(([n,c]) => n + ': ' + c);
  const hasData = details.length > 0;

  if (hasData) {
    const ok1 = await uiConfirm({
      title: 'Jahr ' + sy + ' löschen?',
      icon: '📅',
      danger: true,
      message: 'Folgende Daten werden <strong>unwiderruflich gelöscht</strong>:',
      details: details,
      okLabel: 'Weiter',
      cancelLabel: 'Abbrechen',
    });
    if (!ok1) return;
    const ok2 = await uiConfirm({
      title: 'Letzte Sicherheitsabfrage',
      icon: '⚠',
      danger: true,
      message: 'Jahr <strong>' + sy + '</strong> mit allen Daten wirklich endgültig löschen?',
      okLabel: 'Ja, jetzt löschen',
      cancelLabel: 'Abbrechen',
    });
    if (!ok2) return;
  } else {
    const ok = await uiConfirm({
      title: 'Jahr ' + sy + ' löschen?',
      icon: '📅',
      message: 'Dieses Jahr enthält keine Daten und kann sicher gelöscht werden.',
      okLabel: 'Löschen',
      cancelLabel: 'Abbrechen',
    });
    if (!ok) return;
  }
  // Delete year
  delete state.years[sy];
  // Switch to another year - prefer current real year, else first available
  const remaining = listYears();
  const realYear = String(new Date().getFullYear());
  const target = remaining.includes(realYear) ? realYear : remaining[0];
  state.selectedYear = Number(target);
  state.currentYear = Number(target);
  state.meta.year = Number(target);
  state.meta.startgeld = state.years[target].startBalance;
  // Rebuild monthly cache
  const months = monthsBetween(target + '-01', target + '-12');
  allMonths2026 = months;
  currentMonth = target + '-' + (new Date().getMonth()+1+'').padStart(2,'0');
  if (!months.includes(currentMonth)) currentMonth = months[0];
  saveData();
  buildMonthSelector();
  renderPage();
  showToast('Jahr ' + sy + ' gelöscht');
}

async function reopenYear() {
  if (state.yearEditUnlocked) {
    state.yearEditUnlocked = false;
    saveData();
    renderPage();
    showToast('Jahr wieder gesperrt');
    return;
  }
  const ok = await uiConfirm({
    title: 'Jahr entsperren?',
    icon: '🔓',
    message: 'Dieses Jahr ist abgeschlossen. Änderungen können <strong>Jahresberichte und Auswertungen verändern</strong>.',
    okLabel: 'Trotzdem entsperren',
    cancelLabel: 'Abbrechen',
  });
  if (!ok) return;
  state.yearEditUnlocked = true;
  saveData();
  renderPage();
  showToast('Jahr temporär entsperrt');
}

function cleanOldTrash() {
  // Auto-remove entries older than 30 days
  const cutoff = Date.now() - 30*24*60*60*1000;
  const before = (state.trash||[]).length;
  state.trash = (state.trash||[]).filter(t => new Date(t.deletedAt).getTime() > cutoff);
  if (state.trash.length !== before) saveData();
}

// ── PERSISTENCE ───────────────────────────────────────────────────────────
function saveData() {
  // Build clean snapshot - exclude year-proxy properties (they're virtual)
  const snapshot = {};
  Object.keys(state).forEach(k => {
    if (YEAR_FIELDS.indexOf(k) === -1) snapshot[k] = state[k];
  });
  // Sync legacy meta.startgeld with selected year's startBalance
  try { snapshot.meta.startgeld = getYearData().startBalance; } catch {}
  const raw = JSON.stringify(snapshot);
  if (window.EA) window.EA.saveData(raw).catch(() => {});
  else { try { localStorage.setItem('fv_pro_data', raw); } catch {} }
}

async function loadData() {
  let raw = null;
  if (window.EA) { try { raw = await window.EA.loadData(); } catch {} }
  if (!raw) { try { raw = localStorage.getItem('fv_pro_data'); } catch {} }
  if (!raw) return;
  let saved;
  try { saved = JSON.parse(raw); } catch { return; }

  // ── MIGRATION: legacy v1/v2 (flat) → v3 (per-year) ─────────────────────
  if (!saved.dataVersion || saved.dataVersion < 3) {
    const year = String(saved.meta?.year || new Date().getFullYear());
    if (!saved.years) saved.years = {};
    if (!saved.years[year]) {
      saved.years[year] = createEmptyYearData(Number(year));
    }
    // Move flat fields into year
    const yd = saved.years[year];
    YEAR_FIELDS.forEach(f => {
      if (saved[f] !== undefined) {
        yd[f] = saved[f];
        delete saved[f];
      }
    });
    yd.startBalance = +(saved.meta?.startgeld) || 0;
    yd.status = 'active';
    saved.dataVersion = 3;
    saved.currentYear = Number(year);
    saved.selectedYear = Number(year);
    console.log('[Migration] v1→v3 done for year', year);
  }

  // ── MIGRATION v4: Spesensätze ab 2026 neu berechnen ─────────────────────
  // Reisen speicherten bisher die beim Anlegen gültigen Sätze dauerhaft. Nach
  // dem BMF-Update 2026 rechneten bestehende Reisen dadurch mit veralteten
  // Beträgen weiter (z.B. Schweiz 43 € statt 47 €). Betroffen sind nur Reisen
  // ab 2026 – ältere behalten bewusst ihre damals gültigen Sätze.
  if (!saved.dataVersion || saved.dataVersion < 4) {
    let korrigiert = 0;
    const jahre = saved.years || {};
    Object.keys(jahre).forEach(jr => {
      const yd = jahre[jr];
      if (!yd || !Array.isArray(yd.spesen)) return;
      yd.spesen.forEach(s => {
        if (!s || !s.dateFrom || !s.country) return;
        if (String(s.dateFrom).slice(0,4) < '2026') return;   // Altjahre unangetastet
        s._neuBerechnen = true;
        korrigiert++;
      });
    });
    saved.dataVersion = 4;
    if (korrigiert) console.log('[Migration] v4: ' + korrigiert + ' Reise(n) ab 2026 zur Neuberechnung markiert');
  }

  // ── Merge into state (preserves proxy properties) ───────────────────────
  const fields = ['meta','config','customCats','trash','imports','etfKurse','transactions',
                   'years','dataVersion','currentYear','selectedYear','backupHistory','yearEditUnlocked','reminders',
                   'versicherungen','pv','pvConfig','spesenSaetze','arbeitszeit','arbeitszeitConfig','gemeinsamKonten','abgleich'];
  fields.forEach(f => { if (saved[f] !== undefined) state[f] = saved[f]; });
  if (!Array.isArray(state.reminders)) state.reminders = [];
  if (!Array.isArray(state.versicherungen)) state.versicherungen = [];
  if (!Array.isArray(state.arbeitszeit)) state.arbeitszeit = [];
  if (!Array.isArray(state.gemeinsamKonten)) state.gemeinsamKonten = [];
  if (!state.abgleich || typeof state.abgleich !== 'object') state.abgleich = { aktiv: false, status: {} };
  if (!state.abgleich.status) state.abgleich.status = {};

  if (state.meta.email  === undefined) state.meta.email  = '';
  if (state.meta.paypal === undefined) state.meta.paypal = '';
  if (!state.imports)     state.imports     = [];
  if (!state.etfKurse)    state.etfKurse    = {};
  if (!state.trash)       state.trash       = [];
  if (!state.years)       state.years       = {};
  if (!state.selectedYear) state.selectedYear = state.meta.year || new Date().getFullYear();
  if (!state.currentYear)  state.currentYear  = state.selectedYear;
  // Migrate customCats: array → object
  if (Array.isArray(state.customCats)) {
    state.customCats = { ausgabe: state.customCats, einnahme: [], einkauf: [] };
  } else if (!state.customCats) {
    state.customCats = { ausgabe: [], einnahme: [], einkauf: [] };
  }
  // Ensure every year has full structure + fixkosten migration
  Object.keys(state.years).forEach(y => {
    const yd = state.years[y];
    YEAR_FIELDS.forEach(f => {
      if (yd[f] === undefined) yd[f] = f === 'incomeByMonth' ? emptyIncomeByMonth(Number(y)) : [];
    });
    if (yd.status === undefined) yd.status = 'active';
    if (yd.startBalance === undefined) yd.startBalance = 0;
    if (yd.closedAt === undefined) yd.closedAt = null;
    // Spesen migration: ensure month field
    (yd.spesen||[]).forEach(s => {
      if (!s.month && s.dateFrom) s.month = s.dateFrom.slice(0,7);
      else if (!s.month && s.date) s.month = s.date.slice(0,7);
    });
    // Fixkosten category migration
    const FK_CATS = {'Miete/Nebenkosten':'Wohnen','Miete':'Wohnen','Strom':'Wohnen','Privathaftpflicht':'Versicherung','Hausratversicherung':'Versicherung','Unfallversicherung':'Versicherung'};
    (yd.fixkosten||[]).forEach(f => {
      if (f.cat && f.cat !== f.category) f.category = f.cat;
      if (!f.category) f.category = FK_CATS[f.name?.trim()] || 'Sonstiges';
      delete f.cat;
    });
  });
  // Sync legacy: meta.startgeld = selected year's startBalance
  state.meta.startgeld = getYearData().startBalance;
}

// ── CATEGORIES ────────────────────────────────────────────────────────────

// ── SUPERMÄRKTE ────────────────────────────────────────────────────────────
const SUPERMAERKTE = [
  { name: 'Aldi', emoji: '🟦', color: '#004b97' },
  { name: 'Lidl', emoji: '🟡', color: '#0050aa' },
  { name: 'Rewe', emoji: '🔴', color: '#cc0000' },
  { name: 'Edeka', emoji: '🟡', color: '#ffcc00' },
  { name: 'Kaufland', emoji: '🔴', color: '#cc0000' },
  { name: 'Penny', emoji: '🔴', color: '#dd0000' },
  { name: 'Netto', emoji: '🟠', color: '#e8a000' },
  { name: 'Norma', emoji: '🔵', color: '#003d99' },
  { name: 'Real', emoji: '🔵', color: '#003d99' },
  { name: 'Globus', emoji: '🔵', color: '#004f9f' },
  { name: 'dm', emoji: '🩷', color: '#e40066' },
  { name: 'Rossmann', emoji: '🔴', color: '#cc0000' },
  { name: 'Müller', emoji: '🟠', color: '#f07d00' },
  { name: 'Budni', emoji: '🟢', color: '#00843d' },
  { name: 'Bäcker', emoji: '🥐', color: '#c8860a' },
  { name: 'Metzger', emoji: '🥩', color: '#8b0000' },
  { name: 'Wochenmarkt', emoji: '🥦', color: '#2d7d2d' },
  { name: 'Amazon Fresh', emoji: '📦', color: '#ff9900' },
  { name: 'Flink', emoji: '🛵', color: '#ff3c00' },
  { name: 'Gorillas', emoji: '🦍', color: '#000000' },
  { name: 'Picnic', emoji: '🧺', color: '#00a650' },
  { name: 'Sonstiges', emoji: '🛒', color: '#666666' },
];

const EXPENSE_CATS_DEFAULT = ['Essen & Trinken','Restaurant / Essen gehen','Einkauf Lebensmittel','Einkauf Haushalt','Drogerie & Körperpflege','Auto','Tanken / Kraftstoff','Werkstatt / Reparatur','ÖPNV & Bahn','Parken / Maut','Kfz-Steuer','Versicherungen','Miete & Wohnen','Strom','Gas / Heizung','Wasser','Internet & Telefon','Haus & Garten','Möbel & Einrichtung','Kreditrate','Freizeit','Reisen / Urlaub','Sport & Fitness','Hobby','Kleidung','Elektronik / Technik','Friseur / Beauty','Gesundheit','Bildung / Weiterbildung','Haustier','Geschenke','Spenden','Abos & Software','Bankgebühren','Steuern & Abgaben','Bußgeld / Gebühren','Sonstige Ausgaben'];

function getExpenseCats() { return mergeCats(EXPENSE_CATS_DEFAULT, 'ausgabe'); }

// Backwards-compat aliases - any code reading these consts gets the merged list
Object.defineProperty(globalThis, 'EXPENSE_CATS', { get: () => getExpenseCats() });
Object.defineProperty(globalThis, 'INCOME_TYPES', { get: () => getIncomeTypes() });
Object.defineProperty(globalThis, 'EINKAUF_CATS', { get: () => getEinkaufCats() });

// ── Spesensätze (Verpflegungsmehraufwand) ───────────────────────────────────
// Stand: BMF-Schreiben vom 5. Dezember 2025 (IV C 5 - S 2353/00094/007/012),
// gültig ab 1. Januar 2026. 'ganz' = ab 24 Std. Abwesenheit je Kalendertag,
// 'halb' = An-/Abreisetag bzw. mehr als 8 Std. Deutschland nach § 9 Abs. 4a EStG.
// Für nicht gelistete Länder gilt laut BMF der Pauschbetrag für Luxemburg.
const SPESEN_STAND = 'BMF-Schreiben vom 05.12.2025, gültig ab 01.01.2026';
const SPESEN_VERSION = '2026-01-01';
const SPESEN_LAENDER = [{"land": "Albanien", "ganz": 33, "halb": 22}, {"land": "Algerien", "ganz": 47, "halb": 32}, {"land": "Andorra", "ganz": 45, "halb": 30}, {"land": "Angola", "ganz": 40, "halb": 27}, {"land": "Argentinien", "ganz": 42, "halb": 28}, {"land": "Armenien", "ganz": 29, "halb": 20}, {"land": "Aserbaidschan", "ganz": 44, "halb": 29}, {"land": "Australien / Canberra", "ganz": 74, "halb": 49}, {"land": "Australien / Sydney", "ganz": 57, "halb": 38}, {"land": "Australien / im Übrigen", "ganz": 57, "halb": 38}, {"land": "Bahrain", "ganz": 48, "halb": 32}, {"land": "Bangladesch", "ganz": 46, "halb": 31}, {"land": "Barbados", "ganz": 54, "halb": 36}, {"land": "Belgien", "ganz": 59, "halb": 40}, {"land": "Benin", "ganz": 40, "halb": 27}, {"land": "Bhutan", "ganz": 27, "halb": 18}, {"land": "Bolivien", "ganz": 46, "halb": 31}, {"land": "Bosnien und Herzegowina", "ganz": 32, "halb": 21}, {"land": "Botsuana", "ganz": 40, "halb": 27}, {"land": "Brasilien / Brasilia", "ganz": 51, "halb": 34}, {"land": "Brasilien / Rio de Janeiro", "ganz": 69, "halb": 46}, {"land": "Brasilien / Sao Paulo", "ganz": 46, "halb": 31}, {"land": "Brasilien / im Übrigen", "ganz": 46, "halb": 31}, {"land": "Brunei", "ganz": 45, "halb": 30}, {"land": "Bulgarien", "ganz": 38, "halb": 25}, {"land": "Burkina Faso", "ganz": 39, "halb": 26}, {"land": "Burundi", "ganz": 58, "halb": 39}, {"land": "Chile", "ganz": 44, "halb": 29}, {"land": "China / Hongkong", "ganz": 83, "halb": 56}, {"land": "China / Peking", "ganz": 57, "halb": 38}, {"land": "China / Shanghai", "ganz": 48, "halb": 32}, {"land": "China / im Übrigen", "ganz": 48, "halb": 32}, {"land": "Costa Rica", "ganz": 60, "halb": 40}, {"land": "Côte d’Ivoire", "ganz": 60, "halb": 40}, {"land": "Departments 77, 78, 91 bis / im Übrigen", "ganz": 53, "halb": 36}, {"land": "Deutschland", "ganz": 28, "halb": 14}, {"land": "Dominikanische Republik", "ganz": 50, "halb": 33}, {"land": "Dschibuti", "ganz": 77, "halb": 52}, {"land": "Dänemark", "ganz": 75, "halb": 50}, {"land": "Ecuador", "ganz": 27, "halb": 18}, {"land": "El Salvador", "ganz": 65, "halb": 44}, {"land": "Eritrea", "ganz": 46, "halb": 31}, {"land": "Estland", "ganz": 39, "halb": 26}, {"land": "Fidschi", "ganz": 32, "halb": 21}, {"land": "Finnland", "ganz": 54, "halb": 36}, {"land": "Frankreich / Paris (inkl. Dept. 77, 78, 91–95)", "ganz": 58, "halb": 39}, {"land": "Frankreich / im Übrigen", "ganz": 53, "halb": 36}, {"land": "Gabun", "ganz": 64, "halb": 43}, {"land": "Gambia", "ganz": 40, "halb": 27}, {"land": "Georgien", "ganz": 45, "halb": 30}, {"land": "Ghana", "ganz": 46, "halb": 31}, {"land": "Griechenland / Athen", "ganz": 40, "halb": 27}, {"land": "Griechenland / im Übrigen", "ganz": 36, "halb": 24}, {"land": "Guatemala", "ganz": 46, "halb": 31}, {"land": "Guinea", "ganz": 59, "halb": 40}, {"land": "Guinea-Bissau", "ganz": 32, "halb": 21}, {"land": "Honduras", "ganz": 57, "halb": 38}, {"land": "Indien / Bangalore", "ganz": 42, "halb": 28}, {"land": "Indien / Chennai", "ganz": 22, "halb": 15}, {"land": "Indien / Kalkutta", "ganz": 32, "halb": 21}, {"land": "Indien / Mumbai", "ganz": 53, "halb": 36}, {"land": "Indien / Neu Delhi", "ganz": 46, "halb": 31}, {"land": "Indien / im Übrigen", "ganz": 22, "halb": 15}, {"land": "Indonesien", "ganz": 45, "halb": 30}, {"land": "Iran", "ganz": 33, "halb": 22}, {"land": "Irland", "ganz": 64, "halb": 43}, {"land": "Island", "ganz": 62, "halb": 41}, {"land": "Israel", "ganz": 59, "halb": 40}, {"land": "Italien / Mailand", "ganz": 42, "halb": 28}, {"land": "Italien / Rom", "ganz": 48, "halb": 32}, {"land": "Italien / im Übrigen", "ganz": 42, "halb": 28}, {"land": "Jamaika", "ganz": 39, "halb": 26}, {"land": "Japan / Osaka", "ganz": 33, "halb": 22}, {"land": "Japan / Tokio", "ganz": 50, "halb": 33}, {"land": "Japan / im Übrigen", "ganz": 33, "halb": 22}, {"land": "Jordanien", "ganz": 57, "halb": 38}, {"land": "Kambodscha", "ganz": 42, "halb": 28}, {"land": "Kamerun", "ganz": 56, "halb": 37}, {"land": "Kanada / Ottawa", "ganz": 62, "halb": 41}, {"land": "Kanada / Toronto", "ganz": 54, "halb": 36}, {"land": "Kanada / Vancouver", "ganz": 63, "halb": 42}, {"land": "Kanada / im Übrigen", "ganz": 54, "halb": 36}, {"land": "Kap Verde", "ganz": 38, "halb": 25}, {"land": "Kasachstan", "ganz": 33, "halb": 22}, {"land": "Katar", "ganz": 81, "halb": 54}, {"land": "Kenia", "ganz": 48, "halb": 32}, {"land": "Kirgisistan", "ganz": 35, "halb": 24}, {"land": "Kolumbien", "ganz": 34, "halb": 23}, {"land": "Kongo, Demokratische Republik", "ganz": 65, "halb": 44}, {"land": "Kongo, Republik", "ganz": 53, "halb": 36}, {"land": "Korea, Republik", "ganz": 39, "halb": 26}, {"land": "Kosovo", "ganz": 24, "halb": 16}, {"land": "Kroatien", "ganz": 46, "halb": 31}, {"land": "Kuba", "ganz": 51, "halb": 34}, {"land": "Kuwait", "ganz": 63, "halb": 42}, {"land": "Laos", "ganz": 35, "halb": 24}, {"land": "Lesotho", "ganz": 28, "halb": 19}, {"land": "Lettland", "ganz": 46, "halb": 31}, {"land": "Libanon", "ganz": 69, "halb": 46}, {"land": "Liberia", "ganz": 65, "halb": 44}, {"land": "Liechtenstein", "ganz": 57, "halb": 38}, {"land": "Litauen", "ganz": 48, "halb": 32}, {"land": "Luxemburg", "ganz": 63, "halb": 42}, {"land": "Madagaskar", "ganz": 33, "halb": 22}, {"land": "Malawi", "ganz": 41, "halb": 28}, {"land": "Malaysia", "ganz": 36, "halb": 24}, {"land": "Malediven", "ganz": 70, "halb": 47}, {"land": "Mali", "ganz": 42, "halb": 28}, {"land": "Malta", "ganz": 59, "halb": 40}, {"land": "Marokko", "ganz": 41, "halb": 28}, {"land": "Marshall Inseln", "ganz": 45, "halb": 30}, {"land": "Mauretanien", "ganz": 35, "halb": 24}, {"land": "Mauritius", "ganz": 44, "halb": 29}, {"land": "Mexiko", "ganz": 40, "halb": 27}, {"land": "Moldau, Republik", "ganz": 26, "halb": 17}, {"land": "Monaco", "ganz": 52, "halb": 35}, {"land": "Mongolei", "ganz": 23, "halb": 16}, {"land": "Montenegro", "ganz": 32, "halb": 21}, {"land": "Mosambik", "ganz": 51, "halb": 34}, {"land": "Myanmar", "ganz": 23, "halb": 16}, {"land": "Namibia", "ganz": 28, "halb": 19}, {"land": "Nepal", "ganz": 33, "halb": 22}, {"land": "Neuseeland", "ganz": 58, "halb": 39}, {"land": "Nicaragua", "ganz": 46, "halb": 31}, {"land": "Niederlande", "ganz": 58, "halb": 39}, {"land": "Niger", "ganz": 42, "halb": 28}, {"land": "Nigeria", "ganz": 52, "halb": 35}, {"land": "Nordmazedonien", "ganz": 27, "halb": 18}, {"land": "Norwegen", "ganz": 75, "halb": 50}, {"land": "Oman", "ganz": 64, "halb": 43}, {"land": "Pakistan", "ganz": 41, "halb": 28}, {"land": "Palau", "ganz": 51, "halb": 34}, {"land": "Panama", "ganz": 41, "halb": 28}, {"land": "Papua-Neuguinea", "ganz": 59, "halb": 40}, {"land": "Paraguay", "ganz": 39, "halb": 26}, {"land": "Peru", "ganz": 52, "halb": 35}, {"land": "Philippinen", "ganz": 41, "halb": 28}, {"land": "Polen / Breslau", "ganz": 34, "halb": 23}, {"land": "Polen / Warschau", "ganz": 40, "halb": 27}, {"land": "Polen / im Übrigen", "ganz": 34, "halb": 23}, {"land": "Portugal", "ganz": 32, "halb": 21}, {"land": "Ruanda", "ganz": 44, "halb": 29}, {"land": "Rumänien", "ganz": 38, "halb": 25}, {"land": "Russische Föderation / Moskau", "ganz": 30, "halb": 20}, {"land": "Russische Föderation / St. Petersburg", "ganz": 28, "halb": 19}, {"land": "Russische Föderation / im Übrigen", "ganz": 28, "halb": 19}, {"land": "Sambia", "ganz": 38, "halb": 25}, {"land": "Samoa", "ganz": 39, "halb": 26}, {"land": "San Marino", "ganz": 34, "halb": 23}, {"land": "Saudi-Arabien / Djidda", "ganz": 57, "halb": 38}, {"land": "Saudi-Arabien / Riad", "ganz": 56, "halb": 37}, {"land": "Saudi-Arabien / im Übrigen", "ganz": 56, "halb": 37}, {"land": "Schweden", "ganz": 66, "halb": 44}, {"land": "Schweiz / Bern", "ganz": 82, "halb": 55}, {"land": "Schweiz / Genf", "ganz": 70, "halb": 47}, {"land": "Schweiz / im Übrigen", "ganz": 70, "halb": 47}, {"land": "Senegal", "ganz": 48, "halb": 32}, {"land": "Serbien", "ganz": 27, "halb": 18}, {"land": "Sierra Leone", "ganz": 57, "halb": 38}, {"land": "Simbabwe", "ganz": 63, "halb": 42}, {"land": "Singapur", "ganz": 71, "halb": 48}, {"land": "Slowakische Republik", "ganz": 33, "halb": 22}, {"land": "Slowenien", "ganz": 38, "halb": 25}, {"land": "Spanien / Barcelona", "ganz": 34, "halb": 23}, {"land": "Spanien / Kanarische Inseln", "ganz": 36, "halb": 24}, {"land": "Spanien / Madrid", "ganz": 42, "halb": 28}, {"land": "Spanien / Palma de Mallorca", "ganz": 44, "halb": 29}, {"land": "Spanien / im Übrigen", "ganz": 34, "halb": 23}, {"land": "Sri Lanka", "ganz": 36, "halb": 24}, {"land": "São Tomé – Príncipe", "ganz": 36, "halb": 24}, {"land": "Südafrika / Johannesburg", "ganz": 36, "halb": 24}, {"land": "Südafrika / Kapstadt", "ganz": 33, "halb": 22}, {"land": "Südafrika / im Übrigen", "ganz": 29, "halb": 20}, {"land": "Südsudan", "ganz": 51, "halb": 34}, {"land": "Tadschikistan", "ganz": 27, "halb": 18}, {"land": "Taiwan", "ganz": 51, "halb": 34}, {"land": "Tansania", "ganz": 44, "halb": 29}, {"land": "Thailand", "ganz": 36, "halb": 24}, {"land": "Togo", "ganz": 36, "halb": 24}, {"land": "Tonga", "ganz": 29, "halb": 20}, {"land": "Trinidad und Tobago", "ganz": 66, "halb": 44}, {"land": "Tschad", "ganz": 42, "halb": 28}, {"land": "Tschechische Republik", "ganz": 32, "halb": 21}, {"land": "Tunesien", "ganz": 40, "halb": 27}, {"land": "Turkmenistan", "ganz": 28, "halb": 19}, {"land": "Türkei / Ankara", "ganz": 32, "halb": 21}, {"land": "Türkei / Izmir", "ganz": 44, "halb": 29}, {"land": "Türkei / im Übrigen", "ganz": 24, "halb": 16}, {"land": "USA / Atlanta", "ganz": 77, "halb": 52}, {"land": "USA / Boston", "ganz": 63, "halb": 42}, {"land": "USA / Chicago", "ganz": 65, "halb": 44}, {"land": "USA / Houston", "ganz": 62, "halb": 41}, {"land": "USA / Los Angeles", "ganz": 64, "halb": 43}, {"land": "USA / Miami", "ganz": 65, "halb": 44}, {"land": "USA / New York City", "ganz": 66, "halb": 44}, {"land": "USA / San Francisco", "ganz": 59, "halb": 40}, {"land": "USA / Washington, D. C.", "ganz": 66, "halb": 44}, {"land": "USA / im Übrigen", "ganz": 59, "halb": 40}, {"land": "Uganda", "ganz": 45, "halb": 30}, {"land": "Ukraine", "ganz": 33, "halb": 22}, {"land": "Ungarn", "ganz": 32, "halb": 21}, {"land": "Uruguay", "ganz": 40, "halb": 27}, {"land": "Usbekistan", "ganz": 32, "halb": 21}, {"land": "Vatikanstaat", "ganz": 48, "halb": 32}, {"land": "Venezuela", "ganz": 51, "halb": 34}, {"land": "Vereinigte Arabische Emirate", "ganz": 81, "halb": 54}, {"land": "Vereinigtes Königreich / London", "ganz": 66, "halb": 44}, {"land": "Vereinigtes Königreich / im Übrigen", "ganz": 52, "halb": 35}, {"land": "Vietnam", "ganz": 36, "halb": 24}, {"land": "Weißrussland", "ganz": 21, "halb": 14}, {"land": "Zentralafrikanische Republik", "ganz": 53, "halb": 36}, {"land": "Zypern", "ganz": 42, "halb": 28}, {"land": "Ägypten", "ganz": 50, "halb": 33}, {"land": "Äquatorialguinea", "ganz": 42, "halb": 28}, {"land": "Äthiopien", "ganz": 44, "halb": 29}, {"land": "Österreich", "ganz": 50, "halb": 33}];
const INCOME_TYPES_DEFAULT = ['Gehalt','Bonus / Sonderzahlung','Nebenjob','Freelance / Honorar','Verkauf','Zinsen & Dividenden','Miete / Untermiete','Steuerrückerstattung','Erstattung / Rückzahlung','Cashback / Payback','Pfand / Gutschrift','Trinkgeld','Geschenk','Blutspende','Sonstiges'];
const EINKAUF_CATS_DEFAULT = ['Supermarkt','Drogerie','Bäcker/Metzger','Online'];
const VERKAUF_CATS_DEFAULT = ['Kleinanzeigen','eBay','Vinted','Facebook Marketplace','Momox / reBuy / Ankauf','Refurbed / Back Market','Flohmarkt','Privat / an Bekannte','Fahrzeug / großes Teil','Sonstiges'];

// Custom categories: stored grouped by domain  
// state.customCats can be:
//   - Array (legacy): treated as 'ausgabe' cats
//   - Object: { ausgabe: [...], einnahme: [...], einkauf: [...] }
function getCustomCats(group) {
  const cc = state.customCats;
  if (!cc) return [];
  if (Array.isArray(cc)) return group === 'ausgabe' ? cc : [];
  return Array.isArray(cc[group]) ? cc[group] : [];
}
function setCustomCats(group, list) {
  // Ensure object structure
  if (Array.isArray(state.customCats) || !state.customCats) {
    const legacy = Array.isArray(state.customCats) ? state.customCats : [];
    state.customCats = { ausgabe: legacy, einnahme: [], einkauf: [] };
  }
  state.customCats[group] = list;
}
function mergeCats(defaults, group) {
  const custom = getCustomCats(group).filter(c => c && c.trim());
  const seen = new Set(defaults.map(c => c.toLowerCase()));
  const merged = [...defaults];
  custom.forEach(c => {
    if (!seen.has(c.toLowerCase())) { merged.push(c); seen.add(c.toLowerCase()); }
  });
  return merged;
}
function getIncomeTypes()  { return mergeCats(INCOME_TYPES_DEFAULT,  'einnahme'); }
function getEinkaufCats()  { return mergeCats(EINKAUF_CATS_DEFAULT,  'einkauf'); }
// EXPENSE_CATS getter is already defined below

// ── CATEGORY RULES ────────────────────────────────────────────────────────
// Generische Erkennungsregeln für den Kontoauszug-Import. Bewusst ohne
// personenbezogene Daten (keine Arbeitgeber-/Personennamen), damit die App
// neutral weitergegeben werden kann. Eigene Begriffe lassen sich über die
// individuelle Kategorisierung in der App ergänzen.
const CAT_RULES = [
  { match: /umbuchung|sparplan|trade republic|tagesgeld|übertrag|uebertrag/i, cat: '__skip__' },
  { match: /gehalt|lohn|salär|salaer|bezüge|bezuege/i, cat: 'Gehalt', income: true },
  { match: /rewe|edeka|aldi|lidl|kaufland|netto|penny|norma|e-center|ecenter|e center|aldi sued/i, cat: 'Einkauf Lebensmittel' },
  { match: /\bdm\b|rossmann|müller|bäcker|baecker|konditorei|metzger/i, cat: 'Einkauf Lebensmittel' },
  { match: /restaurant|cafe|bäckerei|baeckerei|kebap|mcdonald|lieferando|imbiss|pizza|sushi/i, cat: 'Essen & Trinken' },
  { match: /shell|aral|esso|tankstelle|tanken/i, cat: 'Auto' },
  { match: /easypark|parkhaus|parken/i, cat: 'Auto' },
  { match: /jobrad|fahrrad.*leasing/i, cat: 'Kreditrate' },
  { match: /allianz|huk|versicherung|debeka|nürnberger|nuernberger/i, cat: 'Versicherungen' },
  { match: /miete|nebenkosten|strom|e wie einfach/i, cat: 'Miete & Wohnen' },
  { match: /vodafone|telekom|o2|internet/i, cat: 'Miete & Wohnen' },
  { match: /targobank|kreditrate|kredit/i, cat: 'Kreditrate' },
  { match: /apotheke|arzt|zahnarzt/i, cat: 'Gesundheit' },
  { match: /gym|fitness|fitnessstudio/i, cat: 'Freizeit' },
  { match: /spotify|netflix|apple\.com|amazon.*prime|amznprime/i, cat: 'Abos & Software' },
  { match: /ikea|obi|bauhaus|hornbach|toom|amazon payments|amazon eu/i, cat: 'Einkauf Haushalt' },
  { match: /myprotein|paypal europe/i, cat: 'Sonstige Ausgaben' },
  { match: /zalando|h&m|c&a|kleidung|schuhe/i, cat: 'Kleidung' },
  { match: /kleinanzeigen|vinted|ebay/i, cat: 'Verkauf', income: true },
];

function classify(desc, amount) {
  if (/paypal.*instant/i.test(desc) && amount > 0) return { cat: 'Verkauf', income: true };
  for (const r of CAT_RULES) {
    if (r.match.test(desc)) {
      if (r.cat === '__skip__') return null;
      return { cat: r.cat, income: r.income || false };
    }
  }
  return amount >= 0 ? { cat: 'Sonstiges', income: true } : { cat: 'Sonstige Ausgaben', income: false };
}

// ── FIXKOSTEN HELPERS ─────────────────────────────────────────────────────
// Zählt die Monate zwischen zwei YYYY-MM (a..b), 0 wenn gleich.
function monthDiff(a, b) {
  const [ay,am] = a.split('-').map(Number);
  const [by,bm] = b.split('-').map(Number);
  return (by-ay)*12 + (bm-am);
}
// Ist eine Fixkost im gegebenen Monat fällig? Berücksichtigt Start, Ende und
// Rhythmus (interval = alle X Monate, voller Betrag im ersten Monat des Intervalls).
function fixkostenAktivImMonat(f, month) {
  const start = f.start || month;
  const end   = f.end || month;
  if (month < start || month > end) return false;
  const iv = +f.interval || 1;             // 1 = monatlich (Standard / Altbestand)
  if (iv <= 1) return true;
  return (monthDiff(start, month) % iv) === 0;
}

// ── DYNAMIK (automatische Beitrags-/Sparraten-Erhöhung) ─────────────────────
// Optional je Fixkost/Sparplan: f.dynamik = { aktiv, typ:'prozent'|'betrag',
// wert, abMonat:'YYYY-MM', intervallMonate (0/leer = einmalig, sonst z.B. 12),
// endMonat (optional), uebersprungen:[ 'YYYY-MM', … ] }. f.amount bleibt der
// GRUNDBETRAG; fixkostBetrag(f,m) liefert den im Monat m tatsächlich gültigen
// Betrag (Prozent-Dynamik wirkt zusammengesetzt). Einzelne Termine lassen sich
// „aussetzen" (uebersprungen), die ganze Dynamik über aktiv=false.
function dynamikTermine(f, bisM) {
  const d = f && f.dynamik; const out = [];
  if (!d || !d.abMonat || !bisM) return out;
  const iv = +d.intervallMonate || 0;
  let s = d.abMonat, guard = 0;
  while (s <= bisM && guard++ < 1200) {
    if (!d.endMonat || s <= d.endMonat) out.push(s);
    if (iv <= 0) break;            // einmalige Dynamik: nur abMonat
    s = monthShift(s, iv);
  }
  return out;
}
// Betragsänderungen: f.betraege = [{ ab:'YYYY-MM', amount }]. Ab dem Monat gilt
// der neue Betrag (z.B. Beitragsanpassung) – der Vertrag muss dafür nicht beendet
// und neu angelegt werden. Liefert die im Monat m gültige Änderung oder null.
function fixkostAenderung(f, m) {
  const l = (f && Array.isArray(f.betraege)) ? f.betraege : [];
  let treffer = null;
  l.forEach(a => { if (a && a.ab && m && a.ab <= m && (!treffer || a.ab > treffer.ab)) treffer = a; });
  return treffer;
}
function fixkostBetrag(f, m) {
  let amt = +f.amount || 0;
  // Eine Betragsänderung ersetzt den Grundbetrag ab ihrem Monat; Dynamik-Termine
  // bis dahin gelten als im neuen Betrag enthalten und wirken erst danach wieder.
  const ae = fixkostAenderung(f, m);
  const abFix = ae ? ae.ab : '';
  if (ae) amt = +ae.amount || 0;
  const d = f && f.dynamik;
  if (d && d.aktiv && d.abMonat && (+d.wert || 0) !== 0 && m && m >= d.abMonat) {
    const skip = d.uebersprungen || [];
    dynamikTermine(f, m).forEach(s => {
      if (skip.includes(s) || (abFix && s <= abFix)) return;
      if (d.typ === 'prozent') amt = Math.round(amt * (1 + (+d.wert || 0) / 100) * 100) / 100;
      else amt = Math.round((amt + (+d.wert || 0)) * 100) / 100;
    });
  }
  return Math.round(amt * 100) / 100;
}
function fixkostBetragAktuell(f) { return fixkostBetrag(f, thisMonth()); }
function hatAktiveDynamik(f) { return !!(f && f.dynamik && f.dynamik.aktiv && f.dynamik.abMonat && (+f.dynamik.wert || 0) !== 0); }

// ── TAGESGENAUE SALDO-REGEL (FÄLLIGKEITSTAG) ────────────────────────────────
// Eine Position (Fixkost oder wiederkehrende Einnahme) mit Tag > 1 zählt in
// JEDEM Monat erst ab diesem Fälligkeitstag in den Saldo:
//   Miete fällig am 16.  →  vom 01.–15. des laufenden Monats noch nicht
//   abgezogen, ab dem 16. schon. Gleiches gilt für Einnahmen (Geldeingang).
// Regeln:
//  - Vergangene Monate zählen immer voll (der Tag ist längst erreicht).
//  - Zukünftige Monate / Projektionen über den heutigen Monat hinaus zählen
//    voll (der Saldo eines künftigen Monats meint dessen Monatsende).
//  - Nur im real laufenden Monat wird der heutige Tag gegen den
//    Fälligkeitstag geprüft.
//  - Fälligkeitstag größer als Monatslänge (31. im April) → letzter Tag.
function faelligkeitstagErreicht(tag, m, grenze) {
  tag = +tag || 1;
  if (tag <= 1) return true;                     // Standard: ab Monatsbeginn (Altbestand)
  const heuteM = thisMonth();
  if (m !== heuteM) return true;                 // Vergangenheit/Zukunft: voll
  if (grenze && grenze > heuteM) return true;    // Projektion über heute hinaus: voll
  const [y, mo] = m.split('-').map(Number);
  const tageImMonat = new Date(y, mo, 0).getDate();
  if (tag > tageImMonat) tag = tageImMonat;      // 31. in 30-Tage-Monat → letzter Tag
  return new Date().getDate() >= tag;
}
function fixkostenForMonth(month) {
  return state.fixkosten.filter(f => fixkostenAktivImMonat(f, month));
}
function fixkostenTotal(month) {
  return fixkostenForMonth(month).reduce((s, f) => s + fixkostBetrag(f, month), 0);
}

// ── FINANCIALS FOR MONTH ──────────────────────────────────────────────────
function getVormonatSaldo(month) {
  const yr = month.slice(0,4);
  const yd = getYearData(yr);
  const allMonths = monthsBetween(yr + '-01', yr + '-12');
  const idx = allMonths.indexOf(month);
  const startBalance = +(yd.startBalance) || 0;
  if (idx <= 0) return startBalance;
  let saldo = startBalance;
  for (let i = 0; i < idx; i++) {
    const f = monthFinancials(allMonths[i], false);
    saldo += f.cashflow;
  }
  return Math.round(saldo * 100) / 100;
}

// ── Multi-Konto-Modell ──────────────────────────────────────────────────────
// Konten leben pro Jahr in yd.konten = [{id, name, start, cashflow}].
// 'cashflow:true' = Buchungen dieses Kontos zählen zum Monats-Cashflow.
// Migration: fehlt die Liste, wird ein Konto "Girokonto" mit dem bisherigen
// startBalance (cashflow:true) angelegt; bestehende Buchungen ohne kontoId
// gelten als auf diesem ersten Konto.
// ── Konten-CRUD (Settings) ──────────────────────────────────────────────────
function addKonto() {
  if (!requireUnlocked()) return;
  const yd = getYearData();
  getKonten(); // sorgt für Migration
  yd.konten.push({ id: 'k_' + uid(), name: 'Neues Konto', start: 0, cashflow: false });
  syncStartgeldAusKonten();
  saveData(); renderPage();
}
function updateKonto(id, field, val) {
  if (!requireUnlocked()) return;
  const k = kontoById(id);
  if (!k) return;
  if (field === 'start') val = +val || 0;
  if (field === 'zinsSatz') val = Math.max(0, +String(val).replace(',', '.') || 0);
  k[field] = val;
  if (field === 'start') syncStartgeldAusKonten();
  saveData(); renderPage();
}
// ── PIN-SCHUTZ FÜRS KONTO-LÖSCHEN ───────────────────────────────────────────
// Speicherort: state.config.deleteLockPinHash (SHA-256, kein Klartext).
// state.config steht bereits in der loadData-Allowlist – kein neues Feld nötig.
async function hashPin(pin) {
  const txt = 'fvpro-delpin-v1:' + String(pin);
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(txt));
      return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2,'0')).join('');
    }
  } catch {}
  // Fallback (sehr selten – z.B. non-secure context): simpler djb2-Hash
  let h = 5381; for (let i=0;i<txt.length;i++) h = ((h*33) ^ txt.charCodeAt(i)) >>> 0;
  return 'djb2:' + h.toString(16);
}
function deletePinIsSet() {
  return !!(state.config && state.config.deleteLockPinHash);
}
// Fragt die PIN ab. Gibt true zurück, wenn korrekt (oder keine PIN gesetzt).
async function verifyDeletePin(kontoName) {
  if (!deletePinIsSet()) return true; // kein Schutz aktiv → erlauben
  for (let versuch = 0; versuch < 3; versuch++) {
    const eingabe = await uiPrompt({
      title: 'Sicherheits-PIN', icon: '🔒', type: 'password',
      message: 'Konto „' + (kontoName||'') + '" löschen. Bitte deine Sicherheits-PIN eingeben.'
             + (versuch>0 ? '<br><span style="color:var(--red)">Falsche PIN, noch ' + (3-versuch) + ' Versuch(e).</span>' : ''),
      placeholder: 'PIN', okLabel: 'Bestätigen', cancelLabel: 'Abbrechen',
    });
    if (eingabe === null) return false; // abgebrochen
    const h = await hashPin(eingabe);
    if (h === state.config.deleteLockPinHash) return true;
  }
  await uiAlert({ title: 'Abgebrochen', icon: '⛔',
    message: 'PIN dreimal falsch – Löschen abgebrochen. Falls du die PIN vergessen hast, kannst du sie in den Einstellungen unter „Konto-Löschschutz" zurücksetzen (dazu musst du die aktuelle PIN kennen) oder ein Backup einspielen.' });
  return false;
}
async function deleteKonto(id) {
  if (!requireUnlocked()) return;
  const yd = getYearData();
  const ks = getKonten();
  if (ks.length <= 1) { showToast('Mindestens ein Konto muss bleiben','info'); return; }
  const konto = ks.find(k => k.id === id);
  const kName = konto ? (konto.name || 'Konto') : 'Konto';
  // 1) PIN-Abfrage (falls Schutz aktiv)
  const pinOk = await verifyDeletePin(kName);
  if (!pinOk) return;
  // 2) Sicherheits-Rückfrage (immer, auch ohne PIN)
  const ok = await uiConfirm({
    title: 'Konto löschen', icon: '🗑️', danger: true,
    message: 'Konto „' + kName + '" wirklich löschen?',
    details: [
      'Aktueller Saldo: ' + fmtEur(kontoSaldo(id)),
      'Buchungen dieses Kontos bleiben erhalten und werden auf ein anderes Konto umgehängt.',
      'Dies kann nicht rückgängig gemacht werden.',
    ],
    okLabel: 'Endgültig löschen', cancelLabel: 'Abbrechen',
  });
  if (!ok) return;
  // Buchungen dieses Kontos auf das erste verbleibende Konto umhängen
  const rest = ks.filter(k => k.id !== id);
  const fallback = (rest.find(k=>k.cashflow) || rest[0]).id;
  (state.ausgaben||[]).forEach(a => { if ((a.kontoId||defaultKontoId()) === id) a.kontoId = fallback; });
  (state.einnahmen||[]).forEach(e => { if ((e.kontoId||defaultKontoId()) === id) e.kontoId = fallback; });
  yd.konten = rest;
  syncStartgeldAusKonten();
  saveData(); renderPage();
  showToast('Konto gelöscht, Buchungen umgehängt','info');
}
// ── PIN in den Einstellungen setzen / ändern / entfernen ────────────────────
async function setDeletePin() {
  const p1 = await uiPrompt({
    title: 'Löschschutz-PIN festlegen', icon: '🔒', type: 'password',
    message: 'Neue PIN wählen (mind. 4 Zeichen). Sie wird beim Löschen von Konten abgefragt.',
    placeholder: 'Neue PIN', okLabel: 'Weiter', cancelLabel: 'Abbrechen',
  });
  if (p1 === null) return;
  if (String(p1).length < 4) { await uiAlert({ title:'Zu kurz', icon:'⚠', message:'Die PIN muss mindestens 4 Zeichen lang sein.' }); return; }
  const p2 = await uiPrompt({
    title: 'PIN bestätigen', icon: '🔒', type: 'password',
    message: 'Bitte dieselbe PIN nochmal eingeben.',
    placeholder: 'PIN wiederholen', okLabel: 'Speichern', cancelLabel: 'Abbrechen',
  });
  if (p2 === null) return;
  if (p1 !== p2) { await uiAlert({ title:'Nicht identisch', icon:'⚠', message:'Die beiden Eingaben stimmen nicht überein. Bitte erneut versuchen.' }); return; }
  if (!state.config) state.config = {};
  state.config.deleteLockPinHash = await hashPin(p1);
  saveData(); renderPage();
  showToast('Löschschutz-PIN gesetzt','info');
}
async function changeDeletePin() {
  // Aktuelle PIN prüfen, dann neue setzen
  const ok = await verifyDeletePin('(PIN ändern)');
  if (!ok) return;
  await setDeletePin();
}
async function removeDeletePin() {
  const ok = await verifyDeletePin('(Löschschutz entfernen)');
  if (!ok) return;
  const sure = await uiConfirm({
    title: 'Löschschutz entfernen', icon: '🔓', danger: true,
    message: 'PIN-Schutz für das Löschen von Konten wirklich deaktivieren?',
    details: ['Konten können danach ohne PIN gelöscht werden (die normale Rückfrage bleibt aber bestehen).'],
    okLabel: 'Entfernen', cancelLabel: 'Abbrechen',
  });
  if (!sure) return;
  delete state.config.deleteLockPinHash;
  saveData(); renderPage();
  showToast('Löschschutz-PIN entfernt','info');
}
// Gesamt-Startgeld = Summe aller Konten-Startwerte (hält startBalance konsistent).
function syncStartgeldAusKonten() {
  const yd = getYearData();
  const sum = getKonten().reduce((s,k) => s + (+k.start||0), 0);
  yd.startBalance = Math.round(sum * 100) / 100;
  if (state.meta) state.meta.startgeld = yd.startBalance;
}
//MARKkontencrud
function getKonten(yr) {
  const yd = getYearData(yr);
  if (!yd) return [];
  if (!Array.isArray(yd.konten) || yd.konten.length === 0) {
    yd.konten = [{
      id: 'k_giro',
      name: 'Girokonto',
      start: +(yd.startBalance) || 0,
      cashflow: true,
    }];
  }
  return yd.konten;
}
function getCashflowKontoIds(yr) {
  return getKonten(yr).filter(k => k.cashflow).map(k => k.id);
}
// Default-Konto für neue Buchungen = erstes Cashflow-Konto (oder erstes Konto).
function defaultKontoId(yr) {
  const ks = getKonten(yr);
  const cf = ks.find(k => k.cashflow);
  return (cf || ks[0] || {id:'k_giro'}).id;
}
function kontoById(id, yr) {
  return getKonten(yr).find(k => k.id === id) || null;
}
// Gehört eine Buchung zu einem Cashflow-Konto? (fehlende kontoId = Default/erstes)
function istCashflowBuchung(b, yr) {
  const ids = getCashflowKontoIds(yr);
  const kid = b.kontoId || defaultKontoId(yr);
  return ids.includes(kid);
}
// Netto-Bewegung eines Kontos im Jahr bis einschl. month (Einnahmen − Ausgaben).
// Ist Gehalt/Nebenjob eines Monats bereits "erhalten"? Steuert, ob es zum
// Kontostand/Cashflow zählt. Explizites Flag (gehaltErhalten/nebenjobErhalten)
// gewinnt; ohne Flag gilt: vergangene Monate = erhalten, laufender/künftiger
// Monat = erst nach Bestätigung (Schalter im Einnahmen-Bereich).
function incomeReceived(m, field) {
  const inc = state.incomeByMonth && state.incomeByMonth[m];
  if (!inc) return false;
  const flag = inc[field + 'Erhalten'];
  if (flag === true) return true;
  if (flag === false) return false;
  return m < thisMonth();
}
// Ist die Auszahlung einer Reise (Spesen-Saldo) schon eingegangen? Steuert –
// analog zu incomeReceived –, ob der Spesen-Saldo zum Kontostand/Cashflow zählt.
// Explizites Flag s.erhalten gewinnt; ohne Flag gilt: vergangene Monate =
// erhalten, laufender/künftiger Monat = erst nach Bestätigung (Schalter in der
// Spesen-Zeile). Reisen kommen meist erst zum Monatsende zur Auszahlung.
function speseReceived(s) {
  if (!s) return false;
  if (s.erhalten === true) return true;
  if (s.erhalten === false) return false;
  return (s.month || '') < thisMonth();
}
function toggleSpeseReceived(id) {
  if (!requireUnlocked()) return;
  const s = findSpese(id);
  if (!s) return;
  s.erhalten = !speseReceived(s);
  saveData();
  if (typeof updateBadges === 'function') updateBadges();
  renderPage();
}
// ── Bank-Abgleich ───────────────────────────────────────────────────────────
// state.abgleich = { aktiv, status: { 'art:id:YYYY-MM': 'start' | 'YYYY-MM-DD' } }
// art = fix | umb | regel. 'start' = steckt schon im Startstand (zählt nie),
// Datum = von der Bank gebucht. Ohne Status gilt der Fälligkeitstag; ist der
// Abgleich aktiv, zählt im laufenden Monat nur Bestätigtes.
let _abgleichPrognose = false;
function abgleichStatus(art, id, m) {
  return ((state.abgleich || {}).status || {})[art + ':' + id + ':' + m] || '';
}
// Einmalige Einnahme, die noch nicht auf dem Konto ist (zählt nur am Monatsende).
function abgleichOffen(e) {
  return !_abgleichPrognose && abgleichStatus('einn', e.id, e.month) === 'offen';
}
function abgleichZaehlt(art, id, tag, m, grenze) {
  const st = abgleichStatus(art, id, m);
  if (st === 'start') return false;
  if (st) return true;
  const laufend = m === thisMonth() && grenze === m;
  if (laufend && _abgleichPrognose) return true;
  if (laufend && (state.abgleich || {}).aktiv) return false;
  return faelligkeitstagErreicht(tag, m, grenze);
}
// Saldo am Monatsende: alle geplanten Zahlungen des Monats mitgerechnet.
function kontoSaldoPrognose(kontoId, month) {
  _abgleichPrognose = true;
  try { return kontoSaldo(kontoId, month); } finally { _abgleichPrognose = false; }
}
// Geplante Zahlungen eines Monats, die den Kontostand bewegen.
function abgleichPosten(m) {
  const def = defaultKontoId(), ids = getKonten().map(k => String(k.id)), out = [];
  const add = (art, id, tag, name, konto, betrag) => out.push({ art, id, tag: +tag || 1, name, konto, betrag, status: abgleichStatus(art, id, m) });
  (state.fixkosten || []).forEach(f => {
    if (!fixkostenAktivImMonat(f, m)) return;
    const l = f.sparenLink;
    const ziel = l && !l.extern && (!l.sparTyp || l.sparTyp === 'bargeld') && ids.includes(String(l.zielkonto)) ? l.zielkonto : null;
    const quelle = f.kontoId || def;
    const b = fixkostBetrag(f, m);
    add('fix', f.id, f.day, f.name || '–', ziel ? kontoName(quelle) + ' → ' + kontoName(ziel) : kontoName(quelle), ziel ? b : -b);
  });
  (state.umbuchungen || []).forEach(u => {
    if (!umbuchungAktivImMonat(u, m)) return;
    add('umb', u.id, String(u.date || '').slice(8, 10), u.note || u.notiz || 'Umbuchung',
      kontoName(u.vonKonto) + ' → ' + kontoName(u.nachKonto), +u.amount || 0);
  });
  (state.regelEinnahmen || []).forEach(r => {
    if ((r.startMonth && r.startMonth > m) || (r.endMonth && r.endMonth < m)) return;
    add('regel', r.id, r.startTag, r.name || r.source || r.desc || 'Wiederkehrende Einnahme', kontoName(r.kontoId || def), +r.amount || 0);
  });
  (state.einnahmen || []).forEach(e => {
    if (e._korrektur || e.bar || ['Gehalt', 'Nebenjob'].includes(e.type)) return;
    const offen = abgleichStatus('einn', e.id, e.month) === 'offen';
    if (e.month !== m && !(offen && e.month < m)) return;
    out.push({ art: 'einn', id: e.id, m: e.month, tag: +String(e.date || '').slice(8, 10) || 1, name: e.source || e.desc || 'Einnahme',
      konto: kontoName(e.kontoId || def), betrag: +e.amount || 0, status: offen ? 'offen' : 'gebucht' });
  });
  return out.sort((a, b) => a.tag - b.tag || a.name.localeCompare(b.name));
}
// ── Guthabenzinsen ──────────────────────────────────────────────────────────
// Satz je Konto (k.zinsSatz, % p. a.). Die Schätzung ist nur Anzeige: Auf den
// Kontostand zählt erst die echte Gutschrift (Einnahme mit `zinsFuer`).
function zinsMonatVor(m) {
  const [y, mo] = m.split('-').map(Number);
  return mo > 1 ? y + '-' + String(mo - 1).padStart(2, '0') : (y - 1) + '-12';
}
// Brutto, tagesgenau auf den Tagesendstand. Ohne Datum zählt ein Posten ab dem 1.
function zinsSchaetzung(kontoId, m) {
  const k = kontoById(kontoId), satz = k ? +k.zinsSatz || 0 : 0;
  if (!satz || m.slice(0, 4) !== String(getSelectedYear())) return 0;
  const [y, mo] = m.split('-').map(Number), tage = new Date(y, mo, 0).getDate();
  const vorher = mo > 1 ? kontoSaldo(kontoId, zinsMonatVor(m)) : +k.start || 0;
  const flow = new Array(tage + 1).fill(0), ist = String(kontoId), def = String(defaultKontoId());
  const add = (tag, betrag) => { flow[Math.min(Math.max(+tag || 1, 1), tage)] += betrag; };
  const meins = (x) => String(x.kontoId || def) === ist;
  const tagVon = (x) => String(x.date || '').slice(0, 7) === m ? +String(x.date).slice(8, 10) : 1;
  (state.ausgaben || []).forEach(x => { if (x.month === m && meins(x)) add(tagVon(x), -(+x.amount || 0)); });
  (state.einkaeufe || []).forEach(x => { if (x.month === m && meins(x)) add(tagVon(x), -(+x.amount || 0)); });
  (state.einnahmen || []).forEach(x => {
    if (x.month === m && meins(x) && !x.bar && !['Gehalt', 'Nebenjob'].includes(x.type) && abgleichStatus('einn', x.id, m) !== 'offen') add(tagVon(x), +x.amount || 0);
  });
  (state.fixkosten || []).forEach(f => {
    if (!fixkostenAktivImMonat(f, m) || abgleichStatus('fix', f.id, m) === 'start') return;
    const l = f.sparenLink, b = fixkostBetrag(f, m);
    if (String(f.kontoId || def) === ist) add(f.day, -b);
    if (l && !l.extern && (!l.sparTyp || l.sparTyp === 'bargeld') && String(l.zielkonto) === ist) add(f.day, b);
  });
  (state.umbuchungen || []).forEach(u => {
    if (!umbuchungAktivImMonat(u, m) || abgleichStatus('umb', u.id, m) === 'start') return;
    const tag = String(u.date || '').slice(8, 10);
    if (String(u.nachKonto) === ist) add(tag, +u.amount || 0);
    if (String(u.vonKonto) === ist) add(tag, -(+u.amount || 0));
  });
  (state.regelEinnahmen || []).forEach(r => {
    if ((r.startMonth && r.startMonth > m) || (r.endMonth && r.endMonth < m) || !meins(r) || abgleichStatus('regel', r.id, m) === 'start') return;
    add(r.startTag, +r.amount || 0);
  });
  (state.sparen || []).forEach(x => {
    const wp = x.wertpapier || x.etf;
    if (x.txType === 'bestand' || x.skipCashflow || !wp || !(wp.symbol || wp.ticker)) return;
    if (String(x.vonKonto || x.kontoId || '') === ist && (x.month || String(x.date || '').slice(0, 7)) === m) add(tagVon(x), -(+x.amount || 0));
  });
  let stand = vorher, summe = 0;
  for (let t = 1; t <= tage; t++) { stand += flow[t]; summe += Math.max(stand, 0); }
  return Math.round(summe * satz / 100 / 365 * 100) / 100;
}
function zinsGebucht(kontoId, fuer) {
  return (state.einnahmen || []).find(e => e.zinsFuer === fuer && String(e.kontoId) === String(kontoId));
}
function zinsBuchen(kontoId, fuer, betrag) {
  const k = kontoById(kontoId);
  if (!k || !(betrag > 0) || zinsGebucht(kontoId, fuer) || thisMonth().slice(0, 4) !== String(getSelectedYear())) return false;
  state.einnahmen.push({ id: uid(), month: thisMonth(), date: today(), type: 'Zinsen & Dividenden',
    source: 'Zinsen ' + (k.name || 'Konto'), amount: Math.round(betrag * 100) / 100, bar: false, kontoId: k.id, zinsFuer: fuer });
  return true;
}
function abgleichSetzen(art, id, m, status) {
  if (!state.abgleich) state.abgleich = { aktiv: false, status: {} };
  const key = art + ':' + id + ':' + m;
  if (art === 'einn') {   // einmalige Einnahmen zählen ohne Eintrag als gebucht
    if (status === 'offen') state.abgleich.status[key] = 'offen'; else delete state.abgleich.status[key];
  } else if (status === 'gebucht') state.abgleich.status[key] = today();
  else if (status === 'start') state.abgleich.status[key] = 'start';
  else delete state.abgleich.status[key];
}
function abgleichDialog() {
  const m = thisMonth();
  if (String(getSelectedYear()) !== m.slice(0, 4)) { showToast('Bitte zuerst oben das Jahr ' + m.slice(0, 4) + ' wählen', 'error'); return; }
  if (!requireUnlocked()) return;
  if (!state.abgleich) state.abgleich = { aktiv: false, status: {} };
  const bank = {};
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  const feld = 'padding:5px 7px;border:1px solid var(--border);border-radius:6px;background:var(--surface-2);color:var(--text)';
  const diffText = (id) => {
    if (bank[id] === undefined) return '–';
    const d = Math.round((bank[id] - kontoSaldo(id, m)) * 100) / 100;
    return Math.abs(d) < 0.01 ? '✓ stimmt' : (d > 0 ? '+' : '') + fmtEur(d);
  };
  const vormonat = zinsMonatVor(m);
  const zinsBlock = () => {
    const konten = getKonten().filter(k => +k.zinsSatz > 0);
    if (!konten.length) return '';
    const name = (x) => x.slice(5) + '/' + x.slice(0, 4);
    return '<div style="font-weight:600;font-size:13px;margin:16px 0 6px">Zinsen für ' + name(vormonat) + '</div><div class="table-wrap"><table><thead><tr><th>Konto</th><th style="text-align:right">Geschätzt</th><th>Gutgeschrieben (€)</th><th></th></tr></thead><tbody>' +
      konten.map(k => {
        const b = zinsGebucht(k.id, vormonat), s = zinsSchaetzung(k.id, vormonat);
        return '<tr><td>' + escapeHtml(k.name || 'Konto') + '<div style="font-size:11px;color:var(--muted)">' + String(+k.zinsSatz).replace('.', ',') + ' % p. a.</div></td><td class="amount">' +
          (s ? fmtEur(s) : '–') + '</td>' + (b ? '<td colspan="2">✓ gebucht: ' + fmtEur(b.amount) + '</td>'
          : '<td><input type="number" step="0.01" min="0" data-zins="' + k.id + '" style="width:120px;text-align:right;' + feld + '"></td><td><button class="btn btn-sm btn-ghost" data-zins-ok="' + k.id + '">Buchen</button></td>') + '</tr>';
      }).join('') + '</tbody></table></div>';
  };
  const zeichnen = () => {
    const alt = overlay.querySelector('[data-scroll]'), top = alt ? alt.scrollTop : 0;
    const konten = getKonten().map(k => '<tr><td>' + escapeHtml(k.name || 'Konto') + '</td><td class="amount">' + fmtEur(kontoSaldo(k.id, m)) +
      '</td><td class="amount">' + fmtEur(kontoSaldoPrognose(k.id, m)) + '</td><td><input type="number" step="0.01" data-bank="' + k.id +
      '" value="' + (bank[k.id] !== undefined ? bank[k.id] : '') + '" style="width:120px;text-align:right;' + feld + '"></td><td class="amount" data-diff="' + k.id + '">' + diffText(k.id) + '</td></tr>').join('');
    const posten = abgleichPosten(m);
    const opt = (p, v, t) => '<option value="' + v + '"' + ((p.status === 'start' ? 'start' : p.status && p.status !== 'offen' ? 'gebucht' : 'offen') === v ? ' selected' : '') + '>' + t + '</option>';
    const rows = posten.map((p, i) => '<tr><td>' + p.tag + '.</td><td>' + escapeHtml(p.name) + '<div style="font-size:11px;color:var(--muted)">' + escapeHtml(p.konto) +
      '</div></td><td class="amount">' + fmtEur(p.betrag) + '</td><td><select data-posten="' + i + '" style="' + feld + '">' +
      (p.art === 'einn' ? opt(p, 'offen', 'noch offen') + opt(p, 'gebucht', '✓ gebucht')
        : opt(p, 'offen', state.abgleich.aktiv ? 'offen' : 'nach Termin') + opt(p, 'gebucht', '✓ gebucht') + opt(p, 'start', 'schon im Startstand')) + '</select></td></tr>').join('');
    overlay.innerHTML = '<div class="modal" style="width:min(780px,96vw);max-width:780px;padding:0;max-height:92vh;display:flex;flex-direction:column">' +
      '<div style="padding:16px 22px;border-bottom:1px solid var(--border)"><h3 style="margin:0;font-size:16px;font-weight:600">✅ Bank-Abgleich ' + m.slice(5) + '/' + m.slice(0, 4) + '</h3>' +
      '<label style="display:flex;gap:8px;align-items:center;font-size:13px;margin-top:8px;cursor:pointer"><input type="checkbox" data-aktiv' + (state.abgleich.aktiv ? ' checked' : '') +
      '> Im laufenden Monat nur bestätigte Buchungen zählen</label></div>' +
      '<div data-scroll style="padding:16px 22px;overflow:auto;flex:1"><div class="table-wrap"><table><thead><tr><th>Konto</th><th style="text-align:right">Heute</th><th style="text-align:right">Monatsende</th><th>Laut Bank</th><th style="text-align:right">Differenz</th></tr></thead><tbody>' + konten +
      '</tbody></table></div>' + zinsBlock() + '<div style="font-weight:600;font-size:13px;margin:16px 0 6px">Geplante Zahlungen in diesem Monat</div><div class="table-wrap"><table><thead><tr><th>Tag</th><th>Zahlung</th><th style="text-align:right">Betrag</th><th>Status</th></tr></thead><tbody>' +
      (rows || '<tr><td colspan="4">Keine geplanten Zahlungen.</td></tr>') + '</tbody></table></div>' +
      '<div style="font-size:12px;color:var(--muted);margin-top:8px">Monatsende enthält Gehalt und Nebenjob erst, wenn sie als erhalten markiert sind.</div></div>' +
      '<div style="padding:12px 22px;border-top:1px solid var(--border);display:flex;justify-content:flex-end"><button class="btn btn-primary" data-zu>Fertig</button></div></div>';
    overlay._posten = posten;
    overlay.querySelector('[data-scroll]').scrollTop = top;
  };
  overlay.addEventListener('change', ev => {
    const t = ev.target;
    if (t.dataset.bank !== undefined) {
      const n = parseFloat(String(t.value).replace(',', '.'));
      if (isNaN(n)) delete bank[t.dataset.bank]; else bank[t.dataset.bank] = n;
      const z = overlay.querySelector('[data-diff="' + t.dataset.bank + '"]');
      if (z) z.textContent = diffText(t.dataset.bank);
      return;
    }
    if (t.dataset.aktiv !== undefined) state.abgleich.aktiv = t.checked;
    else if (t.dataset.posten !== undefined) { const p = overlay._posten[+t.dataset.posten]; abgleichSetzen(p.art, p.id, p.m || m, t.value); }
    else return;
    saveData(); zeichnen();
  });
  overlay.addEventListener('click', ev => {
    if (ev.target.closest && ev.target.closest('[data-zu]')) { overlay.remove(); renderPage(); return; }
    const z = ev.target.closest && ev.target.closest('[data-zins-ok]');
    if (!z) return;
    const feldZ = overlay.querySelector('[data-zins="' + z.dataset.zinsOk + '"]');
    if (zinsBuchen(z.dataset.zinsOk, vormonat, parseFloat(String(feldZ.value).replace(',', '.')))) { saveData(); zeichnen(); }
    else showToast('Bitte den gutgeschriebenen Betrag eintragen', 'error');
  });
  zeichnen();
  document.body.appendChild(overlay);
}
window.abgleichDialog = abgleichDialog;

// Wie oft eine Umbuchung bis einschl. Monat `grenze` gebucht ist – tagesgenau:
// im laufenden Monat zählt sie erst ab ihrem Buchungstag.
function umbuchungFaktor(u, grenze) {
  const start = u.month || (u.date||'').slice(0,7);
  if (!start) return 0;
  const tag = +String(u.date||'').slice(8,10) || 1;
  let monate = [start];
  if (u.wiederkehrend) {
    const ende = u.endMonth && (!grenze || u.endMonth < grenze) ? u.endMonth : grenze;
    monate = ende >= start ? monthsBetween(start, ende) : [];
  }
  return monate.filter(m => (!grenze || m <= grenze) && abgleichZaehlt('umb', u.id, tag, m, grenze)).length;
}
function kontoNetBis(kontoId, month) {
  const ausg = (state.ausgaben||[]).filter(a => (a.kontoId||defaultKontoId()) === kontoId && !a._korrektur && (!month || a.month <= month))
    .reduce((s,a) => s + (+a.amount||0), 0);
  const einn = (state.einnahmen||[]).filter(e => (e.kontoId||defaultKontoId()) === kontoId && !e._korrektur && (!month || e.month <= month) && !['Gehalt','Nebenjob'].includes(e.type) && !abgleichOffen(e))
    .reduce((s,e) => s + (+e.amount||0), 0);
  // Wiederkehrende Einnahmen dieses Kontos: für jeden aktiven Monat bis 'month' zählen.
  let regel = 0;
  const yr = getSelectedYear();
  // Ohne explizites 'month': bis heute zählen (nicht bis Dezember!), begrenzt aufs Jahr.
  const heute = thisMonth();
  const jahrEnde = yr + '-12';
  const grenze = month || (heute <= jahrEnde && heute >= (yr + '-01') ? heute : jahrEnde);
  (state.regelEinnahmen||[]).forEach(r => {
    if ((r.kontoId||defaultKontoId()) !== kontoId) return;
    const start = r.startMonth || (yr + '-01');
    const end = r.endMonth || grenze;
    // Monate von start bis min(end, grenze) zählen – tagesgenau im Startmonat.
    const bisM = (end < grenze) ? end : grenze;
    if (bisM >= start) monthsBetween(start, bisM).forEach((m2) => { if (abgleichZaehlt('regel', r.id, r.startTag, m2, grenze)) regel += (+r.amount||0); });
  });
  // Fixkosten-Sparen mit Zielkonto = diesem Konto: monatliche Sparbeträge gutschreiben.
  // Nur Bargeld-Sparen (kein Wertpapierkauf) zählt als Cash-Zufluss aufs Konto.
  let sparTransfer = 0;
  (state.fixkosten||[]).forEach(f => {
    if (!f.sparenLink || f.sparenLink.extern) return;
    if (f.sparenLink.zielkonto !== kontoId) return;
    if (f.sparenLink.sparTyp && f.sparenLink.sparTyp !== 'bargeld') return;
    const start = f.start || (yr + '-01');
    const end = f.end || grenze;
    const bisM = (end < grenze) ? end : grenze;
    if (bisM >= start) monthsBetween(start, bisM).forEach((m) => { if (fixkostenAktivImMonat(f, m) && abgleichZaehlt('fix', f.id, f.day, m, grenze)) sparTransfer += fixkostBetrag(f, m); });
  });
  // Wertpapierkäufe mindern das Verrechnungskonto.
  // Ohne das erschiene dasselbe Geld doppelt: einmal als Kontoguthaben und
  // einmal als Depotwert. Maßgeblich ist das Konto, von dem abgebucht wird
  // (sparenLink.vonKonto, ersatzweise das Konto der Fixkostenbuchung).
  let wpKauf = 0;
  (state.sparen||[]).forEach(s => {
    if (!s || s.txType === 'bestand' || s.skipCashflow) return;   // Altbestand: kein Geldfluss
    const wp = s.wertpapier || s.etf;
    if (!wp || !(wp.symbol || wp.ticker)) return;                 // nur Wertpapierkäufe
    const quelle = s.vonKonto || s.kontoId;
    if (!quelle || quelle !== kontoId) return;
    const sm = s.month || (s.date||'').slice(0,7);
    if (!sm || (grenze && sm > grenze)) return;
    wpKauf += (+s.amount||0);
  });
  // Umbuchungen: Abgang bei vonKonto, Zugang bei nachKonto (bis einschl. month).
  // Wiederkehrende Umbuchungen zählen für jeden aktiven Monat einzeln.
  let umb = 0;
  (state.umbuchungen||[]).forEach(u => {
    const betrag = (+u.amount||0);
    const faktor = umbuchungFaktor(u, grenze);
    if (!faktor) return;
    if (u.nachKonto === kontoId) umb += betrag * faktor;
    if (u.vonKonto === kontoId) umb -= betrag * faktor;
  });
  // Gehalt/Nebenjob → zugeordnetes Konto; Fixkosten/Einkäufe/Spesen → Default-Konto.
  // So ist der Saldo jedes Kontos vollständig über kontoNetBis bestimmt und
  // unabhängig vom Cashflow-Flag (das nur die Cashflow-Anzeige steuert).
  let sonst = 0;
  const def = defaultKontoId();
  const months = monthsBetween(yr + '-01', grenze);
  months.forEach(m => {
    const inc = state.incomeByMonth[m] || { gehalt: 0, nebenjob: 0 };
    if (getGehaltKonto(yr) === kontoId   && incomeReceived(m, 'gehalt'))   sonst += (+inc.gehalt||0);
    if (getNebenjobKonto(yr) === kontoId && incomeReceived(m, 'nebenjob')) sonst += (+inc.nebenjob||0);
    // Fixkosten mindern ihr zugeordnetes Konto (Default für Altbestand ohne kontoId).
    // Tagesgenau: zählt im laufenden Monat erst ab dem Fälligkeitstag (f.day).
    (state.fixkosten||[]).forEach(f => {
      if ((f.kontoId||def) !== kontoId) return;
      if (fixkostenAktivImMonat(f, m) && abgleichZaehlt('fix', f.id, f.day, m, grenze)) sonst -= fixkostBetrag(f, m);
    });
    // Einkäufe mindern ihr zugeordnetes Konto (Default für Altbestand).
    (state.einkaeufe||[]).forEach(e => {
      if (e.month !== m) return;
      if ((e.kontoId||def) === kontoId) sonst -= (+e.amount||0);
    });
    // Reise-Wirkung aufs zugeordnete Konto: Die (privaten) Ausgaben mindern das
    // Konto sofort; die Spesen-Pauschale kommt erst hinzu, wenn die Reise als
    // „erhalten" markiert ist (speseReceived) – Auszahlung meist erst zum Monatsende.
    (state.spesen||[]).forEach(t => {
      if (t.month !== m) return;
      if ((t.kontoId||def) !== kontoId) return;
      sonst -= (+t.ausgaben||0);
      if (speseReceived(t)) sonst += (+t.allowance||0);
    });
    // Auslagen & Erstattungen (voll abgebildet): Die Auslage mindert das Konto ab
    // ihrem Datum; bei Status „erstattet" kommt der Betrag ab dem Erstattungs-
    // datum wieder herein (Durchlaufposten mit Timing). Tagesgenau im laufenden Monat.
    (state.erstattungen||[]).forEach(e => {
      if ((e.kontoId||def) !== kontoId) return;
      const amt = +e.amount||0;
      const outM = (e.date||'').slice(0,7);
      const outDay = +((e.date||'').slice(8,10)) || 1;
      if (outM === m && faelligkeitstagErreicht(outDay, m, grenze)) sonst -= amt;
      if (e.status === 'erstattet' && e.erstattetAm) {
        const inM = e.erstattetAm.slice(0,7);
        const inDay = +(e.erstattetAm.slice(8,10)) || 1;
        if (inM === m && faelligkeitstagErreicht(inDay, m, grenze)) sonst += amt;
      }
    });
  });
  return einn + regel + sparTransfer + umb + sonst - ausg - wpKauf;
}
// Aktueller Saldo eines Kontos = Startwert + Netto-Bewegung des Jahres.
// Cashflow-Konten: voller Geldfluss (Gehalt/Nebenjob/Fixkosten/Einkäufe/Spesen
// gehören per Definition zum Cashflow-Konto und werden mitgerechnet).
// Reserve-Konten: nur explizit zugeordnete Ausgaben/Einnahmen.
function kontoSaldo(kontoId, month) {
  const k = kontoById(kontoId);
  if (!k) return 0;
  // Saldo = Startwert + Netto-Bewegung bis einschl. gewähltem Monat.
  // Ohne Angabe: aktuell gewählter Monat (currentMonth), nicht der reale Heute-Monat.
  const grenze = month || (typeof currentMonth !== 'undefined' ? currentMonth : null);
  let netto = kontoNetBis(kontoId, grenze);
  let korr = 0;
  (state.einnahmen||[]).forEach(e => { if (e._korrektur && (e.kontoId||defaultKontoId()) === kontoId && (!grenze || (e.month||'') <= grenze)) korr += (+e.amount||0); });
  (state.ausgaben||[]).forEach(a => { if (a._korrektur && (a.kontoId||defaultKontoId()) === kontoId && (!grenze || (a.month||'') <= grenze)) korr -= (+a.amount||0); });
  return Math.round(((+k.start||0) + netto + korr) * 100) / 100;
}
// Summe Netto-Bewegung aller NICHT-Cashflow-Konten bis month (für Gesamtsaldo).
function nichtCashflowNetBis(month) {
  return getKonten().filter(k => !k.cashflow)
    .reduce((s,k) => s + kontoNetBis(k.id, month), 0);
}

// ── Konto-Auswahl-Modal (für Ausgaben + Einnahmen) ──────────────────────────
// Zeigt alle Konten als Auswahl. Gibt gewählte kontoId zurück (oder null bei Abbruch).
function askKontoWahl(opts) {
  return new Promise((resolve) => {
    const o = opts || {};
    const ks = getKonten();
    const aktuelle = o.kontoId || defaultKontoId();
    const isDark = document.documentElement.classList.contains('theme-dark');
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.7);z-index:99999;display:flex;align-items:center;justify-content:center;padding:20px;backdrop-filter:blur(4px)';
    const optionsHtml = ks.map(k =>
      '<button class="konto-wahl-btn" data-kid="' + k.id + '" style="display:flex;justify-content:space-between;align-items:center;width:100%;text-align:left;padding:12px 14px;margin:6px 0;border:1px solid var(--border);border-radius:8px;background:' +
      (k.id === aktuelle ? 'var(--surface-2)' : 'transparent') + ';color:var(--text);cursor:pointer;font-size:14px">' +
        '<span><strong>' + (k.name||'Konto') + '</strong>' +
          (k.cashflow ? ' <span class="badge badge-green" style="font-size:9px">CASHFLOW</span>' : ' <span class="badge badge-muted" style="font-size:9px">Reserve</span>') +
        '</span>' +
        '<span style="color:var(--muted)">Saldo: ' + fmtEur(kontoSaldo(k.id)) + '</span>' +
      '</button>'
    ).join('') + (o.extraOptions||[]).map(eo =>
      '<button class="konto-wahl-btn" data-kid="' + eo.value + '" style="display:flex;justify-content:space-between;align-items:center;width:100%;text-align:left;padding:12px 14px;margin:6px 0;border:1px dashed var(--border);border-radius:8px;background:' +
      (eo.value === aktuelle ? 'var(--surface-2)' : 'transparent') + ';color:var(--text);cursor:pointer;font-size:14px">' +
        '<span><strong>' + eo.label + '</strong></span>' +
        (eo.hint ? '<span style="color:var(--muted)">' + eo.hint + '</span>' : '') +
      '</button>'
    ).join('');
    overlay.innerHTML =
      '<div style="background:var(--surface);color:var(--text);border:1px solid var(--border);border-radius:12px;padding:0;max-width:480px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.5);animation:fadeIn .15s ease-out">' +
        '<div style="padding:18px 22px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:12px">' +
          '<div style="font-size:28px;line-height:1">' + (o.icon||'🏦') + '</div>' +
          '<h3 style="margin:0;font-size:16px;font-weight:600;color:var(--text)">' + (o.title||'Welches Konto?') + '</h3>' +
        '</div>' +
        '<div style="padding:18px 22px;font-size:14px;line-height:1.5;color:var(--text)">' +
          (o.message ? '<p style="margin:0 0 8px">' + o.message + '</p>' : '') +
          optionsHtml +
        '</div>' +
      '</div>';
    document.body.appendChild(overlay);
    function cleanup(kid) { overlay.remove(); resolve(kid); }
    overlay.querySelectorAll('.konto-wahl-btn').forEach(btn => {
      btn.addEventListener('click', () => cleanup(btn.getAttribute('data-kid')));
    });
    overlay.addEventListener('click', (e) => { if (e.target === overlay) cleanup(null); });
  });
}

// Abfrage für Ausgabe: Konto wählen, Ergebnis speichern.
async function askAusgabeKonto(eintrag) {
  if (!eintrag) return;
  const kid = await askKontoWahl({
    title: 'Ausgabe – welches Konto?',
    icon: '🏦',
    message: 'Ausgabe' + (eintrag.desc ? ' (' + eintrag.desc + ')' : '') + ' über ' + fmtEur(+eintrag.amount||0) + ':',
    kontoId: eintrag.kontoId,
  });
  if (kid) { eintrag.kontoId = kid; }
  saveData(); if (typeof updateBadges==='function') updateBadges(); renderPage();
  const k = kontoById(eintrag.kontoId);
  if (k) showToast(k.name + (k.cashflow ? ' (im Cashflow)' : ' (Reserve, nicht im Cashflow)'), 'info');
}

// Abfrage für Einnahme: erst Konto, dann (nur bei Cashflow-Konto) bar?
async function askEinnahmeKonto(eintrag) {
  if (!eintrag) return;
  const kid = await askKontoWahl({
    title: 'Einnahme – welches Konto?',
    icon: '💰',
    message: 'Einnahme' + (eintrag.source ? ' (' + eintrag.source + ')' : '') + ' über ' + fmtEur(+eintrag.amount||0) + ':',
    kontoId: eintrag.kontoId,
  });
  if (kid) eintrag.kontoId = kid;
  const k = kontoById(eintrag.kontoId);
  if (k && !k.cashflow) {
    eintrag.bar = false;
    saveData(); if (typeof updateBadges==='function') updateBadges(); renderPage();
    showToast(k.name + ' gutgeschrieben (Reserve)', 'info');
    return;
  }
  // Cashflow-Konto → bar-Frage
  const aufsKonto = await uiConfirm({
    title: 'Einnahme verbuchen', icon: '💰',
    message: 'Einnahme über ' + fmtEur(+eintrag.amount||0) + ' – wie verbuchen?',
    details: ['Aufs Konto: zählt zum Cashflow.', 'Bar zur Seite: aus dem Cashflow herausgehalten.'],
    okLabel: 'Aufs Konto', cancelLabel: 'Bar zur Seite',
  });
  eintrag.bar = !aufsKonto;
  saveData(); if (typeof updateBadges==='function') updateBadges(); renderPage();
  showToast(eintrag.bar ? 'Bar (nicht im Cashflow)' : 'Aufs Konto verbucht', 'info');
}

// Schneller Zeilen-Umschalter: Konto-Auswahl per Modal (Ausgabe).
async function pickAusgabeKonto(id) {
  if (!requireUnlocked()) return;
  const a = state.ausgaben.find(x => String(x.id)===String(id)); if (!a) return;
  await askAusgabeKonto(a);
}
async function pickRegelEinnahmeKonto(id) {
  if (!requireUnlocked()) return;
  const r = (state.regelEinnahmen||[]).find(x => String(x.id)===String(id));
  if (!r) return;
  const kid = await askKontoWahl({
    title: 'Wiederkehrende Einnahme – welches Konto?',
    icon: '🔁',
    message: (r.source||'Einnahme') + ' (' + fmtEur(+r.amount||0) + '/Monat):',
    kontoId: r.kontoId,
  });
  if (kid) { r.kontoId = kid; saveData(); if (typeof updateBadges==='function') updateBadges(); renderPage();
    const k = kontoById(kid); if (k) showToast(k.name + (k.cashflow?' (im Cashflow)':' (Reserve)'), 'info'); }
}
async function pickFixkZielkonto(id) {
  if (!requireUnlocked()) return;
  const f = (state.fixkosten||[]).find(x => String(x.id)===String(id));
  if (!f || !f.sparenLink) return;
  const kid = await askKontoWahl({
    title: 'Sparen – Zielkonto wählen',
    icon: '💸',
    message: 'Wohin soll „' + (f.name||'Sparen') + '" (' + fmtEur(+f.amount||0) + '/Monat) gespart werden?',
    kontoId: f.sparenLink.extern ? '__extern__' : f.sparenLink.zielkonto,
    extraOptions: [{ value:'__extern__', label:'🌍 Extern', hint:'verlässt alle Konten' }],
  });
  if (kid) {
    if (kid === '__extern__') { f.sparenLink.extern = true; f.sparenLink.zielkonto = ''; }
    else { f.sparenLink.extern = false; f.sparenLink.zielkonto = kid; }
    saveData(); if (typeof updateBadges==='function') updateBadges(); renderPage();
    showToast(kid === '__extern__' ? 'Sparen extern (echte Ausgabe)' : 'Zielkonto: ' + (kontoById(kid)?.name||''), 'info');
  }
}
async function pickFixkKonto(id) {
  if (!requireUnlocked()) return;
  const f = (state.fixkosten||[]).find(x => String(x.id)===String(id));
  if (!f) return;
  const kid = await askKontoWahl({
    title: 'Fixkost – von welchem Konto?',
    icon: '🏦',
    message: '„' + (f.name||'Fixkost') + '" (' + fmtEur(+f.amount||0) + '/Monat) geht ab von:',
    kontoId: f.kontoId || defaultKontoId(),
  });
  if (kid) {
    f.kontoId = kid;
    saveData(); if (typeof updateBadges==='function') updateBadges(); renderPage();
    const k = kontoById(kid); if (k) showToast('Von Konto: ' + k.name, 'info');
  }
}
async function pickEinnahmeKonto(id) {
  if (!requireUnlocked()) return;
  const e = state.einnahmen.find(x => String(x.id)===String(id)); if (!e) return;
  await askEinnahmeKonto(e);
}
//MARKkontohelpers
function monthFinancials(month, includeVormonat = true) {
  const inc = state.incomeByMonth[month] || { gehalt: 0, nebenjob: 0 };
  const einnahmenExtra = state.einnahmen.filter(e => e.month === month && !e.bar && !e._korrektur && istCashflowBuchung(e) && !['Gehalt','Nebenjob'].includes(e.type));//MARKcf
  const extraIncome = einnahmenExtra.reduce((s, e) => s + e.amount, 0);
  // Wiederkehrende Einnahmen die diesen Monat aktiv sind
  const regelIncome = (state.regelEinnahmen||[])
    .filter(r => (!r.startMonth || r.startMonth <= month) && (!r.endMonth || r.endMonth >= month) && istCashflowBuchung(r))
    .reduce((s,r) => s + r.amount, 0);
  const gehaltEff   = incomeReceived(month, 'gehalt')   ? (+inc.gehalt||0)   : 0;
  const nebenjobEff = incomeReceived(month, 'nebenjob') ? (+inc.nebenjob||0) : 0;
  const totalIncome = gehaltEff + nebenjobEff + extraIncome + regelIncome;
  // For display: combine extra + regel so columns show correct totals
  const extraIncomeTotal = extraIncome + regelIncome;

  const fixTotal = fixkostenTotal(month);
  const einkTotal = state.einkaeufe.filter(e => e.month === month).reduce((s, e) => s + e.amount, 0);
  const ausgTotal = state.ausgaben.filter(a => a.month === month && !a._korrektur && istCashflowBuchung(a)).reduce((s, a) => s + a.amount, 0);

  const spesen = state.spesen.filter(s => s.month === month);
  // Ausgaben zählen sofort; die Pauschale erst bei „erhalten" (analog Gehalt).
  const spesenSaldo = spesen.reduce((s, t) => s - (+t.ausgaben||0) + (speseReceived(t) ? (+t.allowance||0) : 0), 0);
  // Auslagen & Erstattungen (voll abgebildet): Auslage raus im Monat des Datums,
  // Erstattung rein im Monat des Erstattungsdatums.
  let erstattungSaldo = 0;
  (state.erstattungen||[]).forEach(e => {
    const amt = +e.amount||0;
    if ((e.date||'').slice(0,7) === month) erstattungSaldo -= amt;
    if (e.status === 'erstattet' && (e.erstattetAm||'').slice(0,7) === month) erstattungSaldo += amt;
  });

  const totalExpenses = fixTotal + einkTotal + ausgTotal;
  const cashflow = totalIncome + spesenSaldo + erstattungSaldo - totalExpenses - gemeinsamAbgang(month);

  // Kumulativer Saldo: Startgeld + alle Vormonate + aktueller Cashflow
  const vormonatSaldo = includeVormonat ? getVormonatSaldo(month) : 0;
  const _ncNet = nichtCashflowNetBis(month);
  // Korrektur-Buchungen auf Cashflow-Konten sind aus 'cashflow' ausgeschlossen,
  // müssen aber im Gesamtsaldo zählen → bis 'month' separat summieren.
  let _korrCf = 0;
  const _cfIds = getCashflowKontoIds();
  (state.einnahmen||[]).forEach(e => { if (e._korrektur && e.month <= month && _cfIds.includes(e.kontoId||defaultKontoId())) _korrCf += (+e.amount||0); });
  (state.ausgaben||[]).forEach(a => { if (a._korrektur && a.month <= month && _cfIds.includes(a.kontoId||defaultKontoId())) _korrCf -= (+a.amount||0); });
  const endsaldo = Math.round((vormonatSaldo + cashflow + _ncNet + _korrCf) * 100) / 100;

  return { totalIncome, inc, extraIncome: extraIncomeTotal, regelIncome, fixTotal, einkTotal, ausgTotal, spesenSaldo, totalExpenses, cashflow, vormonatSaldo, endsaldo };
}

// ── Cashflow pro Konto für einen Monat ──────────────────────────────────────
// Das erste Cashflow-Konto (Default) trägt zusätzlich Gehalt/Fixkosten/Einkäufe/
// Spesen, da diese keine eigene kontoId haben. Weitere Cashflow-Konten zählen
// nur ihre eigenen Ein-/Ausgaben. Umbuchungen wirken −Betrag beim Quell- und
// +Betrag beim Zielkonto (gesamt neutral).
function kontoCashflowMonat(kontoId, month) {
  const def = defaultKontoId();
  const ausg = (state.ausgaben||[])
    .filter(a => (a.kontoId||def) === kontoId && a.month === month && !a._korrektur)
    .reduce((s,a) => s + (+a.amount||0), 0);
  const einn = (state.einnahmen||[])
    .filter(e => (e.kontoId||def) === kontoId && e.month === month && !e._korrektur && !e.bar && !['Gehalt','Nebenjob'].includes(e.type))
    .reduce((s,e) => s + (+e.amount||0), 0);
  const regel = (state.regelEinnahmen||[])
    .filter(r => (r.kontoId||def) === kontoId && (!r.startMonth || r.startMonth <= month) && (!r.endMonth || r.endMonth >= month))
    .reduce((s,r) => s + (+r.amount||0), 0);
  // Sparen-Transfer (Bargeld, intern): Zielkonto bekommt den Sparbetrag gutgeschrieben.
  const sparIn = (state.fixkosten||[])
    .filter(f => f.sparenLink && !f.sparenLink.extern && f.sparenLink.zielkonto === kontoId
      && (!f.sparenLink.sparTyp || f.sparenLink.sparTyp === 'bargeld')
      && fixkostenAktivImMonat(f, month))
    .reduce((s,f) => s + fixkostBetrag(f, month), 0);
  // Fixkosten dieses Kontos (Quelle = kontoId, Default für Altbestand)
  const fixK = (state.fixkosten||[])
    .filter(f => (f.kontoId||def) === kontoId && fixkostenAktivImMonat(f, month))
    .reduce((s,f) => s + fixkostBetrag(f, month), 0);
  // Umbuchungen: Abgang bei vonKonto, Zugang bei nachKonto
  const umbAus = (state.umbuchungen||[])
    .filter(u => u.vonKonto === kontoId && umbuchungAktivImMonat(u, month))
    .reduce((s,u) => s + (+u.amount||0), 0);
  const umbEin = (state.umbuchungen||[])
    .filter(u => u.nachKonto === kontoId && umbuchungAktivImMonat(u, month))
    .reduce((s,u) => s + (+u.amount||0), 0);

  let cf = einn + regel + sparIn + umbEin - ausg - umbAus - fixK;

  // Gehalt/Nebenjob fließen dem zugeordneten Konto zu.
  const inc = state.incomeByMonth[month] || { gehalt: 0, nebenjob: 0 };
  if (getGehaltKonto() === kontoId   && incomeReceived(month, 'gehalt'))   cf += (+inc.gehalt||0);
  if (getNebenjobKonto() === kontoId && incomeReceived(month, 'nebenjob')) cf += (+inc.nebenjob||0);

  // Einkäufe + Spesen-Saldo dieses Kontos (Default für Altbestand)
  const eink = (state.einkaeufe||[])
    .filter(e => (e.kontoId||def) === kontoId && e.month === month)
    .reduce((s,e) => s + (+e.amount||0), 0);
  const spesen = (state.spesen||[])
    .filter(t => (t.kontoId||def) === kontoId && t.month === month)
    .reduce((s,t) => s - (+t.ausgaben||0) + (speseReceived(t) ? (+t.allowance||0) : 0), 0);
  // Auslagen & Erstattungen dieses Kontos (voll abgebildet).
  let erst = 0;
  (state.erstattungen||[]).forEach(e => {
    if ((e.kontoId||def) !== kontoId) return;
    const amt = +e.amount||0;
    if ((e.date||'').slice(0,7) === month) erst -= amt;
    if (e.status === 'erstattet' && (e.erstattetAm||'').slice(0,7) === month) erst += amt;
  });
  // Wertpapiere: Kauf mindert, Verkaufserlös erhöht das gewählte Konto.
  cf += -eink + spesen + erst - wertpapierFluss(kontoId, m => m === month);

  return Math.round(cf * 100) / 100;
}

// ── SEITENLEISTE: REIHENFOLGE DER REITER ────────────────────────────────────
// Die Reiter lassen sich in den Einstellungen (Darstellung) je Gruppe per
// Hoch/Runter-Pfeilen anordnen. Gespeichert wird die Reihenfolge in
// state.settings.navOrder[<gruppe>] als Liste der Reiter-Schlüssel.
const NAV_DEF = [
  { sec: 'uebersicht', label: 'Übersicht', items: [
    ['dashboard','📊 Dashboard'], ['einstellungen','⚙️ Einstellungen'],
    ['jahresuebersicht','📅 Jahresübersicht'], ['suche','🔍 Suche'] ] },
  { sec: 'monat', label: 'Monatsauswertung', items: [
    ['buchungen','📋 Buchungen'], ['einkaeufe','🛒 Einkäufe'], ['ausgaben','💸 Ausgaben'],
    ['einnahmen','💰 Einnahmen'], ['arbeitszeit','⏱️ Arbeitszeit'], ['spesen','✈️ Spesen & Reisen'] ] },
  { sec: 'planung', label: 'Planung', items: [
    ['fixkosten','🔁 Fixkosten'], ['sparen','🏦 Sparen & Depot'], ['umbuchungen','🔄 Umbuchungen'], ['gemeinsam','👥 Gemeinsam'],
    ['zaehler','⚡ Zählerstände'], ['pv','☀️ PV-Anlage'], ['finanzprodukte','📋 Finanzprodukte'],
    ['versicherungen','📄 Verträge'], ['analyse','📊 Analyse'], ['tabellen','📝 Eigene Tabellen'] ] },
  { sec: 'verwaltung', label: 'Verwaltung', items: [
    ['archiveYear','📦 Jahr archivieren'] ] },
];
// Schlüssel eines Nav-Buttons aus seinem onclick ableiten.
function navKey(elm) {
  const oc = (elm && elm.getAttribute && elm.getAttribute('onclick')) || '';
  const m = oc.match(/navigate\('([^']+)'\)/);
  if (m) return m[1];
  if (/archiveYear/.test(oc)) return 'archiveYear';
  return oc;
}
// Effektive Reihenfolge einer Gruppe: gespeicherte Reihenfolge (nur bekannte
// Schlüssel) + alle übrigen Standard-Reiter hinten angehängt.
function effectiveNavOrder(sec) {
  const def = NAV_DEF.find(s => s.sec === sec);
  if (!def) return [];
  const known = def.items.map(i => i[0]);
  let saved = (state.settings && state.settings.navOrder && state.settings.navOrder[sec]) || [];
  if (!Array.isArray(saved)) saved = [];
  const order = saved.filter(k => known.includes(k));
  known.forEach(k => { if (!order.includes(k)) order.push(k); });
  return order;
}
// Reihenfolge im DOM anwenden (je Gruppe, Gruppen-Überschriften bleiben).
function applyNavOrder() {
  const aside = document.querySelector('.sidebar');
  if (!aside) return;
  const kids = Array.from(aside.children);
  const sections = [];
  kids.forEach(elm => {
    if (elm.classList && elm.classList.contains('sidebar-section')) {
      sections.push({ header: elm, items: [] });
    } else if (elm.classList && elm.classList.contains('nav-item') && sections.length) {
      sections[sections.length - 1].items.push(elm);
    }
  });
  sections.forEach(sec => {
    const secKey = sec.header.dataset ? sec.header.dataset.sec : '';
    if (!secKey) return;
    const order = effectiveNavOrder(secKey);
    if (!order.length) return;
    const byKey = {};
    sec.items.forEach(it => { byKey[navKey(it)] = it; });
    let anchor = sec.header;
    const placed = new Set();
    order.forEach(k => { const it = byKey[k]; if (it) { anchor.after(it); anchor = it; placed.add(k); } });
    sec.items.forEach(it => { const k = navKey(it); if (!placed.has(k)) { anchor.after(it); anchor = it; } });
  });
}
function moveNavItem(sec, key, dir) {
  const order = effectiveNavOrder(sec);
  const idx = order.indexOf(key);
  if (idx < 0) return;
  const ni = idx + (dir < 0 ? -1 : 1);
  if (ni < 0 || ni >= order.length) return;
  const tmp = order[idx]; order[idx] = order[ni]; order[ni] = tmp;
  state.settings = state.settings || {};
  state.settings.navOrder = state.settings.navOrder || {};
  state.settings.navOrder[sec] = order;
  saveData();
  applyNavOrder();
  renderPage();
}
function resetNavOrder() {
  if (state.settings && state.settings.navOrder) { delete state.settings.navOrder; saveData(); }
  // Standard-Reihenfolge wieder herstellen: Seite neu laden ist am robustesten,
  // aber wir ordnen direkt neu an (Standard = NAV_DEF-Reihenfolge).
  applyNavOrder();
  renderPage();
  showToast('Reihenfolge zurückgesetzt', 'info');
}
// Karte für die Einstellungen (Darstellung).
function navOrderCard() {
  const groups = NAV_DEF.map(def => {
    const order = effectiveNavOrder(def.sec);
    const labelByKey = {}; def.items.forEach(i => { labelByKey[i[0]] = i[1]; });
    const rows = order.map((k, i) => {
      const isFirst = i === 0, isLast = i === order.length - 1;
      return '<div style="display:flex;align-items:center;gap:8px;padding:6px 10px;border:1px solid var(--border);border-radius:8px;background:var(--input-bg);margin-bottom:6px">' +
        '<span style="flex:1;font-size:13px">' + (labelByKey[k] || k) + '</span>' +
        '<button class="btn-icon" title="Nach oben" onclick="moveNavItem(\'' + def.sec + '\',\'' + k + '\',-1)"' + (isFirst?' disabled style="opacity:.3"':'') + '>▲</button>' +
        '<button class="btn-icon" title="Nach unten" onclick="moveNavItem(\'' + def.sec + '\',\'' + k + '\',1)"' + (isLast?' disabled style="opacity:.3"':'') + '>▼</button>' +
        '</div>';
    }).join('');
    return '<div style="margin-bottom:16px">' +
      '<div style="font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.05em;margin-bottom:8px">' + def.label + '</div>' +
      rows + '</div>';
  }).join('');
  return '<div class="card mb-2">' +
    '<div class="card-header"><h3>🧭 Reiter-Reihenfolge</h3></div>' +
    '<div style="font-size:11px;color:var(--muted);margin:-4px 0 14px">Ordne die Reiter in der Seitenleiste je Gruppe mit ▲/▼ an. Die Gruppen selbst bleiben in fester Reihenfolge. Ausgeblendete Reiter (z.B. PV-Anlage) erscheinen erst, wenn du sie unter „Funktionen" aktivierst.</div>' +
    groups +
    '<button class="btn btn-ghost btn-sm" onclick="resetNavOrder()">Auf Standard zurücksetzen</button>' +
    '</div>';
}

// ── NAVIGATION ────────────────────────────────────────────────────────────
function navigate(page) {
  currentPage = page;
  dashBearbeiten = false;
  // Update active nav item by matching onclick content
  document.querySelectorAll('.nav-item').forEach(b => {
    const oc = b.getAttribute('onclick') || '';
    b.classList.toggle('active', oc.includes("'" + page + "'"));
  });
  const titles = {
    dashboard: ['Übersicht', 'Dashboard'],
    jahresuebersicht: ['Jahresübersicht', getSelectedYear() + ' im Überblick'],
    buchungen: ['Monatsauswertung', 'Alle Buchungen'],
    einkaeufe: ['Monatsauswertung', 'Einkäufe'],
    ausgaben: ['Monatsauswertung', 'Ausgaben'],
    einnahmen: ['Monatsauswertung', 'Einnahmen & Verkäufe'],
    arbeitszeit: ['Nebenjob', 'Arbeitszeit'],
    spesen: ['Reisen', 'Spesen & Geschäftsreisen'],
    fixkosten: ['Planung', 'Fixkosten'],
    sparen: ['Planung', 'Sparen & Depot'],
    umbuchungen: ['Planung', 'Umbuchungen'],
    gemeinsam: ['Planung', 'Gemeinsame Konten'],
    zaehler: ['Planung', 'Zählerstände'],
    pv: ['Planung', 'PV-Anlage'],
    analyse: ['Auswertung', 'Analyse'],
    finanzprodukte: ['Planung', 'Finanzprodukte'],
    versicherungen: ['Planung', 'Verträge & Versicherungen'],
    einstellungen: ['App', 'Einstellungen'],
    tabellen: ['Planung', 'Eigene Tabellen'],
    einstellungen: ['App', 'Einstellungen'],
    import: ['Kontoauszug', 'PDF Import'],
  };
  const [eyebrow, title] = titles[page] || ['', page];
  if(el('topbar_eyebrow')) el('topbar_eyebrow').textContent = eyebrow;
  if(el('topbar_title')) el('topbar_title').textContent = title;
  renderPage();
  // Scroll to top only when changing page
  const pc = el('pageContent');
  if (pc) pc.scrollTop = 0;
}

function onMonthChange() {
  currentMonth = el('monthSelector').value;
  renderPage();
  updateBadges();
}

function buildMonthSelector() {
  const sel = el('monthSelector');
  if (sel) sel.innerHTML = allMonths2026.map(m => `<option value="${m}" ${m === currentMonth ? 'selected' : ''}>${monthLabel(m)}</option>`).join('');
  buildYearSelector();
}

function buildYearSelector() {
  const sel = el('yearSelector');
  if (!sel) return;
  // Ensure current year exists in state.years
  const sy = getSelectedYear();
  if (!state.years[sy]) state.years[sy] = createEmptyYearData(Number(sy));
  // Build year list - existing + ability to add new
  const years = listYears();
  if (!years.includes(sy)) years.push(sy);
  years.sort();
  const opts = years.map(y => {
    const yd = state.years[y] || {};
    const lock = yd.status === 'closed' ? ' 🔒' : '';
    return '<option value="' + y + '" ' + (y === sy ? 'selected' : '') + '>' + y + lock + '</option>';
  }).join('');
  sel.innerHTML = opts + '<option value="__new__">+ Neues Jahr…</option>';
}

function createNewYear() {
  // Open custom modal (prompt() is blocked in Electron)
  const modal = document.getElementById('newYearModal');
  if (!modal) {
    console.error('newYearModal not found in DOM');
    showToast('Fehler: Modal nicht gefunden', 'error');
    return;
  }
  const inp = document.getElementById('newYear_input');
  if (inp) inp.value = String(new Date().getFullYear() + 1);
  modal.classList.remove('hidden');
  setTimeout(() => inp?.focus(), 100);
}

function closeNewYearModal() {
  const modal = document.getElementById('newYearModal');
  if (modal) modal.classList.add('hidden');
}

// Snapshot der Vorjahres-Bestände (Depot + Bargeld-Sparen) als "Bestand"-Einträge
// fürs neue Jahr. Wertpapiere: Netto-Stückzahl je Symbol, bewertet mit letztem Kurs
// (sonst Ø-Kaufpreis). Bargeld/Tagesgeld etc.: Netto-Betrag je Kategorie+Depot.
// txType 'bestand' + skipCashflow: zählt NICHT als neuer Geldfluss.
// Eingesetztes Geld eines Sparen-Eintrags: bei übernommenem Bestand der
// ursprüngliche Einstand (falls gespeichert), sonst der Betrag.
function sparenEinstand(s) {
  return (s && s.txType === 'bestand' && typeof s.einstand === 'number') ? s.einstand : (+(s && s.amount) || 0);
}
function buildDepotSnapshot(prev, ny) {
  const src = (state.years[prev] && state.years[prev].sparen) || [];
  const kurse = state.etfKurse || {};
  const secs = {}, cash = {};
  src.forEach(s => {
    const wp = s.wertpapier || s.etf;
    const sym = wp && (wp.symbol || wp.ticker);
    if (sym && typeof s.units === 'number') {
      const sk = sym + '|' + (s.depot || '');
      if (!secs[sk]) secs[sk] = { units: 0, invested: 0,
        wp: { symbol: sym, name: wp.name || sym, isin: wp.isin || '', wkn: wp.wkn || '', typ: wp.typ || 'etf' },
        kategorie: s.kategorie || 'ETF', depot: s.depot || '' };
      secs[sk].units += (+s.units || 0);
      secs[sk].invested += sparenEinstand(s);
    } else {
      const key = (s.kategorie || 'Sonstiges') + '|' + (s.depot || '');
      if (!cash[key]) cash[key] = { amount: 0, kategorie: s.kategorie || 'Sonstiges', depot: s.depot || '' };
      cash[key].amount += (+s.amount || 0);
    }
  });
  const out = [], m = ny + '-01', d = ny + '-01-01';
  // Verkäufe ohne (oder mit anderem) Depot dem größten Bestand desselben Papiers zurechnen
  Object.keys(secs).forEach(sk => {
    const x = secs[sk];
    if (x.depot && x.units > -1e-9) return;
    const ziel = Object.values(secs).filter(y => y !== x && y.wp.symbol === x.wp.symbol && y.depot && y.units > 0)
      .sort((a, b) => b.units - a.units)[0];
    if (ziel) { ziel.units += x.units; ziel.invested += x.invested; delete secs[sk]; }
  });
  Object.values(secs).forEach(p => {
    if (Math.abs(p.units) < 1e-9) return;
    const k = kurse[p.wp.symbol];
    const hatKurs = !!(k && k.kurs);
    const price = hatKurs ? kursEUR(k) : (p.units ? p.invested / p.units : 0);
    // amount = Wert zum Jahreswechsel (zählt in allen Summen); einstand = das
    // ursprünglich eingesetzte Geld, damit Gewinn/Verlust über Jahre erhalten bleibt.
    const e = { id: uid(), month: m, date: d, kategorie: p.kategorie, depot: p.depot,
      wertpapier: p.wp, etf: { name: p.wp.name, ticker: p.wp.symbol, isin: p.wp.isin, wkn: p.wp.wkn },
      txType: 'bestand', skipCashflow: true, units: Math.round(p.units * 1e6) / 1e6,
      price: Math.round(price * 100) / 100, amount: Math.round(p.units * price * 100) / 100,
      einstand: Math.round(p.invested * 100) / 100,
      note: 'Bestand aus ' + prev };
    if (!hatKurs) e.kursFehlt = true;
    out.push(e);
  });
  Object.values(cash).forEach(c => {
    if (Math.abs(c.amount) < 0.005) return;
    out.push({ id: uid(), month: m, date: d, kategorie: c.kategorie, depot: c.depot,
      txType: 'bestand', skipCashflow: true, amount: Math.round(c.amount * 100) / 100,
      note: 'Bestand aus ' + prev });
  });
  return out;
}

async function confirmNewYear() {
  const inp = document.getElementById('newYear_input');
  const input = (inp?.value || '').trim();
  if (!input) { showToast('Bitte ein Jahr eingeben', 'error'); return; }
  const newYr = parseInt(input);
  if (!newYr || newYr < 2000 || newYr > 2100) { showToast('Ungültiges Jahr (2000–2100)', 'error'); return; }
  if (state.years[String(newYr)]) { showToast('Jahr ' + newYr + ' existiert bereits', 'error'); return; }
  const ny = String(newYr);
  closeNewYearModal();
  // Gibt es ein Vorjahr, führt der Assistent durch Verträge, Kontostände und
  // Zusammenfassung; sonst wird ein leeres Jahr angelegt.
  if (state.years[String(newYr - 1)]) { jahreswechselAssistent(ny); return; }
  state.years[ny] = createEmptyYearData(newYr);
  setSelectedYear(newYr);
  showToast('Jahr ' + newYr + ' angelegt');
}

function onYearChange(val) {
  if (val === '__new__') {
    // Reset select to current year first (since user might re-click)
    buildYearSelector();
    createNewYear();
    return;
  }
  setSelectedYear(val);
}

window.onYearChange = onYearChange;
window.createNewYear = createNewYear;
window.closeNewYearModal = closeNewYearModal;
window.confirmNewYear = confirmNewYear;
window.updateYearField = updateYearField;
window.closeYear = closeYear;
window.reopenYear = reopenYear;
window.deleteYear = deleteYear;
window.requireUnlocked = requireUnlocked;
window.lockAttr = lockAttr;
window.lockBanner = lockBanner;
window.isSelectedYearLocked = isSelectedYearLocked;
window.setSelectedYear = setSelectedYear;

function updateBadges() {
  const b = el('badge_buchungen');
  if (!b) return;
  b.textContent = (state.einkaeufe.filter(e => e.month === currentMonth).length +
    state.ausgaben.filter(a => a.month === currentMonth && !a._korrektur).length +
    state.einnahmen.filter(e => e.month === currentMonth && !e._korrektur).length);
}

// ── RENDER PAGE ───────────────────────────────────────────────────────────
// ── TASCHENRECHNER-POPUP ────────────────────────────────────────────────────
// Öffnet einen Rechner, dessen Ergebnis in das Feld mit targetId übernommen wird.
let _calcTargetId = null;
let _calcExpr = '';
function openCalc(targetId) {
  _calcTargetId = targetId;
  const inp = document.getElementById(targetId);
  const start = inp && inp.value ? String(inp.value).replace(',', '.') : '';
  _calcExpr = (start && !isNaN(parseFloat(start))) ? start : '';
  let overlay = document.getElementById('_calcOverlay');
  if (overlay) overlay.remove();
  overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.id = '_calcOverlay';
  const btn = (label, action, extra) => `<button type="button" class="calc-btn ${extra||''}" onclick="calcPress('${action}')">${label}</button>`;
  overlay.innerHTML =
    '<div class="modal" style="max-width:300px;padding:0" onclick="event.stopPropagation()">' +
      '<div style="padding:14px 18px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:10px">' +
        '<span style="font-size:20px">🧮</span><h3 style="margin:0;font-size:15px;font-weight:600;color:var(--text)">Rechner</h3>' +
      '</div>' +
      '<div style="padding:14px 18px">' +
        '<div id="_calcDisplay" style="background:var(--surface-2);border:1px solid var(--border);border-radius:8px;padding:10px 12px;font-family:ui-monospace,monospace;font-size:20px;text-align:right;min-height:44px;color:var(--text);overflow-x:auto;white-space:nowrap">0</div>' +
        '<div id="_calcPreview" style="text-align:right;font-size:12px;color:var(--muted-text);min-height:16px;margin-top:4px"></div>' +
        '<div class="calc-grid" style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-top:12px">' +
          btn('C','clear','calc-fn') + btn('(','(','calc-fn') + btn(')',')','calc-fn') + btn('÷','/','calc-op') +
          btn('7','7') + btn('8','8') + btn('9','9') + btn('×','*','calc-op') +
          btn('4','4') + btn('5','5') + btn('6','6') + btn('−','-','calc-op') +
          btn('1','1') + btn('2','2') + btn('3','3') + btn('+','+','calc-op') +
          btn('0','0') + btn(',','.') + btn('⌫','back','calc-fn') + btn('=','eq','calc-eq') +
        '</div>' +
      '</div>' +
      '<div style="padding:12px 18px;border-top:1px solid var(--border);display:flex;justify-content:flex-end;gap:8px;background:var(--surface);border-radius:0 0 14px 14px">' +
        '<button class="btn btn-ghost" onclick="closeCalc()">Abbrechen</button>' +
        '<button class="btn btn-primary" onclick="calcApply()">Übernehmen</button>' +
      '</div>' +
    '</div>';
  document.body.appendChild(overlay);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeCalc(); });
  calcRender();
  // Tastatur-Unterstützung
  _calcKeyHandler = (e) => {
    if (e.key >= '0' && e.key <= '9') calcPress(e.key);
    else if (e.key === '.' || e.key === ',') calcPress('.');
    else if (['+','-','*','/','(',')'].includes(e.key)) calcPress(e.key);
    else if (e.key === 'Enter') { e.preventDefault(); calcApply(); }
    else if (e.key === 'Escape') { e.preventDefault(); closeCalc(); }
    else if (e.key === 'Backspace') { e.preventDefault(); calcPress('back'); }
  };
  document.addEventListener('keydown', _calcKeyHandler);
}
let _calcKeyHandler = null;
function calcPress(action) {
  if (action === 'clear') _calcExpr = '';
  else if (action === 'back') _calcExpr = _calcExpr.slice(0, -1);
  else if (action === 'eq') { const v = calcEval(_calcExpr); if (v !== null) _calcExpr = String(v); }
  else _calcExpr += action;
  calcRender();
}
function calcEval(expr) {
  if (!expr) return null;
  // Nur erlaubte Zeichen (Sicherheit): Ziffern, Operatoren, Klammern, Punkt
  if (!/^[0-9+\-*/().\s]+$/.test(expr)) return null;
  try {
    const v = Function('"use strict";return (' + expr + ')')();
    if (typeof v !== 'number' || !isFinite(v)) return null;
    return Math.round(v * 100) / 100;
  } catch { return null; }
}
function calcRender() {
  const disp = document.getElementById('_calcDisplay');
  const prev = document.getElementById('_calcPreview');
  if (disp) disp.textContent = _calcExpr ? _calcExpr.replace(/\*/g,'×').replace(/\//g,'÷') : '0';
  if (prev) { const v = calcEval(_calcExpr); prev.textContent = (v !== null && _calcExpr) ? ('= ' + fmtEur(v)) : ''; }
}
function calcApply() {
  const v = calcEval(_calcExpr);
  const val = (v !== null) ? v : parseFloat((_calcExpr||'').replace(',','.'));
  if (_calcTargetId && !isNaN(val)) {
    const inp = document.getElementById(_calcTargetId);
    if (inp) {
      inp.value = val;
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }
  closeCalc();
}
function closeCalc() {
  const o = document.getElementById('_calcOverlay');
  if (o) o.remove();
  if (_calcKeyHandler) { document.removeEventListener('keydown', _calcKeyHandler); _calcKeyHandler = null; }
  _calcTargetId = null; _calcExpr = '';
}

function reminderBannerHtml() {
  const due = dueReminders().filter(r => !_snoozedReminders[r.id]);
  if (!due.length) return '';
  return due.map(r => `<div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;background:linear-gradient(135deg,color-mix(in srgb,var(--accent) 12%,var(--paper)),var(--paper));border:1px solid color-mix(in srgb,var(--accent) 35%,var(--border));border-radius:10px;padding:12px 16px;margin-bottom:14px">
      <span style="font-size:20px">🔔</span>
      <div style="flex:1;min-width:180px">
        <div style="font-weight:700;font-size:14px">${(r.title||'Erinnerung').replace(/</g,'&lt;')}</div>
        <div style="font-size:12px;color:var(--muted-text)">Fällig ${whenLabel(r)} · ${repeatLabel(r)}</div>
      </div>
      <button class="btn btn-primary btn-sm" onclick="reminderDone('${r.id}')">✓ Erledigt</button>
      <button class="btn btn-ghost btn-sm" onclick="reminderSnooze('${r.id}')">Später</button>
    </div>`).join('');
}

// ── PAGE: VERSICHERUNGEN & VERTRÄGE ─────────────────────────────────────────
let selectedVersId = null;
function getVersicherungen() { return state.versicherungen || (state.versicherungen = []); }
const ZAHLWEISEN = ['monatlich', 'vierteljährlich', 'halbjährlich', 'jährlich', 'einmalig'];
// Monatlicher eigener Anteil (Betrag je Monat × „Mein Anteil").
function versMonthly(v) {
  const a = versBetrag(v, thisMonth()) * versAnteil(v) / 100;
  return v.zahlweise === 'monatlich' ? a : v.zahlweise === 'vierteljährlich' ? a/3
       : v.zahlweise === 'halbjährlich' ? a/6 : v.zahlweise === 'jährlich' ? a/12 : a;
}
function versFixLinked(v) { return (getYearData().fixkosten || []).find(f => versFuerFix(f) === v) || null; }

// ── Vertragsarten, Laufzeit & Kündigungsfrist ──────────────────────────────
// state.versicherungen enthält alle Verträge (Name historisch). v.art ordnet sie
// ein; Felder für Laufzeit/Frist: laufzeitBis ('YYYY-MM-DD', aktuelles Ende der
// Mindest-/Vertragslaufzeit), verlaengerungMonate (0 = danach jederzeit
// kündbar), kuendFristWert + kuendFristEinheit ('wochen'|'monate'),
// preisgarantieBis, kundennummer, zaehlernummer.
const VT_ARTEN = [['versicherung', '🛡️', 'Versicherungen'], ['energie', '⚡', 'Energie'], ['telekom', '📱', 'Telefon & Internet'],
  ['abo', '🔁', 'Abos'], ['sonstige', '📄', 'Sonstige']];
let vtFilter = 'alle';
function vtArtAusText(t) {
  t = String(t || '').toLowerCase();
  if (/strom|gas\b|erdgas|energie|wärme|fernwärme|stadtwerke|wasser/.test(t)) return 'energie';
  if (/handy|mobilfunk|mobil|internet|dsl|glasfaser|telefon|festnetz|telekom|vodafone|\bo2\b|1&1|congstar|kabel/.test(t)) return 'telekom';
  if (/netflix|spotify|disney|prime|\babo\b|abonnement|youtube|zeitung|magazin|fitness|gym|icloud|adobe|microsoft 365|dazn|sky\b|audible/.test(t)) return 'abo';
  if (/versicherung|haftpflicht|hausrat|kfz|kranken|zahn|unfall|rechtsschutz|lebens|rente|berufsunfähig|\bbu\b|police/.test(t)) return 'versicherung';
  return '';
}
function vtArt(v) {
  if (v && VT_ARTEN.some(a => a[0] === v.art)) return v.art;
  return vtArtAusText([v && v.name, v && v.typ, v && v.anbieter].join(' ')) || 'versicherung';
}
function vtArtInfo(art) { return VT_ARTEN.find(a => a[0] === art) || VT_ARTEN[4]; }
function vtMigrieren() {
  let n = 0;
  getVersicherungen().forEach(v => { if (!VT_ARTEN.some(a => a[0] === v.art)) { v.art = vtArt(v); n++; } });
  if (n) saveData();
}
// Datumsrechnung (YYYY-MM-DD). Ein Monatsende bleibt Monatsende (31.01. + 1 Monat = 28./29.02.).
function vtTageImMonat(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }
function vtDatumPlusMonate(iso, n) {
  let [y, m, d] = iso.split('-').map(Number);
  const warEnde = d === vtTageImMonat(y, m);
  m += n; while (m > 12) { m -= 12; y++; } while (m < 1) { m += 12; y--; }
  const max = vtTageImMonat(y, m);
  return y + '-' + String(m).padStart(2, '0') + '-' + String(warEnde ? max : Math.min(d, max)).padStart(2, '0');
}
function vtDatumPlusTage(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
function vtTageBis(von, bis) {
  const t = iso => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d); };
  return Math.round((t(bis) - t(von)) / 86400000);
}
function vtFristText(v) {
  const w = +v.kuendFristWert || 0;
  if (!w) return '';
  return w + ' ' + (v.kuendFristEinheit === 'wochen' ? (w === 1 ? 'Woche' : 'Wochen') : (w === 1 ? 'Monat' : 'Monate'));
}
// Laufzeitende, „kündigen bis" und Tage bis dahin – oder „jederzeit kündbar".
function vtFristInfo(v, heute) {
  heute = heute || azHeute();
  if (!v || v.gekuendigtZum) return null;
  const w = +v.kuendFristWert || 0, wochen = v.kuendFristEinheit === 'wochen';
  const minus = d => !w ? d : wochen ? vtDatumPlusTage(d, -7 * w) : vtDatumPlusMonate(d, -w);
  const plus = d => !w ? d : wochen ? vtDatumPlusTage(d, 7 * w) : vtDatumPlusMonate(d, w);
  const verl = +v.verlaengerungMonate || 0, fristText = vtFristText(v);
  if (/^\d{4}-\d{2}-\d{2}$/.test(v.laufzeitBis || '')) {
    let ende = v.laufzeitBis, guard = 0;
    while (minus(ende) < heute && verl > 0 && guard++ < 600) ende = vtDatumPlusMonate(ende, verl);
    if (minus(ende) >= heute) return { ende, kuendBis: minus(ende), tage: vtTageBis(heute, minus(ende)), verl, fristText };
    return { jederzeit: true, fruehestesEnde: plus(heute), fristText };
  }
  if (w) return { jederzeit: true, fruehestesEnde: plus(heute), fristText };
  return null;
}
function vtFristZeile(v) {
  const fi = vtFristInfo(v);
  if (!fi) return '';
  if (fi.jederzeit) return 'Jederzeit kündbar' + (fi.fristText ? ' mit ' + fi.fristText + ' Frist' : '') + ' – frühestens zum ' + datumDE(fi.fruehestesEnde);
  return 'Kündigen bis <strong>' + datumDE(fi.kuendBis) + '</strong> (noch ' + fi.tage + ' Tag' + (fi.tage === 1 ? '' : 'e') + ') zum ' + datumDE(fi.ende) +
    (fi.verl ? ', sonst Verlängerung um ' + fi.verl + ' Monat' + (fi.verl === 1 ? '' : 'e') : '');
}
// Fixkost → neuen Vertrag anlegen (Name, Betrag, Beginn, Ende übernehmen) und verknüpfen.
const VT_INTERVALL_ZW = { 1: 'monatlich', 3: 'vierteljährlich', 6: 'halbjährlich', 12: 'jährlich' };
function fixVertragAnlegen(id) {
  if (!requireUnlocked()) return;
  const f = (state.fixkosten || []).find(x => String(x.id) === String(id));
  if (!f || versFuerFix(f)) return;
  const kat = String(f.category || f.cat || '');
  const art = /versicherung/i.test(kat) ? 'versicherung' : /abo/i.test(kat) ? 'abo' : (vtArtAusText(f.name) || 'sonstige');
  const v = { id: uid(), art, name: f.name || 'Vertrag', typ: '', anbieter: '', police: '', zahlweise: VT_INTERVALL_ZW[+f.interval || 1] || 'monatlich',
    start: f.start || thisMonth(), end: f.laufzeitEnde || '', note: '', kontaktTel: '', kontaktMail: '', docName: '', docPath: '', fixId: f.id };
  v.amount = fixZuVers(f, v, +f.amount || 0);
  if ((f.betraege || []).length) v.betraege = f.betraege.map(a => ({ ab: a.ab, amount: fixZuVers(f, v, a.amount), am: a.am || today() }));
  getVersicherungen().push(v);
  f.versId = v.id;
  saveData();
  selectedVersId = v.id;
  vtFilter = 'alle';
  navigate('versicherungen');
  showToast('Vertrag angelegt – ergänze Anbieter, Nummer und Kündigungsfrist', 'info');
}
function setVtFilter(a) { vtFilter = a; renderPage(); }

function versicherungen() {
  const alle = getVersicherungen();
  const list = vtFilter === 'alle' ? alle : alle.filter(v => vtArt(v) === vtFilter);
  const sel = alle.find(v => v.id === selectedVersId) || null;
  const chip = (val, label, n) => '<button onclick="setVtFilter(\'' + val + '\')" style="font-size:12px;padding:6px 12px;border-radius:999px;cursor:pointer;border:1px solid ' +
    (vtFilter === val ? 'var(--accent)' : 'var(--border)') + ';background:' + (vtFilter === val ? 'color-mix(in srgb,var(--accent) 16%,transparent)' : 'transparent') +
    ';color:' + (vtFilter === val ? 'var(--accent)' : 'var(--muted)') + '">' + label + ' <span style="opacity:.7">' + n + '</span></button>';
  const chips = chip('alle', 'Alle', alle.length) + VT_ARTEN.map(a => chip(a[0], a[1] + ' ' + a[2], alle.filter(v => vtArt(v) === a[0]).length)).join('');
  const heute = azHeute();
  const listHtml = list.length ? list.map(v => {
    const aktiv = v.id === selectedVersId;
    const fi = vtFristInfo(v);
    const pg = /^\d{4}-\d{2}-\d{2}$/.test(v.preisgarantieBis || '') && v.preisgarantieBis >= heute ? vtTageBis(heute, v.preisgarantieBis) : null;
    return '<button onclick="selectVers(\'' + v.id + '\')" style="display:block;width:100%;text-align:left;border:1px solid ' + (aktiv?'var(--accent)':'var(--border)') + ';background:' + (aktiv?'var(--accent-light)':'var(--paper)') + ';border-radius:10px;padding:10px 12px;margin-bottom:8px;cursor:pointer' + (v.gekuendigtZum && v.end && v.end < thisMonth() ? ';opacity:.55' : '') + '">' +
      '<div style="display:flex;justify-content:space-between;gap:8px;align-items:center">' +
        '<strong style="font-size:14px">' + vtArtInfo(vtArt(v))[1] + ' ' + escapeHtml(v.name || 'Unbenannt') + '</strong>' +
        (v.docPath ? '<span title="Dokument hinterlegt">📎</span>' : '') + '</div>' +
      '<div style="font-size:12px;color:var(--muted);margin-top:2px">' + escapeHtml((v.typ||'') + (v.typ&&v.anbieter?' · ':'') + (v.anbieter||'')) + '</div>' +
      '<div style="font-size:12px;margin-top:4px">' + fmtEur(versBetrag(v, thisMonth())) + ' <span style="color:var(--muted)">/ ' + (v.zahlweise||'') + '</span>' +
        (v.gekuendigtZum ? ' · <span style="color:var(--red)">gekündigt zum ' + datumDE(v.gekuendigtZum) + '</span>'
          : v.end ? ' · <span style="color:var(--muted)">Ende ' + monthLabel(v.end) + '</span>' : '') + '</div>' +
      (fi && fi.kuendBis && fi.tage <= 90 ? '<div style="font-size:11px;color:' + (fi.tage <= 30 ? 'var(--red)' : '#d97706') + ';margin-top:2px">✂️ kündbar bis ' + datumDE(fi.kuendBis) + ' (' + fi.tage + ' T.)</div>' : '') +
      (pg !== null && pg <= 60 ? '<div style="font-size:11px;color:#d97706;margin-top:2px">💶 Preisgarantie endet ' + datumDE(v.preisgarantieBis) + '</div>' : '') +
      ((v.betraege || []).some(a => a.ab > thisMonth()) ? '<div style="font-size:11px;color:var(--accent);margin-top:2px">' + aenderungHinweis(v.betraege, thisMonth(), fmtEur) + '</div>' : '') +
    '</button>';
  }).join('') : '<div class="empty-state" style="padding:24px"><div class="empty-icon">📄</div><p>' + (alle.length ? 'Keine Verträge in dieser Kategorie.' : 'Noch keine Verträge.') + '</p></div>';

  let detailHtml;
  if (!sel) {
    detailHtml = '<div class="empty-state" style="padding:40px"><div class="empty-icon">👈</div><p>Wähle links einen Vertrag oder lege einen neuen an.</p>' +
      '<p style="font-size:12px;color:var(--muted)">Tipp: Bestehende Fixkosten (z. B. Strom, Handy) lassen sich dort über 📄 direkt als Vertrag anlegen.</p></div>';
  } else {
    const art = vtArt(sel);
    const fixLinked = versFixLinked(sel);
    const zwOpts = ZAHLWEISEN.map(z => '<option value="' + z + '"' + (z===sel.zahlweise?' selected':'') + '>' + z + '</option>').join('');
    const docArea = sel.docPath
      ? '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:8px 0">' +
          '<span class="badge badge-muted">📎 ' + escapeHtml(sel.docName||'Dokument') + '</span>' +
          '<button class="btn btn-ghost btn-sm" onclick="versOpenDoc(\'' + sel.id + '\')">Extern öffnen</button>' +
          '<button class="btn btn-ghost btn-sm" onclick="versPickDoc(\'' + sel.id + '\')">Ersetzen</button>' +
          '<button class="btn btn-ghost btn-sm" onclick="versRemoveDoc(\'' + sel.id + '\')">Entfernen</button>' +
        '</div>' +
        (/\.pdf$/i.test(sel.docPath)
          ? '<div id="versDocPreview" style="border:1px solid var(--border);border-radius:8px;background:var(--surface);max-height:62vh;overflow:auto;padding:8px;text-align:center"><p style="color:var(--muted);font-size:12px">Vorschau wird geladen…</p></div>'
          : '<p style="font-size:12px;color:var(--muted)">Vorschau nur für PDF – „Extern öffnen" nutzt das Standardprogramm.</p>')
      : '<button class="btn btn-primary btn-sm" onclick="versPickDoc(\'' + sel.id + '\')">📎 PDF anhängen</button>';
    const F = (label, field, type, val, extra) => '<label class="field">' + label +
      '<input type="' + (type||'text') + '" value="' + String(val==null?'':val).replace(/"/g,'&quot;') + '" onchange="updateVers(\'' + sel.id + '\',\'' + field + '\',' + (type==='number'?'+this.value':'this.value') + ')" ' + (extra||'') + '/></label>';
    const sel2 = (field, opts, val) => '<select onchange="updateVers(\'' + sel.id + '\',\'' + field + '\',' + (typeof opts[0][0] === 'number' ? '+this.value' : 'this.value') + ')">' +
      opts.map(o => '<option value="' + o[0] + '"' + (String(o[0]) === String(val) ? ' selected' : '') + '>' + o[1] + '</option>').join('') + '</select>';
    const fz = vtFristZeile(sel);
    detailHtml =
      '<div class="card">' +
        '<div class="card-header"><h3>' + vtArtInfo(art)[1] + ' ' + escapeHtml(sel.name||'Vertrag') + '</h3>' +
          '<button class="btn-icon danger" onclick="deleteVersicherung(\'' + sel.id + '\')" title="Löschen">×</button></div>' +
        '<div class="form-grid form-grid-2">' +
          F('Name','name','text',sel.name) +
          '<label class="field">Art' + sel2('art', VT_ARTEN.map(a => [a[0], a[1] + ' ' + a[2]]), art) + '</label>' +
          F('Anbieter','anbieter','text',sel.anbieter) +
          F('Tarif / Typ','typ','text',sel.typ) +
          F(art === 'versicherung' ? 'Versicherungs-/Policennummer' : 'Vertragsnummer','police','text',sel.police) +
          F('Kundennummer','kundennummer','text',sel.kundennummer) +
          '<label class="field">Betrag aktuell (' + currencySymbol() + ' / ' + (sel.zahlweise||'') + ')<input type="number" step="0.01" value="' + versBetrag(sel, thisMonth()).toFixed(2) + '" onchange="versBetragAendern(\'' + sel.id + '\',+this.value)" title="Bei einer Änderung fragt die App, ab wann der neue Betrag gilt"/>' +
            (aenderungHinweis(sel.betraege, thisMonth(), fmtEur) ? '<span style="font-size:11px;color:var(--accent)">' + aenderungHinweis(sel.betraege, thisMonth(), fmtEur) + '</span>' : '') + '</label>' +
          '<label class="field">Zahlweise<select onchange="updateVers(\'' + sel.id + '\',\'zahlweise\',this.value)">' + zwOpts + '</select></label>' +
          '<label class="field">Mein Anteil (%)<input type="number" min="1" max="100" step="1" value="' + versAnteil(sel) + '" onchange="updateVers(\'' + sel.id + '\',\'anteil\',Math.min(100,Math.max(1,+this.value||100)))" title="Zahlst du nur einen Teil (z. B. 50 %, den Rest erstattet jemand anderes)? Die verknüpfte Fixkost zeigt dann deinen Anteil."/>' +
            (versAnteil(sel) < 100 ? '<span style="font-size:11px;color:var(--muted)">Dein Anteil: ' + fmtEur(versBetrag(sel, thisMonth()) * versAnteil(sel) / 100) + ' / ' + (sel.zahlweise||'') + '</span>' : '') + '</label>' +
          '<label class="field">Beginn<input type="month" value="' + (sel.start||'') + '" onchange="updateVers(\'' + sel.id + '\',\'start\',this.value)"/></label>' +
          '<label class="field">Ende (leer = unbefristet)<input type="month" value="' + (sel.end||'') + '" onchange="updateVers(\'' + sel.id + '\',\'end\',this.value)"/></label>' +
          (art === 'energie' ? F('Zählernummer','zaehlernummer','text',sel.zaehlernummer) : '') +
          F('Kontakt Telefon','kontaktTel','text',sel.kontaktTel) +
          F('Kontakt E-Mail','kontaktMail','text',sel.kontaktMail) +
          '<label class="field" style="grid-column:1/-1">Notiz<input type="text" value="' + (sel.note||'').replace(/"/g,'&quot;') + '" onchange="updateVers(\'' + sel.id + '\',\'note\',this.value)"/></label>' +
        '</div>' +
        '<div style="margin-top:16px">' +
          '<p style="font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.05em;margin-bottom:6px">Laufzeit & Kündigung</p>' +
          '<div class="form-grid form-grid-2">' +
            F('Laufzeit bis (aktuelles Vertragsende)','laufzeitBis','date',sel.laufzeitBis) +
            '<label class="field">Danach' + sel2('verlaengerungMonate', [[0, 'jederzeit kündbar (keine Verlängerung)'], [1, 'verlängert sich um 1 Monat'], [3, 'verlängert sich um 3 Monate'],
              [6, 'verlängert sich um 6 Monate'], [12, 'verlängert sich um 12 Monate'], [24, 'verlängert sich um 24 Monate']], +sel.verlaengerungMonate || 0) + '</label>' +
            '<label class="field">Kündigungsfrist<div style="display:flex;gap:6px"><input type="number" min="0" step="1" value="' + (+sel.kuendFristWert || '') + '" placeholder="z. B. 1" style="width:90px" onchange="updateVers(\'' + sel.id + '\',\'kuendFristWert\',+this.value)"/>' +
              sel2('kuendFristEinheit', [['monate', 'Monate'], ['wochen', 'Wochen']], sel.kuendFristEinheit || 'monate') + '</div></label>' +
            F('Preisgarantie bis','preisgarantieBis','date',sel.preisgarantieBis) +
          '</div>' +
          (fz ? '<div style="margin-top:8px;padding:8px 12px;border-radius:8px;font-size:12px;border:1px solid var(--border)">✂️ ' + fz + '</div>' : '') +
          (!sel.laufzeitBis && !sel.kuendFristWert && !sel.gekuendigtZum ? '<div style="font-size:11px;color:var(--muted);margin-top:6px">Mit Laufzeit und Kündigungsfrist erinnert die App rechtzeitig, bis wann du kündigen musst.</div>' : '') +
        '</div>' +
        versDetailHinweise(sel, fixLinked) +
        '<div style="margin-top:10px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">' +
          (fixLinked
            ? '<span class="badge badge-green">🔗 verknüpft mit Fixkosten: ' + escapeHtml(fixLinked.name||'') + '</span>'
            : '<button class="btn btn-ghost btn-sm" onclick="versLinkFixkost(\'' + sel.id + '\')">🔗 Mit Fixkosten verknüpfen / anlegen</button>') +
          '<span style="font-size:11px;color:var(--muted)">≈ ' + fmtEur(versMonthly(sel)) + ' / Monat' + (versAnteil(sel) < 100 ? ' (dein Anteil)' : '') + '</span>' +
          ((sel.name && sel.anbieter && sel.police)
            ? '<button class="btn btn-ghost btn-sm" onclick="versKuendigen(\'' + sel.id + '\')" title="Kündigungsschreiben erzeugen (PDF / E-Mail-Vorlage)" style="margin-left:auto">✉️ Schreiben</button>'
            : '<span style="font-size:11px;color:var(--muted);margin-left:auto" title="Für das Kündigungsschreiben Name, Anbieter und Vertragsnummer ausfüllen">✉️ Schreiben (Name/Anbieter/Nummer nötig)</span>') +
          (sel.gekuendigtZum ? '' : '<button class="btn btn-ghost btn-sm" onclick="vertragKuendigen(\'vers\',\'' + sel.id + '\')" title="Vertrag zum Datum beenden – optional durch neuen Tarif ersetzen">🚫 Kündigen zum …</button>') +
        '</div>' +
        '<div style="margin-top:14px">' +
          '<p style="font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.05em;margin-bottom:6px">Dokument</p>' + docArea +
        '</div>' +
      '</div>';
  }

  return '<div>' +
    '<div style="display:flex;justify-content:space-between;gap:8px;margin-bottom:14px;flex-wrap:wrap;align-items:center">' +
      '<div style="display:flex;gap:6px;flex-wrap:wrap">' + chips + '</div>' +
      '<div style="display:flex;gap:8px">' +
        '<button class="btn btn-ghost" onclick="versAusPdf()" title="PDF wählen – Name, Nummer, Beginn/Ende usw. werden aus dem Dokument vorausgefüllt (bitte prüfen)">📄 Aus PDF anlegen</button>' +
        '<button class="btn btn-primary" onclick="addVersicherung()">+ Vertrag</button>' +
      '</div>' +
    '</div>' +
    '<div style="display:grid;grid-template-columns:320px 1fr;gap:16px;align-items:start">' +
      '<div>' + listHtml + '</div><div>' + detailHtml + '</div>' +
    '</div></div>';
}
function selectVers(id) { selectedVersId = id; renderPage(); }
function addVersicherung() {
  const art = vtFilter !== 'alle' ? vtFilter : 'sonstige';
  const v = { id: uid(), art, name: art === 'versicherung' ? 'Neue Versicherung' : 'Neuer Vertrag', typ: '', anbieter: '', police: '', amount: 0,
    zahlweise: art === 'versicherung' ? 'jährlich' : 'monatlich', start: (currentMonth || new Date().toISOString().slice(0,7)), end: '', note: '',
    kontaktTel: '', kontaktMail: '', docName: '', docPath: '', fixId: '' };
  getVersicherungen().push(v); selectedVersId = v.id; saveData(); renderPage();
}
function updateVers(id, f, v) {
  const o = getVersicherungen().find(x => x.id === id); if (!o) return;
  o[f] = v; saveData();
  if (['laufzeitBis','verlaengerungMonate','kuendFristWert','kuendFristEinheit','preisgarantieBis','end'].includes(f)) {
    try { checkAblaufReminders(); } catch (e) { console.error('checkAblaufReminders:', e); }
  }
  if (['name','amount','zahlweise','end','art','anteil','laufzeitBis','verlaengerungMonate','kuendFristWert','kuendFristEinheit','preisgarantieBis'].includes(f)) renderPage();
}
async function deleteVersicherung(id) {
  const o = getVersicherungen().find(x => x.id === id); if (!o) return;
  if (!await uiConfirm({ title: 'Eintrag löschen', icon: '🗑', message: '„' + (o.name||'') + '" wirklich löschen? (Verknüpfte Fixkosten bleiben bestehen.)' })) return;
  state.versicherungen = getVersicherungen().filter(x => x.id !== id);
  if (selectedVersId === id) selectedVersId = null;
  saveData(); renderPage();
}
async function versPickDoc(id) {
  const o = getVersicherungen().find(x => x.id === id); if (!o) return;
  if (!(window.EA && window.EA.openFiles)) { await uiAlert({ title:'Nicht verfügbar', icon:'⚠', message:'Datei-Auswahl benötigt die Desktop-App.' }); return; }
  try { const r = await window.EA.openFiles(); if (r && r[0]) { o.docName = r[0].name; o.docPath = r[0].path; saveData(); renderPage(); } }
  catch(e) { console.error('versPickDoc', e); }
}
function versRemoveDoc(id) { const o = getVersicherungen().find(x => x.id === id); if (!o) return; o.docName = ''; o.docPath = ''; saveData(); renderPage(); }
async function versOpenDoc(id) {
  const o = getVersicherungen().find(x => x.id === id); if (!o || !o.docPath) return;
  try { if (window.EA && window.EA.openFolder) await window.EA.openFolder(o.docPath); } catch(e) { console.error('versOpenDoc', e); }
}
// Auswahl-Dialog: bestehende Fixkost zum Verknüpfen wählen, neue anlegen oder abbrechen.
// Liefert eine Fixkost-ID, den Sentinel '__new__' oder null (Abbruch).
function askFixkostWahl(opts) {
  return new Promise((resolve) => {
    const o = opts || {};
    const fks = (getYearData().fixkosten || []).slice().sort((a, b) => (a.name||'').localeCompare(b.name||''));
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.7);z-index:99999;display:flex;align-items:center;justify-content:center;padding:20px;backdrop-filter:blur(4px)';
    const listHtml = fks.length ? fks.map(f =>
      '<button class="fixk-wahl-btn" data-fid="' + f.id + '" style="display:flex;justify-content:space-between;align-items:center;width:100%;text-align:left;padding:11px 14px;margin:5px 0;border:1px solid var(--border);border-radius:8px;background:transparent;color:var(--text);cursor:pointer;font-size:14px">' +
        '<span><strong>' + String(f.name||'Fixkost').replace(/</g,'&lt;') + '</strong> <span style="color:var(--muted);font-size:11px">' + String(f.category||f.cat||'').replace(/</g,'&lt;') + '</span></span>' +
        '<span style="color:var(--muted)">' + fmtEur(+f.amount||0) + '</span>' +
      '</button>'
    ).join('') : '<p style="color:var(--muted);font-size:13px;margin:6px 0">Noch keine Fixkosten vorhanden.</p>';
    overlay.innerHTML =
      '<div style="background:var(--surface);color:var(--text);border:1px solid var(--border);border-radius:12px;max-width:480px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.5);max-height:82vh;display:flex;flex-direction:column">' +
        '<div style="padding:18px 22px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:12px">' +
          '<div style="font-size:26px;line-height:1">🔁</div><h3 style="margin:0;font-size:16px;font-weight:600;color:var(--text)">' + (o.title||'Mit welcher Fixkost verknüpfen?') + '</h3>' +
        '</div>' +
        '<div style="padding:14px 22px;overflow:auto">' +
          (o.message ? '<p style="margin:0 0 10px;font-size:13px;color:var(--muted)">' + o.message + '</p>' : '') +
          listHtml +
          '<button class="fixk-wahl-btn" data-fid="__new__" style="display:flex;align-items:center;gap:8px;width:100%;text-align:left;padding:11px 14px;margin:12px 0 2px;border:1px dashed var(--border);border-radius:8px;background:transparent;color:var(--text);cursor:pointer;font-size:14px"><strong>➕ Neue Fixkost anlegen</strong></button>' +
        '</div>' +
        '<div style="padding:12px 22px;border-top:1px solid var(--border);display:flex;justify-content:flex-end;background:var(--surface-2);border-radius:0 0 12px 12px">' +
          '<button class="btn btn-ghost" data-fid="__cancel__">Abbrechen</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(overlay);
    function cleanup(v) { overlay.remove(); resolve(v); }
    overlay.querySelectorAll('[data-fid]').forEach(b => b.addEventListener('click', () => { const v = b.getAttribute('data-fid'); cleanup(v === '__cancel__' ? null : v); }));
    overlay.addEventListener('click', (e) => { if (e.target === overlay) cleanup(null); });
  });
}
async function versLinkFixkost(id) {
  const o = getVersicherungen().find(x => x.id === id); if (!o) return;
  const nm = (o.name||'').trim().toLowerCase();
  const match = nm ? (getYearData().fixkosten||[]).find(f => (f.name||'').trim().toLowerCase() === nm) : null;
  if (match) { o.fixId = match.id; match.versId = o.id; saveData(); renderPage(); showToast('Mit vorhandener Fixkost verknüpft', 'info'); return; }
  // Kein Namens-Treffer → bestehende Fixkost manuell wählen ODER neue anlegen
  const wahl = await askFixkostWahl({
    message: 'Keine Fixkost namens „' + (o.name||'') + '" gefunden. Wähle eine bestehende Fixkost zum Verknüpfen – oder lege eine neue an (≈ ' + fmtEur(versMonthly(o)) + ' / Monat).'
  });
  if (!wahl) return;
  if (wahl !== '__new__') {
    // wahl kommt als String aus dem Dialog – echte Fixkost-ID (kann Zahl sein) übernehmen
    const f = (getYearData().fixkosten||[]).find(x => String(x.id) === String(wahl));
    o.fixId = f ? f.id : wahl;
    if (f) f.versId = o.id;
    saveData(); renderPage();
    showToast('Verknüpft mit „' + (f ? (f.name||'Fixkost') : 'Fixkost') + '"', 'info');
    return;
  }
  const nf = { id: uid(), name: o.name || 'Versicherung', category: 'Versicherungen', cat: 'Versicherungen',
    amount: Math.round(versMonthly(o) * 100) / 100, day: 1, start: o.start || currentMonth, end: o.end || '',
    laufzeitEnde: o.end || '', kontoId: (typeof defaultKontoId === 'function' ? defaultKontoId() : undefined) };
  nf.versId = o.id;
  getYearData().fixkosten.push(nf); o.fixId = nf.id; saveData(); renderPage(); showToast('Fixkost angelegt & verknüpft', 'info');
}
// ── VERSICHERUNG KÜNDIGEN (Schreiben als Text / PDF / E-Mail-Vorlage) ────────
function versKuendigungText(o) {
  const m = state.meta || {};
  const abName = m.userName || '[Name]';
  const abStr  = m.strasse  || '[Straße & Nr.]';
  const abOrt  = ((m.plz||'') + ' ' + (m.ort||'')).trim() || '[PLZ Ort]';
  const heute  = new Date().toLocaleDateString('de-DE', { day:'2-digit', month:'2-digit', year:'numeric' });
  const ortDat = (m.ort || '[Ort]') + ', ' + heute;
  const nrLabel = vtArt(o) === 'versicherung' ? 'Versicherungsnummer' : 'Vertragsnummer';
  const extra = [o.kundennummer ? 'Kundennummer ' + o.kundennummer : '', o.zaehlernummer ? 'Zählernummer ' + o.zaehlernummer : ''].filter(Boolean).join(', ');
  const betreff = 'Kündigung ' + [o.typ, o.name].filter(Boolean).join(' ') + ' – ' + nrLabel + ' ' + (o.police || '') + (extra ? ' (' + extra + ')' : '');
  const endeSatz = o.gekuendigtZum
    ? ' fristgerecht zum ' + o.gekuendigtZum.split('-').reverse().join('.') + ', hilfsweise zum nächstmöglichen Zeitpunkt'
    : o.end ? ' fristgerecht zum nächstmöglichen Zeitpunkt, hilfsweise zum ' + monthLabel(o.end)
    : ' fristgerecht zum nächstmöglichen Zeitpunkt';
  return [
    abName, abStr, abOrt, '',
    (o.anbieter || '[Anbieter]'), '',
    ortDat, '',
    betreff, '',
    'Sehr geehrte Damen und Herren,', '',
    'hiermit kündige ich den oben genannten Vertrag (' + nrLabel + ' ' + (o.police || '') + ')' + endeSatz + '.', '',
    'Bitte bestätigen Sie mir die Kündigung sowie das genaue Vertragsende schriftlich. Etwaige Lastschrifteinzüge stellen Sie bitte zum Vertragsende ein.', '',
    'Mit freundlichen Grüßen', '', abName,
  ].join('\n');
}
function kuendigungHtml(text) {
  return '<!doctype html><html><head><meta charset="utf-8"><style>body{font-family:Arial,Helvetica,sans-serif;font-size:12pt;line-height:1.55;margin:2.5cm 2cm;color:#111}pre{font-family:inherit;white-space:pre-wrap;margin:0}</style></head><body><pre>' +
    String(text).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;') + '</pre></body></html>';
}
async function versKuendigen(id) {
  const o = getVersicherungen().find(x => x.id === id); if (!o) return;
  if (!(o.name && o.anbieter && o.police)) {
    await uiAlert({ title: 'Angaben fehlen', icon: '⚠', message: 'Für die Kündigung bitte Name, Anbieter und Policennummer ausfüllen.' });
    return;
  }
  const m = state.meta || {};
  const missing = (!m.userName || !m.strasse || !m.plz || !m.ort);
  const txt = versKuendigungText(o);
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.7);z-index:99999;display:flex;align-items:center;justify-content:center;padding:20px;backdrop-filter:blur(4px)';
  overlay.innerHTML =
    '<div style="background:var(--surface);color:var(--text);border:1px solid var(--border);border-radius:12px;max-width:640px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.5);max-height:88vh;display:flex;flex-direction:column">' +
      '<div style="padding:16px 20px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:10px"><div style="font-size:24px;line-height:1">✉️</div><h3 style="margin:0;font-size:16px;color:var(--text)">Kündigung – ' + String(o.name||'').replace(/</g,'&lt;') + '</h3></div>' +
      '<div style="padding:16px 20px;overflow:auto">' +
        (missing ? '<p style="font-size:12px;color:#d97706;margin:0 0 10px">Hinweis: Für einen vollständigen Absender bitte Name & Adresse im Profil ausfüllen – noch fehlende Angaben stehen als Platzhalter [ ] im Text.</p>' : '') +
        '<p style="font-size:12px;color:var(--muted);margin:0 0 8px">Du kannst den Text unten noch anpassen, bevor du ihn als PDF speicherst, kopierst oder per E-Mail öffnest.</p>' +
        '<textarea id="kuendText" style="width:100%;height:320px;font-family:monospace;font-size:12px;border:1px solid var(--border);border-radius:8px;padding:10px;background:var(--paper);color:var(--text);box-sizing:border-box">' + txt.replace(/</g,'&lt;') + '</textarea>' +
      '</div>' +
      '<div style="padding:12px 20px;border-top:1px solid var(--border);display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end;background:var(--surface-2);border-radius:0 0 12px 12px">' +
        '<button class="btn btn-ghost" data-act="copy">📋 Text kopieren</button>' +
        (o.kontaktMail ? '<button class="btn btn-ghost" data-act="mail">✉️ E-Mail öffnen</button>' : '') +
        '<button class="btn btn-primary" data-act="pdf">📄 Als PDF speichern</button>' +
        '<button class="btn btn-ghost" data-act="close">Schließen</button>' +
      '</div>' +
    '</div>';
  document.body.appendChild(overlay);
  const close = () => overlay.remove();
  const getTxt = () => overlay.querySelector('#kuendText').value;
  overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
  overlay.querySelector('[data-act="close"]').addEventListener('click', close);
  overlay.querySelector('[data-act="copy"]').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(getTxt()); showToast('Text kopiert', 'info'); }
    catch (e) { overlay.querySelector('#kuendText').select(); showToast('Bitte mit Strg+C kopieren', 'info'); }
  });
  const mailBtn = overlay.querySelector('[data-act="mail"]');
  if (mailBtn) mailBtn.addEventListener('click', () => {
    const subject = 'Kündigung ' + [o.typ, o.name].filter(Boolean).join(' ') + ' – Vers.-Nr. ' + (o.police || '');
    const url = 'mailto:' + encodeURIComponent(o.kontaktMail) + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(getTxt());
    if (window.EA && window.EA.openExternal) window.EA.openExternal(url); else window.open(url);
  });
  overlay.querySelector('[data-act="pdf"]').addEventListener('click', async () => {
    if (!(window.EA && window.EA.printToPdf)) { await uiAlert({ title: 'Nicht verfügbar', icon: '⚠', message: 'Der PDF-Export benötigt die Desktop-App.' }); return; }
    try { await window.EA.printToPdf({ html: kuendigungHtml(getTxt()), filename: 'Kuendigung_' + String(o.name||'Vertrag').replace(/[^\w\-]+/g,'_') + '.pdf' }); showToast('PDF gespeichert', 'info'); }
    catch (e) { showToast('PDF-Export fehlgeschlagen', 'error'); }
  });
}
async function renderVersDocPreview() {
  const box = document.getElementById('versDocPreview'); if (!box) return;
  const o = getVersicherungen().find(x => x.id === selectedVersId);
  if (!o || !o.docPath || !/\.pdf$/i.test(o.docPath)) return;
  if (!(window.EA && window.EA.readFile)) { box.innerHTML = '<p style="color:var(--muted);font-size:12px">Vorschau benötigt die Desktop-App.</p>'; return; }
  try {
    const res = await window.EA.readFile(o.docPath);
    if (res.type !== 'base64' || typeof pdfjsLib === 'undefined') { box.innerHTML = '<p style="color:var(--muted);font-size:12px">Keine PDF-Vorschau möglich.</p>'; return; }
    const buf = Uint8Array.from(atob(res.data), c => c.charCodeAt(0));
    const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
    box.innerHTML = '';
    const maxP = Math.min(pdf.numPages, 10);
    for (let i = 1; i <= maxP; i++) {
      const page = await pdf.getPage(i);
      const vp = page.getViewport({ scale: 1.2 });
      const canvas = document.createElement('canvas');
      canvas.width = vp.width; canvas.height = vp.height;
      canvas.style.cssText = 'max-width:100%;height:auto;margin:0 auto 10px;display:block;box-shadow:0 1px 4px rgba(0,0,0,.2)';
      box.appendChild(canvas);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
    }
    if (pdf.numPages > maxP) {
      const p = document.createElement('p'); p.style.cssText = 'color:var(--muted);font-size:12px';
      p.textContent = '… ' + (pdf.numPages - maxP) + ' weitere Seiten – „Extern öffnen" zeigt alle.'; box.appendChild(p);
    }
  } catch(e) { console.error('PDF-Vorschau', e); box.innerHTML = '<p style="color:var(--muted);font-size:12px">Vorschau fehlgeschlagen.</p>'; }
}

function renderPage() {
  Object.values(chartInstances).forEach(c => { try { c.destroy(); } catch {} });
  chartInstances = {};
  // Nebenjob-Einnahmen aus der Arbeitszeit aktuell halten (alle Ansichten lesen incomeByMonth)
  try { azSyncEinnahmen(); } catch (e) { console.error('azSyncEinnahmen:', e); }
  const pages = { dashboard, jahresuebersicht, suche, buchungen, einkaeufe, ausgaben, einnahmen, arbeitszeit, spesen, fixkosten, sparen, umbuchungen, gemeinsam, zaehler, pv, analyse, finanzprodukte, versicherungen, tabellen, einstellungen, importPage };
  const fn = pages[currentPage === 'import' ? 'importPage' : currentPage];
  const banner = reminderBannerHtml();
  if (fn) el('pageContent').innerHTML = banner + fn();
  else el('pageContent').innerHTML = banner + '<div class="empty-state"><p>Seite nicht gefunden</p></div>';
  afterRender();
}

function afterRender() {
  const cv = document.getElementById('creditsVersion');
  const cv2 = document.getElementById('creditsVersion2');
  const av = document.getElementById('appVersion');
  if (cv && av) cv.textContent = av.textContent;
  if (cv2 && av) cv2.textContent = av.textContent;

  if (currentPage === 'dashboard') { dashAnwenden(); renderCharts(); }
  if (currentPage === 'zaehler') renderZaehlerCharts();
  if (currentPage === 'pv') renderPvCharts();
  if (currentPage === 'jahresuebersicht') renderJahresCharts();
  if (currentPage === 'versicherungen') renderVersDocPreview();
}

// ── PAGE: DASHBOARD ───────────────────────────────────────────────────────
// Kumulierte Summe aller Fixkosten mit Kategorie "Sparen", über ihre aktiven
// Monate bis zum aktuellen Monat (nicht bis Dezember).
// Gespart nur für einen bestimmten Monat (YYYY-MM)
function sparenMonat(month) {
  let summe = 0;
  (state.fixkosten||[]).forEach(f => {
    const kat = f.category || f.cat;
    if (kat !== 'Sparen') return;
    // Externes Sparen (z. B. externes Depot) verlässt die Konten, zählt aber als gespart.
    if (fixkostenAktivImMonat(f, month)) summe += fixkostBetrag(f, month);
  });
  return Math.round(summe * 100) / 100;
}

// ── DASHBOARD: ZUSATZ-KACHELN ────────────────────────────────────────────
// Was bleibt im Monat übrig? Gehalt/Nebenjob zählen hier auch, wenn sie noch erwartet werden.
function dashVerfuegbar(month) {
  const f = monthFinancials(month, false);
  const erwartet = (+f.inc.gehalt || 0) + (+f.inc.nebenjob || 0)
    - (incomeReceived(month, 'gehalt') ? (+f.inc.gehalt || 0) : 0)
    - (incomeReceived(month, 'nebenjob') ? (+f.inc.nebenjob || 0) : 0);
  return Math.round((f.totalIncome + erwartet - f.totalExpenses - gemeinsamAbgang(month)) * 100) / 100;
}
// Fixkosten, die in den nächsten `tage` Tagen ab `ab` (YYYY-MM-DD) fällig werden.
function dashAbbuchungen(ab, tage) {
  const out = [];
  const start = new Date(ab + 'T12:00:00');
  for (let i = 0; i < tage; i++) {
    const d = new Date(start.getTime() + i * 86400000);
    const iso = d.toISOString().slice(0, 10);
    const m = iso.slice(0, 7);
    const letzter = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    (((state.years || {})[iso.slice(0, 4)] || {}).fixkosten || []).forEach(f => {
      if (!fixkostenAktivImMonat(f, m) || Math.min(+f.day || 1, letzter) !== d.getDate()) return;
      out.push({ datum: iso, name: f.name || '–', betrag: fixkostBetrag(f, m), konto: kontoName(f.kontoId || defaultKontoId()) });
    });
  }
  return out;
}
// Konten + Wertpapiere (aktueller Kurs, sonst Einstand) + Finanzprodukte (letzter Stand).
function dashVermoegen(month) {
  const vor = (() => { const [y, m] = month.split('-').map(Number); return m > 1 ? y + '-' + String(m - 1).padStart(2, '0') : null; })();
  let konten = 0, kontenVor = 0;
  getKonten().forEach(k => {
    konten += kontoSaldo(k.id, month);
    kontenVor += vor ? kontoSaldo(k.id, vor) : (+k.start || 0);
  });
  const papiere = {};
  (state.sparen || []).forEach(s => {
    const wp = s.wertpapier || s.etf;
    const sym = wp && (wp.symbol || wp.ticker);
    if (!sym || typeof s.units !== 'number') return;
    const p = papiere[sym] = papiere[sym] || { units: 0, einstand: 0, trades: [] };
    p.trades.push(s);
    p.units += s.units;
    p.einstand += sparenEinstand(s);
  });
  let depot = 0;
  Object.keys(papiere).forEach(sym => {
    if (positionVerkauft(papiere[sym].trades, papiere[sym].units)) return;
    const k = (state.etfKurse || {})[sym];
    depot += (k && k.kurs) ? papiere[sym].units * kursEUR(k) : papiere[sym].einstand;
  });
  const neu = {};
  (state.finanzprodukte || []).forEach(fp => {
    if (!neu[fp.name] || fp.jahr > neu[fp.name].jahr) neu[fp.name] = fp;
  });
  const produkte = Object.values(neu).reduce((s, fp) => s + fpKennzahlen(fp).wert, 0);
  const r = n => Math.round(n * 100) / 100;
  return { gesamt: r(konten + depot + produkte), konten: r(konten), depot: r(depot), produkte: r(produkte), diff: r(konten - kontenVor) };
}
// Noch nicht als erhalten markiertes Geld bis einschließlich month.
function dashOffen(month) {
  const o = { summe: 0, einkommen: 0, reisen: 0, auslagen: 0 };
  Object.keys(state.incomeByMonth || {}).forEach(m => {
    if (m > month) return;
    ['gehalt', 'nebenjob'].forEach(feld => {
      const v = +state.incomeByMonth[m][feld] || 0;
      if (v > 0 && !incomeReceived(m, feld)) { o.einkommen++; o.summe += v; }
    });
  });
  (state.spesen || []).forEach(s => {
    const v = +s.allowance || 0;
    if (v > 0 && (s.month || '') <= month && !speseReceived(s)) { o.reisen++; o.summe += v; }
  });
  (state.erstattungen || []).forEach(e => {
    const v = +e.amount || 0;
    if (v > 0 && e.status !== 'erstattet' && (e.date || '').slice(0, 7) <= month) { o.auslagen++; o.summe += v; }
  });
  o.summe = Math.round(o.summe * 100) / 100;
  return o;
}
function dashZusatzKacheln() {
  const rest = dashVerfuegbar(currentMonth);
  const ab = currentMonth === thisMonth() ? today() : currentMonth + '-01';
  const faellig = dashAbbuchungen(ab, 7);
  const summeF = faellig.reduce((s, x) => s + x.betrag, 0);
  const v = dashVermoegen(currentMonth);
  const o = dashOffen(currentMonth);
  const teile = [o.einkommen && o.einkommen + '× Gehalt/Nebenjob', o.reisen && o.reisen + '× Spesen', o.auslagen && o.auslagen + '× Auslagen'].filter(Boolean);
  return `<div class="kpi" data-kachel="verfuegbar" data-ziel="buchungen">
        <div class="kpi-label">Noch verfügbar</div>
        <div class="kpi-value ${rest >= 0 ? 'positive' : 'negative'}">${fmtEur(rest)}</div>
        <div class="kpi-sub">${monthLabel(currentMonth)} · nach Fixkosten, Sparen und Ausgaben, inkl. erwartetem Gehalt</div>
      </div>
      <div class="kpi" data-kachel="abbuchungen" data-ziel="fixkosten">
        <div class="kpi-label">Nächste Abbuchungen</div>
        <div class="kpi-value neutral">${fmtEur(summeF)}</div>
        <div class="kpi-sub">${faellig.length ? faellig.slice(0, 4).map(x => x.datum.slice(8) + '.' + x.datum.slice(5, 7) + '. ' + escapeHtml(x.name) + ' · ' + fmtEur(x.betrag) + ' · ' + escapeHtml(x.konto)).join('<br>') + (faellig.length > 4 ? '<br>+ ' + (faellig.length - 4) + ' weitere' : '') : 'Nichts in den nächsten 7 Tagen'}</div>
      </div>
      <div class="kpi" data-kachel="vermoegen" data-ziel="sparen">
        <div class="kpi-label">Vermögen gesamt</div>
        <div class="kpi-value neutral">${fmtEur(v.gesamt)}</div>
        <div class="kpi-sub">Konten ${fmtEur(v.konten)}<br>Depot ${fmtEur(v.depot)}<br>Finanzprodukte ${fmtEur(v.produkte)}<br>Konten seit Vormonat ${(v.diff >= 0 ? '+' : '') + fmtEur(v.diff)}</div>
      </div>
      <div class="kpi" data-kachel="offen" data-ziel="${o.reisen || o.auslagen ? 'spesen' : 'einnahmen'}">
        <div class="kpi-label">Offen</div>
        <div class="kpi-value neutral">${fmtEur(o.summe)}</div>
        <div class="kpi-sub">${teile.length ? teile.join(' · ') + ' noch nicht erhalten' : 'Alles erhalten'}</div>
      </div>`;
}

// ── DASHBOARD: ANORDNEN UND AUSBLENDEN ───────────────────────────────────
let dashBearbeiten = false;
function dashLayout() {
  if (!state.config) state.config = {};
  const l = state.config.dashLayout = state.config.dashLayout || {};
  l.kacheln = l.kacheln || []; l.bloecke = l.bloecke || []; l.aus = l.aus || [];
  return l;
}
// Gespeicherte Reihenfolge zuerst, unbekannte (neue) Elemente in Standardfolge dahinter.
function dashSortiert(vorhanden, gespeichert) {
  return gespeichert.filter(k => vorhanden.includes(k)).concat(vorhanden.filter(k => !gespeichert.includes(k)));
}
function dashAnpassenUmschalten() { dashBearbeiten = !dashBearbeiten; renderPage(); }
function dashZuruecksetzen() { state.config.dashLayout = null; saveData(); renderPage(); }
function dashAnwenden() {
  const l = dashLayout();
  [['.dash-kacheln', 'data-kachel', 'kacheln'], ['.dash-bloecke', 'data-block', 'bloecke']].forEach(([sel, attr, liste]) => {
    const box = document.querySelector(sel);
    if (!box) return;
    const elemente = [...box.children].filter(e => e.hasAttribute(attr));
    const map = new Map(elemente.map(e => [e.getAttribute(attr), e]));
    dashSortiert([...map.keys()], l[liste]).forEach(k => box.appendChild(map.get(k)));
    elemente.forEach(e => {
      const key = e.getAttribute(attr);
      const aus = l.aus.includes(key);
      if (!dashBearbeiten) {
        if (aus) e.style.display = 'none';
        const ziel = e.getAttribute('data-ziel');
        if (ziel) { e.style.cursor = 'pointer'; e.addEventListener('click', () => navigate(ziel)); }
        return;
      }
      e.draggable = true;
      e.classList.add('dash-edit');
      if (aus) e.classList.add('dash-aus');
      const knopf = document.createElement('button');
      knopf.type = 'button';
      knopf.className = 'dash-auge';
      knopf.textContent = aus ? '＋ Einblenden' : '✕ Ausblenden';
      knopf.addEventListener('click', () => {
        l.aus = aus ? l.aus.filter(k => k !== key) : l.aus.concat(key);
        saveData(); renderPage();
      });
      e.appendChild(knopf);
      e.addEventListener('dragstart', ev => { e.classList.add('dash-zieht'); ev.dataTransfer.effectAllowed = 'move'; ev.dataTransfer.setData('text/plain', key); });
      e.addEventListener('dragover', ev => {
        const gezogen = box.querySelector('.dash-zieht');
        if (!gezogen) return;
        ev.preventDefault();
        if (gezogen === e) return;
        const alle = [...box.children];
        box.insertBefore(gezogen, alle.indexOf(gezogen) < alle.indexOf(e) ? e.nextSibling : e);
      });
      e.addEventListener('drop', ev => ev.preventDefault());
      e.addEventListener('dragend', () => {
        e.classList.remove('dash-zieht');
        const jetzt = [...box.children].map(x => x.getAttribute(attr)).filter(Boolean);
        // Elemente, die es gerade nicht gibt (z. B. Konten eines anderen Jahres), behalten.
        l[liste] = jetzt.concat(l[liste].filter(k => !jetzt.includes(k)));
        saveData(); renderPage();
      });
    });
  });
}
window.dashAnpassenUmschalten = dashAnpassenUmschalten;
window.dashZuruecksetzen = dashZuruecksetzen;

function dashboard() {
  const f = monthFinancials(currentMonth);
  const prevMonth = (() => { const d = new Date(currentMonth + '-01'); d.setMonth(d.getMonth()-1); return d.toISOString().slice(0,7); })();
  const prev = monthFinancials(prevMonth);
  const trendIcon = (curr, prev) => curr > prev ? '<span class="kpi-trend up">↑ mehr</span>' : curr < prev ? '<span class="kpi-trend down">↓ weniger</span>' : '';

  const fixItems = fixkostenForMonth(currentMonth).sort((a,b) => fixkostBetrag(b, currentMonth) - fixkostBetrag(a, currentMonth));
  const totalFix = fixItems.reduce((s,f) => s + fixkostBetrag(f, currentMonth), 0) || 1;
  const timelineHtml = fixItems.map(f => {
    const _fb = fixkostBetrag(f, currentMonth);
    const pct = (_fb / totalFix) * 100;
    return `<div class="timeline-item">
      <span class="timeline-day" style="width:130px;text-align:left;font-size:11px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${f.name||''}">${f.name||'–'}</span>
      <div class="timeline-bar"><i style="width:${pct}%"></i></div>
      <span style="white-space:nowrap;font-size:11px">${fmtEur(_fb)} <span style="color:var(--muted)">· ${pct.toFixed(1)}%</span></span>
    </div>`;
  }).join('');

  const topAusgaben = [...state.ausgaben.filter(a => a.month === currentMonth && !a._korrektur)]
    .sort((a,b) => b.amount - a.amount).slice(0, 5);

  return `
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-bottom:8px;align-items:center">
      ${dashBearbeiten ? '<span style="font-size:12px;color:var(--muted);margin-right:auto">Ziehen zum Verschieben, ✕ zum Ausblenden.</span><button class="btn btn-ghost btn-sm" onclick="dashZuruecksetzen()">Zurücksetzen</button>' : ''}
      <button class="btn btn-ghost btn-sm" onclick="abgleichDialog()" title="Offene und gebuchte Zahlungen dieses Monats mit der Bank abgleichen">✅ Abgleich</button>
      <button class="btn ${dashBearbeiten ? 'btn-primary' : 'btn-ghost'} btn-sm" onclick="dashAnpassenUmschalten()">${dashBearbeiten ? '✓ Fertig' : '⚙ Anpassen'}</button>
    </div>
    <div class="kpi-grid dash-kacheln" style="grid-template-columns:repeat(auto-fit,minmax(180px,1fr))">
      <div class="kpi" data-kachel="einnahmen" data-ziel="einnahmen">
        <div class="kpi-label">Einnahmen</div>
        <div class="kpi-value positive">${fmtEur(f.totalIncome)}</div>
        <div class="kpi-sub"><span class="nowrap">Gehalt ${fmtEur(f.inc.gehalt)}</span> <span class="nowrap">+ NJ ${fmtEur(f.inc.nebenjob)}</span></div>
        ${trendIcon(f.totalIncome, prev.totalIncome)}
      </div>
      <div class="kpi" data-kachel="fixkosten" data-ziel="fixkosten">
        <div class="kpi-label">Fixkosten</div>
        <div class="kpi-value neutral">${fmtEur(f.fixTotal)}</div>
        <div class="kpi-sub">${fixItems.length} Posten</div>
      </div>
      <div class="kpi" data-kachel="einkaeufe" data-ziel="einkaeufe">
        <div class="kpi-label">Einkäufe</div>
        <div class="kpi-value neutral">${fmtEur(f.einkTotal)}</div>
        <div class="kpi-sub">${state.einkaeufe.filter(e=>e.month===currentMonth).length} Buchungen</div>
        ${trendIcon(f.einkTotal, prev.einkTotal)}
      </div>
      <div class="kpi" data-kachel="ausgaben" data-ziel="ausgaben">
        <div class="kpi-label">Ausgaben</div>
        <div class="kpi-value ${f.ausgTotal > 800 ? 'negative' : 'neutral'}">${fmtEur(f.ausgTotal)}</div>
        <div class="kpi-sub">${state.ausgaben.filter(a=>a.month===currentMonth && !a._korrektur).length} Buchungen</div>
        ${trendIcon(f.ausgTotal, prev.ausgTotal)}
      </div>
      ${getKonten().filter(k => k.cashflow).map(k => {
        const cfM = kontoCashflowMonat(k.id, currentMonth);
        const saldo = kontoSaldo(k.id);
        const ende = currentMonth === thisMonth() ? kontoSaldoPrognose(k.id, currentMonth) : saldo;
        return `<div class="kpi" data-kachel="konto:${k.id}" data-ziel="buchungen">
        <div class="kpi-label">${k.name}</div>
        <div class="kpi-value ${saldo >= 0 ? 'neutral' : 'negative'}">${fmtEur(saldo)}</div>
        ${ende !== saldo ? `<div class="kpi-sub">Monatsende ${fmtEur(ende)}</div>` : ''}
        ${+k.zinsSatz > 0 && currentMonth === thisMonth() ? `<div class="kpi-sub">Zinsen diesen Monat ca. ${fmtEur(zinsSchaetzung(k.id, currentMonth))}</div>` : ''}
        <div class="kpi-sub">Cashflow <span style="color:var(${cfM >= 0 ? '--green' : '--red'})">${cfM >= 0 ? '+' : ''}${fmtEur(cfM)}</span></div>
      </div>`; }).join('')}
      ${gemeinsamKonten().map(k => `<div class="kpi" data-kachel="gemeinsam:${k.id}" data-ziel="gemeinsam">
        <div class="kpi-label">👥 ${escapeHtml(k.name || 'Gemeinschaftskonto')}</div>
        <div class="kpi-value neutral">${fmtEur(gemeinsamSaldo(k, currentMonth))}</div>
        <div class="kpi-sub">gemeinsames Geld · nicht in deinem Vermögen</div>
      </div>`).join('')}
      <div class="kpi" data-kachel="gespart" data-ziel="sparen">
        <div class="kpi-label">💰 Gespart (Monat)</div>
        <div class="kpi-value positive">${fmtEur(sparenMonat(currentMonth))}</div>
        <div class="kpi-sub">Sparen-Fixkosten ${monthLabel(currentMonth)}</div>
      </div>
      ${dashZusatzKacheln()}
    </div>

    <div class="dash-bloecke">
    ${(() => {
      const z = getSparziel();
      if (!z.aktiv || z.summe <= 0) return '';
      const ist = sparenKumuliertBisMonat(currentMonth);
      const pct = Math.round((ist / z.summe) * 100);
      const erreicht = ist >= z.summe;
      const barPct = Math.min(100, pct);
      const rest = z.summe - ist;
      return `<div class="card dash-voll" data-block="sparziel">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;flex-wrap:wrap;gap:8px">
          <div style="display:flex;align-items:center;gap:10px">
            <span style="font-size:20px">🎯</span>
            <div>
              <div style="font-weight:700;font-size:15px">Sparziel ${getSelectedYear()}</div>
              <div style="font-size:12px;color:var(--muted)">Gespart bis ${monthLabel(currentMonth)}</div>
            </div>
          </div>
          <div style="text-align:right">
            <div style="font-size:18px;font-weight:700"><span class="${erreicht?'positive':''}">${fmtEur(ist)}</span> <span style="color:var(--muted);font-weight:500">/ ${fmtEur(z.summe)}</span></div>
            <div style="font-size:12px;color:${erreicht?'var(--green)':'var(--muted)'}">${erreicht ? '✓ Ziel erreicht! +' + fmtEur(ist - z.summe) : 'Noch ' + fmtEur(rest)}</div>
          </div>
        </div>
        <div style="height:12px;border-radius:7px;background:var(--surface-2);overflow:hidden">
          <div style="height:100%;width:${barPct}%;border-radius:7px;background:linear-gradient(90deg,var(--accent),var(--green));transition:width .4s ease"></div>
        </div>
        <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--muted);margin-top:6px">
          <span>${pct}% erreicht</span>
          <span>${erreicht ? 'übererfüllt um ' + (pct-100) + '%' : ''}</span>
        </div>
      </div>` ;
    })()}

      <div class="card dash-breit" data-block="diagramm">
        <div class="card-header" style="gap:8px">
          <button class="btn-icon" onclick="dashChartWechseln(-1)" title="Vorheriges Diagramm">‹</button>
          <h3 style="flex:1;text-align:center;min-width:0">${DASH_CHARTS[dashChartIdx()].titel}</h3>
          <button class="btn-icon" onclick="dashChartWechseln(1)" title="Nächstes Diagramm">›</button>
        </div>
        <div style="position:relative;max-height:260px;max-width:100%"><canvas id="catChart"></canvas></div>
        <div style="display:flex;justify-content:center;gap:6px;margin-top:8px">
          ${DASH_CHARTS.map((c,i) => `<button onclick="dashChartSetzen('${i}')" title="${c.titel}"
            style="width:7px;height:7px;padding:0;border-radius:50%;cursor:pointer;border:none;
            background:${i===dashChartIdx() ? 'var(--accent)' : 'var(--border)'}"></button>`).join('')}
        </div>
        <div id="catDrill">${dashDrilldownHtml()}</div>
      </div>
      <div class="card dash-schmal" data-block="kalender">
        <div class="card-header"><h3>Kostenkalender ${monthLabel(currentMonth)}</h3></div>
        <div class="timeline">${timelineHtml || '<div class="empty-state"><p>Keine Fixkosten</p></div>'}</div>
      </div>
      <div class="card dash-halb" data-block="top">
        <div class="card-header">
          <h3>Top Ausgaben</h3>
          <button class="btn btn-ghost btn-sm" onclick="navigate('ausgaben')">Alle →</button>
        </div>
        ${topAusgaben.length ? `<div class="table-wrap"><table>
          <thead><tr><th>Datum</th><th>Beschreibung</th><th>Kategorie</th><th style="text-align:right">Betrag</th></tr></thead>
          <tbody>${topAusgaben.map(a => `<tr>
            <td class="muted">${a.date}</td>
            <td>${a.desc}</td>
            <td><span class="badge badge-amber">${a.category}</span></td>
            <td class="amount negative">-${fmtEur(a.amount)}</td>
          </tr>`).join('')}</tbody>
        </table></div>` : '<div class="empty-state"><div class="empty-icon">✅</div><p>Keine Ausgaben diesen Monat</p></div>'}
      </div>
      <div class="card dash-halb" data-block="bilanz">
        <div class="card-header"><h3>Bilanz</h3></div>
        <div style="display:grid;gap:8px">
          ${[
            ['Einkäufe',fmtEur(f.einkTotal),'neutral'],
            ['Sonstige Ausgaben',fmtEur(f.ausgTotal),'neutral'],
            ['Fixkosten',fmtEur(f.fixTotal),'neutral'],
            ['Spesen-Saldo',(f.spesenSaldo>=0?'+':'')+fmtEur(f.spesenSaldo), f.spesenSaldo>=0?'positive':'negative'],
            ['Sonstige Einnahmen','+'+fmtEur(f.extraIncome),'positive'],
          ].map(([l,v,cls]) => `<div style="display:flex;justify-content:space-between;align-items:center;background:var(--surface);border-left:3px solid var(--accent);border-radius:6px;padding:9px 12px">
            <span style="font-size:12px;font-weight:600;color:var(--muted);text-transform:uppercase">${l}</span>
            <span style="font-weight:700;color:var(--${cls==='neutral'?'ink':cls==='positive'?'green':'red'})">${v}</span>
          </div>`).join('')}
        </div>
      </div>
    </div>`;
}

// ════════════════════════════════════════════════════════════════════════════
// DASHBOARD-DIAGRAMME (umschaltbar per Pfeil, Kategorie anklickbar)
// ════════════════════════════════════════════════════════════════════════════
const DASH_CHARTS = [
  { id:'kategorie', titel:'Ausgaben nach Kategorie', typ:'doughnut' },
  { id:'konto',     titel:'Ausgaben nach Konto',     typ:'doughnut' },
  { id:'verlauf',   titel:'Ausgaben im Jahresverlauf', typ:'bar' },
  { id:'einnahmen', titel:'Einnahmen vs. Ausgaben',  typ:'bar' },
  { id:'top',       titel:'Größte Einzelposten',     typ:'bar' },
];
function dashChartIdx() {
  const i = (state.config || {}).dashChart;
  return (Number.isInteger(i) && i >= 0 && i < DASH_CHARTS.length) ? i : 0;
}
function dashChartSetzen(i) {
  const n = parseInt(i, 10);
  if (!Number.isFinite(n)) return;
  if (!state.config) state.config = {};
  state.config.dashChart = ((n % DASH_CHARTS.length) + DASH_CHARTS.length) % DASH_CHARTS.length;
  state.config.dashDrill = null;   // Aufklappung beim Wechsel schließen
  saveData(); renderPage();
}
function dashChartWechseln(richtung) { dashChartSetzen(dashChartIdx() + richtung); }

// Buchungen des aktuellen Monats, einheitlich aufbereitet
function dashPosten() {
  const ausgaben  = (state.ausgaben||[]).filter(a => a.month === currentMonth && !a._korrektur);
  const einkaeufe = (state.einkaeufe||[]).filter(e => e.month === currentMonth);
  return [
    ...ausgaben.map(a  => ({ desc:a.desc||'—', cat:a.category||'Ohne Kategorie',
                             v:+a.amount||0, date:a.date||'', kontoId:a.kontoId||defaultKontoId() })),
    ...einkaeufe.map(e => ({ desc:e.desc||e.shop||'Einkauf', cat:'Einkauf Lebensmittel',
                             v:+e.amount||0, date:e.date||'', kontoId:e.kontoId||defaultKontoId() })),
  ];
}
// Liefert {labels, data, posten} je nach gewähltem Diagramm.
// 'posten' ordnet jedem Label seine Einzelbuchungen zu (für das Aufklappen).
function dashDaten(chartId) {
  const alle = dashPosten();
  if (chartId === 'konto') {
    const grp = {};
    alle.forEach(p => {
      const k = getKonten().find(x => x.id === p.kontoId);
      const name = k ? (k.name||'Konto') : 'Unbekanntes Konto';
      (grp[name] = grp[name] || []).push(p);
    });
    const labels = Object.keys(grp).sort((a,b) => summe(grp[b]) - summe(grp[a]));
    return { labels, data: labels.map(l => summe(grp[l])), posten: grp };
  }
  if (chartId === 'verlauf') {
    const grp = {};
    allMonths2026.forEach(m => { grp[monthLabel(m)] = []; });
    const jahr = [
      ...(state.ausgaben||[]).filter(a => !a._korrektur),
      ...(state.einkaeufe||[]),
    ];
    jahr.forEach(b => {
      const lbl = monthLabel(b.month);
      if (grp[lbl]) grp[lbl].push({ desc:b.desc||b.shop||'—', cat:b.category||'Einkauf',
                                    v:+b.amount||0, date:b.date||'' });
    });
    const labels = Object.keys(grp);
    return { labels, data: labels.map(l => summe(grp[l])), posten: grp };
  }
  if (chartId === 'einnahmen') {
    const f = monthFinancials(currentMonth);
    return {
      labels: ['Einnahmen','Ausgaben'],
      data: [f.totalIncome, f.totalExpenses],
      posten: { 'Ausgaben': alle, 'Einnahmen': [] },
      keinDrill: true,
    };
  }
  if (chartId === 'top') {
    const top = alle.slice().sort((a,b) => b.v - a.v).slice(0, 8);
    const grp = {};
    top.forEach(p => { grp[p.desc] = [p]; });
    return { labels: top.map(p => p.desc), data: top.map(p => p.v), posten: grp };
  }
  // Standard: nach Kategorie
  const grp = {};
  alle.forEach(p => { (grp[p.cat] = grp[p.cat] || []).push(p); });
  const labels = Object.keys(grp).sort((a,b) => summe(grp[b]) - summe(grp[a]));
  return { labels, data: labels.map(l => summe(grp[l])), posten: grp };
}
function summe(liste) { return (liste||[]).reduce((s,p) => s + (+p.v||0), 0); }
// HTML-Escaping für Freitext aus Buchungen (Beschreibungen, Kategorienamen).
// Ohne das würde ein '<' in einer Beschreibung das Markup zerlegen.
function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

// Farbpalette – nutzt die eingestellte Akzentfarbe als Ausgangspunkt
function dashFarben(n) {
  const css = getComputedStyle(document.documentElement);
  const a  = (css.getPropertyValue('--accent')  || '#0EA5E9').trim();
  const a2 = (css.getPropertyValue('--accent2') || '#22D3EE').trim();
  const basis = [a, a2, '#8B5CF6', '#F59E0B', '#EF4444', '#22C55E', '#EC4899', '#14B8A6', '#F97316', '#6366F1'];
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = basis[i % basis.length];
    // ab dem zweiten Durchlauf leicht abdunkeln, damit Farben unterscheidbar bleiben
    out.push(i < basis.length ? f : farbeDunkler(f, 0.22));
  }
  return out;
}

// ── Aufklappbare Einzelposten unter dem Diagramm ───────────────────────────
function dashDrilldownHtml() {
  try {
    const sel = (state.config || {}).dashDrill;
    if (!sel) return '';
    const chart = DASH_CHARTS[dashChartIdx()];
    const { posten } = dashDaten(chart.id);
    const liste = (posten && posten[sel]) || [];
    if (!liste.length) return '';
    const ges = summe(liste);
    const zeilen = liste.slice().sort((a,b) => b.v - a.v).map(p => `
      <tr>
        <td class="muted" style="white-space:nowrap">${escapeHtml(p.date) || '—'}</td>
        <td>${escapeHtml(p.desc)}</td>
        <td class="amount negative" style="text-align:right;white-space:nowrap">${fmtEur(p.v)}</td>
      </tr>`).join('');
    return `
      <div style="margin-top:12px;padding-top:12px;border-top:1px solid var(--border)">
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px">
          <strong style="font-size:13px">${escapeHtml(sel)}</strong>
          <span class="badge badge-muted">${liste.length} Posten</span>
          <span style="flex:1"></span>
          <strong style="font-size:13px">${fmtEur(ges)}</strong>
          <button class="btn-icon" onclick="dashDrillSchliessen()" title="Schließen">×</button>
        </div>
        <div class="table-wrap" style="max-height:230px;overflow-y:auto">
          <table><tbody>${zeilen}</tbody></table>
        </div>
      </div>`;
  } catch (e) {
    // Ein Fehler hier darf niemals das gesamte Dashboard leer lassen.
    console.error('Drilldown:', e);
    return '';
  }
}
function dashDrillOeffnen(label) {
  if (!state.config) state.config = {};
  state.config.dashDrill = (state.config.dashDrill === label) ? null : label;
  saveData(); renderPage();
}
function dashDrillSchliessen() {
  if (!state.config) state.config = {};
  state.config.dashDrill = null;
  saveData(); renderPage();
}

function renderCharts() {
  try {
    renderDashChart();
  } catch (e) {
    console.error('Dashboard-Diagramm:', e);
  }
}
function renderDashChart() {
  const ctx = el('catChart');
  if (!ctx || typeof Chart === 'undefined') return;
  const chart = DASH_CHARTS[dashChartIdx()];
  const { labels, data, keinDrill } = dashDaten(chart.id);
  if (!labels.length) return;

  const css = getComputedStyle(document.documentElement);
  const textCol = (css.getPropertyValue('--text')    || '#e5e7eb').trim();
  const gridCol = (css.getPropertyValue('--border')  || '#334155').trim();
  const flaeche = (css.getPropertyValue('--surface') || '#1E293B').trim();
  const farben = dashFarben(labels.length);
  const sel = (state.config || {}).dashDrill;

  // Ausgewähltes Segment hervorheben, übrige leicht zurücknehmen
  const bg = labels.map((l,i) => (sel && l !== sel) ? farben[i] + '55' : farben[i]);

  const beiKlick = (evt, elems) => {
    if (keinDrill || !elems || !elems.length) return;
    dashDrillOeffnen(labels[elems[0].index]);
  };

  const gemeinsam = {
    responsive: true,
    maintainAspectRatio: true,
    onClick: beiKlick,
    onHover: (e, els) => { e.native.target.style.cursor = (!keinDrill && els.length) ? 'pointer' : 'default'; },
  };

  if (chart.typ === 'doughnut') {
    chartInstances.cat = new Chart(ctx, {
      type: 'doughnut',
      data: { labels, datasets: [{ data, backgroundColor: bg, borderWidth: 2, borderColor: flaeche }] },
      options: { ...gemeinsam, aspectRatio: 1.8,
        plugins: {
          legend: { position:'right', onClick: (e, item) => { if (!keinDrill) dashDrillOeffnen(labels[item.index]); },
                    labels: { color:textCol, font:{size:11,family:'Inter'}, boxWidth:12, padding:10 } },
          tooltip: { callbacks: { label: (c) => ' ' + fmtEur(c.parsed)
                     + (keinDrill ? '' : '  (klicken für Details)') } },
        } },
    });
  } else {
    chartInstances.cat = new Chart(ctx, {
      type: 'bar',
      data: { labels, datasets: [{ data, backgroundColor: bg, borderRadius: 5, borderWidth: 0 }] },
      options: { ...gemeinsam, aspectRatio: 1.9,
        plugins: {
          legend: { display: false },
          tooltip: { callbacks: { label: (c) => ' ' + fmtEur(c.parsed.y)
                     + (keinDrill ? '' : '  (klicken für Details)') } },
        },
        scales: {
          x: { ticks:{ color:textCol, font:{size:10}, maxRotation:45, minRotation:0 }, grid:{ display:false } },
          y: { ticks:{ color:textCol, font:{size:10}, callback:(v)=>fmt(v) }, grid:{ color: gridCol + '55' }, beginAtZero:true },
        } },
    });
  }
}

// ── PAGE: JAHRESÜBERSICHT ─────────────────────────────────────────────────
function jahresuebersicht() {
  // Cumulative saldo calculation in single pass - guaranteed correct
  const seen = new Set();
  const months = allMonths2026.filter(m => { if(seen.has(m)) return false; seen.add(m); return true; });
  let runningSaldo = +(getYearData().startBalance) || 0;
  const rows = months.map(m => {
    const f = monthFinancials(m, false); // false = no recursive vormonat lookup
    f.vormonatSaldo = runningSaldo;
    f.endsaldo = Math.round((runningSaldo + f.cashflow) * 100) / 100;
    runningSaldo = f.endsaldo;
    const inc = state.incomeByMonth[m] || {};
    return { m, f, inc };
  });
  const totals = rows.reduce((acc, {f,inc}) => {
    acc.gehalt += inc.gehalt||0; acc.nebenjob += inc.nebenjob||0;
    acc.fix += f.fixTotal; acc.eink += f.einkTotal; acc.ausg += f.ausgTotal;
    acc.extra += f.extraIncome; acc.spesen += f.spesenSaldo; acc.cf += f.cashflow;
    return acc;
  }, { gehalt:0, nebenjob:0, fix:0, eink:0, ausg:0, extra:0, spesen:0, cf:0 });

  const colClass = (v) => v >= 0 ? 'positive' : 'negative';

  return `
    <div class="card">
      <div class="card-header"><h3>Jahresübersicht ${getSelectedYear()}</h3><span class="badge badge-muted">Startgeld: ${fmtEur(getYearData().startBalance)}</span> ${getKonten().filter(k=>!k.cashflow).map(k=>`<span class="badge badge-amber" title="Reserve-Konto: Startwert + Bewegungen">${k.name}: ${fmtEur(kontoSaldo(k.id))}</span>`).join(' ')}</div>
      <div class="table-wrap">
        <table class="year-table">
          <thead><tr>
            <th>Monat</th><th style="text-align:right">Gehalt</th><th style="text-align:right">Nebenjob</th>
            <th style="text-align:right">Fixkosten</th><th style="text-align:right">Einkäufe</th>
            <th style="text-align:right">Ausgaben</th><th style="text-align:right">Spesen</th>
            <th style="text-align:right">Sonstige Einnahmen</th><th style="text-align:right">Cashflow</th>
            <th style="text-align:right">Kontostand</th>
          </tr></thead>
          <tbody>
            ${rows.map(({m,f,inc}) => `<tr class="${m===currentMonth?'highlight':''}">
              <td><strong>${monthLabel(m)}</strong></td>
              <td class="amount">${fmtEur(inc.gehalt||0)}</td>
              <td class="amount">${fmtEur(inc.nebenjob||0)}</td>
              <td class="amount">${fmtEur(f.fixTotal)}</td>
              <td class="amount">${fmtEur(f.einkTotal)}</td>
              <td class="amount">${fmtEur(f.ausgTotal)}</td>
              <td class="amount ${colClass(f.spesenSaldo)}">${f.spesenSaldo!==0?(f.spesenSaldo>0?'+':'')+fmtEur(f.spesenSaldo):'–'}</td>
              <td class="amount positive">${f.extraIncome>0?'+'+fmtEur(f.extraIncome):'–'}</td>
              <td class="amount ${colClass(f.cashflow)}">${(f.cashflow>0?'+':'')+fmtEur(f.cashflow)}</td>
              <td class="amount ${colClass(f.endsaldo)}">${fmtEur(f.endsaldo)}</td>
            </tr>`).join('')}
          </tbody>
          <tfoot><tr class="total-row">
            <td><strong>Gesamt</strong></td>
            <td class="amount"><strong>${fmtEur(totals.gehalt)}</strong></td>
            <td class="amount"><strong>${fmtEur(totals.nebenjob)}</strong></td>
            <td class="amount"><strong>${fmtEur(totals.fix)}</strong></td>
            <td class="amount"><strong>${fmtEur(totals.eink)}</strong></td>
            <td class="amount"><strong>${fmtEur(totals.ausg)}</strong></td>
            <td class="amount ${colClass(totals.spesen)}"><strong>${(totals.spesen>0?'+':'')+fmtEur(totals.spesen)}</strong></td>
            <td class="amount positive"><strong>+${fmtEur(totals.extra)}</strong></td>
            <td class="amount ${colClass(totals.cf)}"><strong>${(totals.cf>0?'+':'')+fmtEur(totals.cf)}</strong></td>
            <td class="amount ${colClass((rows[rows.length-1]||{}).f?.endsaldo||0)}"><strong>${fmtEur((rows[rows.length-1]||{}).f?.endsaldo||0)}</strong></td>
          </tr></tfoot>
        </table>
      </div>
    </div>
    ${jahresChartHtml()}`;
}

// ── Jahresübersicht: umschaltbare Diagramme mit Vorjahresvergleich ────────
const JAHRES_CHARTS = [
  { id:'cashflow',  titel:'Monatlicher Cashflow' },
  { id:'einaus',    titel:'Einnahmen vs. Ausgaben' },
  { id:'kumuliert', titel:'Vermögensverlauf (kumuliert)' },
  { id:'kategorie', titel:'Ausgaben nach Kategorie' },
  { id:'sparen',    titel:'Sparleistung je Monat' },
];
function jahresChartIdx() {
  const i = (state.config || {}).jahresChart;
  return (Number.isInteger(i) && i >= 0 && i < JAHRES_CHARTS.length) ? i : 0;
}
function jahresChartSetzen(i) {
  const n = parseInt(i, 10);
  if (!Number.isFinite(n)) return;
  if (!state.config) state.config = {};
  state.config.jahresChart = ((n % JAHRES_CHARTS.length) + JAHRES_CHARTS.length) % JAHRES_CHARTS.length;
  saveData(); renderPage();
}
function jahresChartWechseln(r) { jahresChartSetzen(jahresChartIdx() + r); }
function jahresVergleichToggle(jahr) {
  if (!state.config) state.config = {};
  const v = state.config.jahresVergleich || [];
  const i = v.indexOf(jahr);
  if (i >= 0) v.splice(i, 1); else v.push(jahr);
  state.config.jahresVergleich = v;
  saveData(); renderPage();
}

// Monatswerte eines beliebigen Jahres – ohne das aktive Jahr zu wechseln.
// monthFinancials() rechnet immer mit dem geladenen Jahr, deshalb hier
// eine eigene, bewusst einfache Berechnung aus den Rohdaten.
function jahresMonatswerte(jahr, art) {
  const yd = (state.years || {})[String(jahr)];
  if (!yd) return null;
  const def = (yd.konten && yd.konten[0]) ? yd.konten[0].id : null;
  const M = Array.from({length:12}, (_,i) => jahr + '-' + String(i+1).padStart(2,'0'));
  return M.map(m => {
    const inc = (yd.incomeByMonth || {})[m] || {};
    let ein = (+inc.gehalt||0) + (+inc.nebenjob||0);
    (yd.einnahmen||[]).forEach(x => { if (x.month === m && !x._korrektur) ein += (+x.amount||0); });
    let fix = 0;
    (yd.fixkosten||[]).forEach(f => {
      const von = f.start || (jahr + '-01'), bis = f.end || (jahr + '-12');
      if (m >= von && m <= bis) fix += fixkostBetrag(f, m);
    });
    let aus = fix;
    (yd.ausgaben||[]).forEach(x => { if (x.month === m && !x._korrektur) aus += (+x.amount||0); });
    (yd.einkaeufe||[]).forEach(x => { if (x.month === m) aus += (+x.amount||0); });
    let spar = 0;
    (yd.sparen||[]).forEach(x => {
      const sm = x.month || (x.date||'').slice(0,7);
      if (sm === m && zaehltAlsSparen(x)) spar += (+x.amount||0);
    });
    if (art === 'ein') return Math.round(ein*100)/100;
    if (art === 'aus') return Math.round(aus*100)/100;
    if (art === 'spar') return Math.round(spar*100)/100;
    return Math.round((ein - aus)*100)/100;   // cashflow
  });
}

function jahresChartHtml() {
  const c = JAHRES_CHARTS[jahresChartIdx()];
  const jetzt = String(getSelectedYear());
  const andere = Object.keys(state.years || {}).filter(y => y !== jetzt).sort().reverse();
  const gewaehlt = (state.config || {}).jahresVergleich || [];
  const vergleichbar = ['cashflow','einaus','kumuliert','sparen'].includes(c.id);
  return '<div class="card" style="margin-top:14px">' +
    '<div class="card-header" style="gap:8px">' +
      '<button class="btn-icon" onclick="jahresChartWechseln(-1)" title="Vorheriges Diagramm">‹</button>' +
      '<h3 style="flex:1;text-align:center;min-width:0">' + c.titel + ' ' + jetzt + '</h3>' +
      '<button class="btn-icon" onclick="jahresChartWechseln(1)" title="Nächstes Diagramm">›</button>' +
    '</div>' +
    (vergleichbar && andere.length ?
      '<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:10px">' +
        '<span style="font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase">Vergleich:</span>' +
        andere.map(y => '<label style="display:inline-flex;align-items:center;gap:5px;font-size:13px;cursor:pointer">' +
          '<input type="checkbox" ' + (gewaehlt.includes(y)?'checked':'') +
          ' onchange="jahresVergleichToggle(\'' + y + '\')" style="width:16px;height:16px;accent-color:var(--accent)"/>' +
          y + '</label>').join('') +
      '</div>' : '') +
    '<div style="position:relative;height:300px"><canvas id="jahresChart"></canvas></div>' +
    '<div style="display:flex;justify-content:center;gap:6px;margin-top:10px">' +
      JAHRES_CHARTS.map((x,i) => '<button onclick="jahresChartSetzen(\'' + i + '\')" title="' + x.titel + '" ' +
        'style="width:7px;height:7px;padding:0;border-radius:50%;cursor:pointer;border:none;background:' +
        (i===jahresChartIdx() ? 'var(--accent)' : 'var(--border)') + '"></button>').join('') +
    '</div>' +
  '</div>';
}

function renderJahresCharts() {
  const ctx = el('jahresChart');
  if (!ctx || typeof Chart === 'undefined') return;
  try {
    const c = JAHRES_CHARTS[jahresChartIdx()];
    const jetzt = String(getSelectedYear());
    const labels = allMonths2026.map(m => monthLabel(m).slice(0,3));
    const css = getComputedStyle(document.documentElement);
    const textCol = (css.getPropertyValue('--text') || '#e5e7eb').trim();
    const gridCol = (css.getPropertyValue('--border') || '#334155').trim();
    const accent  = (css.getPropertyValue('--accent') || '#0EA5E9').trim();
    const green   = (css.getPropertyValue('--green') || '#22C55E').trim();
    const red     = (css.getPropertyValue('--red') || '#EF4444').trim();
    const vergleich = ((state.config||{}).jahresVergleich || []).filter(y => (state.years||{})[y]);
    const farben = [accent, '#8B5CF6', '#F59E0B', '#EC4899', '#14B8A6'];
    const achse = {
      x: { ticks:{ color:textCol, font:{size:10} }, grid:{ display:false } },
      y: { ticks:{ color:textCol, font:{size:10}, callback:(v)=>fmt(v) }, grid:{ color: gridCol+'55' } },
    };
    const legende = { labels:{ color:textCol, font:{size:11}, boxWidth:12 } };
    let cfg = null;

    if (c.id === 'cashflow') {
      const cfs = allMonths2026.map(m => monthFinancials(m).cashflow);
      const ds = [{ label:'Cashflow ' + jetzt, data:cfs, type:'bar',
        backgroundColor: cfs.map(v => v>=0 ? green+'cc' : red+'cc'), borderRadius:4 }];
      vergleich.forEach((y,i) => {
        const d = jahresMonatswerte(y,'cf'); if (!d) return;
        ds.push({ label:'Cashflow '+y, data:d, type:'line', borderColor:farben[i%farben.length],
          backgroundColor:'transparent', borderWidth:2, pointRadius:3, tension:.25 });
      });
      cfg = { type:'bar', data:{ labels, datasets:ds },
        options:{ responsive:true, maintainAspectRatio:false,
          plugins:{ legend:legende, tooltip:{ callbacks:{ label:(x)=>' '+x.dataset.label+': '+fmtEur(x.parsed.y) } } },
          scales: achse } };

    } else if (c.id === 'einaus') {
      const inc = allMonths2026.map(m => monthFinancials(m).totalIncome);
      const exp = allMonths2026.map(m => monthFinancials(m).totalExpenses);
      const ds = [
        { label:'Einnahmen '+jetzt, data:inc, borderColor:green, backgroundColor:green+'1a', fill:true, tension:.3, borderWidth:2 },
        { label:'Ausgaben '+jetzt,  data:exp, borderColor:red,   backgroundColor:red+'12',  fill:true, tension:.3, borderWidth:2 },
      ];
      vergleich.forEach((y,i) => {
        const e = jahresMonatswerte(y,'ein'), a = jahresMonatswerte(y,'aus');
        if (!e) return;
        ds.push({ label:'Einnahmen '+y, data:e, borderColor:farben[i%farben.length],
          borderDash:[5,4], backgroundColor:'transparent', borderWidth:2, pointRadius:2, tension:.3 });
        ds.push({ label:'Ausgaben '+y, data:a, borderColor:farben[i%farben.length],
          borderDash:[2,3], backgroundColor:'transparent', borderWidth:1.5, pointRadius:2, tension:.3 });
      });
      cfg = { type:'line', data:{ labels, datasets:ds },
        options:{ responsive:true, maintainAspectRatio:false,
          plugins:{ legend:legende, tooltip:{ callbacks:{ label:(x)=>' '+x.dataset.label+': '+fmtEur(x.parsed.y) } } },
          scales: achse } };

    } else if (c.id === 'kumuliert') {
      const lauf = (arr, start) => { let s = start||0; return arr.map(v => (s += v)); };
      const cfs = allMonths2026.map(m => monthFinancials(m).cashflow);
      const ds = [{ label:'Verlauf '+jetzt, data:lauf(cfs, getYearData().startBalance||0),
        borderColor:accent, backgroundColor:accent+'1a', fill:true, tension:.25, borderWidth:2 }];
      vergleich.forEach((y,i) => {
        const d = jahresMonatswerte(y,'cf'); if (!d) return;
        const st = ((state.years||{})[y]||{}).startBalance || 0;
        ds.push({ label:'Verlauf '+y, data:lauf(d, st), borderColor:farben[i%farben.length],
          backgroundColor:'transparent', borderWidth:2, borderDash:[5,4], pointRadius:2, tension:.25 });
      });
      cfg = { type:'line', data:{ labels, datasets:ds },
        options:{ responsive:true, maintainAspectRatio:false,
          plugins:{ legend:legende, tooltip:{ callbacks:{ label:(x)=>' '+x.dataset.label+': '+fmtEur(x.parsed.y) } } },
          scales: achse } };

    } else if (c.id === 'sparen') {
      const eig = allMonths2026.map(m => {
        let s = 0;
        (state.sparen||[]).forEach(x => {
          const sm = x.month || (x.date||'').slice(0,7);
          if (sm === m && zaehltAlsSparen(x)) s += (+x.amount||0);
        });
        return Math.round(s*100)/100;
      });
      const ds = [{ label:'Sparen '+jetzt, data:eig, type:'bar', backgroundColor:accent+'cc', borderRadius:4 }];
      vergleich.forEach((y,i) => {
        const d = jahresMonatswerte(y,'spar'); if (!d) return;
        ds.push({ label:'Sparen '+y, data:d, type:'line', borderColor:farben[i%farben.length],
          backgroundColor:'transparent', borderWidth:2, pointRadius:3, tension:.25 });
      });
      cfg = { type:'bar', data:{ labels, datasets:ds },
        options:{ responsive:true, maintainAspectRatio:false,
          plugins:{ legend:legende, tooltip:{ callbacks:{ label:(x)=>' '+x.dataset.label+': '+fmtEur(x.parsed.y) } } },
          scales: achse } };

    } else if (c.id === 'kategorie') {
      const grp = {};
      (state.ausgaben||[]).forEach(a => { if (a._korrektur) return;
        grp[a.category||'Ohne Kategorie'] = (grp[a.category||'Ohne Kategorie']||0) + (+a.amount||0); });
      (state.einkaeufe||[]).forEach(e => {
        grp['Einkauf Lebensmittel'] = (grp['Einkauf Lebensmittel']||0) + (+e.amount||0); });
      const ks = Object.keys(grp).sort((a,b)=>grp[b]-grp[a]).slice(0,12);
      cfg = { type:'bar',
        data:{ labels:ks, datasets:[{ label:'Ausgaben '+jetzt, data:ks.map(k=>grp[k]),
          backgroundColor: ks.map((_,i)=>farben[i%farben.length]+'cc'), borderRadius:4 }] },
        options:{ indexAxis:'y', responsive:true, maintainAspectRatio:false,
          plugins:{ legend:{display:false}, tooltip:{ callbacks:{ label:(x)=>' '+fmtEur(x.parsed.x) } } },
          scales:{ x:{ ticks:{ color:textCol, font:{size:10}, callback:(v)=>fmt(v) }, grid:{ color:gridCol+'55' } },
                   y:{ ticks:{ color:textCol, font:{size:10} }, grid:{ display:false } } } } };
    }
    if (cfg) chartInstances.jahres = new Chart(ctx, cfg);
  } catch (e) { console.error('Jahres-Diagramm:', e); }
}

// ── PAGE: BUCHUNGEN ───────────────────────────────────────────────────────
// ── PAGE: GLOBALE SUCHE ───────────────────────────────────────────────────
// Durchsucht alle Buchungsarten über das ganze ausgewählte Jahr mit
// Text-, Typ-, Konto- und Betragsfilter.
let sucheFilter = { text: '', typ: 'alle', konto: 'alle', min: '', max: '', vonM: '', bisM: '' };

function alleBuchungen() {
  const def = defaultKontoId();
  const out = [];
  (state.einkaeufe||[]).forEach(e => out.push({ art:'Einkauf', cls:'badge-blue', sign:-1,
    date:e.date, month:e.month, text:e.store||'', kat:'Einkauf', konto:e.kontoId||def, amount:+e.amount||0, ref:e }));
  (state.ausgaben||[]).forEach(a => { if (a._korrektur) return; out.push({ art:'Ausgabe', cls:'badge-amber', sign:-1,
    date:a.date, month:a.month, text:a.desc||'', kat:a.category||'', konto:a.kontoId||def, amount:+a.amount||0, ref:a }); });
  (state.einnahmen||[]).forEach(e => { if (e._korrektur) return; out.push({ art:'Einnahme', cls:'badge-green', sign:1,
    date:e.date, month:e.month, text:e.source||'', kat:e.type||'', konto:e.kontoId||def, amount:+e.amount||0, ref:e }); });
  (state.umbuchungen||[]).forEach(u => out.push({ art:'Umbuchung', cls:'badge-muted', sign:0,
    date:u.date, month:u.month||(u.date||'').slice(0,7), text:(u.note||'')+' ('+kontoName(u.vonKonto)+'→'+kontoName(u.nachKonto)+')',
    kat:'Transfer', konto:u.vonKonto, amount:+u.amount||0, ref:u }));
  (state.sparen||[]).forEach(s => out.push({ art:'Sparen', cls:'badge-green', sign:0,
    date:s.date, month:s.month||(s.date||'').slice(0,7), text:(s.kategorie||'Sparen')+(s.anbieter?(' · '+s.anbieter):''),
    kat:'Sparen', konto:s.kontoId||def, amount:+s.amount||0, ref:s }));
  return out;
}

function suche() {
  const f = sucheFilter;
  const konten = getKonten();
  const txt = (f.text||'').trim().toLowerCase();
  let rows = alleBuchungen().filter(b => {
    if (f.typ !== 'alle' && b.art !== f.typ) return false;
    if (f.konto !== 'alle' && b.konto !== f.konto) return false;
    if (f.vonM && (b.month||'') < f.vonM) return false;
    if (f.bisM && (b.month||'') > f.bisM) return false;
    if (f.min !== '' && b.amount < +f.min) return false;
    if (f.max !== '' && b.amount > +f.max) return false;
    if (txt) {
      const hay = (b.text + ' ' + b.kat + ' ' + b.art).toLowerCase();
      if (!hay.includes(txt)) return false;
    }
    return true;
  }).sort((a,b) => (b.date||'').localeCompare(a.date||''));

  const summe = rows.reduce((s,b) => s + b.sign * b.amount, 0);
  const anzahl = rows.length;
  const opt = (val, label, cur) => '<option value="'+val+'"'+(cur===val?' selected':'')+'>'+label+'</option>';

  return `${lockBanner()}
    <div class="card">
    <div class="card-header"><h3>🔍 Suche – ${getSelectedYear()}</h3>
      <span class="badge badge-muted">${anzahl} Treffer · Netto ${fmtEur(summe)}</span>
    </div>
    <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:14px">
      <label class="field" style="grid-column:1/-1">Suchbegriff
        <input type="text" id="su_text" value="${(f.text||'').replace(/"/g,'&quot;')}" placeholder="Beschreibung, Kategorie…" oninput="updateSuche('text',this.value)" />
      </label>
      <label class="field">Typ
        <select onchange="updateSuche('typ',this.value)">
          ${opt('alle','Alle Typen',f.typ)}${opt('Einkauf','Einkauf',f.typ)}${opt('Ausgabe','Ausgabe',f.typ)}${opt('Einnahme','Einnahme',f.typ)}${opt('Umbuchung','Umbuchung',f.typ)}${opt('Sparen','Sparen',f.typ)}
        </select>
      </label>
      <label class="field">Konto
        <select onchange="updateSuche('konto',this.value)">
          ${opt('alle','Alle Konten',f.konto)}${konten.map(k => opt(k.id, k.name||'Konto', f.konto)).join('')}
        </select>
      </label>
      <label class="field">Von Monat
        <input type="month" value="${f.vonM||''}" onchange="updateSuche('vonM',this.value)" />
      </label>
      <label class="field">Bis Monat
        <input type="month" value="${f.bisM||''}" onchange="updateSuche('bisM',this.value)" />
      </label>
      <label class="field">Betrag min
        <input type="number" step="0.01" value="${f.min}" placeholder="0" onchange="updateSuche('min',this.value)" />
      </label>
      <label class="field">Betrag max
        <input type="number" step="0.01" value="${f.max}" placeholder="∞" onchange="updateSuche('max',this.value)" />
      </label>
      <label class="field" style="align-self:end">
        <button class="btn btn-ghost btn-sm" onclick="resetSuche()">↺ Filter zurücksetzen</button>
      </label>
    </div>
    ${rows.length ? `<div class="table-wrap"><table>
      <thead><tr><th>Datum</th><th>Beschreibung</th><th>Typ</th><th>Kategorie</th><th>Konto</th><th style="text-align:right">Betrag</th></tr></thead>
      <tbody>${rows.map(b => `<tr>
        <td class="muted">${datumDE(b.date)}</td>
        <td>${(b.text||'–')}</td>
        <td><span class="badge ${b.cls}">${b.art}</span></td>
        <td class="muted">${b.kat||'–'}</td>
        <td class="muted">${kontoName(b.konto)}</td>
        <td class="amount ${b.sign>0?'positive':(b.sign<0?'negative':'')}">${b.sign>0?'+':(b.sign<0?'-':'')}${fmtEur(b.amount)}</td>
      </tr>`).join('')}</tbody>
    </table></div>` : '<div class="empty-state" style="padding:24px"><div class="empty-icon">🔍</div><p>Keine Treffer. Passe die Filter an.</p></div>'}
  </div>`;
}

function updateSuche(field, val) {
  sucheFilter[field] = val;
  // Nur die Ergebnisliste neu rendern wäre ideal; hier reicht renderPage,
  // aber Fokus im Textfeld erhalten:
  const aktiv = document.activeElement;
  const istText = aktiv && aktiv.id === 'su_text';
  const pos = istText ? aktiv.selectionStart : null;
  renderPage();
  if (istText) { const t = document.getElementById('su_text'); if (t) { t.focus(); if (pos!=null) try{t.setSelectionRange(pos,pos);}catch{} } }
}
function resetSuche() {
  sucheFilter = { text: '', typ: 'alle', konto: 'alle', min: '', max: '', vonM: '', bisM: '' };
  renderPage();
}

function buchungen() {
  const eink = state.einkaeufe.filter(e => e.month === currentMonth);
  const ausg = state.ausgaben.filter(a => a.month === currentMonth && !a._korrektur);
  const einn = state.einnahmen.filter(e => e.month === currentMonth && !e._korrektur);
  const all = [
    ...eink.map(e => ({ ...e, type: 'Einkauf', badgeCls: 'badge-blue' })),
    ...ausg.map(a => ({ ...a, type: 'Ausgabe', badgeCls: 'badge-amber' })),
    ...einn.map(e => ({ ...e, type: 'Einnahme', badgeCls: 'badge-green' })),
  ].sort((a,b) => (a.date||'').localeCompare(b.date||''));

  return `${lockBanner()}
    <div class="card">
    <div class="card-header">
      <h3>Alle Buchungen – ${monthLabel(currentMonth)}</h3>
      <div class="actions">
        <button class="btn btn-ghost btn-sm" onclick="openQuickAdd('einkauf')">+ Einkauf</button>
        <button class="btn btn-ghost btn-sm" onclick="openQuickAdd('ausgabe')">+ Ausgabe</button>
        <button class="btn btn-ghost btn-sm" onclick="openQuickAdd('einnahme')">+ Einnahme</button>
      </div>
    </div>
    ${all.length ? `<div class="table-wrap"><table>
      <thead><tr><th>Datum</th><th>Beschreibung</th><th>Typ</th><th>Kategorie</th><th style="text-align:right">Betrag</th></tr></thead>
      <tbody>${all.map(b => `<tr>
        <td class="muted">${datumDE(b.date)}</td>
        <td>${b.desc||b.store||b.source||'–'}</td>
        <td><span class="badge ${b.badgeCls}">${b.type}</span></td>
        <td class="muted">${b.category||b.type||'–'}</td>
        <td class="amount ${b.type==='Einnahme'?'positive':'negative'}">${b.type==='Einnahme'?'+':'-'}${fmtEur(b.amount)}</td>
      </tr>`).join('')}</tbody>
    </table></div>` : '<div class="empty-state"><div class="empty-icon">📋</div><p>Noch keine Buchungen für diesen Monat</p></div>'}
  </div>`;
}

// ── PAGE: EINKÄUFE ────────────────────────────────────────────────────────
function einkaeufe() {
  const items = state.einkaeufe.filter(e => e.month === currentMonth).sort((a,b) => (a.date||'').localeCompare(b.date||''));
  const total = items.reduce((s,e) => s+e.amount, 0);
  const storeVorschlaege = (typeof SUPERMAERKTE !== 'undefined' ? SUPERMAERKTE.map(s => s.name) : []).concat(allYearsValues('einkaeufe','store'));
  return `${lockBanner()}
    ${teilOffenKarte()}
    ${datalistHtml('einkaufStoreList', storeVorschlaege)}
    <div class="card">
    <div class="card-header">
      <h3>Einkäufe – ${monthLabel(currentMonth)}</h3>
      <div class="actions">
        <span class="badge badge-blue">Gesamt: ${fmtEur(total)}</span>
        <button class="btn btn-ghost btn-sm" onclick="mergeSelected('einkaeufe')" title="Angehakte Einkäufe zu einer Sammel-Buchung zusammenfassen">Ausgewählte zusammenfassen</button>
        <button class="btn btn-primary btn-sm" onclick="openQuickAdd('einkauf')">+ Einkauf</button>
      </div>
    </div>
    <div class="table-wrap"><table>
      <thead><tr><th style="width:28px"></th><th>Datum</th><th>Händler / Beschreibung</th><th>Betrag</th><th>Konto</th><th></th></tr></thead>
      <tbody id="einkaufTable">
        ${items.map(e => einkaufRow(e)).join('')}

      </tbody>
    </table></div>
  </div>`;
}

function einkaufRow(e) {
  const _k = kontoById(e.kontoId || defaultKontoId());
  const _kn = _k ? _k.name : 'Konto';
  const _cf = _k ? _k.cashflow : true;
  const editor = (expandedRows[e.id] && e.positionen && e.positionen.length) ? posEditorRow('einkaeufe', e, 6) : '';
  return `<tr id="eink_${e.id}">
    <td style="text-align:center"><input type="checkbox" class="mergesel-einkaeufe" value="${e.id}" title="Zum Zusammenfassen auswählen"/></td>
    <td><input type="date" value="${e.date||''}" onchange="updateEinkauf('${e.id}','date',this.value)" style="width:145px" /></td>
    <td><input type="text" value="${(e.store||'').replace(/"/g,'&quot;')}" list="einkaufStoreList" onchange="updateEinkauf('${e.id}','store',this.value)" placeholder="Händler / Beschreibung…" /></td>
    ${amountCellPos('einkaeufe', e, 'updateEinkauf')}
    <td><button class="btn-icon" title="Konto: ${_kn} – klicken zum Ändern" onclick="pickEinkaufKonto('${e.id}')" style="width:auto;min-width:0;padding:0 8px;font-size:12px;white-space:nowrap;gap:4px">${_cf?'🏦':'📈'} ${_kn}</button></td>
    <td><button class="btn-icon danger" onclick="deleteEinkauf('${e.id}')">×</button></td>
  </tr>${editor}`;
}

function addEinkauf() {
  if (!requireUnlocked()) return;
  const e = { id: uid(), month: currentMonth, date: today(), store: '', amount: 0, kontoId: defaultKontoId() };
  state.einkaeufe.push(e);
  saveData(); updateBadges(); renderPage();
}

async function pickEinkaufKonto(id) {
  if (!requireUnlocked()) return;
  const e = state.einkaeufe.find(x => String(x.id) === String(id)); if (!e) return;
  const kid = await askKontoWahl({
    title: 'Einkauf – welches Konto?', icon: '🛒',
    message: (e.store||'Einkauf') + ' (' + fmtEur(+e.amount||0) + '):',
    kontoId: e.kontoId || defaultKontoId(),
  });
  if (kid) { e.kontoId = kid; saveData(); if (typeof updateBadges==='function') updateBadges(); renderPage();
    const k = kontoById(kid); if (k) showToast('Konto: ' + k.name, 'info'); }
}

function updateEinkauf(id, field, val) {
  if (!requireUnlocked()) return;
  const e = state.einkaeufe.find(x => String(x.id) === String(id));
  if (!e) return;
  if (field === 'amount' && e.anteil) { e.brutto = +val || 0; teilSync(e); saveData(); renderPage(); return; }
  e[field] = val; saveData();
}

function deleteEinkauf(id) {
  if (!requireUnlocked()) return;
  if (moveToTrash('einkaeufe', id, 'Einkauf')) { renderPage(); showToast('In Papierkorb verschoben','info'); }
}

function createRowEl(html) { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstChild; }

// ── PAGE: AUSGABEN ────────────────────────────────────────────────────────
function ausgaben() {
  const alle = state.ausgaben.filter(a => a.month === currentMonth).sort((a,b) => (a.date||'').localeCompare(b.date||''));
  const items = alle.filter(a => !a._korrektur);
  const korrekturen = alle.filter(a => a._korrektur);
  const total = items.reduce((s,a) => s+a.amount, 0);
  const catOpts = EXPENSE_CATS.map(c => `<option value="${c}">${c}</option>`).join('');
  return `${lockBanner()}
    ${teilOffenKarte()}
    ${datalistHtml('ausgabeDescList', allYearsValues('ausgaben','desc'))}
    <div class="card">
    <div class="card-header">
      <h3>Ausgaben – ${monthLabel(currentMonth)}</h3>
      <div class="actions">
        <span class="badge badge-amber">Gesamt: ${fmtEur(total)}</span>
        <button class="btn btn-ghost btn-sm" onclick="mergeSelected('ausgaben')" title="Angehakte Ausgaben zu einer Sammel-Buchung zusammenfassen">Ausgewählte zusammenfassen</button>
        <button class="btn btn-primary btn-sm" onclick="openQuickAdd('ausgabe')">+ Ausgabe</button>
      </div>
    </div>
    <div class="table-wrap"><table>
      <thead><tr><th style="width:28px"></th><th>Datum</th><th>Beschreibung</th><th>Kategorie</th><th>Betrag</th><th>Konto</th><th></th></tr></thead>
      <tbody id="ausgabeTable">
        ${items.map(a => ausgabeRow(a, catOpts)).join('')}

      </tbody>
    </table></div>
  </div>
  ${korrekturen.length ? `<div class="card" style="margin-top:14px">
    <div class="card-header"><h3>🎯 Kontostand-Abgleiche – ${monthLabel(currentMonth)}</h3></div>
    <p style="font-size:12px;color:var(--muted);margin:0 16px 12px">Korrektur-Buchungen zur Saldo-Angleichung. Zählen NICHT zum Cashflow oder zu den Ausgaben.</p>
    <div class="table-wrap"><table>
      <thead><tr><th>Datum</th><th>Beschreibung</th><th>Betrag</th><th>Konto</th><th></th></tr></thead>
      <tbody>
        ${korrekturen.map(a => { const _k=kontoById(a.kontoId||defaultKontoId()); const _n=_k?_k.name:'Konto';
          return `<tr><td>${datumDE(a.date)}</td><td>${a.desc||'Kontostand-Abgleich'}</td><td style="text-align:right">−${fmtEur(a.amount)}</td><td>${_n}</td><td><button class="btn-icon danger" onclick="deleteAusgabe('${a.id}')" title="Korrektur löschen">×</button></td></tr>`;
        }).join('')}
      </tbody>
    </table></div>
  </div>` : ''}`;
}

function ausgabeRow(a, catOpts) {
  if (!catOpts) catOpts = EXPENSE_CATS.map(c => `<option value="${c}" ${c===a.category?'selected':''}>${c}</option>`).join('');
  const _k = kontoById(a.kontoId || defaultKontoId());
  const _kLabel = _k ? _k.name : 'Konto';
  const _kCf = _k ? _k.cashflow : true;
  const editor = (expandedRows[a.id] && a.positionen && a.positionen.length) ? posEditorRow('ausgaben', a, 7) : '';
  return `<tr id="ausg_${a.id}">
    <td style="text-align:center"><input type="checkbox" class="mergesel-ausgaben" value="${a.id}" title="Zum Zusammenfassen auswählen"/></td>
    <td><input type="date" value="${a.date||''}" onchange="updateAusgabe('${a.id}','date',this.value)" style="width:145px" /></td>
    <td><input type="text" value="${(a.desc||'').replace(/"/g,'&quot;')}" list="ausgabeDescList" onchange="updateAusgabe('${a.id}','desc',this.value)" placeholder="Beschreibung…" /></td>
    <td><select onchange="updateAusgabe('${a.id}','category',this.value)">${EXPENSE_CATS.map(c=>`<option value="${c}" ${c===a.category?'selected':''}>${c}</option>`).join('')}</select></td>
    ${amountCellPos('ausgaben', a, 'updateAusgabe')}
    <td><button class="btn-icon" title="Konto: ${_kLabel}${_kCf?' (Cashflow)':' (Reserve)'} – klicken zum Ändern" onclick="pickAusgabeKonto('${a.id}')" style="width:auto;min-width:0;padding:0 8px;font-size:12px;white-space:nowrap;gap:4px">${_kCf?'🏦':'📈'} ${_kLabel}</button></td>
    <td><button class="btn-icon danger" onclick="deleteAusgabe('${a.id}')">×</button></td>
  </tr>${editor}`;
}

function addAusgabe() {
  if (!requireUnlocked()) return;
  const a = { id: uid(), month: currentMonth, date: today(), desc: '', category: 'Sonstige Ausgaben', amount: 0, kontoId: defaultKontoId() };
  state.ausgaben.push(a);
  saveData(); updateBadges(); renderPage();
}
function updateAusgabe(id, f, v) {
  if (!requireUnlocked()) return;
  const a = state.ausgaben.find(x=>String(x.id) === String(id));
  if (!a) return;
  if (f === 'amount' && a.anteil) { a.brutto = +v || 0; teilSync(a); saveData(); renderPage(); return; }
  a[f] = v; saveData();
  if (f === 'amount' && (+v) >= 100 && !a._kontoGefragt) {
    a._kontoGefragt = true; saveData();
    setTimeout(() => askAusgabeKonto(a), 50);
  }
}
function deleteAusgabe(id) {
  if (!requireUnlocked()) return;
  if (moveToTrash('ausgaben', id, 'Ausgabe')) { renderPage(); showToast('In Papierkorb verschoben','info'); }
}

// ── POSITIONEN / AUFTEILUNG (für Ausgaben & Einkäufe) ───────────────────────
// Eine Zeile kann optional in Unterpositionen (desc + Betrag) aufgeteilt werden.
// Solange positionen existieren, ist o.amount die (gesperrte) Summe der Positionen –
// dadurch bleiben Summen/Cashflow automatisch korrekt. Auf-/Zuklappen ist rein
// visuell (expandedRows, nicht persistiert; Standard = eingeklappt).
const expandedRows = {};
function posSum(o) { return (o.positionen || []).reduce((s, p) => s + (+p.amount || 0), 0); }
function syncPosAmount(o) { if (Array.isArray(o.positionen) && o.positionen.length) { o.amount = Math.round(posSum(o) * 100) / 100; teilSync(o); } }

// ── GETEILTE BUCHUNGEN („Erhalten") ─────────────────────────────────────────
// Ein Einkauf / eine Ausgabe kann mit jemandem geteilt werden: o.anteil =
// { betrag, von, offen, am }. Dann ist o.brutto der Bon-Betrag und o.amount
// IMMER der Betrag, der zählt (dein Anteil) – so rechnen Kontostand, Cashflow,
// Summen und Analyse ohne Sonderfall weiter. Solange der Anteil „offen" ist,
// zählt der volle Betrag; erst mit „erhalten" wird o.amount gekürzt.
function teilBrutto(o) {
  if (!o) return 0;
  if (Array.isArray(o.positionen) && o.positionen.length) return Math.round(posSum(o) * 100) / 100;
  return o.anteil && o.brutto != null ? (+o.brutto || 0) : (+o.amount || 0);
}
function teilSync(o) {
  if (!o) return;
  const a = o.anteil;
  if (!a || !(+a.betrag > 0)) {
    // Nicht (mehr) geteilt → wieder der volle Bon-Betrag
    if (Array.isArray(o.positionen) && o.positionen.length) o.amount = Math.round(posSum(o) * 100) / 100;
    else if (o.brutto != null) o.amount = +o.brutto || 0;
    delete o.brutto; delete o.anteil;
    return;
  }
  const brutto = Array.isArray(o.positionen) && o.positionen.length ? Math.round(posSum(o) * 100) / 100 : (o.brutto != null ? +o.brutto || 0 : +o.amount || 0);
  a.betrag = Math.round(Math.min(+a.betrag, brutto) * 100) / 100;
  o.brutto = brutto;
  o.amount = Math.round((brutto - (a.offen ? 0 : a.betrag)) * 100) / 100;
}
function teilOffeneListe() {
  const out = [];
  Object.keys(state.years || {}).forEach(yr => ['einkaeufe', 'ausgaben'].forEach(coll => (state.years[yr][coll] || []).forEach(o => {
    if (o && o.anteil && o.anteil.offen && +o.anteil.betrag > 0) out.push({ coll, o, yr });
  })));
  return out.sort((x, y) => (x.o.date || '').localeCompare(y.o.date || ''));
}
function teilLetzterName() {
  let best = null;
  ['einkaeufe', 'ausgaben'].forEach(coll => (state[coll] || []).forEach(o => {
    if (o && o.anteil && o.anteil.von && (!best || (o.date || '') > (best.date || ''))) best = { date: o.date, von: o.anteil.von };
  }));
  return best ? best.von : '';
}
function teilErhalten(coll, id, yr) {
  const anderesJahr = yr && state.years && state.years[yr] && String(yr) !== String(state.selectedYear);
  if (anderesJahr) { if (state.years[yr].status === 'closed') { showToast(yr + ' ist abgeschlossen', 'error'); return; } }
  else if (!requireUnlocked()) return;
  const o = anderesJahr ? (state.years[yr][coll] || []).find(x => String(x.id) === String(id)) : findPosItem(coll, id);
  if (!o || !o.anteil) return;
  o.anteil.offen = false; o.anteil.am = today();
  teilSync(o); saveData(); if (typeof updateBadges === 'function') updateBadges(); renderPage();
  showToast(fmtEur(+o.anteil.betrag) + ' erhalten' + (o.anteil.von ? ' von ' + o.anteil.von : ''), 'info');
  // Vorjahr geändert → Startstände des Folgejahres nachziehen
  if (anderesJahr && state.years[String(+yr + 1)]) jwStartstandPruefung(String(+yr + 1));
}
// Dialog: Anteil eintragen / ändern / entfernen
function teilDialog(coll, id) {
  if (!requireUnlocked()) return;
  const o = findPosItem(coll, id); if (!o) return;
  const brutto = teilBrutto(o);
  const a = o.anteil || {};
  const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.7);z-index:99999;display:flex;align-items:center;justify-content:center;padding:20px;backdrop-filter:blur(4px)';
  overlay.innerHTML =
    '<div style="background:var(--surface);color:var(--text);border:1px solid var(--border);border-radius:12px;max-width:440px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.5)">' +
      '<div style="padding:18px 22px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:12px">' +
        '<div style="font-size:26px;line-height:1">👥</div>' +
        '<h3 style="margin:0;font-size:16px;font-weight:600">Geteilt – Anteil erhalten</h3>' +
      '</div>' +
      '<div style="padding:18px 22px;font-size:14px;line-height:1.5">' +
        '<p style="margin:0 0 12px;color:var(--muted)">' + esc(o.store || o.desc || 'Buchung') + ' · Bon-Betrag <strong style="color:var(--text)">' + fmtEur(brutto) + '</strong></p>' +
        '<label style="display:block;font-size:12px;color:var(--muted);margin-bottom:4px">Von wem?</label>' +
        '<input type="text" id="teilVon" value="' + esc(a.von != null ? a.von : teilLetzterName()) + '" placeholder="z. B. Partner" style="width:100%;margin-bottom:12px"/>' +
        '<label style="display:block;font-size:12px;color:var(--muted);margin-bottom:4px">Betrag, den du bekommst</label>' +
        '<div style="display:flex;gap:8px;align-items:center;margin-bottom:12px">' +
          '<input type="number" id="teilBetrag" step="0.01" min="0" value="' + (+a.betrag > 0 ? (+a.betrag).toFixed(2) : '') + '" style="width:120px;text-align:right"/> ' + currencySymbol() +
          '<button class="btn btn-ghost btn-sm" id="teilHalb" type="button" title="Genau die Hälfte eintragen">½ = ' + fmtEur(Math.round(brutto * 50) / 100) + '</button>' +
        '</div>' +
        '<label style="display:flex;gap:8px;align-items:center;cursor:pointer;margin-bottom:6px"><input type="checkbox" id="teilOffen" ' + (a.offen || !o.anteil ? 'checked' : '') + '/> noch offen (Geld noch nicht bekommen)</label>' +
        '<div id="teilVorschau" style="margin-top:12px;padding:10px 12px;border-radius:8px;background:var(--surface-2);font-size:13px"></div>' +
      '</div>' +
      '<div style="padding:14px 22px;border-top:1px solid var(--border);display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap">' +
        (o.anteil ? '<button class="btn btn-ghost btn-sm" id="teilEntfernen" style="margin-right:auto">Nicht mehr geteilt</button>' : '') +
        '<button class="btn btn-ghost btn-sm" id="teilAbbrechen">Abbrechen</button>' +
        '<button class="btn btn-primary btn-sm" id="teilSpeichern">Speichern</button>' +
      '</div>' +
    '</div>';
  document.body.appendChild(overlay);
  const $ = sel => overlay.querySelector(sel);
  const vorschau = () => {
    const b = Math.min(Math.max(+$('#teilBetrag').value || 0, 0), brutto);
    const offen = $('#teilOffen').checked;
    $('#teilVorschau').innerHTML = b > 0
      ? (offen ? 'Zählt vorerst voll mit <strong>' + fmtEur(brutto) + '</strong>. Sobald du „✓ erhalten" klickst: <strong>' + fmtEur(brutto - b) + '</strong> (dein Anteil).'
               : 'Zählt mit <strong>' + fmtEur(brutto - b) + '</strong> (dein Anteil) – ' + fmtEur(brutto) + ' − ' + fmtEur(b) + ' erhalten.')
      : 'Betrag eingeben oder ½ wählen.';
  };
  const zu = () => overlay.remove();
  $('#teilBetrag').addEventListener('input', vorschau);
  $('#teilOffen').addEventListener('change', vorschau);
  $('#teilHalb').addEventListener('click', () => { $('#teilBetrag').value = (Math.round(brutto * 50) / 100).toFixed(2); vorschau(); });
  $('#teilAbbrechen').addEventListener('click', zu);
  overlay.addEventListener('click', ev => { if (ev.target === overlay) zu(); });
  if ($('#teilEntfernen')) $('#teilEntfernen').addEventListener('click', () => {
    o.anteil = null; teilSync(o); saveData(); if (typeof updateBadges === 'function') updateBadges(); zu(); renderPage();
    showToast('Nicht mehr geteilt – zählt wieder voll', 'info');
  });
  $('#teilSpeichern').addEventListener('click', () => {
    const b = Math.min(Math.max(+$('#teilBetrag').value || 0, 0), brutto);
    if (!(b > 0)) { $('#teilBetrag').focus(); return; }
    if (!o.anteil) o.brutto = brutto;
    const offen = $('#teilOffen').checked;
    o.anteil = { betrag: Math.round(b * 100) / 100, von: ($('#teilVon').value || '').trim(), offen, am: offen ? '' : (a.am || today()) };
    teilSync(o); saveData(); if (typeof updateBadges === 'function') updateBadges(); zu(); renderPage();
    showToast(offen ? fmtEur(b) + ' als offen vermerkt' : 'Dein Anteil: ' + fmtEur(o.amount), 'info');
  });
  vorschau();
  setTimeout(() => { const f = $('#teilBetrag'); if (f) f.focus(); }, 30);
}
// 👥-Knopf neben dem Betrag (öffnet den Dialog)
function teilKnopf(coll, o) {
  const aktiv = o.anteil && +o.anteil.betrag > 0;
  return ' <button class="btn-icon" title="' + (aktiv ? 'Geteilt – ändern' : 'Mit jemandem geteilt? Erhaltenen Betrag eintragen') + '" onclick="teilDialog(\'' + coll + '\',\'' + o.id + '\')" style="width:26px;height:26px;padding:0;font-size:13px;' + (aktiv ? 'background:var(--surface-2)' : 'opacity:.6') + '">👥</button>';
}
// Kleine Zeile unter dem Betrag (Status des Anteils)
function teilInfoHtml(coll, o) {
  const a = o.anteil;
  if (!a || !(+a.betrag > 0)) return '';
  const von = a.von ? ' ' + String(a.von).replace(/</g, '&lt;') : '';
  return a.offen
    ? '<div style="font-size:11px;margin-top:3px;white-space:nowrap"><span style="color:var(--warning,#d97706)">⏳ ' + fmtEur(+a.betrag) + von + ' offen</span> ' +
        '<button class="btn btn-ghost btn-sm" style="padding:1px 6px;font-size:11px" onclick="teilErhalten(\'' + coll + '\',\'' + o.id + '\')" title="Geld bekommen – Betrag kürzen">✓ erhalten</button></div>'
    : '<div style="font-size:11px;margin-top:3px;color:var(--muted);white-space:nowrap">− ' + fmtEur(+a.betrag) + von + ' = <strong style="color:var(--text)">' + fmtEur(+o.amount || 0) + '</strong> dein Anteil</div>';
}
// Karte „Noch offen" (alle offenen Anteile des Jahres) für Einkäufe/Ausgaben
function teilOffenKarte() {
  const liste = teilOffeneListe();
  if (!liste.length) return '';
  const summe = liste.reduce((s, x) => s + (+x.o.anteil.betrag || 0), 0);
  const nachName = {};
  liste.forEach(x => { const n = x.o.anteil.von || '–'; nachName[n] = (nachName[n] || 0) + (+x.o.anteil.betrag || 0); });
  return '<div class="card" style="margin-bottom:14px">' +
    '<div class="card-header"><h3>⏳ Geteilt – noch offen</h3><div class="actions"><span class="badge badge-amber">' + fmtEur(summe) + '</span></div></div>' +
    '<p style="font-size:12px;color:var(--muted);margin:0 16px 8px">' + Object.keys(nachName).map(n => (n === '–' ? 'ohne Namen' : n.replace(/</g, '&lt;')) + ': <strong>' + fmtEur(nachName[n]) + '</strong>').join(' · ') +
      ' – zählt voll, bis du „✓ erhalten" klickst.</p>' +
    '<div class="table-wrap"><table><tbody>' + liste.map(x => '<tr>' +
      '<td class="muted" style="white-space:nowrap">' + (x.o.date || '') + '</td>' +
      '<td>' + (x.coll === 'einkaeufe' ? '🛒 ' : '💸 ') + String(x.o.store || x.o.desc || '').replace(/</g, '&lt;') + '</td>' +
      '<td class="muted">' + String(x.o.anteil.von || '').replace(/</g, '&lt;') + '</td>' +
      '<td style="text-align:right;white-space:nowrap">' + fmtEur(+x.o.anteil.betrag) + ' von ' + fmtEur(teilBrutto(x.o)) + '</td>' +
      '<td style="white-space:nowrap"><button class="btn btn-ghost btn-sm" onclick="teilErhalten(\'' + x.coll + '\',\'' + x.o.id + '\',\'' + x.yr + '\')">✓ erhalten</button></td>' +
    '</tr>').join('') + '</tbody></table></div></div>';
}
function findPosItem(coll, id) { return (state[coll] || []).find(x => String(x.id) === String(id)); }
function togglePos(coll, id) { expandedRows[id] = !expandedRows[id]; renderPage(); }
function splitStart(coll, id) {
  if (!requireUnlocked()) return;
  const o = findPosItem(coll, id); if (!o) return;
  const label = (o.desc || o.store || '').trim();
  o.positionen = [{ desc: label || 'Position 1', amount: teilBrutto(o) }];
  syncPosAmount(o); expandedRows[id] = true; saveData(); renderPage();
}
function addPosition(coll, id) {
  if (!requireUnlocked()) return;
  const o = findPosItem(coll, id); if (!o) return;
  o.positionen = o.positionen || [];
  o.positionen.push({ desc: '', amount: 0 });
  syncPosAmount(o); expandedRows[id] = true; saveData(); renderPage();
}
function updatePosition(coll, id, idx, field, val) {
  if (!requireUnlocked()) return;
  const o = findPosItem(coll, id); if (!o || !o.positionen || !o.positionen[idx]) return;
  o.positionen[idx][field] = val; syncPosAmount(o); saveData();
  if (field === 'amount') renderPage();
}
function deletePosition(coll, id, idx) {
  if (!requireUnlocked()) return;
  const o = findPosItem(coll, id); if (!o || !o.positionen) return;
  o.positionen.splice(idx, 1);
  if (o.positionen.length) { syncPosAmount(o); }
  else { o.amount = Math.round(posSum(o) * 100) / 100; if (o.anteil) o.brutto = o.amount; delete o.positionen; expandedRows[id] = false; teilSync(o); }
  saveData(); renderPage();
}
function removeSplit(coll, id) {
  if (!requireUnlocked()) return;
  const o = findPosItem(coll, id); if (!o) return;
  o.amount = Math.round(posSum(o) * 100) / 100; if (o.anteil) o.brutto = o.amount; delete o.positionen; expandedRows[id] = false; teilSync(o);
  saveData(); renderPage();
}
// Baut die Betrag-Zelle: mit Positionen -> Summe + ▸/▾ Toggle; ohne -> Eingabe + ⊞
function amountCellPos(coll, o, updateFn) {
  const has = Array.isArray(o.positionen) && o.positionen.length > 0;
  if (has) {
    return '<td style="white-space:nowrap"><button class="btn-icon" onclick="togglePos(\'' + coll + '\',\'' + o.id + '\')" title="Positionen ein-/ausklappen" style="width:auto;min-width:0;padding:0 6px;font-size:12px;gap:5px">' +
      (expandedRows[o.id] ? '▾' : '▸') + ' <span style="font-weight:600">' + fmtEur(posSum(o)) + '</span> <span style="color:var(--muted);font-size:11px">(' + o.positionen.length + ')</span></button>' + teilKnopf(coll, o) + teilInfoHtml(coll, o) + '</td>';
  }
  return '<td style="white-space:nowrap"><input type="number" value="' + teilBrutto(o).toFixed(2) + '" onchange="' + updateFn + '(\'' + o.id + '\',\'amount\',+this.value)" step="0.01" style="width:90px;text-align:right"/> ' + currencySymbol() +
    ' <button class="btn-icon" title="In Positionen aufteilen" onclick="splitStart(\'' + coll + '\',\'' + o.id + '\')" style="width:26px;height:26px;padding:0;font-size:13px">⊞</button>' + teilKnopf(coll, o) + teilInfoHtml(coll, o) + '</td>';
}
// Baut die aufgeklappte Positionen-Editor-Zeile (colspan über die ganze Tabelle)
function posEditorRow(coll, o, colspan) {
  const rows = (o.positionen || []).map((p, idx) =>
    '<tr>' +
    '<td style="padding:3px 6px"><input type="date" value="' + (p.date || '') + '" onchange="updatePosition(\'' + coll + '\',\'' + o.id + '\',' + idx + ',\'date\',this.value)" style="width:135px" title="Datum (optional)"/></td>' +
    '<td style="padding:3px 6px"><input type="text" value="' + (p.desc || '').replace(/"/g, '&quot;') + '" onchange="updatePosition(\'' + coll + '\',\'' + o.id + '\',' + idx + ',\'desc\',this.value)" placeholder="Position…" style="width:220px"/></td>' +
    '<td style="padding:3px 6px;white-space:nowrap"><input type="number" value="' + (+p.amount || 0).toFixed(2) + '" step="0.01" onchange="updatePosition(\'' + coll + '\',\'' + o.id + '\',' + idx + ',\'amount\',+this.value)" style="width:90px;text-align:right"/> ' + currencySymbol() + '</td>' +
    '<td style="padding:3px 6px"><button class="btn-icon danger" onclick="deletePosition(\'' + coll + '\',\'' + o.id + '\',' + idx + ')" title="Position löschen">×</button></td>' +
    '</tr>').join('');
  return '<tr class="pos-editor"><td colspan="' + colspan + '" style="background:var(--surface);padding:6px 14px 10px 30px">' +
    '<div style="font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.05em;margin-bottom:6px">Positionen von „' + (o.desc || o.store || '').replace(/"/g, '&quot;') + '"</div>' +
    '<table style="width:auto;border:none"><tbody>' + rows + '</tbody></table>' +
    '<div style="margin-top:8px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">' +
      '<button class="btn btn-ghost btn-sm" onclick="addPosition(\'' + coll + '\',\'' + o.id + '\')">+ Position</button>' +
      '<span style="font-size:12px;color:var(--muted)">Summe: <strong>' + fmtEur(posSum(o)) + '</strong></span>' +
      '<button class="btn btn-ghost btn-sm" onclick="unmergeRow(\'' + coll + '\',\'' + o.id + '\')" style="margin-left:auto" title="Jede Position wird wieder eine eigene Buchung">Wieder trennen</button>' +
      '<button class="btn btn-ghost btn-sm" onclick="removeSplit(\'' + coll + '\',\'' + o.id + '\')" title="Positionen entfernen, Summe als eine Buchung behalten">Aufteilung entfernen</button>' +
    '</div>' +
  '</td></tr>';
}

// Sammel-Buchung wieder in einzelne Buchungen zerlegen (jede Position -> eigene Buchung)
function unmergeRow(coll, id) {
  if (!requireUnlocked()) return;
  const o = findPosItem(coll, id);
  if (!o || !Array.isArray(o.positionen) || !o.positionen.length) return;
  if (o.anteil) { showToast('Erst „Nicht mehr geteilt" wählen (👥), dann trennen', 'info'); return; }
  const arr = state[coll]; if (!arr) return;
  const idx = arr.findIndex(x => String(x.id) === String(o.id));
  if (idx === -1) return;
  const neu = o.positionen.map(p => {
    const e = {
      id: uid(),
      month: (p.date ? String(p.date).slice(0, 7) : (o.month || currentMonth)),
      date: p.date || o.date || today(),
      amount: +p.amount || 0,
      kontoId: p.kontoId || o.kontoId || defaultKontoId(),
    };
    if (coll === 'einkaeufe') { e.store = p.desc || o.store || o.desc || ''; }
    else { e.desc = p.desc || o.desc || ''; e.category = p.category || o.category || 'Sonstige Ausgaben'; }
    return e;
  });
  arr.splice(idx, 1, ...neu);
  delete expandedRows[id];
  saveData(); renderPage(); showToast(neu.length + ' Einzelbuchungen wiederhergestellt');
}

// Mehrere angehakte Buchungen zu einer Sammel-Buchung mit Positionen zusammenfassen
async function mergeSelected(coll) {
  if (!requireUnlocked()) return;
  const ids = Array.from(document.querySelectorAll('.mergesel-' + coll + ':checked')).map(b => b.value);
  if (ids.length < 2) { showToast('Mindestens zwei Buchungen anhaken', 'info'); return; }
  const arr = state[coll] || [];
  const idset = new Set(ids.map(String));
  const sel = arr.filter(x => idset.has(String(x.id)));
  if (sel.length < 2) { showToast('Auswahl nicht gefunden', 'error'); return; }
  if (sel.some(e => e.anteil && e.anteil.offen)) { showToast('Offene geteilte Buchungen erst auf „✓ erhalten" stellen', 'info'); return; }
  const nameOf = e => (coll === 'einkaeufe' ? (e.store || '') : (e.desc || '')).trim();
  const ddmm = d => (d && d.length >= 10) ? (d.slice(8, 10) + '.' + d.slice(5, 7) + '. ') : '';
  const preview = sel.map(e => '• ' + ddmm(e.date) + (nameOf(e) || '—') + ' – ' + fmtEur(+e.amount || 0)).join('<br>');
  const names = sel.map(nameOf).filter(Boolean);
  const allSame = names.length > 0 && names.every(n => n.toLowerCase() === names[0].toLowerCase());
  const defaultTitel = allSame ? names[0] : '';
  const titel = await uiPrompt({
    title: 'Zusammenfassen', icon: '🧾',
    message: 'Diese ' + sel.length + ' Buchungen zu einer Sammel-Buchung zusammenfassen (jede wird eine Position):<br><br>' + preview,
    value: defaultTitel, placeholder: 'Titel der Sammel-Buchung',
  });
  if (titel === null) return;
  const titelClean = (titel || '').trim() || defaultTitel || 'Sammelbuchung';
  const positionen = [];
  sel.forEach(e => {
    if (Array.isArray(e.positionen) && e.positionen.length) {
      e.positionen.forEach(p => positionen.push({
        date: p.date || e.date || '', desc: p.desc || nameOf(e) || '', amount: +p.amount || 0,
        category: p.category || e.category, kontoId: p.kontoId || e.kontoId,
      }));
    } else {
      positionen.push({ date: e.date || '', desc: nameOf(e) || '', amount: teilBrutto(e), category: e.category, kontoId: e.kontoId });
    }
  });
  const mode = vals => { const m = {}; let best = null, bc = 0; vals.filter(Boolean).forEach(v => { m[v] = (m[v] || 0) + 1; if (m[v] > bc) { bc = m[v]; best = v; } }); return best; };
  const konto = mode(sel.map(e => e.kontoId)) || defaultKontoId();
  const datum = sel.map(e => e.date || '').filter(Boolean).sort().pop() || today();
  const merged = { id: uid(), month: currentMonth, date: datum, kontoId: konto, positionen };
  if (coll === 'einkaeufe') merged.store = titelClean;
  else { merged.desc = titelClean; merged.category = mode(sel.map(e => e.category)) || 'Sonstige Ausgaben'; }
  const _geteilt = sel.filter(e => e.anteil && +e.anteil.betrag > 0);
  if (_geteilt.length) merged.anteil = { betrag: Math.round(_geteilt.reduce((s, e) => s + (+e.anteil.betrag || 0), 0) * 100) / 100,
    von: mode(_geteilt.map(e => e.anteil.von)) || '', offen: false, am: _geteilt.map(e => e.anteil.am || '').sort().pop() || today() };
  syncPosAmount(merged);
  const firstIdx = arr.findIndex(x => String(x.id) === String(sel[0].id));
  const remaining = arr.filter(x => !idset.has(String(x.id)));
  remaining.splice(Math.max(0, Math.min(firstIdx, remaining.length)), 0, merged);
  state[coll] = remaining;
  expandedRows[merged.id] = true;
  saveData(); renderPage(); showToast(sel.length + ' Buchungen zusammengefasst');
}

// Vorschlagswerte (datalist) aus allen Jahren für ein Feld
function allYearsValues(coll, field) {
  const set = new Set();
  Object.values(state.years || {}).forEach(yd => {
    ((yd && yd[coll]) ? yd[coll] : []).forEach(x => { const v = (x[field] || '').trim(); if (v) set.add(v); });
  });
  return Array.from(set);
}
function datalistHtml(id, values) {
  const seen = new Set(); const opts = [];
  values.forEach(v => { const t = (v || '').trim(); if (t && !seen.has(t.toLowerCase())) { seen.add(t.toLowerCase()); opts.push('<option value="' + t.replace(/"/g, '&quot;') + '"></option>'); } });
  return '<datalist id="' + id + '">' + opts.join('') + '</datalist>';
}

// ── PAGE: EINNAHMEN ───────────────────────────────────────────────────────
function regelEinnahmeRow(r) {
  const types = ['Nebenjob','Miete','Unterhalt','Sonstiges'];
  const typeOpts = types.map(function(t) {
    return '<option value="' + t + '"' + (t===r.type?' selected':'') + '>' + t + '</option>';
  }).join('');
  const _rk = kontoById(r.kontoId || defaultKontoId());
  const _rkn = _rk ? _rk.name : 'Konto';
  const _rkcf = _rk ? _rk.cashflow : true;
  return '<tr>' +
    '<td><input type="text" value="' + (r.source||'').replace(/"/g,'&quot;') + '" onchange="updateRegelEinnahme(\'' + r.id + '\',\'source\',this.value)" /></td>' +
    '<td><select onchange="updateRegelEinnahme(\'' + r.id + '\',\'type\',this.value)">' + typeOpts + '</select></td>' +
    '<td style="white-space:nowrap"><input type="month" value="' + (r.startMonth||'') + '" onchange="updateRegelEinnahme(\'' + r.id + '\',\'startMonth\',this.value)" style="width:145px"/></td>' +
    '<td><input type="number" min="1" max="31" value="' + (+r.startTag||1) + '" onchange="updateRegelEinnahme(\'' + r.id + '\',\'startTag\',+this.value)" title="Tag des Geldeingangs – zählt im laufenden Monat erst ab diesem Tag in den Saldo" style="width:56px;text-align:center"/></td>' +
    '<td><input type="month" value="' + (r.endMonth||'') + '" onchange="updateRegelEinnahme(\'' + r.id + '\',\'endMonth\',this.value)" style="width:145px" placeholder="Kein Ende"/></td>' +
    '<td><input type="text" value="' + (r.note||'').replace(/"/g,'&quot;') + '" onchange="updateRegelEinnahme(\'' + r.id + '\',\'note\',this.value)" placeholder="Notiz…"/></td>' +
    '<td style="white-space:nowrap"><input type="number" value="' + (+r.amount||0).toFixed(2) + '" step="0.01" onchange="updateRegelEinnahme(\'' + r.id + '\',\'amount\',+this.value)" style="width:90px;text-align:right"/> ' + currencySymbol() + '</td>' +
    '<td><button class="btn-icon" title="Konto: ' + _rkn + (_rkcf?' (Cashflow)':' (Reserve)') + ' – klicken zum Ändern" onclick="pickRegelEinnahmeKonto(\'' + r.id + '\')" style="width:auto;min-width:0;padding:0 8px;font-size:12px;white-space:nowrap;gap:4px">' + (_rkcf?'🏦':'📈') + ' ' + _rkn + '</button></td>' +
    '<td><button class="btn-icon danger" onclick="deleteRegelEinnahme(\'' + r.id + '\')">×</button></td>' +
    '</tr>';
}

function einnahmen() {
  const inc = state.incomeByMonth[currentMonth] || { gehalt: 0, nebenjob: 0 };
  const alleExtra = state.einnahmen.filter(e => e.month === currentMonth);
  const extra = alleExtra.filter(e => !e._korrektur);       // echte Einnahmen
  const korrekturen = alleExtra.filter(e => e._korrektur);  // Kontostand-Abgleiche
  const totalExtra = extra.reduce((s,e) => s+e.amount, 0);
  const allRegel = state.regelEinnahmen || [];
  const regel = allRegel.filter(r =>
    (!r.startMonth || r.startMonth <= currentMonth) &&
    (!r.endMonth || r.endMonth >= currentMonth)
  );
  const totalRegel = regel.reduce((s,r) => s+r.amount, 0); // only active in currentMonth
  // Show all entries in management table, but mark inactive ones
  const regelTableHtml = allRegel.length
    ? '<div class="table-wrap"><table><thead><tr><th>Quelle</th><th>Typ</th><th>Von</th><th title="Tag des Geldeingangs im Monat">Tag</th><th>Bis</th><th>Notiz</th><th style="text-align:right">Betrag/Monat</th><th>Konto</th><th></th></tr></thead><tbody>' +
      allRegel.map(r => regelEinnahmeRow(r, currentMonth)).join('') + '</tbody></table></div>'
    : '<div class="empty-state" style="padding:20px"><div class="empty-icon">🔁</div><p>Noch keine wiederkehrenden Einnahmen.<br>Über „+ Wiederkehrend" oder Quick-Add hinzufügen.</p></div>';

  return `${lockBanner()}
    
    <div class="kpi-grid kpi-grid-4 mb-2">
      <div class="kpi"><div class="kpi-label">Gehalt</div>
        <div class="kpi-value positive">${fmtEur(inc.gehalt)}</div>
        <div class="kpi-sub">${incomeReceived(currentMonth,'gehalt') ? 'Hauptjob' : '<span style="color:#d97706">⏳ noch nicht erhalten</span>'}</div>
      </div>
      <div class="kpi"><div class="kpi-label">Nebenjob</div>
        <div class="kpi-value positive">${fmtEur(inc.nebenjob)}</div>
        <div class="kpi-sub">${incomeReceived(currentMonth,'nebenjob') ? 'Nebenjob' : '<span style="color:#d97706">⏳ noch nicht erhalten</span>'}</div>
      </div>
      <div class="kpi"><div class="kpi-label">🔁 Wiederkehrend</div>
        <div class="kpi-value positive">${fmtEur(totalRegel)}</div>
        <div class="kpi-sub">${regel.length} aktive Posten</div>
      </div>
      <div class="kpi"><div class="kpi-label">💰 Einmalig</div>
        <div class="kpi-value positive">${fmtEur(totalExtra)}</div>
        <div class="kpi-sub">Verkäufe, Erstattungen…</div>
      </div>
    </div>

    <div class="card mb-2">
      <div class="card-header"><h3>Feste Einnahmen anpassen</h3></div>
      <div class="form-grid form-grid-2">
        <label class="field">Gehalt ${monthLabel(currentMonth)}
          <input type="number" value="${(+inc.gehalt||0).toFixed(2)}" step="0.01"
            onchange="updateFixedIncome('${currentMonth}','gehalt',+this.value)" /> ${currencySymbol()}
        </label>
        ${azAktiv() && inc.nebenjobAusAz
          ? `<label class="field">Nebenjob ${monthLabel(currentMonth)}
               <input type="number" value="${(+inc.nebenjob||0).toFixed(2)}" readonly title="Wird aus der Arbeitszeit berechnet" /> ${currencySymbol()}
               <span style="font-size:11px;color:var(--muted)">⏱️ aus der Arbeitszeit (${azDauerText(azLohnSumme(currentMonth).minuten)}, ${azLohnZeitraum(currentMonth).von.slice(5).split('-').reverse().join('.')}.–${azLohnZeitraum(currentMonth).bis.slice(5).split('-').reverse().join('.')}.) ·<a href="#" onclick="navigate('arbeitszeit');return false">öffnen</a> · <a href="#" onclick="azFixSetzen('${currentMonth}');return false">festen Wert eintragen</a></span>
             </label>`
          : `<label class="field">Nebenjob ${monthLabel(currentMonth)}
               <input type="number" value="${(+inc.nebenjob||0).toFixed(2)}" step="0.01"
                 onchange="updateFixedIncome('${currentMonth}','nebenjob',+this.value)" /> ${currencySymbol()}
               ${azAktiv() && inc.nebenjobFix ? `<span style="font-size:11px;color:var(--muted)">📌 fester Wert – Arbeitszeit wird für diesen Monat ignoriert · <a href="#" onclick="azFixAufheben('${currentMonth}');return false">aus Stunden berechnen</a></span>` : ''}
             </label>`}
        <label class="field">Gehalt → Konto (ganzes Jahr ${getSelectedYear()})
          <select onchange="updateIncomeKonto('gehalt',this.value)" ${lockAttr()}>
            ${getKonten().map(k => '<option value="'+k.id+'"'+(getGehaltKonto()===k.id?' selected':'')+'>'+(k.name||'Konto')+(k.cashflow?' (Cashflow)':' (Reserve)')+'</option>').join('')}
          </select>
        </label>
        <label class="field">Nebenjob → Konto (ganzes Jahr ${getSelectedYear()})
          <select onchange="updateIncomeKonto('nebenjob',this.value)" ${lockAttr()}>
            ${getKonten().map(k => '<option value="'+k.id+'"'+(getNebenjobKonto()===k.id?' selected':'')+'>'+(k.name||'Konto')+(k.cashflow?' (Cashflow)':' (Reserve)')+'</option>').join('')}
          </select>
        </label>
      </div>
      <div style="display:flex;gap:22px;flex-wrap:wrap;margin-top:14px;padding-top:14px;border-top:1px solid var(--border)">
        <div style="display:flex;align-items:center;gap:10px">
          <div class="div-switch ${incomeReceived(currentMonth,'gehalt')?'div-switch-on':''}" onclick="toggleIncomeReceived('${currentMonth}','gehalt')" style="cursor:pointer"><div class="div-switch-thumb"></div></div>
          <span style="font-size:13px">Gehalt erhalten? ${incomeReceived(currentMonth,'gehalt')?'<strong style="color:#16a34a">✓ ja</strong>':'<span style="color:#d97706">noch nicht</span>'}</span>
        </div>
        <div style="display:flex;align-items:center;gap:10px">
          <div class="div-switch ${incomeReceived(currentMonth,'nebenjob')?'div-switch-on':''}" onclick="toggleIncomeReceived('${currentMonth}','nebenjob')" style="cursor:pointer"><div class="div-switch-thumb"></div></div>
          <span style="font-size:13px">Nebenjob erhalten? ${incomeReceived(currentMonth,'nebenjob')?'<strong style="color:#16a34a">✓ ja</strong>':'<span style="color:#d97706">noch nicht</span>'}</span>
        </div>
      </div>
      <p style="font-size:11px;color:var(--muted);margin-top:8px">Erst wenn „erhalten" aktiv ist, zählt das Geld zum Kontostand und Cashflow. Vergangene Monate gelten automatisch als erhalten.</p>
    </div>

    <div class="card mb-2">
      <div class="card-header">
        <h3>🔁 Wiederkehrende Einnahmen</h3>
        <button class="btn btn-primary btn-sm" onclick="openRegelEinnahmeModal()" ${lockAttr()}>+ Wiederkehrend</button>
      </div>
      <p style="font-size:12px;color:var(--muted);margin-bottom:12px">Feste monatliche Einnahmen (z.B. 100 €/Monat von jemandem)</p>
      ${regelTableHtml}
    </div>

    <div class="card">
      <div class="card-header">
        <h3>💰 Einmalige Einnahmen & Verkäufe – ${monthLabel(currentMonth)}</h3>
        <button class="btn btn-primary btn-sm" onclick="openQuickAdd('einnahme')">+ Einnahme</button>
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th>Datum</th><th>Quelle / Beschreibung</th><th>Typ</th><th>Betrag</th><th>Konto</th><th></th></tr></thead>
        <tbody id="einnahmeTable">
          ${extra.map(e => einnahmeRow(e)).join('')}
        </tbody>
      </table></div>
    </div>
    ${korrekturen.length ? `<div class="card mb-2">
      <div class="card-header"><h3>🎯 Kontostand-Abgleiche – ${monthLabel(currentMonth)}</h3></div>
      <p style="font-size:12px;color:var(--muted);margin-bottom:12px">Diese Korrektur-Buchungen gleichen die Konto-Salden an deine echten Stände an. Sie zählen NICHT zum Cashflow oder zu den Einnahmen, halten aber die Salden korrekt.</p>
      <div class="table-wrap"><table>
        <thead><tr><th>Datum</th><th>Beschreibung</th><th>Betrag</th><th>Konto</th><th></th></tr></thead>
        <tbody>
          ${korrekturen.map(e => { const _k=kontoById(e.kontoId||defaultKontoId()); const _n=_k?_k.name:'Konto';
            return `<tr><td>${datumDE(e.date)}</td><td>${e.source||'Kontostand-Abgleich'}</td><td style="text-align:right">${fmtEur(e.amount)}</td><td>${_n}</td><td><button class="btn-icon danger" onclick="deleteEinnahme('${e.id}')" title="Korrektur löschen">×</button></td></tr>`;
          }).join('')}
        </tbody>
      </table></div>
    </div>` : ''}`;
}

function einnahmeRow(e) {
  const _k = kontoById(e.kontoId || defaultKontoId());
  const _cf = _k ? _k.cashflow : true;
  const _n = _k ? _k.name : 'Konto';
  return `<tr id="einn_${e.id}">
    <td><input type="date" value="${e.date||''}" onchange="updateEinnahme('${e.id}','date',this.value)" style="width:145px" /></td>
    <td><input type="text" value="${e.source||''}" onchange="updateEinnahme('${e.id}','source',this.value)" placeholder="Verkauf, Blutspende…" /></td>
    <td><select onchange="updateEinnahme('${e.id}','type',this.value)">${INCOME_TYPES.map(t=>`<option value="${t}" ${t===e.type?'selected':''}>${t}</option>`).join('')}</select></td>
    <td style="white-space:nowrap"><input type="number" value="${(+e.amount||0).toFixed(2)}" onchange="updateEinnahme('${e.id}','amount',+this.value)" step="0.01" style="width:90px;text-align:right" /> ${currencySymbol()}</td>
    <td style="white-space:nowrap">
      <button class="btn-icon" title="Konto: ${_n}${_cf?' (Cashflow)':' (Reserve)'} – klicken zum Ändern" onclick="pickEinnahmeKonto('${e.id}')" style="width:auto;min-width:0;padding:0 8px;font-size:12px;white-space:nowrap;gap:4px">${_cf?'🏦':'📈'} ${_n}</button>
      ${_cf ? `<button class="btn-icon" title="${e.bar?'Bar (nicht im Cashflow)':'Aufs Konto (im Cashflow)'} – umschalten" onclick="toggleEinnahmeBar('${e.id}')" style="font-size:13px">${e.bar?'💵':'✓'}</button>` : ''}
    </td>
    <td><button class="btn-icon danger" onclick="deleteEinnahme('${e.id}')">×</button></td>
  </tr>`;
}

function toggleEinnahmeBar(id) {
  if (!requireUnlocked()) return;
  const e = state.einnahmen.find(x => String(x.id) === String(id));
  if (!e) return;
  e.bar = !e.bar;
  saveData(); if (typeof updateBadges === 'function') updateBadges(); renderPage();
  showToast(e.bar ? 'Als Bargeld markiert (nicht im Cashflow)' : 'Aufs Konto verbucht', 'info');
}

function updateFixedIncome(month, field, val) {
  if (!state.incomeByMonth[month]) state.incomeByMonth[month] = { gehalt: 0, nebenjob: 0 };
  state.incomeByMonth[month][field] = val;
  saveData();
}
// Schaltet "Gehalt/Nebenjob erhalten?" für einen Monat um. Erst wenn erhalten,
// zählt der Betrag zum Kontostand/Cashflow (siehe incomeReceived).
function toggleIncomeReceived(month, field) {
  if (!requireUnlocked()) return;
  if (!state.incomeByMonth[month]) state.incomeByMonth[month] = { gehalt: 0, nebenjob: 0 };
  const cur = incomeReceived(month, field);
  state.incomeByMonth[month][field + 'Erhalten'] = !cur;
  saveData(); if (typeof updateBadges === 'function') updateBadges(); renderPage();
  showToast((field === 'gehalt' ? 'Gehalt' : 'Nebenjob') + (!cur ? ' als erhalten markiert' : ' als noch nicht erhalten markiert'), 'info');
}
function updateIncomeKonto(field, kontoId) {
  if (!requireUnlocked()) return;
  setIncomeKonto(field, kontoId);
  saveData(); if (typeof updateBadges==='function') updateBadges(); renderPage();
  const k = kontoById(kontoId);
  if (k) showToast((field==='gehalt'?'Gehalt':'Nebenjob') + ' → ' + k.name + ' (ganzes Jahr)', 'info');
}
let _pendingBarAsk = null;
let _pendingAusgabeAsk = null;
// ── Bar/Konto-Abfrage für Einnahmen ────────────────────────────────────────
// Fragt bei einer neuen Einnahme, ob sie aufs Konto geht (zählt zum Monats-
// Cashflow) oder bar zur Seite gelegt wird (aus Cashflow ausgeschlossen).
// Setzt eintrag.bar = true/false und speichert.
async function askEinnahmeBar(eintrag) {
  if (!eintrag) return;
  const betrag = (+eintrag.amount || 0);
  const quelle = eintrag.source ? (' (' + eintrag.source + ')') : '';
  const aufsKonto = await uiConfirm({
    title: 'Einnahme verbuchen',
    icon: '💰',
    message: 'Wie soll diese Einnahme' + quelle + ' über ' +
             fmtEur(betrag) + ' verbucht werden?',
    details: [
      'Aufs Konto: zählt zum Cashflow des Monats.',
      'Bar zur Seite: wird aus dem Cashflow herausgehalten.',
    ],
    okLabel: 'Aufs Konto',
    cancelLabel: 'Bar zur Seite',
  });
  eintrag.bar = !aufsKonto;
  saveData();
  if (typeof updateBadges === 'function') updateBadges();
  renderPage();
  showToast(eintrag.bar ? 'Als Bargeld markiert (nicht im Cashflow)' : 'Aufs Konto verbucht', 'info');
}
//MARKhelper
function addEinnahme() {
  if (!requireUnlocked()) return;
  const e = { id: uid(), month: currentMonth, date: today(), source: '', type: 'Verkauf', amount: 0, bar: false, kontoId: defaultKontoId() };//MARKadd
  state.einnahmen.push(e);
  saveData(); updateBadges(); renderPage();
}
function toggleWiederkehrendOptions() {
  const freq = document.getElementById('qa_freq');
  const opts = document.getElementById('qa_wiederkehrend_opts');
  if (!opts) return;
  const isW = freq && freq.value === 'wiederkehrend';
  opts.style.display = isW ? 'grid' : 'none';
  if (isW) opts.style.gridTemplateColumns = '1fr 1fr';
}

function openRegelEinnahmeModal() {
  if (!requireUnlocked()) return;
  const modal = document.getElementById('regelEinnahmeModal');
  if (!modal) return;
  const re_source = document.getElementById('re_source');
  const re_amount = document.getElementById('re_amount');
  const re_type = document.getElementById('re_type');
  const re_start = document.getElementById('re_start');
  const re_end = document.getElementById('re_end');
  const re_note = document.getElementById('re_note');
  if (re_source) re_source.value = '';
  if (re_amount) re_amount.value = '';
  const re_konto = document.getElementById('re_konto');
  if (re_konto) {
    re_konto.innerHTML = getKonten().map(k =>
      '<option value="' + k.id + '">' + (k.name||'Konto') + (k.cashflow?' (Cashflow)':' (Reserve)') + '</option>'
    ).join('');
    re_konto.value = defaultKontoId();
  }
  if (re_type) {
    // Populate with all income types (default + custom)
    re_type.innerHTML = INCOME_TYPES.map(t => '<option value="' + t + '">' + t + '</option>').join('');
    re_type.value = 'Sonstiges';
  }
  if (re_start)  re_start.value = currentMonth;
  if (re_end)    re_end.value = '';
  if (re_note)   re_note.value = '';
  modal.classList.remove('hidden');
  setTimeout(() => re_source?.focus(), 100);
}
function closeRegelEinnahmeModal() {
  const modal = document.getElementById('regelEinnahmeModal');
  if (modal) modal.classList.add('hidden');
}

function saveRegelEinnahmeModal() {
  if (!requireUnlocked()) return;
  const source = (document.getElementById('re_source')?.value || '').trim();
  const amount = +(document.getElementById('re_amount')?.value) || 0;
  const type   = document.getElementById('re_type')?.value || 'Sonstiges';
  const start  = document.getElementById('re_start')?.value || currentMonth;
  const end    = document.getElementById('re_end')?.value   || '';
  const note   = document.getElementById('re_note')?.value  || '';
  if (!source) { uiAlert('Bitte Quelle / Beschreibung eingeben.'); return; }
  if (!amount) { uiAlert('Bitte Betrag eingeben.'); return; }
  state.regelEinnahmen = state.regelEinnahmen || [];
  const konto = document.getElementById('re_konto')?.value || defaultKontoId();
  state.regelEinnahmen.push({ id: uid(), source, type, amount, startMonth: start, endMonth: end, note, kontoId: konto });
  saveData();
  closeRegelEinnahmeModal();
  renderPage();
  showToast('Wiederkehrende Einnahme gespeichert');
}

function updateRegelEinnahme(id, f, v) {
  if (!requireUnlocked()) return;
  const r = (state.regelEinnahmen||[]).find(x=>String(x.id) === String(id));
  if (r) { r[f]=v; saveData(); }
}
function deleteRegelEinnahme(id) {
  state.regelEinnahmen = (state.regelEinnahmen||[]).filter(r=>String(r.id) !== String(id));
  saveData(); renderPage();
}

function updateEinnahme(id,f,v){
  if (!requireUnlocked()) return;const e=state.einnahmen.find(x=>String(x.id) === String(id));if(e){e[f]=v;saveData();}}
function deleteEinnahme(id) {
  if (!requireUnlocked()) return;
  if (moveToTrash('einnahmen', id, 'Einnahme')) { renderPage(); showToast('In Papierkorb verschoben','info'); }
}

// ── SPESEN: POSITIONEN je Betragsfeld (Ausgaben ± und Auslagen) ─────────────
// Jede Reise kann die Felder "ausgaben" (Kosten für mich auf Reise, darf +/−
// sein) und "auslagen" in Unterpositionen aufteilen. Das Array liegt in
// s[key+'Pos']; solange es gefüllt ist, ist s[key] die (gesperrte) Summe der
// Positionen – so bleiben Saldo, Zu-überweisen und die Monats-/Jahressummen
// automatisch korrekt. Auf-/Zuklappen ist rein visuell (expandedRows).
const SPESE_POS_LABEL = { ausgaben: 'Kosten für mich auf Reise', auslagen: 'Auslagen' };
function spesePosKey(key) { return key + 'Pos'; }
function spesePosArr(s, key) { const a = s[spesePosKey(key)]; return Array.isArray(a) ? a : []; }
function spesePosSum(s, key) { return spesePosArr(s, key).reduce((sum, p) => sum + (+p.amount || 0), 0); }
function spesePosSync(s, key) { const a = s[spesePosKey(key)]; if (Array.isArray(a) && a.length) s[key] = Math.round(spesePosSum(s, key) * 100) / 100; }
function findSpese(id) { return (state.spesen || []).find(x => String(x.id) === String(id)); }
function speseTogglePos(id, key) { const k = 'sp:' + id + ':' + key; expandedRows[k] = !expandedRows[k]; renderPage(); }
function speseSplitStart(id, key) {
  if (!requireUnlocked()) return;
  const s = findSpese(id); if (!s) return;
  s[spesePosKey(key)] = [{ desc: 'Position 1', amount: +s[key] || 0 }];
  spesePosSync(s, key); expandedRows['sp:' + id + ':' + key] = true; saveData(); renderPage();
}
function speseAddPos(id, key) {
  if (!requireUnlocked()) return;
  const s = findSpese(id); if (!s) return;
  s[spesePosKey(key)] = s[spesePosKey(key)] || [];
  s[spesePosKey(key)].push({ desc: '', amount: 0 });
  spesePosSync(s, key); expandedRows['sp:' + id + ':' + key] = true; saveData(); renderPage();
}
function speseUpdatePos(id, key, idx, field, val) {
  if (!requireUnlocked()) return;
  const s = findSpese(id); const a = s && s[spesePosKey(key)]; if (!a || !a[idx]) return;
  a[idx][field] = val; spesePosSync(s, key); saveData();
  if (field === 'amount') renderPage();
}
function speseDeletePos(id, key, idx) {
  if (!requireUnlocked()) return;
  const s = findSpese(id); const a = s && s[spesePosKey(key)]; if (!a) return;
  a.splice(idx, 1);
  if (a.length) { spesePosSync(s, key); }
  else { s[key] = Math.round(spesePosSum(s, key) * 100) / 100; delete s[spesePosKey(key)]; expandedRows['sp:' + id + ':' + key] = false; }
  saveData(); renderPage();
}
function speseRemoveSplit(id, key) {
  if (!requireUnlocked()) return;
  const s = findSpese(id); if (!s) return;
  s[key] = Math.round(spesePosSum(s, key) * 100) / 100; delete s[spesePosKey(key)]; expandedRows['sp:' + id + ':' + key] = false;
  saveData(); renderPage();
}
// Betrag-Zelle für ein Spese-Feld: mit Positionen -> Summe + Toggle; ohne -> Eingabe + 🧮 + ⊞
function speseAmountCell(s, key, inputId) {
  const arr = spesePosArr(s, key);
  if (arr.length) {
    const sum = spesePosSum(s, key);
    const open = expandedRows['sp:' + s.id + ':' + key];
    return '<td style="white-space:nowrap"><button class="btn-icon" onclick="speseTogglePos(\'' + s.id + '\',\'' + key + '\')" title="Positionen ein-/ausklappen" style="width:auto;min-width:0;padding:0 6px;font-size:12px;gap:5px">' +
      (open ? '▾' : '▸') + ' <span style="font-weight:600">' + fmtEur(sum) + '</span> <span style="color:var(--muted);font-size:11px">(' + arr.length + ')</span></button></td>';
  }
  return '<td style="white-space:nowrap"><input id="' + inputId + '" type="number" value="' + (+s[key] || 0).toFixed(2) + '" onchange="updateSpese(\'' + s.id + '\',\'' + key + '\',+this.value);recalcSpeseRow(\'' + s.id + '\')" step="0.01" style="width:75px;text-align:right"/> ' + currencySymbol() +
    ' <button type="button" class="btn-icon" title="Taschenrechner" onclick="openCalc(\'' + inputId + '\')">🧮</button>' +
    ' <button type="button" class="btn-icon" title="In Positionen aufteilen" onclick="speseSplitStart(\'' + s.id + '\',\'' + key + '\')" style="width:24px;height:24px;padding:0;font-size:12px">⊞</button></td>';
}
// Editor-Zeile(n) unter einer Reise – je aufgeklapptem Feld eine Zeile (colspan über die ganze Tabelle)
function speseEditorRows(s) {
  let html = '';
  ['ausgaben', 'auslagen'].forEach(key => {
    const arr = spesePosArr(s, key);
    if (!arr.length || !expandedRows['sp:' + s.id + ':' + key]) return;
    const rows = arr.map((p, idx) =>
      '<tr>' +
      '<td style="padding:3px 6px"><input type="date" value="' + (p.date || '') + '" onchange="speseUpdatePos(\'' + s.id + '\',\'' + key + '\',' + idx + ',\'date\',this.value)" style="width:135px" title="Datum (optional)"/></td>' +
      '<td style="padding:3px 6px"><input type="text" value="' + (p.desc || '').replace(/"/g, '&quot;') + '" onchange="speseUpdatePos(\'' + s.id + '\',\'' + key + '\',' + idx + ',\'desc\',this.value)" placeholder="Position…" style="width:240px"/></td>' +
      '<td style="padding:3px 6px;white-space:nowrap"><input type="number" value="' + (+p.amount || 0).toFixed(2) + '" step="0.01" onchange="speseUpdatePos(\'' + s.id + '\',\'' + key + '\',' + idx + ',\'amount\',+this.value)" style="width:90px;text-align:right"/> ' + currencySymbol() + '</td>' +
      '<td style="padding:3px 6px"><button class="btn-icon danger" onclick="speseDeletePos(\'' + s.id + '\',\'' + key + '\',' + idx + ')" title="Position löschen">×</button></td>' +
      '</tr>').join('');
    html += '<tr class="pos-editor"><td colspan="14" style="background:var(--surface);padding:6px 14px 10px 30px">' +
      '<div style="font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.05em;margin-bottom:6px">Positionen – ' + SPESE_POS_LABEL[key] + (s.kunde ? ' · ' + String(s.kunde).replace(/"/g, '&quot;') : '') + '</div>' +
      '<table style="width:auto;border:none"><tbody>' + rows + '</tbody></table>' +
      '<div style="margin-top:8px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">' +
        '<button class="btn btn-ghost btn-sm" onclick="speseAddPos(\'' + s.id + '\',\'' + key + '\')">+ Position</button>' +
        '<span style="font-size:12px;color:var(--muted)">Summe: <strong>' + fmtEur(spesePosSum(s, key)) + '</strong></span>' +
        '<button class="btn btn-ghost btn-sm" onclick="speseRemoveSplit(\'' + s.id + '\',\'' + key + '\')" style="margin-left:auto" title="Positionen entfernen, Summe als einen Betrag behalten">Aufteilung entfernen</button>' +
      '</div>' +
    '</td></tr>';
  });
  return html;
}

// ── ARBEITSTAGE (Baden-Württemberg) ─────────────────────────────────────────
// Werktage Mo–Fr abzüglich der gesetzlichen Feiertage in BW (inkl. der
// beweglichen Oster-Feiertage). Dient nur zur groben Einordnung „wie viel %
// der Arbeitstage war ich unterwegs" in der Spesen-Übersicht.
function _ymdLocal(d) { return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0'); }
function osterSonntag(year) {
  // Gauß/Butcher (Anonymous Gregorian algorithm)
  const a=year%19, b=Math.floor(year/100), c=year%100, d=Math.floor(b/4), e=b%4,
        f=Math.floor((b+8)/25), g=Math.floor((b-f+1)/3), h=(19*a+b-d-g+15)%30,
        i=Math.floor(c/4), k=c%4, l=(32+2*e+2*i-h-k)%7, m=Math.floor((a+11*h+22*l)/451),
        month=Math.floor((h+l-7*m+114)/31), day=((h+l-7*m+114)%31)+1;
  return new Date(year, month-1, day);
}
function bwFeiertageSet(year) {
  const o = osterSonntag(year);
  const add = (base, n) => { const x = new Date(base); x.setDate(x.getDate()+n); return x; };
  const list = [
    new Date(year,0,1),   // Neujahr
    new Date(year,0,6),   // Heilige Drei Könige (BW)
    add(o,-2),            // Karfreitag
    add(o,1),             // Ostermontag
    new Date(year,4,1),   // Tag der Arbeit
    add(o,39),            // Christi Himmelfahrt
    add(o,50),            // Pfingstmontag
    add(o,60),            // Fronleichnam (BW)
    new Date(year,9,3),   // Tag der Deutschen Einheit
    new Date(year,10,1),  // Allerheiligen (BW)
    new Date(year,11,25), // 1. Weihnachtsfeiertag
    new Date(year,11,26), // 2. Weihnachtsfeiertag
  ];
  return new Set(list.map(_ymdLocal));
}
// Arbeitstage (Mo–Fr ohne BW-Feiertage) im Zeitraum [fromYmd, toYmd] inklusive
function arbeitstageZeitraum(fromYmd, toYmd) {
  const start = new Date(fromYmd + 'T00:00:00'), end = new Date(toYmd + 'T00:00:00');
  if (isNaN(start) || isNaN(end) || end < start) return 0;
  const feier = new Set();
  for (let y = start.getFullYear(); y <= end.getFullYear(); y++) bwFeiertageSet(y).forEach(x => feier.add(x));
  let n = 0; const d = new Date(start);
  while (d <= end) {
    const wd = d.getDay();
    if (wd !== 0 && wd !== 6 && !feier.has(_ymdLocal(d))) n++;
    d.setDate(d.getDate() + 1);
  }
  return n;
}

// ── PAGE: SPESEN ──────────────────────────────────────────────────────────
function spesen() {
  const showAll = document.getElementById('spesenShowAll')?.checked;
  const items = [...state.spesen].filter(s => showAll || s.month === currentMonth).sort((a,b)=>(a.dateFrom||'').localeCompare(b.dateFrom||''));
  items.forEach(s => { spesePosSync(s,'ausgaben'); spesePosSync(s,'auslagen'); calcSpesen(s); });

  const totalSpesen   = items.reduce((s,t)=>s+(t.allowance||0),0);
  const totalAusgaben = items.reduce((s,t)=>s+(+t.ausgaben||0),0);
  const totalAuslagen = items.reduce((s,t)=>s+(t.auslagen||0),0);
  const totalSaldo    = totalSpesen - totalAusgaben;
  const totalNetto    = totalSpesen + totalAuslagen;
  // Anzahl Reisen und Tage unterwegs (An-/Abreise- + Vor-Ort-Tage, gleiche Fallback-Logik wie speseRow)
  const anzReisen = items.length;
  let sumAnreise = 0, sumVorOrt = 0;
  items.forEach(s => {
    const from = s.dateFrom || ''; const to = s.dateTo || '';
    const td = from && to ? Math.round((new Date(to) - new Date(from)) / (1000*60*60*24)) + 1 : 0;
    const anAb = td <= 1 ? 1 : 2; const vo = Math.max(0, td - 2);
    sumAnreise += (+(s.anreise || anAb) || 0);
    sumVorOrt  += (+(s.vorOrt  || vo)  || 0);
  });
  const tageGesamt = sumAnreise + sumVorOrt;
  // Arbeitstage (BW) im betrachteten Zeitraum: Gesamtjahr oder aktueller Monat
  const jahr = (currentMonth || '').slice(0,4) || String(new Date().getFullYear());
  let atFrom, atTo;
  if (showAll) { atFrom = jahr + '-01-01'; atTo = jahr + '-12-31'; }
  else {
    const [jy, jm] = (currentMonth || (jahr + '-01')).split('-').map(Number);
    atFrom = currentMonth + '-01';
    atTo = currentMonth + '-' + String(new Date(jy, jm, 0).getDate()).padStart(2,'0');
  }
  const arbeitstage = arbeitstageZeitraum(atFrom, atTo);
  const unterwegsPct = arbeitstage > 0 ? Math.round((tageGesamt / arbeitstage) * 100) : 0;

  return `${lockBanner()}
    <div class="card">
    <div class="card-header">
      <h3>Geschäftsreisen & Spesen – ${showAll ? 'Gesamtjahr' : monthLabel(currentMonth)}</h3>
      <div class="actions">
        <label style="font-size:12px;font-weight:600;color:var(--muted);display:flex;align-items:center;gap:6px;cursor:pointer">
          <input type="checkbox" id="spesenShowAll" ${showAll?'checked':''} onchange="renderPage()"> Alle anzeigen
        </label>
        <button class="btn btn-primary btn-sm" onclick="openSpeseModal()" ${lockAttr()}>+ Reise</button>
      </div>
    </div>

    <div class="kpi-grid kpi-grid-4" style="margin-bottom:16px">
      <div class="kpi"><div class="kpi-label">Spesen gesamt</div><div class="kpi-value positive">${fmtEur(totalSpesen)}</div></div>
      <div class="kpi"><div class="kpi-label">Ausgaben gesamt</div><div class="kpi-value negative">${fmtEur(totalAusgaben)}</div></div>
      <div class="kpi"><div class="kpi-label">Auslagen gesamt</div><div class="kpi-value neutral">${fmtEur(totalAuslagen)}</div></div>
      <div class="kpi"><div class="kpi-label">Unterwegs${showAll?'':' ('+monthLabel(currentMonth)+')'}</div><div class="kpi-value neutral">${tageGesamt} ${tageGesamt===1?'Tag':'Tage'}</div><div style="font-size:11px;color:var(--muted);margin-top:2px">${anzReisen} ${anzReisen===1?'Reise':'Reisen'} · ${unterwegsPct}% der Arbeitstage (${arbeitstage} AT, BW)</div></div>
    </div>

    <div style="font-size:11px;color:var(--muted);margin:-8px 0 14px">
      Pauschbeträge nach ${aktiverSpesenStand()}. Für nicht aufgeführte Länder gilt laut BMF der Satz für Luxemburg.
    </div>

    <div class="table-wrap"><table>
      <thead><tr>
        <th>Anreise</th><th>Land</th><th>Kunde</th>
        <th style="text-align:center">An-/Abreise</th><th style="text-align:center">Vor Ort</th>
        <th style="text-align:center">Frühstück</th><th style="text-align:center">Mittag</th><th style="text-align:center">Abend</th>
        <th style="text-align:right">Ausgaben</th><th style="text-align:right">Spesen</th>
        <th style="text-align:right">+/−</th><th style="text-align:right">Auslagen</th>
        <th style="text-align:right">Zu überweisen</th><th></th>
      </tr></thead>
      <tbody id="spesenTable">
        ${items.map(s => speseRow(s) + speseEditorRows(s)).join('')}
        <tr style="background:var(--surface)">
          <td colspan="3" style="padding:8px 12px;font-weight:700">Gesamt · ${anzReisen} ${anzReisen===1?'Reise':'Reisen'} · ${tageGesamt} ${tageGesamt===1?'Tag':'Tage'} unterwegs</td>
          <td style="text-align:center;font-weight:700" title="Summe An-/Abreisetage">${sumAnreise}</td>
          <td style="text-align:center;font-weight:700" title="Summe Vor-Ort-Tage">${sumVorOrt}</td>
          <td colspan="3"></td>
          <td class="amount negative">${fmtEur(totalAusgaben)}</td>
          <td class="amount positive">${fmtEur(totalSpesen)}</td>
          <td class="amount ${totalSaldo>=0?'positive':'negative'}">${totalSaldo>=0?'+':''}${fmtEur(totalSaldo)}</td>
          <td class="amount">${fmtEur(totalAuslagen)}</td>
          <td class="amount ${totalNetto>=0?'positive':'negative'}" style="font-weight:700">${fmtEur(totalNetto)}</td>
          <td></td>
        </tr>
        <tr><td colspan="14" style="padding:8px 12px"><button class="btn btn-ghost btn-sm" onclick="addSpese()">+ Reise hinzufügen</button></td></tr>
      </tbody>
    </table></div>
    <div class="mt-2" style="font-size:11px;color:var(--muted)">
      ½ Tag = An-/Abreise · Ganzer Tag = voller Reisetag · Frühstück/Mittag/Abend reduziert den Tagessatz
    </div>
  </div>
  ${erstattungenCard()}`;
}

// ── AUSLAGEN & ERSTATTUNGEN (verauslagtes Geld, das erstattet wird) ──────────
// Eigene Liste, nicht an eine Reise gebunden. Durchlaufposten: zählt NICHT als
// Einnahme/Ausgabe – nur "offene Erstattungen" werden als offener Betrag gezeigt.
const ERSTATTUNG_CATS = ['Firmenwagen','Material','Büro','Reise','Bewirtung','Sonstiges'];

function erstattungenCard() {
  const list = [...(state.erstattungen||[])].sort((a,b) => {
    // offen zuerst, dann nach Datum absteigend
    if ((a.status==='offen') !== (b.status==='offen')) return a.status==='offen' ? -1 : 1;
    return (b.date||'').localeCompare(a.date||'');
  });
  const offen     = list.filter(e => e.status !== 'erstattet').reduce((s,e)=>s+(+e.amount||0),0);
  const erstattet = list.filter(e => e.status === 'erstattet').reduce((s,e)=>s+(+e.amount||0),0);
  const offenCount = list.filter(e => e.status !== 'erstattet').length;

  const catOpts = (sel) => ERSTATTUNG_CATS.map(c =>
    '<option value="' + c + '"' + (c===sel?' selected':'') + '>' + c + '</option>').join('');

  const rowsHtml = list.map(e => {
    const isErstattet = e.status === 'erstattet';
    return '<tr>' +
      '<td><input type="date" value="' + (e.date||'') + '" onchange="updateErstattung(\'' + e.id + '\',\'date\',this.value)" style="width:135px"/></td>' +
      '<td><input type="text" value="' + (e.desc||'').replace(/"/g,'&quot;') + '" onchange="updateErstattung(\'' + e.id + '\',\'desc\',this.value)" placeholder="z.B. Öl Firmenwagen"/></td>' +
      '<td><select onchange="updateErstattung(\'' + e.id + '\',\'category\',this.value)" style="width:130px">' + catOpts(e.category) + '</select></td>' +
      '<td style="white-space:nowrap"><input type="number" value="' + (+e.amount||0).toFixed(2) + '" step="0.01" onchange="updateErstattung(\'' + e.id + '\',\'amount\',+this.value)" style="width:90px;text-align:right"/> ' + currencySymbol() + '</td>' +
      '<td><select onchange="setErstattungStatus(\'' + e.id + '\',this.value)" style="width:110px">' +
        '<option value="offen"' + (!isErstattet?' selected':'') + '>🟠 offen</option>' +
        '<option value="erstattet"' + (isErstattet?' selected':'') + '>🟢 erstattet</option>' +
      '</select></td>' +
      '<td><input type="date" value="' + (e.erstattetAm||'') + '" onchange="updateErstattung(\'' + e.id + '\',\'erstattetAm\',this.value)" style="width:135px"' + (isErstattet?'':' disabled') + '/></td>' +
      '<td><input type="text" value="' + (e.note||'').replace(/"/g,'&quot;') + '" onchange="updateErstattung(\'' + e.id + '\',\'note\',this.value)" placeholder="Notiz…"/></td>' +
      '<td style="white-space:nowrap">' + (() => { const _k=kontoById(e.kontoId||defaultKontoId()); const _kn=_k?_k.name:'Konto'; const _cf=_k?_k.cashflow:true; return '<button class="btn-icon" title="Konto: ' + _kn + ' – klicken zum Ändern" onclick="pickErstattungKonto(\'' + e.id + '\')" style="width:auto;min-width:0;padding:0 8px;font-size:12px;white-space:nowrap;gap:4px">' + (_cf?'🏦':'📈') + ' ' + _kn + '</button>'; })() + '</td>' +
      '<td><button class="btn-icon danger" onclick="deleteErstattung(\'' + e.id + '\')" ' + lockAttr() + '>×</button></td>' +
      '</tr>';
  }).join('');

  const addRow =
    '<tr class="erstattung-add-row" style="background:var(--surface)">' +
    '<td><input type="date" id="erad_date" value="' + today() + '" style="width:135px"/></td>' +
    '<td><input type="text" id="erad_desc" placeholder="z.B. Öl Firmenwagen" ' +
      'onkeydown="if(event.key===\'Enter\'){document.getElementById(\'eraddbtn\').click();}"/></td>' +
    '<td><select id="erad_cat" style="width:130px">' + catOpts('Firmenwagen') + '</select></td>' +
    '<td style="white-space:nowrap"><input type="number" id="erad_amount" step="0.01" placeholder="0,00" style="width:90px;text-align:right" ' +
      'onkeydown="if(event.key===\'Enter\'){document.getElementById(\'eraddbtn\').click();}"/> ' + currencySymbol() + '</td>' +
    '<td style="color:var(--muted);font-size:11px">🟠 offen</td>' +
    '<td></td>' +
    '<td><input type="text" id="erad_note" placeholder="Notiz…" ' +
      'onkeydown="if(event.key===\'Enter\'){document.getElementById(\'eraddbtn\').click();}"/></td>' +
    '<td style="color:var(--muted);font-size:11px">Standard-Konto</td>' +
    '<td><button id="eraddbtn" class="btn-icon" style="color:#0f766e;font-weight:800;font-size:18px" onclick="quickAddErstattung()" ' + lockAttr() + ' title="Auslage hinzufügen">+</button></td>' +
    '</tr>';

  return '<div class="card">' +
    '<div class="card-header"><h3>💶 Auslagen & Erstattungen</h3>' +
      '<span class="badge badge-muted">' + list.length + ' Einträge</span></div>' +
    '<div style="font-size:11px;color:var(--muted);margin:-6px 0 12px">' +
      'Verauslagtes Geld, das dir erstattet wird (z.B. Öl/Tanken Firmenwagen). Voll abgebildet: Die Auslage mindert ab ihrem Datum das gewählte Konto; sobald „erstattet", kommt der Betrag am Erstattungsdatum wieder herein. So siehst du die Delle im Kontostand bis zur Erstattung.' +
    '</div>' +
    '<div class="kpi-grid kpi-grid-3" style="margin-bottom:14px">' +
      '<div class="kpi"><div class="kpi-label">Offene Erstattungen</div><div class="kpi-value ' + (offen>0?'negative':'') + '">' + fmtEur(offen) + '</div><div class="kpi-sub">' + offenCount + ' offen</div></div>' +
      '<div class="kpi"><div class="kpi-label">Bereits erstattet</div><div class="kpi-value positive">' + fmtEur(erstattet) + '</div></div>' +
    '</div>' +
    '<div class="table-wrap"><table>' +
    '<thead><tr><th>Datum</th><th>Beschreibung</th><th>Kategorie</th><th style="text-align:right">Betrag</th><th>Status</th><th>Erstattet am</th><th>Notiz</th><th>Konto</th><th></th></tr></thead>' +
    '<tbody>' + rowsHtml + addRow + '</tbody></table></div>' +
    '</div>';
}

function quickAddErstattung() {
  if (!requireUnlocked()) return;
  const dateV  = (document.getElementById('erad_date') && document.getElementById('erad_date').value) || today();
  const desc   = (document.getElementById('erad_desc') && document.getElementById('erad_desc').value) || '';
  const cat    = (document.getElementById('erad_cat') && document.getElementById('erad_cat').value) || 'Sonstiges';
  const amount = +(document.getElementById('erad_amount') && document.getElementById('erad_amount').value) || 0;
  const note   = (document.getElementById('erad_note') && document.getElementById('erad_note').value) || '';
  if (!amount) { showToast('Bitte Betrag eingeben','error'); const a=document.getElementById('erad_amount'); if(a)a.focus(); return; }
  state.erstattungen = state.erstattungen || [];
  state.erstattungen.push({ id: uid(), date: dateV, desc, category: cat, amount, status: 'offen', erstattetAm: '', note, kontoId: defaultKontoId() });
  saveData(); renderPage(); showToast('Auslage hinzugefügt');
}
function updateErstattung(id, f, v) {
  if (!requireUnlocked()) return;
  const e = (state.erstattungen||[]).find(x => String(x.id) === String(id));
  if (e) { e[f] = v; saveData(); }
}
function setErstattungStatus(id, status) {
  if (!requireUnlocked()) return;
  const e = (state.erstattungen||[]).find(x => String(x.id) === String(id));
  if (!e) return;
  e.status = status;
  if (status === 'erstattet' && !e.erstattetAm) e.erstattetAm = today();
  if (status !== 'erstattet') e.erstattetAm = '';
  saveData(); renderPage();
}
function deleteErstattung(id) {
  if (!requireUnlocked()) return;
  if (moveToTrash('erstattungen', id, 'Auslage/Erstattung')) { renderPage(); showToast('In Papierkorb verschoben','info'); }
}
async function pickErstattungKonto(id) {
  if (!requireUnlocked()) return;
  const e = (state.erstattungen||[]).find(x => String(x.id) === String(id)); if (!e) return;
  const kid = await askKontoWahl({
    title: 'Auslage – welches Konto?', icon: '💶',
    message: 'Auslage/Erstattung' + (e.desc?(' ('+e.desc+')'):'') + ' diesem Konto zuordnen (Abzug bei Auslage, Gutschrift bei Erstattung):',
    kontoId: e.kontoId || defaultKontoId(),
  });
  if (kid) { e.kontoId = kid; saveData(); if (typeof updateBadges==='function') updateBadges(); renderPage();
    const k = kontoById(kid); if (k) showToast('Konto: ' + k.name, 'info'); }
}

// Ermittelt die gültigen Sätze für eine Reise. Maßgeblich sind Land und
// Reisedatum – NICHT die beim Anlegen gespeicherten Werte. Sonst würde eine
// Reise für immer mit einem veralteten Satz rechnen, auch wenn die
// Pauschbeträge inzwischen aktualisiert wurden.
// Rechnet markierte Reisen (Migration v4) mit den aktuellen Sätzen neu durch.
function spesenNeuBerechnen() {
  let n = 0;
  Object.keys(state.years || {}).forEach(jr => {
    const yd = state.years[jr];
    if (!yd || !Array.isArray(yd.spesen)) return;
    yd.spesen.forEach(s => {
      if (!s || !s._neuBerechnen) return;
      delete s._neuBerechnen;
      try { calcSpesen(s); n++; } catch(e) { console.error('Spesen-Neuberechnung:', e); }
    });
  });
  if (n) { saveData(); console.log('[Spesen] ' + n + ' Reise(n) auf aktuelle Sätze gebracht'); }
}

function spesenSaetzeFuerReise(s) {
  if (!s || !s.country || s.country === 'Deutschland') return { halb: 14, ganz: 28 };
  const t = spesenSatzFuer(s.country);
  if (t) return { halb: t.halb, ganz: t.ganz };
  // Land unbekannt (z.B. eigene Eingabe) → gespeicherte Werte behalten
  return { halb: +s.rateHalf || 14, ganz: +s.ratePerDay || 28 };
}

function calcSpesen(s) {
  if (!s.dateFrom) return;
  // Sätze immer frisch aus der aktiven Tabelle holen und mitspeichern,
  // damit Anzeige und Berechnung übereinstimmen.
  const saetze = spesenSaetzeFuerReise(s);
  s.rateHalf   = saetze.halb;
  s.ratePerDay = saetze.ganz;
  const rH = saetze.halb;
  const rG = saetze.ganz;

  // Use manually entered anreise/vorOrt if available, else auto-calc from dates
  let halfDays, fullDays;
  if (s.anreise !== undefined || s.vorOrt !== undefined) {
    halfDays = +(s.anreise || 0);
    fullDays  = +(s.vorOrt  || 0);
  } else if (s.dateFrom && s.dateTo) {
    const totalDays = Math.round((new Date(s.dateTo)-new Date(s.dateFrom))/(1000*60*60*24))+1;
    halfDays = totalDays <= 1 ? 1 : 2;
    fullDays  = Math.max(0, totalDays - 2);
  } else {
    halfDays = 1; fullDays = 0;
  }

  // Basis-Spesen berechnen
  const basis = halfDays * rH + fullDays * rG;
  let detail = '';
  if (halfDays > 0) detail += halfDays + '× ½ Tag';
  if (fullDays > 0)  detail += (detail?', ':'')+fullDays+'× ganzer Tag';
  if (!detail) detail = '0 Tage';

  // Mahlzeitenkürzung: immer % vom vollen Tagessatz (rG = 28€ o.ä.)
  // Frühstück: 20%, Mittag: 40%, Abend: 40%
  const anzFrueh  = Math.max(0, +(s.fruehstueck||0));
  const anzMittag = Math.max(0, +(s.mittagessen||s.mittag||0));
  const anzAbend  = Math.max(0, +(s.abendessen||s.abend||0));
  const kuerzung  = Math.round((anzFrueh * rG * 0.20 + anzMittag * rG * 0.40 + anzAbend * rG * 0.40) * 100) / 100;

  if (kuerzung > 0) {
    const kParts = [];
    if (anzFrueh)  kParts.push(`${anzFrueh}× Frühstück −${fmtEur(rG*0.20)}`);
    if (anzMittag) kParts.push(`${anzMittag}× Mittag −${fmtEur(rG*0.40)}`);
    if (anzAbend)  kParts.push(`${anzAbend}× Abend −${fmtEur(rG*0.40)}`);
    detail += ` | Kürzung: ${kParts.join(', ')}`;
  }

  s.allowance = Math.max(0, Math.round((basis - kuerzung) * 100) / 100);
  s.spesenDetail = detail;
  s.month = s.dateFrom.slice(0, 7);
}

function speseRow(s) {
  spesePosSync(s, 'ausgaben'); spesePosSync(s, 'auslagen');
  calcSpesen(s);
  // An-/Abreise Tage und Vor-Ort Tage berechnen
  const from = s.dateFrom||''; const to = s.dateTo||'';
  const totalDays = from && to ? Math.round((new Date(to)-new Date(from))/(1000*60*60*24))+1 : 0;
  const anAbreiseTage = totalDays <= 1 ? 1 : 2;
  const vorOrtTage = Math.max(0, totalDays - 2);
  const saldo    = (s.allowance||0) - (+s.ausgaben||0);
  const zuUeberweisen = (s.allowance||0) + (s.auslagen||0);
  const rec = speseReceived(s);
  const countryOpts = aktiveSpesenSaetze().filter(l => l.land !== 'Deutschland')
    .map(l => `<option value="${l.land}" ${l.land===s.country?'selected':''}>${l.land} (${l.halb}€/${l.ganz}€)</option>`).join('');
  const deutschlandOpt = `<option value="Deutschland" ${'Deutschland'===s.country?'selected':''}>Deutschland (14€/28€)</option>`;
  return `<tr id="spese_${s.id}">
    <td><input type="date" value="${from}" onchange="updateSpeseDate('${s.id}','dateFrom',this.value)" style="width:145px"/></td>
    <td>
      <select onchange="updateSpeseCountry('${s.id}',this.value)" style="width:160px">
        <option value="">– Land –</option>
        ${deutschlandOpt}
        ${countryOpts}
      </select>
    </td>
    <td><input type="text" value="${s.kunde||''}" onchange="updateSpese('${s.id}','kunde',this.value)" placeholder="Kunde…" style="width:140px"/></td>
    <td style="text-align:center"><input type="number" value="${s.anreise||anAbreiseTage}" min="0" max="30" onchange="updateSpese('${s.id}','anreise',+this.value);recalcSpeseRow('${s.id}')" style="width:45px;text-align:center"/></td>
    <td style="text-align:center"><input type="number" value="${s.vorOrt||vorOrtTage}" min="0" max="30" onchange="updateSpese('${s.id}','vorOrt',+this.value);recalcSpeseRow('${s.id}')" style="width:45px;text-align:center"/></td>
    <td style="text-align:center"><input type="number" value="${s.fruehstueck||0}" min="0" onchange="updateSpese('${s.id}','fruehstueck',+this.value);recalcSpeseRow('${s.id}')" style="width:45px;text-align:center"/></td>
    <td style="text-align:center"><input type="number" value="${s.mittagessen||0}" min="0" onchange="updateSpese('${s.id}','mittagessen',+this.value);recalcSpeseRow('${s.id}')" style="width:45px;text-align:center"/></td>
    <td style="text-align:center"><input type="number" value="${s.abendessen||0}" min="0" onchange="updateSpese('${s.id}','abendessen',+this.value);recalcSpeseRow('${s.id}')" style="width:45px;text-align:center"/></td>
    ${speseAmountCell(s,'ausgaben','sp_ausg_'+s.id)}
    <td class="amount positive">${fmtEur(s.allowance||0)}</td>
    <td class="amount ${rec?(saldo>=0?'positive':'negative'):''}"${rec?'':' style="opacity:.5" title="Pauschale noch nicht erhalten – bis dahin zählen nur die Ausgaben zum Konto, die Pauschale kommt erst mit „✓ erhalten" hinzu"'}>${saldo>=0?'+':''}${fmtEur(saldo)}</td>
    ${speseAmountCell(s,'auslagen','sp_ausl_'+s.id)}
    <td class="amount ${zuUeberweisen>=0?'positive':'negative'}" style="font-weight:700">${fmtEur(zuUeberweisen)}</td>
    <td style="white-space:nowrap">
      <button class="btn-icon" onclick="toggleSpeseReceived('${s.id}')" title="${rec?'Pauschale ist ausgezahlt – zählt zum Konto. Klicken = auf „offen" setzen.':'Pauschale noch nicht ausgezahlt – aktuell zählen nur die Ausgaben zum Konto. Klicken = als „erhalten" markieren.'}" style="width:auto;min-width:0;padding:0 8px;font-size:12px;white-space:nowrap;gap:4px;color:${rec?'var(--green)':'#d97706'}">${rec?'✓ erhalten':'⏳ offen'}</button>
      ${(() => { const _k=kontoById(s.kontoId||defaultKontoId()); const _kn=_k?_k.name:'Konto'; const _cf=_k?_k.cashflow:true; return `<button class="btn-icon" title="Konto (Spesen-Saldo): ${_kn} – klicken zum Ändern" onclick="pickSpeseKonto('${s.id}')" style="width:auto;min-width:0;padding:0 8px;font-size:12px;white-space:nowrap;gap:4px">${_cf?'🏦':'📈'} ${_kn}</button>`; })()}<button class="btn-icon danger" onclick="deleteSpese('${s.id}')">×</button></td>
  </tr>`;
}

function updateSpeseCountry(id, land) {
  if (!requireUnlocked()) return;
  const s = state.spesen.find(x=>String(x.id) === String(id));
  if (!s) return;
  s.country = land;
  if (land === 'Deutschland') { s.rateHalf = 14; s.ratePerDay = 28; }
  else {
    const l = spesenSatzFuer(land);
    if (l) { s.rateHalf = l.halb; s.ratePerDay = l.ganz; }
  }
  calcSpesen(s);
  saveData();
  renderPage();
}

function updateSpeseDate(id, field, val) {
  if (!requireUnlocked()) return;
  const s = state.spesen.find(x=>String(x.id) === String(id));
  if (!s) return;
  s[field] = val;
  s.month = (s.dateFrom||val).slice(0,7);
  calcSpesen(s);
  saveData();
  renderPage();
}

function recalcSpeseRow(id) {
  const s = state.spesen.find(x=>String(x.id) === String(id));
  if (!s) return;
  calcSpesen(s);          // Pauschale (allowance) neu berechnen
  saveData();
  const row = document.getElementById('spese_'+id);
  if (!row) return;
  const cells = row.querySelectorAll('td');
  const saldo = (+(s.allowance||0)) - (+(s.ausgaben||0));
  const zuUeberweisen = (s.allowance||0) + (s.auslagen||0);
  // col 9 = Spesenbetrag (allowance), col 10 = saldo, col 12 = zuUeberweisen
  if (cells[9])  { cells[9].textContent = fmtEur(s.allowance||0); }
  if (cells[10]) { const _rec=speseReceived(s); cells[10].className='amount '+(_rec?(saldo>=0?'positive':'negative'):''); cells[10].style.opacity=_rec?'':'0.5'; cells[10].textContent=(saldo>=0?'+':'')+fmtEur(saldo); }
  if (cells[12]) { cells[12].className='amount '+(zuUeberweisen>=0?'positive':'negative'); cells[12].style.fontWeight='700'; cells[12].textContent=fmtEur(zuUeberweisen); }
}

function openSpeseModal() {
  if (!requireUnlocked()) return;
  const modal = document.getElementById('speseModal');
  if (!modal) { addSpese(); return; }
  document.getElementById('sm_dateFrom').value = today();
  document.getElementById('sm_dateTo').value = today();
  document.getElementById('sm_country').value = 'Deutschland';
  document.getElementById('sm_kunde').value = '';
  document.getElementById('sm_auslagen').value = '0';
  document.getElementById('sm_note').value = '';
  modal.classList.remove('hidden');
  setTimeout(() => document.getElementById('sm_kunde')?.focus(), 100);
}
function closeSpeseModal() {
  document.getElementById('speseModal')?.classList.add('hidden');
}
function saveSpeseModal() {
  if (!requireUnlocked()) return;
  const dateFrom = document.getElementById('sm_dateFrom')?.value || today();
  const dateTo   = document.getElementById('sm_dateTo')?.value   || today();
  const country  = document.getElementById('sm_country')?.value  || 'Deutschland';
  const kunde    = document.getElementById('sm_kunde')?.value    || '';
  const auslagen = +(document.getElementById('sm_auslagen')?.value) || 0;
  const note     = document.getElementById('sm_note')?.value     || '';
  const s = { id: uid(), dateFrom, dateTo, date: dateFrom,
    country, land: country, kunde,
    anreise: dateTo === dateFrom ? 1 : 2,
    vorOrt:  dateTo === dateFrom ? 0 : Math.max(0, Math.round((new Date(dateTo)-new Date(dateFrom))/(1000*60*60*24))-1),
    fruehstueck:0, mittagessen:0, abendessen:0,
    ausgaben:0, auslagen, note,
    kontoId: defaultKontoId(),
    month: dateFrom.slice(0,7)
  };
  calcSpesen(s);
  state.spesen = state.spesen || [];
  state.spesen.push(s);
  saveData(); closeSpeseModal(); renderPage();
  showToast('Reise gespeichert');
}
function addSpese(){
  if (!requireUnlocked()) return;const s={id:uid(),month:currentMonth,country:'Deutschland',dateFrom:today(),dateTo:today(),kunde:'',rateHalf:14,ratePerDay:28,allowance:0,expenses:0,auslagen:0,kontoId:defaultKontoId()};calcSpesen(s);state.spesen.push(s);saveData();const tbody=el('spesenTable');if(tbody){const last=tbody.lastElementChild;tbody.insertBefore(createRowEl(speseRow(s)),last);}}
async function pickSpeseKonto(id) {
  if (!requireUnlocked()) return;
  const s = state.spesen.find(x => String(x.id) === String(id)); if (!s) return;
  const kid = await askKontoWahl({
    title: 'Spesen – welches Konto?', icon: '✈️',
    message: 'Spesen-Saldo' + (s.kunde?(' ('+s.kunde+')'):'') + ' diesem Konto zuordnen:',
    kontoId: s.kontoId || defaultKontoId(),
  });
  if (kid) { s.kontoId = kid; saveData(); if (typeof updateBadges==='function') updateBadges(); renderPage();
    const k = kontoById(kid); if (k) showToast('Konto: ' + k.name, 'info'); }
}
function updateSpese(id,f,v){
  if (!requireUnlocked()) return;const s=state.spesen.find(x=>String(x.id) === String(id));if(s){s[f]=v;saveData();}}
function deleteSpese(id) {
  if (!requireUnlocked()) return;
  if (moveToTrash('spesen', id, 'Reise')) { renderPage(); showToast('In Papierkorb verschoben','info'); }
}

// ── PAGE: FIXKOSTEN ───────────────────────────────────────────────────────
let fixkostenFilter = 'alle';

function setFixkostenFilter(cat) {
  fixkostenFilter = cat;
  renderPage();
}

function fixkosten() {
  const items = fixkostenForMonth(currentMonth);
  const total = items.reduce((s,f) => s+fixkostBetrag(f, currentMonth), 0);
  const byCat = {};
  items.forEach(f => {
    const cat = f.category || f.cat || 'Sonstiges';
    byCat[cat] = (byCat[cat]||0) + fixkostBetrag(f, currentMonth);
  });
  const catEntries = Object.entries(byCat).sort((a,b) => b[1]-a[1]);

  // Alle vorkommenden Kategorien (über alle Fixkosten, nicht nur aktive) für den Filter
  const alleKats = [...new Set((state.fixkosten||[]).map(f => f.category || f.cat || 'Sonstiges'))].sort();
  if (fixkostenFilter !== 'alle' && !alleKats.includes(fixkostenFilter)) fixkostenFilter = 'alle';
  const gefiltert = (state.fixkosten||[]).filter(f => fixkostenFilter === 'alle' || (f.category || f.cat || 'Sonstiges') === fixkostenFilter);
  const filterChip = (val, label) => `<button onclick="setFixkostenFilter('${val}')" style="font-size:12px;padding:6px 12px;border-radius:999px;cursor:pointer;border:1px solid ${fixkostenFilter===val?'var(--accent)':'var(--border)'};background:${fixkostenFilter===val?'color-mix(in srgb,var(--accent) 16%,transparent)':'transparent'};color:${fixkostenFilter===val?'var(--accent)':'var(--muted)'}">${label}</button>`;

  return `${lockBanner()}
    
    <div class="kpi-grid mb-2" style="grid-template-columns:repeat(auto-fit,minmax(140px,1fr))">
      ${catEntries.map(([c,amt]) => `<div class="kpi"><div class="kpi-label">${c}</div><div class="kpi-value neutral">${fmtEur(amt)}</div></div>`).join('')}
    </div>
    <div class="card">
      <div class="card-header">
        <h3>Fixkosten ${monthLabel(currentMonth)}</h3>
        <div class="actions">
          <span class="badge badge-muted">Gesamt: ${fmtEur(total)}</span>
          <button class="btn btn-ghost btn-sm" onclick="vertraegePruefen()" ${lockAttr()} title="Alle Verträge durchgehen und geänderte Beträge mit Datum eintragen">🔍 Verträge prüfen</button>
          <button class="btn btn-primary btn-sm" onclick="addFixkosten()" ${lockAttr()}>+ Posten</button>
        </div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px;align-items:center">
        <span style="font-size:12px;color:var(--muted);margin-right:4px">Filter:</span>
        ${filterChip('alle','Alle')}
        ${alleKats.map(c => filterChip(c, c)).join('')}
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th>Bezeichnung</th><th>Kategorie</th><th>Rhythmus</th><th>Gültig von</th><th>Gültig bis</th><th>Vertragsende</th><th>Fällig am</th><th style="text-align:right">Betrag</th><th></th></tr></thead>
        <tbody>
          ${gefiltert.map(f => {
            const active = fixkostenAktivImMonat(f, currentMonth);
            const _istSparen = f.sparenLink && (f.category === 'Sparen' || f.cat === 'Sparen');
            const _istBargeld = _istSparen && (!f.sparenLink.sparTyp || f.sparenLink.sparTyp === 'bargeld');
            let _zielBtn = '';
            if (_istBargeld) {
              if (f.sparenLink.extern) {
                _zielBtn = `<button class="btn-icon" title="Sparen extern – Geld verlässt alle Konten. Klicken zum Ändern." onclick="pickFixkZielkonto('${f.id}')" style="width:auto;min-width:0;padding:0 8px;font-size:12px;white-space:nowrap;gap:4px">🌍 Extern</button>`;
              } else {
                const _zk = kontoById(f.sparenLink.zielkonto);
                const _zkn = _zk ? _zk.name : '— Zielkonto —';
                _zielBtn = `<button class="btn-icon" title="Zielkonto (wohin gespart wird): ${_zkn} – klicken zum Ändern" onclick="pickFixkZielkonto('${f.id}')" style="width:auto;min-width:0;padding:0 8px;font-size:12px;white-space:nowrap;gap:4px">💸 ${_zkn}</button>`;
              }
            }
            // Ziel-Depot-Button (nur Wertpapier-Sparpläne): wohin in „Sparen & Depot" gebucht wird
            let _depotBtn = '';
            if (_istSparen && !_istBargeld) {
              const _dp = (f.sparenLink.zielDepot || '— Depot —');
              _depotBtn = `<button class="btn-icon" title="Ziel-Depot in „Sparen & Depot": ${String(_dp).replace(/"/g,'&quot;')} – klicken zum Zuordnen" onclick="linkSparplanDepot('${f.id}')" style="width:auto;min-width:0;padding:0 8px;font-size:12px;white-space:nowrap;gap:4px">🎯 ${String(_dp).replace(/</g,'&lt;')}</button>`;
            }
            // Von-Konto-Button (Quelle der Fixkost)
            const _vk = kontoById(f.kontoId || defaultKontoId());
            const _vkn = _vk ? _vk.name : 'Default';
            const _vonBtn = `<button class="btn-icon" title="Von Konto (woher das Geld abgeht): ${_vkn} – klicken zum Ändern" onclick="pickFixkKonto('${f.id}')" style="width:auto;min-width:0;padding:0 8px;font-size:12px;white-space:nowrap;gap:4px">🏦 ${_vkn}</button>`;
            return `<tr style="${active?'':'opacity:.4'}">
              <td><input type="text" value="${f.name}" title="${String(f.name||'').replace(/"/g,'&quot;')}" onchange="updateFixk('${f.id}','name',this.value)" style="min-width:300px" />${fixVertragsInfo(f)}</td>
              <td><select onchange="updateFixk('${f.id}','category',this.value)">${['Wohnen','Versicherung','Abo','Kredit','Sparen','Freizeit','Sonstiges'].map(c=>`<option value="${c}" ${c===(f.category||f.cat)?'selected':''}>${c}</option>`).join('')}</select></td>
              <td><select onchange="updateFixk('${f.id}','interval',+this.value)" style="min-width:128px" title="Wie oft wird abgebucht? Voller Betrag im ersten Monat des Intervalls.">${[[1,'monatlich'],[2,'alle 2 Monate'],[3,'alle 3 Monate'],[6,'alle 6 Monate'],[12,'jährlich']].map(([v,l])=>`<option value="${v}" ${(+f.interval||1)===v?'selected':''}>${l}</option>`).join('')}</select></td>
              <td><input type="month" value="${f.start}" onchange="updateFixk('${f.id}','start',this.value)" style="width:145px"/></td>
              <td><input type="month" value="${f.end}" onchange="updateFixk('${f.id}','end',this.value)" style="width:145px"/></td>
              <td><input type="month" value="${f.laufzeitEnde||''}" onchange="updateFixk('${f.id}','laufzeitEnde',this.value)" style="width:145px" title="Echtes Vertragsende – wird beim Jahreswechsel übernommen; leer = unbefristet"/></td>
              <td><input type="number" value="${f.day||1}" onchange="updateFixk('${f.id}','day',+this.value)" style="width:60px;text-align:center" min="1" max="31"/></td>
              <td style="white-space:nowrap">${fixkostAenderung(f, currentMonth) && !hatAktiveDynamik(f)
                ? `<input type="number" readonly value="${fixkostBetrag(f, currentMonth).toFixed(2)}" onclick="openBetragModal('${f.id}')" style="width:90px;text-align:right;cursor:pointer" title="Gültiger Betrag in diesem Monat – zum Ändern klicken (Grundbetrag ${fmtEur(+f.amount||0)})"/>`
                : `<input type="number" value="${(+f.amount||0).toFixed(2)}" onchange="updateFixk('${f.id}','amount',+this.value)" step="0.01" style="width:90px;text-align:right" title="Grundbetrag${hatAktiveDynamik(f)?' (ohne Dynamik)':''}"/>`} ${currencySymbol()}${(() => { if (!hatAktiveDynamik(f)) return ''; const eff = fixkostBetrag(f, currentMonth); const d = f.dynamik; const istZukunft = d.abMonat > currentMonth; const lbl = istZukunft ? ('ab ' + monthLabel(d.abMonat)) : 'akt.'; const wlbl = d.typ==='prozent' ? ('+'+fmt(+d.wert||0)+' %') : ('+'+fmtEur(+d.wert||0)); return `<div style="font-size:10px;color:var(--accent);white-space:nowrap;margin-top:2px" title="Dynamik ${wlbl}${d.intervallMonate>0?(' alle '+d.intervallMonate+' Monate'):' einmalig'} ab ${monthLabel(d.abMonat)}">⚡ ${fmtEur(eff)} ${lbl}</div>`; })()}${(f.betraege || []).length ? '<div style="font-size:10px;color:var(--accent);white-space:nowrap;margin-top:2px">' + aenderungHinweis(f.betraege, currentMonth, fmtEur) + '</div>' : ''}</td>
              <td class="fix-aktionen">${versFuerFix(f) ? '' : `<button class="btn-icon" title="Vertrag dazu anlegen (Anbieter, Nummer, Kündigungsfrist, Dokument)" onclick="fixVertragAnlegen('${f.id}')" style="width:auto;min-width:0;padding:0 8px;font-size:12px">📄</button>`}${f.gekuendigtZum ? '' : `<button class="btn-icon" title="Kündigen zum Datum – optional durch neuen Tarif ersetzen" onclick="vertragKuendigen('fix','${f.id}')" style="width:auto;min-width:0;padding:0 8px;font-size:12px">🚫</button>`}<button class="btn-icon" title="Betrag ändern ab einem Datum (Vertrag läuft weiter)" onclick="openBetragModal('${f.id}')" style="width:auto;min-width:0;padding:0 8px;font-size:12px;${(f.betraege||[]).length?'color:var(--accent)':''}">✏️</button><button class="btn-icon" title="Dynamik (automatische Erhöhung) einrichten/bearbeiten" onclick="openDynamikModal('${f.id}')" style="width:auto;min-width:0;padding:0 8px;font-size:12px;${hatAktiveDynamik(f)?'color:var(--accent)':''}">⚡</button>${_vonBtn}${_zielBtn}${_depotBtn}<button class="btn-icon danger" onclick="deleteFixk('${f.id}')">×</button></td>
            </tr>`;
          }).join('')}
        </tbody>
      </table></div>
    </div>`;
}

// Auswahl-Dialog: Ziel-Depot für einen Wertpapier-Sparplan wählen. Liefert einen
// Depotnamen, den Sentinel '__new__' oder null (Abbruch).
function askDepotWahl(opts) {
  return new Promise((resolve) => {
    const o = opts || {};
    const depots = [...new Set((state.sparen||[]).map(s => s.depot).filter(dp => dp && !/^Auto \(/.test(dp)))].sort((a,b)=>String(a).localeCompare(b));
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.7);z-index:99999;display:flex;align-items:center;justify-content:center;padding:20px;backdrop-filter:blur(4px)';
    const listHtml = depots.length ? depots.map(dp =>
      '<button class="depot-wahl-btn" data-dp="' + String(dp).replace(/"/g,'&quot;') + '" style="display:flex;justify-content:space-between;align-items:center;width:100%;text-align:left;padding:11px 14px;margin:5px 0;border:1px solid ' + (dp===o.current?'var(--accent)':'var(--border)') + ';border-radius:8px;background:transparent;color:var(--text);cursor:pointer;font-size:14px"><strong>' + String(dp).replace(/</g,'&lt;') + '</strong>' + (dp===o.current?'<span style="color:var(--accent);font-size:11px">aktuell</span>':'') + '</button>'
    ).join('') : '<p style="color:var(--muted);font-size:13px;margin:6px 0">Noch keine Depots in „Sparen & Depot" gefunden – lege unten eines an.</p>';
    overlay.innerHTML =
      '<div style="background:var(--surface);color:var(--text);border:1px solid var(--border);border-radius:12px;max-width:460px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.5);max-height:82vh;display:flex;flex-direction:column">' +
        '<div style="padding:18px 22px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:12px"><div style="font-size:26px;line-height:1">🎯</div><h3 style="margin:0;font-size:16px;color:var(--text)">Ziel-Depot wählen</h3></div>' +
        '<div style="padding:14px 22px;overflow:auto"><p style="margin:0 0 10px;font-size:13px;color:var(--muted)">In welches Depot in „Sparen &amp; Depot" soll dieser Sparplan gebucht werden?</p>' + listHtml +
          '<button class="depot-wahl-btn" data-dp="__new__" style="display:flex;align-items:center;gap:8px;width:100%;text-align:left;padding:11px 14px;margin:12px 0 2px;border:1px dashed var(--border);border-radius:8px;background:transparent;color:var(--text);cursor:pointer;font-size:14px"><strong>➕ Neues Depot (Name eingeben)</strong></button>' +
        '</div>' +
        '<div style="padding:12px 22px;border-top:1px solid var(--border);display:flex;justify-content:flex-end;background:var(--surface-2);border-radius:0 0 12px 12px"><button class="btn btn-ghost" data-dp="__cancel__">Abbrechen</button></div>' +
      '</div>';
    document.body.appendChild(overlay);
    function cleanup(v) { overlay.remove(); resolve(v); }
    overlay.querySelectorAll('[data-dp]').forEach(b => b.addEventListener('click', () => { const v = b.getAttribute('data-dp'); cleanup(v === '__cancel__' ? null : v); }));
    overlay.addEventListener('click', (e) => { if (e.target === overlay) cleanup(null); });
  });
}
// Sparplan (Wertpapier-Fixkost) mit einem Depot in „Sparen & Depot" verknüpfen.
// Setzt sparenLink.zielDepot, hängt bestehende Auto-Einträge um und trägt fehlende nach.
async function linkSparplanDepot(id) {
  if (!requireUnlocked()) return;
  const f = (getYearData().fixkosten||[]).find(x => x.id === id); if (!f || !f.sparenLink) return;
  const wahl = await askDepotWahl({ current: f.sparenLink.zielDepot || '' });
  if (wahl === null) return;
  let depot = wahl;
  if (wahl === '__new__') {
    const nm = await uiPrompt({ title: 'Neues Depot', icon: '🎯', message: 'Name des Depots (z.B. „Mein Broker"):', value: '', placeholder: 'Depotname' });
    if (nm === null || !String(nm).trim()) return;
    depot = String(nm).trim();
  }
  f.sparenLink.zielDepot = depot;
  let moved = 0;
  (state.sparen||[]).forEach(s => { if (s.autoFromFixkostenId === f.id) { s.depot = depot; if (s.depotQuelle) delete s.depotQuelle; moved++; } });
  saveData();
  if (typeof runSparenAutoEintragung === 'function') { try { await runSparenAutoEintragung(); } catch (e) {} }
  renderPage();
  showToast('Sparplan → Depot „' + depot + '"' + (moved ? (' · ' + moved + ' Einträge umgehängt') : ''), 'info');
}

// ── Dynamik-Editor (automatische Erhöhung je Fixkost/Sparplan) ──────────────
function openDynamikModal(id) {
  if (!requireUnlocked()) return;
  const f = (state.fixkosten||[]).find(x => String(x.id) === String(id));
  if (!f) return;
  const base = +f.amount || 0;
  const d = Object.assign({ aktiv:true, typ:'prozent', wert:0, abMonat:'', intervallMonate:12, endMonat:'', uebersprungen:[] }, f.dynamik || {});
  if (!d.abMonat) d.abMonat = monthShift(thisMonth(), 1);
  if (!Array.isArray(d.uebersprungen)) d.uebersprungen = [];

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.7);z-index:99999;display:flex;align-items:center;justify-content:center;padding:20px;backdrop-filter:blur(4px)';
  document.body.appendChild(overlay);

  const effAt = (m) => fixkostBetrag({ amount: base, dynamik: d }, m);
  const termine = () => dynamikTermine({ dynamik: d }, monthShift(d.abMonat, ((+d.intervallMonate||0) > 0 ? (+d.intervallMonate) * 11 : 0)));

  function render() {
    const terms = termine();
    const rowsT = terms.length ? terms.map(s => {
      const skip = d.uebersprungen.includes(s);
      return '<label style="display:flex;align-items:center;gap:8px;padding:5px 8px;border:1px solid var(--border);border-radius:7px;margin:4px 0;font-size:13px;' + (skip?'opacity:.55':'') + '">'
        + '<input type="checkbox" data-skip="' + s + '" ' + (skip?'':'checked') + '/> '
        + '<span style="width:84px">' + monthLabel(s) + '</span>'
        + '<span style="color:var(--muted)">→ ' + fmtEur(effAt(s)) + '</span>'
        + (skip?'<span style="color:#d97706;margin-left:auto;font-size:11px">ausgesetzt</span>':'')
        + '</label>';
    }).join('') : '<p style="color:var(--muted);font-size:12px;margin:6px 0">Kein Termin – bitte Startmonat/Intervall prüfen.</p>';
    overlay.innerHTML = '<div style="background:var(--surface);color:var(--text);border:1px solid var(--border);border-radius:12px;max-width:520px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.5);max-height:88vh;display:flex;flex-direction:column">'
      + '<div style="padding:16px 20px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:10px"><div style="font-size:24px">⚡</div><div><h3 style="margin:0;font-size:16px">Dynamik – ' + escapeHtml(f.name||'Fixkost') + '</h3><div style="font-size:12px;color:var(--muted)">Grundbetrag ' + fmtEur(base) + '</div></div></div>'
      + '<div style="padding:16px 20px;overflow:auto">'
        + '<label style="display:flex;align-items:center;gap:10px;margin-bottom:14px;font-size:14px"><div class="div-switch ' + (d.aktiv?'div-switch-on':'') + '" data-act="toggle" style="cursor:pointer"><div class="div-switch-thumb"></div></div> Dynamik aktiv ' + (d.aktiv?'':'<span style="color:#d97706">(komplett ausgesetzt)</span>') + '</label>'
        + '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">'
          + '<label class="field">Art<select data-f="typ"><option value="prozent" ' + (d.typ==='prozent'?'selected':'') + '>Prozent (%)</option><option value="betrag" ' + (d.typ==='betrag'?'selected':'') + '>Betrag (€)</option></select></label>'
          + '<label class="field">Wert ' + (d.typ==='prozent'?'(%)':'(€)') + '<input type="number" step="0.01" data-f="wert" value="' + (+d.wert||0) + '"/></label>'
          + '<label class="field">Ab Monat<input type="month" data-f="abMonat" value="' + d.abMonat + '"/></label>'
          + '<label class="field">Intervall<select data-f="intervallMonate"><option value="0" ' + (+d.intervallMonate===0?'selected':'') + '>einmalig</option><option value="12" ' + (+d.intervallMonate===12?'selected':'') + '>jährlich</option><option value="6" ' + (+d.intervallMonate===6?'selected':'') + '>alle 6 Monate</option><option value="3" ' + (+d.intervallMonate===3?'selected':'') + '>alle 3 Monate</option><option value="1" ' + (+d.intervallMonate===1?'selected':'') + '>monatlich</option></select></label>'
          + '<label class="field">Ende (optional)<input type="month" data-f="endMonat" value="' + (d.endMonat||'') + '"/></label>'
        + '</div>'
        + '<div style="margin-top:12px;padding:10px 12px;background:var(--surface-2);border-radius:8px;font-size:13px">Aktueller Monat (' + monthLabel(thisMonth()) + '): <strong>' + fmtEur(effAt(thisMonth())) + '</strong>' + (d.typ==='prozent'?' · Prozent-Dynamik wirkt zusammengesetzt':'') + '</div>'
        + '<div style="margin-top:14px;font-size:12px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.05em">Termine &amp; Beträge <span style="font-weight:400;text-transform:none">(Haken entfernen = diesen Termin aussetzen)</span></div>'
        + rowsT
      + '</div>'
      + '<div style="padding:12px 20px;border-top:1px solid var(--border);display:flex;justify-content:space-between;gap:8px;background:var(--surface-2);border-radius:0 0 12px 12px">'
        + '<button class="btn btn-ghost" data-act="remove" style="color:var(--red)">Entfernen</button>'
        + '<div style="display:flex;gap:8px"><button class="btn btn-ghost" data-act="cancel">Abbrechen</button><button class="btn btn-primary" data-act="save">Speichern</button></div>'
      + '</div></div>';
    bind();
  }
  function bind() {
    overlay.querySelectorAll('[data-f]').forEach(el => el.addEventListener('change', () => {
      const k = el.getAttribute('data-f');
      let v = el.value;
      if (k === 'wert' || k === 'intervallMonate') v = +v || 0;
      d[k] = v;
      render();
    }));
    const tg = overlay.querySelector('[data-act="toggle"]'); if (tg) tg.addEventListener('click', () => { d.aktiv = !d.aktiv; render(); });
    overlay.querySelectorAll('[data-skip]').forEach(cb => cb.addEventListener('change', () => {
      const s = cb.getAttribute('data-skip');
      if (cb.checked) d.uebersprungen = d.uebersprungen.filter(x => x !== s);
      else if (!d.uebersprungen.includes(s)) d.uebersprungen.push(s);
      render();
    }));
    overlay.querySelector('[data-act="cancel"]').addEventListener('click', () => overlay.remove());
    overlay.querySelector('[data-act="remove"]').addEventListener('click', async () => {
      delete f.dynamik; saveData(); overlay.remove();
      if (typeof runSparenAutoEintragung === 'function') { try { await runSparenAutoEintragung(); } catch(e) {} }
      renderPage(); showToast('Dynamik entfernt', 'info');
    });
    overlay.querySelector('[data-act="save"]').addEventListener('click', async () => {
      d.wert = +d.wert || 0; d.intervallMonate = +d.intervallMonate || 0;
      d.uebersprungen = (d.uebersprungen || []).filter(Boolean);
      if (!d.abMonat || d.wert === 0) delete f.dynamik; else f.dynamik = d;
      saveData(); overlay.remove();
      if (typeof runSparenAutoEintragung === 'function') { try { await runSparenAutoEintragung(); } catch(e) {} }
      renderPage(); showToast('Dynamik gespeichert', 'info');
    });
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
  }
  render();
}
window.openDynamikModal = openDynamikModal;

function addFixkosten(){
  if (!requireUnlocked()) return; openFixkostenModal(); }
function openFixkostenModal() {
  const modal = document.getElementById('fixkostenModal');
  if (!modal) return;
  // Set defaults
  document.getElementById('fk_name').value = '';
  document.getElementById('fk_amount').value = '';
  document.getElementById('fk_day').value = '1';
  if (document.getElementById('fk_interval')) document.getElementById('fk_interval').value = '1';
  document.getElementById('fk_cat').value = 'Sonstiges';
  // Auto-set start to current month
  document.getElementById('fk_start').value = currentMonth;
  // Auto-set end to December of current year
  const yr = getSelectedYear();
  document.getElementById('fk_end').value = yr + '-12';
  if (document.getElementById('fk_laufzeitEnde')) document.getElementById('fk_laufzeitEnde').value = '';
  // Zielkonto-Dropdown füllen (alle Konten + Extern; Default = erstes Reserve-Konto)
  const fkz = document.getElementById('fk_spar_zielkonto');
  if (fkz) {
    const ks = getKonten();
    fkz.innerHTML = ks.map(k => '<option value="' + k.id + '">' + (k.name||'Konto') + (k.cashflow?' (Cashflow)':' (Reserve)') + '</option>').join('')
      + '<option value="__extern__">🌍 Extern (verlässt alle Konten)</option>';
    const reserve = ks.find(k => !k.cashflow);
    fkz.value = (reserve || ks[0] || {id:''}).id;
  }
  // Von-Konto-Dropdown füllen (Quelle der Fixkost; Default = erstes Cashflow-Konto)
  const fkk = document.getElementById('fk_konto');
  if (fkk) {
    const ks = getKonten();
    fkk.innerHTML = ks.map(k => '<option value="' + k.id + '">' + (k.name||'Konto') + (k.cashflow?' (Cashflow)':' (Reserve)') + '</option>').join('');
    fkk.value = defaultKontoId();
  }
  resetFkSparFelder();
  modal.classList.remove('hidden');
  setTimeout(() => { const n = document.getElementById('fk_name'); if(n) n.focus(); }, 100);
}

function closeFixkostenModal() {
  const modal = document.getElementById('fixkostenModal');
  if (modal) modal.classList.add('hidden');
}

// Spar-Details im Fixkosten-Formular: nur bei Kategorie „Sparen", Wertpapier-Felder
// nur bei ETF/Fonds/Aktie/Krypto, Zielkonto nur beim Bargeld-Sparen.
function onFkCatChange() {
  const sparen = document.getElementById('fk_cat').value === 'Sparen';
  document.getElementById('fk_sparen_section').classList.toggle('hidden', !sparen);
  onFkSparTypChange();
}
function onFkSparTypChange() {
  const wp = document.getElementById('fk_spar_typ').value !== 'bargeld';
  ['fk_wp_wrap', 'fk_wp_name_wrap', 'fk_wp_symbol_wrap', 'fk_wp_isin_wrap']
    .forEach(id => document.getElementById(id).classList.toggle('hidden', !wp));
  document.getElementById('fk_spar_zielkonto').closest('label').classList.toggle('hidden', wp);
}
function resetFkSparFelder() {
  document.getElementById('fk_spar_typ').value = 'bargeld';
  document.getElementById('fk_spar_source').value = 'cashflow';
  ['fk_wp_search', 'fk_wp_name', 'fk_wp_symbol', 'fk_wp_isin'].forEach(id => { document.getElementById(id).value = ''; });
  const res = document.getElementById('fk_wp_results');
  res.innerHTML = ''; res.style.display = 'none';
  onFkCatChange();
}
let _fkWpDebounce = null;
function onFkWpSearch(query) {
  clearTimeout(_fkWpDebounce);
  const box = document.getElementById('fk_wp_results');
  if (!query) { box.innerHTML = ''; box.style.display = 'none'; return; }
  _fkWpDebounce = setTimeout(() => searchWertpapier(query, results => {
    box.style.display = 'block';
    box.innerHTML = results.length ? '' : '<div style="padding:12px;text-align:center;color:var(--muted);font-size:12px">Keine Treffer.</div>';
    results.forEach(r => {
      const name = r.longname || r.shortname || r.symbol || '';
      const z = document.createElement('div');
      z.style.cssText = 'padding:9px 14px;border-bottom:1px solid var(--border);cursor:pointer';
      z.innerHTML = '<div style="font-size:13px;font-weight:600">' + escapeHtml(name) + '</div>' +
        '<div style="font-size:11px;color:var(--muted);font-family:monospace">' + escapeHtml(r.symbol || '') + (r.isin ? ' · ' + escapeHtml(r.isin) : '') + '</div>';
      z.addEventListener('click', () => fkWertpapierWaehlen(r, name));
      box.appendChild(z);
    });
  }), 200);
}
function fkWertpapierWaehlen(r, name) {
  const local = WERTPAPIER_DB.find(w => w.symbol === r.symbol);
  const gesuchteIsin = isinAusSuche(document.getElementById('fk_wp_search').value);
  document.getElementById('fk_wp_search').value = name;
  document.getElementById('fk_wp_name').value = name;
  document.getElementById('fk_wp_symbol').value = r.symbol || '';
  document.getElementById('fk_wp_isin').value = (local && local.isin) || r.isin || gesuchteIsin;
  const typ = (local && local.typ) || { EQUITY: 'aktie', ETF: 'etf', MUTUALFUND: 'fonds', CRYPTOCURRENCY: 'krypto' }[r.quoteType];
  if (typ) document.getElementById('fk_spar_typ').value = typ;
  document.getElementById('fk_wp_results').style.display = 'none';
  const n = document.getElementById('fk_name');
  if (!n.value.trim()) n.value = 'Sparplan ' + name;
}

async function saveFixkostenModal() {
  const name   = (document.getElementById('fk_name').value || '').trim();
  const amount = +(document.getElementById('fk_amount').value) || 0;
  const cat    = document.getElementById('fk_cat').value;
  const day    = +(document.getElementById('fk_day').value) || 1;
  const interval = +(document.getElementById('fk_interval')?.value) || 1;
  const start  = document.getElementById('fk_start').value || currentMonth;
  const end    = document.getElementById('fk_end').value || (getSelectedYear()+'-12');
  if (!name || !amount) {
    await uiAlert({ title: 'Eingabe fehlt', icon: '⚠', message: 'Bitte Bezeichnung und Betrag eingeben.' });
    return;
  }
  const f = { id: uid(), name, category: cat, cat, amount, day, interval, start, end };
  // Echtes Vertragsende (optional) – wird beim Jahreswechsel übernommen
  const lze = (document.getElementById('fk_laufzeitEnde')?.value || '').trim();
  if (lze) f.laufzeitEnde = lze;
  // Von-Konto (Quelle der Fixkost)
  f.kontoId = document.getElementById('fk_konto')?.value || defaultKontoId();

  // Sparen-Link: wenn Kategorie = Sparen
  if (cat === 'Sparen') {
    const sparTyp = document.getElementById('fk_spar_typ')?.value || 'bargeld';
    const source  = document.getElementById('fk_spar_source')?.value || 'cashflow';
    const zielRaw = document.getElementById('fk_spar_zielkonto')?.value || '';
    const extern  = sparTyp === 'bargeld' && zielRaw === '__extern__';
    // Wertpapiere haben kein Zielkonto – sie landen im Depot
    f.sparenLink = { sparTyp, source, zielkonto: (sparTyp === 'bargeld' && !extern) ? zielRaw : '', extern };
    if (sparTyp !== 'bargeld') {
      const sym = document.getElementById('fk_wp_symbol')?.value?.trim() || '';
      const wpName = document.getElementById('fk_wp_name')?.value?.trim() || '';
      if (!sym || !wpName) {
        await uiAlert({ title: 'Wertpapier fehlt', icon: '⚠', message: 'Bitte ein Wertpapier auswählen.' });
        return;
      }
      f.sparenLink.symbol = sym;
      f.sparenLink.name   = wpName;
      f.sparenLink.isin   = document.getElementById('fk_wp_isin')?.value?.trim() || '';
    }
  }

  state.fixkosten.push(f);
  saveData();
  closeFixkostenModal();
  renderPage();
  showToast('Fixkosten gespeichert');
  // Trigger Auto-Eintragung sofort für den ersten Monat
  if (f.sparenLink) await runSparenAutoEintragung();
}

// ── AUTO-EINTRAGUNG: Fixkosten "Sparen" → Sparen-/Depot-Einträge ────────
async function runSparenAutoEintragung() {
  const yr = getSelectedYear();
  const months = monthsBetween(yr + '-01', yr + '-12');
  const today_ym = new Date().toISOString().slice(0,7);
  let createdCount = 0;
  // Alle Fixkosten der Kategorie „Sparen" – auch ohne sparenLink (= einfaches Bargeld-Sparen).
  const linkedFixkosten = (state.fixkosten||[]).filter(f => (f.category === 'Sparen' || f.cat === 'Sparen'));

  for (const f of linkedFixkosten) {
    // Externe Sparpläne (verlassen alle Konten) erzeugen keinen Sparen-Eintrag.
    if (f.sparenLink && f.sparenLink.extern) continue;
    for (const m of months) {
      // Nur Monate in Gültigkeitszeitraum + nicht in Zukunft + im Rhythmus fällig
      if (f.start && m < f.start) continue;
      if (f.end && m > f.end) continue;
      if (m > today_ym) continue;  // future months not yet auto-created
      if (!fixkostenAktivImMonat(f, m)) continue;  // Rhythmus berücksichtigen
      if (!faelligkeitstagErreicht(f.day, m, today_ym)) continue;  // Fälligkeitstag noch nicht erreicht
      // Check ob bereits eingetragen (entweder Auto oder manuell mit gleichem Wertpapier+Monat)
      const sym = f.sparenLink?.symbol || '';
      const alreadyExists = (state.sparen||[]).some(s => {
        const sMonth = s.month || (s.date ? s.date.slice(0,7) : '');
        if (s.autoFromFixkostenId === f.id && sMonth === m) return true;
        if (s.txType === 'bestand') return false;   // Übertrag aus dem Vorjahr ist kein Kauf
        // Manuelle Einträge mit gleichem Wertpapier+Monat → nicht doppeln
        if (sym && sMonth === m) {
          const sSym = (s.wertpapier?.symbol) || (s.etf?.ticker) || '';
          if (sSym === sym) return true;
        }
        return false;
      });
      if (alreadyExists) continue;
      // Erstelle Eintrag - Datum = Monatsanfang
      const date = m + '-01';
      const sparTyp = f.sparenLink?.sparTyp || 'bargeld';
      const mBetrag = fixkostBetrag(f, m);   // Dynamik berücksichtigen
      const entry = {
        id: uid(),
        date,
        month: m,
        amount: mBetrag,
        kategorie: sparTyp === 'bargeld' ? 'Sparen' :
                   sparTyp === 'etf' ? 'ETF' :
                   sparTyp === 'fonds' ? 'Fonds' :
                   sparTyp === 'aktie' ? 'Aktien' : 'Krypto',
        depot: (f.sparenLink && f.sparenLink.zielDepot) ? f.sparenLink.zielDepot : ('Auto (' + f.name + ')'),
        note: 'Automatisch aus Fixkosten „' + f.name + '"',
        autoFromFixkostenId: f.id,
      };
      if (f.sparenLink && sparTyp !== 'bargeld' && f.sparenLink.symbol) {
        entry.wertpapier = {
          symbol: f.sparenLink.symbol,
          name:   f.sparenLink.name,
          isin:   f.sparenLink.isin || '',
          typ:    sparTyp,
        };
        // Try to fetch historical price for this month
        const price = await fetchWertpapierKursAtDate(f.sparenLink.symbol, date);
        if (price) {
          entry.price = price;
          entry.units = +((Math.max(0, mBetrag) / price).toFixed(6));
        }
        // Legacy etf field
        entry.etf = { name: f.sparenLink.name, ticker: f.sparenLink.symbol, isin: f.sparenLink.isin || '' };
      }
      state.sparen.push(entry);
      createdCount++;
    }
  }
  if (createdCount > 0) {
    saveData();
    showToast(createdCount + ' Sparen-Eintrag/e automatisch erstellt');
    if (currentPage === 'sparen' || currentPage === 'fixkosten') renderPage();
  }
}

window.runSparenAutoEintragung = runSparenAutoEintragung;

function updateFixk(id,field,val){
  if (!requireUnlocked()) return;const f=state.fixkosten.find(x=>String(x.id) === String(id));if(f){f[field]=val;
  // Grundbetrag einer verknüpften Versicherung mitziehen (Änderungen ab Datum laufen über ✏️)
  if (field === 'amount') { const v = versFuerFix(f); if (v) v.amount = fixZuVers(f, v, val); }
  saveData();}}
async function deleteFixk(id) {
  if (!requireUnlocked()) return;
  // Check if this Fixkosten has a sparenLink → ask whether to also clean up auto-sparen entries
  const f = state.fixkosten.find(x => String(x.id) === String(id));
  let cleanupAuto = false;
  if (f && f.sparenLink) {
    const linkedAutos = (state.sparen||[]).filter(s => s.autoFromFixkostenId === f.id);
    if (linkedAutos.length > 0) {
      cleanupAuto = await uiConfirm({
        title: 'Auto-Einträge auch löschen?',
        icon: '🔗',
        message: 'Dieser Sparplan hat <strong>' + linkedAutos.length + ' automatische Einträge</strong> in „Sparen & Depot" erzeugt.',
        details: ['Bei „Ja" werden auch diese Einträge gelöscht', 'Bei „Nein" bleiben sie als manuelle Einträge erhalten'],
        okLabel: 'Ja, auch löschen',
        cancelLabel: 'Nein, behalten',
      });
    }
  }
  if (moveToTrash('fixkosten', id, 'Fixkosten')) {
    if (cleanupAuto && f) {
      state.sparen = (state.sparen||[]).filter(s => s.autoFromFixkostenId !== f.id);
      saveData();
    }
    renderPage();
    showToast('In Papierkorb verschoben','info');
  }
}

// ── PAGE: SPAREN ──────────────────────────────────────────────────────────
function sparen() {
  const items = [...state.sparen].sort((a,b)=>(b.date||'').localeCompare(a.date||''));
  const total = items.reduce((s,x)=>s+(+x.amount||0),0);

  // Nach Jahr und Monat gruppieren – bei vielen Buchungen wird eine flache
  // Liste schnell unübersichtlich. Monate sind aufklappbar, standardmäßig zu;
  // nur der laufende Monat ist offen.
  const gruppen = {};
  items.forEach(s => {
    const m = s.month || (s.date ? s.date.slice(0,7) : '');
    if (!m) return;
    const j = m.slice(0,4);
    (gruppen[j] = gruppen[j] || {})[m] = (gruppen[j][m] || []).concat([s]);
  });
  const offen = state.config && state.config.sparenOffen ? state.config.sparenOffen : [currentMonth];

  const zeile = (s) => {
    const wp = s.wertpapier || s.etf || null;
    const wpName = wp ? (wp.name || wp.ticker || wp.symbol || '') : '';
    const wpInfo = wp ? '<div style="font-size:11px;color:var(--muted);margin-top:2px">' +
        (wp.typ === 'aktie' ? '📊 ' : wp.typ === 'etf' ? '📈 ' : wp.typ === 'fonds' ? '🏛 ' : wp.typ === 'krypto' ? '🪙 ' : '💼 ') + wpName +
        (s.units ? ' · ' + (s.units > 0 ? s.units.toFixed(4) + ' Stk' : Math.abs(s.units).toFixed(4) + ' Stk Verkauf') : '') +
        (s.price ? ' @ ' + fmtEur(s.price) : '') +
      '</div>' : '';
    const bestand = s.txType === 'bestand'
      ? '<span class="badge badge-muted" style="font-size:9px;margin-left:6px">BESTAND</span>' : '';
    return `<tr id="spar_${s.id}">
      <td><input type="date" value="${s.date||''}" onchange="updateSparen('${s.id}','date',this.value)" style="width:145px"/></td>
      <td><input type="text" value="${(s.depot||'').replace(/"/g,'&quot;')}" onchange="updateSparen('${s.id}','depot',this.value)" placeholder="Trade Republic, Tagesgeld…"/>${bestand}${wpInfo}</td>
      <td><input type="text" value="${(s.note||'').replace(/"/g,'&quot;')}" onchange="updateSparen('${s.id}','note',this.value)" placeholder="Notiz…"/></td>
      <td><input type="number" value="${(+s.amount||0).toFixed(2)}" onchange="updateSparen('${s.id}','amount',+this.value)" step="0.01" style="width:100px;text-align:right"/> ${currencySymbol()}</td>
      <td style="white-space:nowrap;width:1%">
        <div style="display:inline-flex;flex-direction:column;gap:4px;align-items:center">
          <button class="btn-icon" onclick="editSparenEntry('${s.id}')" title="Bearbeiten">✎</button>
          <button class="btn-icon danger" onclick="deleteSpar('${s.id}')" title="Löschen">×</button>
        </div>
      </td>
    </tr>`;
  };

  const accordion = Object.keys(gruppen).sort().reverse().map(j => {
    const monate = Object.keys(gruppen[j]).sort().reverse();
    const jahrSumme = monate.reduce((sum,m) => sum + gruppen[j][m].reduce((x,y)=>x+(+y.amount||0),0), 0);
    const jahrAnzahl = monate.reduce((n,m) => n + gruppen[j][m].length, 0);
    const monatsBloecke = monate.map(m => {
      const liste = gruppen[j][m];
      const summe = liste.reduce((x,y)=>x+(+y.amount||0),0);
      const auf = offen.includes(m);
      return '<div style="border:1px solid var(--border);border-radius:8px;margin-bottom:6px;overflow:hidden">' +
        '<button onclick="toggleSparenMonat(\'' + m + '\')" style="display:flex;align-items:center;gap:10px;width:100%;' +
          'padding:10px 14px;background:var(--surface-2);border:none;cursor:pointer;color:var(--text);font-family:inherit;text-align:left">' +
          '<span style="font-size:11px;color:var(--muted);width:12px">' + (auf ? '▾' : '▸') + '</span>' +
          '<span style="font-weight:600;font-size:13px">' + monthLabel(m) + '</span>' +
          '<span class="badge badge-muted" style="font-size:9px">' + liste.length + '</span>' +
          '<span style="flex:1"></span>' +
          '<strong style="font-size:13px;color:var(--green)">' + fmtEur(summe) + '</strong>' +
        '</button>' +
        (auf ? '<div class="table-wrap"><table>' +
          '<thead><tr><th>Datum</th><th>Kategorie / Anbieter</th><th>Notiz</th>' +
          '<th style="text-align:right">Betrag</th><th></th></tr></thead>' +
          '<tbody>' + liste.map(zeile).join('') + '</tbody></table></div>' : '') +
      '</div>';
    }).join('');
    return '<div style="margin-bottom:16px">' +
      '<div style="display:flex;align-items:center;gap:10px;margin-bottom:8px;padding-bottom:6px;border-bottom:2px solid var(--accent)">' +
        '<h4 style="margin:0;font-size:15px">' + j + '</h4>' +
        '<span class="badge badge-muted">' + jahrAnzahl + ' Buchungen</span>' +
        '<span style="flex:1"></span>' +
        '<strong style="font-size:14px;color:var(--green)">' + fmtEur(jahrSumme) + '</strong>' +
      '</div>' + monatsBloecke +
    '</div>';
  }).join('');

  return `${lockBanner()}
    <div class="card">
    <div class="card-header">
      <h3>Sparen & Depot ${getSelectedYear()}</h3>
      <div class="actions">
        <span class="badge badge-green">Gesamt: ${fmtEur(total)}</span>
        <button class="btn btn-ghost btn-sm" onclick="toggleSparenAlle()">Alle auf/zu</button>
        <button class="btn btn-primary btn-sm" onclick="addSparen()" ${lockAttr()}>+ Einzahlung</button>
      </div>
    </div>
    ${accordion || '<div class="empty-state"><div class="empty-icon">🏦</div><p>Noch keine Einzahlungen erfasst.</p></div>'}
    <table style="display:none"><tbody id="sparenTable">
      </tbody>
    </table></div>
    <div id='etf_live_wrap' style='min-height:0'>${buildEtfLiveSection()}</div>
  </div>`;
}

// ── PAGE: UMBUCHUNGEN ───────────────────────────────────────────────────────
function kontoName(id) { const k = kontoById(id) || gemeinsamById(id); return k ? k.name : '—'; }

function umbuchungen() {
  const items = [...(state.umbuchungen||[])].sort((a,b)=>(b.date||'').localeCompare(a.date||''));
  const ks = getKonten();
  const kontoOpts = (sel) => ks.map(k => '<option value="'+k.id+'"'+(k.id===sel?' selected':'')+'>'+(k.name||'Konto')+(k.cashflow?' (Cashflow)':' (Reserve)')+'</option>').join('');
  const zielOpts = (sel) => kontoOpts(sel) + gemeinsamKonten().map(k => '<option value="'+k.id+'"'+(k.id===sel?' selected':'')+'>👥 '+escapeHtml(k.name||'Gemeinsam')+' (gemeinsam)</option>').join('');
  const total = items.reduce((s,u)=>s+(+u.amount||0),0);
  const rows = items.map(u => {
    // Wiederkehrende Umbuchungen mit abgelaufenem Enddatum werden ausgegraut –
    // analog zu den Fixkosten, damit beide Seiten gleich aussehen.
    const abgelaufen = umbuchungAbgelaufen(u);
    return '<tr id="umb_'+u.id+'"' + (abgelaufen ? ' style="opacity:.4"' : '') + '>' +
      '<td><input type="date" value="'+(u.date||'')+'" onchange="updateUmbuchung(\''+u.id+'\',\'date\',this.value)" style="width:145px"/>' +
        (u.wiederkehrend ? '<div style="font-size:10px;color:var(--muted);margin-top:2px">monatlich' +
          (u.endMonth ? ' bis ' + monthLabel(u.endMonth) : '') +
          (abgelaufen ? ' · beendet' : '') + '</div>' : '') + '</td>' +
      '<td><select onchange="updateUmbuchung(\''+u.id+'\',\'vonKonto\',this.value)" '+lockAttr()+'>'+kontoOpts(u.vonKonto)+'</select></td>' +
      '<td style="text-align:center;color:var(--muted)">→</td>' +
      '<td><select onchange="updateUmbuchung(\''+u.id+'\',\'nachKonto\',this.value)" '+lockAttr()+'>'+zielOpts(u.nachKonto)+'</select>' +
        (gemeinsamById(u.nachKonto) ? '<div style="font-size:10px;color:var(--muted);margin-top:2px">👥 wird gemeinsames Geld</div>' : '') + '</td>' +
      '<td><input type="text" value="'+(u.note||'').replace(/"/g,'&quot;')+'" onchange="updateUmbuchung(\''+u.id+'\',\'note\',this.value)" placeholder="Notiz…"/></td>' +
      '<td style="white-space:nowrap"><input type="number" value="'+(+u.amount||0).toFixed(2)+'" step="0.01" onchange="updateUmbuchung(\''+u.id+'\',\'amount\',+this.value)" style="width:100px;text-align:right"/> '+currencySymbol()+'</td>' +
      '<td style="white-space:nowrap">' +
        '<button class="btn-icon" onclick="toggleUmbWiederkehrend(\''+u.id+'\')" ' +
          'title="' + (u.wiederkehrend ? 'Monatlich wiederkehrend – klicken zum Abschalten' : 'Einmalig – klicken für monatliche Wiederholung') + '" ' +
          'style="width:auto;min-width:0;padding:0 8px;font-size:12px">' + (u.wiederkehrend ? '🔁' : '1×') + '</button>' +
        (u.wiederkehrend ? '<input type="month" value="'+(u.endMonth||'')+'" ' +
          'onchange="updateUmbuchung(\''+u.id+'\',\'endMonth\',this.value)" ' +
          'title="Läuft bis (leer = unbefristet)" style="width:130px;margin-left:4px"/>' : '') +
      '</td>' +
      '<td><button class="btn-icon danger" onclick="deleteUmbuchung(\''+u.id+'\')" '+lockAttr()+'>×</button></td>' +
      '</tr>';
  }).join('');
  // Sparen-Fixkosten (Bargeld + Zielkonto) als automatische Umbuchungen (read-only)
  const def = defaultKontoId();
  const autoTransfers = (state.fixkosten||[])
    .filter(f => f.sparenLink && (f.category==='Sparen'||f.cat==='Sparen')
      && (!f.sparenLink.sparTyp || f.sparenLink.sparTyp==='bargeld')
      && f.sparenLink.zielkonto)
    .map(f => '<tr style="opacity:' + (fixkostenAktivImMonat(f, currentMonth) ? '.85' : '.4') + '">' +
      '<td style="color:var(--muted)">monatl. (Tag '+(f.day||1)+')</td>' +
      '<td>'+kontoName(def)+'</td>' +
      '<td style="text-align:center;color:var(--muted)">→</td>' +
      '<td>'+kontoName(f.sparenLink.zielkonto)+'</td>' +
      '<td><span class="badge badge-green" style="font-size:9px">SPARPLAN</span> '+(f.name||'')+'</td>' +
      '<td style="text-align:right">'+fmtEur(+f.amount||0)+' '+currencySymbol()+'</td>' +
      '<td style="color:var(--muted);font-size:11px">🔁 monatlich' + (f.end ? ' bis ' + monthLabel(f.end) : '') + '</td>' +
      '<td><span style="color:var(--muted);font-size:11px" title="In Fixkosten verwalten">🔒</span></td>' +
      '</tr>').join('');
  return `${lockBanner()}
    <div class="card">
    <div class="card-header">
      <h3>🔄 Umbuchungen ${getSelectedYear()}</h3>
      <div class="actions">
        <span class="badge badge-muted">Gesamt umgebucht: ${fmtEur(total)}</span>
        <button class="btn btn-primary btn-sm" onclick="addUmbuchung()" ${lockAttr()}>+ Umbuchung</button>
      </div>
    </div>
    <p style="font-size:12px;color:var(--muted);margin:0 0 12px">Umbuchungen verschieben Geld zwischen deinen Konten. Sie mindern den Cashflow des Quellkontos und erhöhen den des Zielkontos – in der Gesamtsumme sind sie neutral.</p>
    ${(items.length || autoTransfers) ? `<div class="table-wrap"><table>
      <thead><tr><th>Datum</th><th>Von Konto</th><th></th><th>Nach Konto</th><th>Notiz</th><th style="text-align:right">Betrag</th><th>Wiederholung</th><th></th></tr></thead>
      <tbody>${rows}${autoTransfers}</tbody>
    </table></div>` : '<div class="empty-state" style="padding:24px"><div class="empty-icon">🔄</div><p>Noch keine Umbuchungen.<br>Über „+ Umbuchung" einen Transfer zwischen zwei Konten anlegen.</p></div>'}
  </div>`;
}

// Ist eine wiederkehrende Umbuchung über ihr Enddatum hinaus?
function umbuchungAbgelaufen(u) {
  if (!u || !u.wiederkehrend || !u.endMonth) return false;
  const jetzt = (typeof currentMonth !== 'undefined' && currentMonth) ? currentMonth : thisMonth();
  return u.endMonth < jetzt;
}
// Läuft die Umbuchung in diesem Monat? Einmalige nur im Buchungsmonat,
// wiederkehrende ab Startmonat bis einschließlich Enddatum.
function umbuchungAktivImMonat(u, m) {
  if (!u || !m) return false;
  const start = u.month || (u.date||'').slice(0,7);
  if (!start) return false;
  if (!u.wiederkehrend) return start === m;
  if (m < start) return false;
  if (u.endMonth && m > u.endMonth) return false;
  return true;
}
function toggleUmbWiederkehrend(id) {
  if (!requireUnlocked()) return;
  const u = (state.umbuchungen||[]).find(x => String(x.id) === String(id));
  if (!u) return;
  u.wiederkehrend = !u.wiederkehrend;
  if (!u.wiederkehrend) delete u.endMonth;
  saveData(); renderPage();
  showToast(u.wiederkehrend ? 'Läuft jetzt monatlich' : 'Wieder einmalig', 'info');
}

function addUmbuchung() {
  if (!requireUnlocked()) return;
  const ks = getKonten();
  if (ks.length < 2) { showToast('Mindestens zwei Konten nötig für eine Umbuchung','info'); return; }
  const von = (ks.find(k=>k.cashflow) || ks[0]).id;
  const nach = (ks.find(k=>k.id!==von) || ks[1] || ks[0]).id;
  const datum = today().slice(0, 7) === currentMonth ? today() : currentMonth + '-01';
  const u = { id: uid(), date: datum, month: currentMonth, vonKonto: von, nachKonto: nach, amount: 0, note: '' };
  state.umbuchungen.push(u);
  saveData(); renderPage();
}
function updateUmbuchung(id, field, val) {
  if (!requireUnlocked()) return;
  const u = (state.umbuchungen||[]).find(x => String(x.id) === String(id));
  if (!u) return;
  u[field] = val;
  if (field === 'date') u.month = (val||'').slice(0,7);
  saveData(); renderPage();
}
function deleteUmbuchung(id) {
  if (!requireUnlocked()) return;
  if (moveToTrash('umbuchungen', id, 'Umbuchung')) { renderPage(); showToast('In Papierkorb verschoben','info'); }
}

// Übersicht je Depot: Wo liegt was, und wie steht jedes Depot da?
function depotUebersichtHtml(list, kurse) {
  if (!list || !list.length) return '';
  const gruppen = {};
  list.forEach(p => {
    const dep = p.depot || 'Ohne Zuordnung';
    if (!gruppen[dep]) gruppen[dep] = { name: dep, invest: 0, wert: 0, offen: 0, pos: [] };
    const g = gruppen[dep];
    const k = kurse[p.symbol];
    const wert = (k && k.kurs && p.units) ? p.units * kursEUR(k) : null;
    g.invest += p.invested;
    if (wert !== null) g.wert += wert; else g.offen++;
    g.pos.push({ ...p, wert });
  });
  const alle = Object.values(gruppen).sort((a, b) => b.invest - a.invest);
  const gInvest = alle.reduce((s, g) => s + g.invest, 0);
  const gWert   = alle.reduce((s, g) => s + g.wert, 0);
  const gOffen  = alle.reduce((s, g) => s + g.offen, 0);

  const zeile = (g) => {
    const gv = g.offen ? null : g.wert - g.invest;
    const gvPct = (gv !== null && g.invest > 0) ? (gv / g.invest * 100) : null;
    const anteil = gInvest > 0 ? (g.invest / gInvest * 100) : 0;
    const posListe = g.pos.sort((a, b) => b.invested - a.invested).map(p =>
      '<tr>' +
        '<td style="padding-left:18px">' + escapeHtml(p.name) +
          '<span style="font-size:10px;color:var(--muted);font-family:monospace;margin-left:6px">' + escapeHtml(p.symbol) + '</span></td>' +
        '<td class="r">' + fmtEur(p.invested) + '</td>' +
        '<td class="r">' + (p.wert !== null ? fmtEur(p.wert) : '<span style="color:var(--muted)">Kurs fehlt</span>') + '</td>' +
        '<td class="r" style="color:' + (p.wert === null ? 'var(--muted)' : (p.wert - p.invested) >= 0 ? 'var(--green)' : 'var(--red)') + '">' +
          (p.wert === null ? '–' : ((p.wert - p.invested) >= 0 ? '+' : '') + fmtEur(p.wert - p.invested)) + '</td>' +
      '</tr>').join('');
    return '<tbody>' +
      '<tr style="background:var(--surface-2)">' +
        '<td style="font-weight:700">' + escapeHtml(g.name) +
          '<span class="badge badge-muted" style="margin-left:8px">' + g.pos.length + '</span>' +
          '<span style="font-size:11px;color:var(--muted);margin-left:8px">' + anteil.toFixed(0) + ' % des Einsatzes</span></td>' +
        '<td class="r" style="font-weight:700">' + fmtEur(g.invest) + '</td>' +
        '<td class="r" style="font-weight:700">' + fmtEur(g.wert) +
          (g.offen ? '<span style="font-size:10px;color:var(--muted)"> +' + g.offen + ' ohne Kurs</span>' : '') + '</td>' +
        '<td class="r" style="font-weight:700;color:' + (gv === null ? 'var(--muted)' : gv >= 0 ? 'var(--green)' : 'var(--red)') + '">' +
          (gv === null ? '–' : (gv >= 0 ? '+' : '') + fmtEur(gv) +
            (gvPct !== null ? ' <span style="font-size:11px">(' + (gvPct >= 0 ? '+' : '') + gvPct.toFixed(1).replace('.', ',') + ' %)</span>' : '')) +
        '</td>' +
      '</tr>' + posListe + '</tbody>';
  };

  const gGv = gOffen ? null : gWert - gInvest;
  return '<div class="card mb-2">' +
    '<div class="card-header"><h3>🏦 Übersicht nach Depot</h3>' +
      '<div style="display:flex;gap:8px;align-items:center">' +
        '<span class="badge badge-muted">' + alle.length + ' Depots</span>' +
        '<strong style="font-size:13px">' + fmtEur(gWert) + '</strong>' +
      '</div>' +
    '</div>' +
    '<div class="table-wrap"><table>' +
      '<thead><tr><th>Depot / Position</th><th class="r">Investiert</th>' +
      '<th class="r">Aktueller Wert</th><th class="r">Gewinn/Verlust</th></tr></thead>' +
      alle.map(zeile).join('') +
      '<tfoot><tr style="font-weight:800;background:var(--surface-2)">' +
        '<td>Gesamt</td>' +
        '<td class="r">' + fmtEur(gInvest) + '</td>' +
        '<td class="r">' + fmtEur(gWert) + '</td>' +
        '<td class="r" style="color:' + (gGv === null ? 'var(--muted)' : gGv >= 0 ? 'var(--green)' : 'var(--red)') + '">' +
          (gGv === null ? '–' : (gGv >= 0 ? '+' : '') + fmtEur(gGv)) + '</td>' +
      '</tr></tfoot>' +
    '</table></div>' +
    (gOffen ? '<div style="font-size:11px;color:var(--muted);margin-top:8px">' +
      'Für ' + gOffen + ' Position' + (gOffen === 1 ? '' : 'en') + ' fehlt ein aktueller Kurs – ' +
      'Gewinn/Verlust lässt sich dort nicht berechnen.</div>' : '') +
  '</div>';
}

function buildEtfLiveSection() {
  const cfg = state.config || {};
  const kurse = state.etfKurse || {};
  // Aggregate positions: group by symbol
  const positions = {};
  (state.sparen||[]).forEach(s => {
    const wp = s.wertpapier || s.etf;
    if (!wp || !(wp.symbol || wp.ticker)) return;
    const sym = wp.symbol || wp.ticker;
    if (!positions[sym]) {
      positions[sym] = {
        symbol: sym,
        name: wp.name || sym,
        isin: wp.isin || '',
        typ:  wp.typ || (s.kategorie === 'ETF' ? 'etf' : s.kategorie === 'Fonds' ? 'fonds' : 'aktie'),
        invested: 0,
        units: 0,
        depot: '',
        trades: [],
      };
    }
    const p = positions[sym];
    p.invested += sparenEinstand(s);
    if (typeof s.units === 'number') p.units += s.units;
    p.trades.push(s);
    // Depot merken – Bestandsübernahmen sind die verlässlichste Quelle
    if (s.depot && (!p.depot || s.txType === 'bestand')) p.depot = s.depot;
  });
  const list = Object.values(positions).filter(p => !positionVerkauft(p.trades, p.units));
  if (!list.length) return '';

  const cards = list.map(p => {
    const k = kurse[p.symbol];
    const hasLive = !!(k && k.kurs);
    const change = hasLive && k.vortag ? ((k.kurs - k.vortag) / k.vortag * 100) : null;
    const kursInEur = hasLive ? kursEUR(k) : null;
    const fremdWaehrung = hasLive && k.waehrung && String(k.waehrung).toUpperCase() !== 'EUR' ? String(k.waehrung).toUpperCase() : '';
    const aktuellerWert = hasLive ? p.units * kursInEur : null;
    const gv = (aktuellerWert !== null) ? (aktuellerWert - p.invested) : null;
    const gvPct = (gv !== null && p.invested > 0) ? (gv / p.invested * 100) : null;
    const tradesCount = p.trades.length;
    const typeBadge = '<span class="badge ' + (p.typ === 'etf' ? 'badge-green' : p.typ === 'aktie' ? 'badge-blue' : p.typ === 'fonds' ? 'badge-amber' : 'badge-muted') + '" style="font-size:9px">' + (p.typ === 'etf' ? 'ETF' : p.typ === 'aktie' ? 'AKTIE' : p.typ === 'fonds' ? 'FONDS' : (p.typ||'').toUpperCase()) + '</span>';
    const priceBtn = '<button class="btn-icon" onclick="setManualPrice(\'' + p.symbol + '\',' + (k?.kurs||'null') + ')" title="Kurs manuell eintragen" style="font-size:11px;padding:3px 7px;background:transparent;border:1px solid var(--border);border-radius:4px;cursor:pointer">✎ Kurs</button>';
    return '<div style="background:var(--paper);border:1px solid var(--border);border-radius:10px;padding:14px 16px;min-width:0">' +
      '<div style="display:flex;align-items:start;justify-content:space-between;gap:8px;margin-bottom:4px">' +
        '<div style="font-size:13px;font-weight:700;line-height:1.3;flex:1;min-width:0">' + p.name + '</div>' +
        typeBadge +
      '</div>' +
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">' +
        '<div style="font-size:10px;color:var(--muted);font-family:monospace">' + p.symbol + (p.isin ? ' · ' + p.isin : '') +
          (p.depot ? '<div style="font-family:inherit;margin-top:2px">🏦 ' + escapeHtml(p.depot) + '</div>' : '') + '</div>' +
        priceBtn +
      '</div>' +
      '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px">' +
        '<div><div style="font-size:10px;color:var(--muted);font-weight:700;text-transform:uppercase">Investiert</div>' +
          '<div style="font-size:14px;font-weight:700">' + fmtEur(p.invested) + '</div></div>' +
        '<div><div style="font-size:10px;color:var(--muted);font-weight:700;text-transform:uppercase">Stücke</div>' +
          '<div style="font-size:14px;font-weight:700">' + (p.units ? p.units.toFixed(4) : '–') + '</div></div>' +
        (hasLive ? (
          '<div><div style="font-size:10px;color:var(--muted);font-weight:700;text-transform:uppercase">Aktueller Kurs</div>' +
            '<div style="font-size:14px;font-weight:700">' + fmtEur(kursInEur) + (fremdWaehrung ? ' <span style="font-size:10px;color:var(--muted)" title="Kurs in ' + fremdWaehrung + ': ' + k.kurs + ' · 1 ' + fremdWaehrung + ' = ' + fxToEur(k.waehrung).toFixed(4) + ' €' + ((state.fxKurse && state.fxKurse._stand) ? ' (Stand ' + state.fxKurse._stand + ')' : '') + '">(' + fremdWaehrung + ')</span>' : '') + (change !== null ? ' <span style="font-size:11px;color:' + (change >= 0 ? 'var(--green)' : 'var(--red)') + '">' + (change >= 0 ? '+' : '') + change.toFixed(2) + '%</span>' : '') + '</div></div>' +
          '<div><div style="font-size:10px;color:var(--muted);font-weight:700;text-transform:uppercase">Wert</div>' +
            '<div style="font-size:14px;font-weight:700">' + fmtEur(aktuellerWert) + '</div></div>'
        ) : '') +
      '</div>' +
      (gv !== null ? (
        '<div style="border-top:1px solid var(--border);padding-top:8px;margin-top:4px">' +
          '<div style="font-size:11px;color:var(--muted);font-weight:700;text-transform:uppercase;margin-bottom:2px">Gewinn/Verlust</div>' +
          '<div style="font-size:16px;font-weight:700;color:' + (gv >= 0 ? 'var(--green)' : 'var(--red)') + '">' +
            (gv >= 0 ? '+' : '') + fmtEur(gv) + 
            (gvPct !== null ? ' <span style="font-size:12px">(' + (gvPct >= 0 ? '+' : '') + gvPct.toFixed(2) + '%)</span>' : '') +
          '</div>' +
        '</div>'
      ) : '') +
      '<div style="font-size:11px;color:var(--muted);margin-top:8px">' + tradesCount + ' Transaktion' + (tradesCount === 1 ? '' : 'en') + '</div>' +
      '</div>';
  }).join('');

  const refreshBtn = '<button class="btn btn-ghost btn-sm" onclick="refreshAllWertpapierKurse()">↻ Kurse aktualisieren</button>';
  return '<div style="margin-top:24px"><div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">' +
    '<h3 style="margin:0">📈 Depot-Positionen</h3>' + refreshBtn +
    '</div>' +
    depotUebersichtHtml(list, kurse) +
    '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:12px">' + cards + '</div>' +
    '</div>';
}


function onSparKatChange() {
  const kat = document.getElementById('sp_kat').value;
  const cl  = document.getElementById('sp_kat_custom_label');
  const etf = document.getElementById('sp_etf_section');
  if (cl) cl.classList.toggle('hidden', kat !== 'Sonstiges');
  // Show Wertpapier section for all securities types
  const isWp = ['ETF','Fonds','Aktien','Krypto'].includes(kat);
  if (etf) etf.classList.toggle('hidden', !isWp);
  // Auto-select correct Typ
  const wpTyp = document.getElementById('sp_wp_typ');
  if (wpTyp && isWp) {
    if (kat === 'ETF') wpTyp.value = 'etf';
    else if (kat === 'Fonds') wpTyp.value = 'fonds';
    else if (kat === 'Aktien') wpTyp.value = 'aktie';
    else if (kat === 'Krypto') wpTyp.value = 'krypto';
  }
}
function onSparAnbieterChange() {
  const val = document.getElementById('sp_anbieter').value;
  const cl  = document.getElementById('sp_anbieter_custom_label');
  if (cl) cl.classList.toggle('hidden', val !== 'Sonstiges');
}
function onEtfChange() {
  const etf = document.getElementById('sp_etf').value;
  const cl  = document.getElementById('sp_etf_custom_label');
  if (cl) cl.classList.toggle('hidden', etf !== 'Eigener ETF / Sonstiges');
  const found = ETF_LISTE.find(e => e.name === etf);
  if (found) {
    const fields = {sp_isin: found.isin, sp_wkn: found.wkn, sp_ticker: found.ticker, sp_etf_anbieter: found.beispiel.split(' UCITS')[0]};
    Object.entries(fields).forEach(([id, val]) => {
      const el2 = document.getElementById(id);
      if (el2) el2.value = val || '';
    });
  }
}
function openSparenModal() {
  if (!requireUnlocked()) return;
  const modal = document.getElementById('sparenModal');
  if (!modal) return;
  document.getElementById('sp_date').value    = today();
  document.getElementById('sp_amount').value  = '';
  document.getElementById('sp_kat').value     = 'Tagesgeld';
  document.getElementById('sp_anbieter').value= 'Trade Republic';
  document.getElementById('sp_note').value    = '';
  ['sp_kat_custom_label','sp_anbieter_custom_label','sp_etf_section'].forEach(id => {
    const el2 = document.getElementById(id);
    if (el2) el2.classList.add('hidden');
  });
  // Reset Wertpapier fields
  ['sp_isin','sp_wkn','sp_ticker','sp_etf_custom','sp_wp_search','sp_tx_units','sp_tx_price','sp_tx_fees'].forEach(id => {
    const el2 = document.getElementById(id);
    if (el2) el2.value = '';
  });
  const wpTyp = document.getElementById('sp_wp_typ');
  if (wpTyp) wpTyp.value = 'etf';
  const txType = document.getElementById('sp_tx_type');
  if (txType) txType.value = 'kauf';
  ['sp_ganz', 'sp_um'].forEach(id => { const c = document.getElementById(id); if (c) c.checked = false; });
  spKontoFelder();
  const txMode = document.getElementById('sp_tx_mode');
  if (txMode) txMode.value = 'amount';
  // Hide unit/price fields by default
  ['sp_tx_units_label','sp_tx_price_label'].forEach(id => {
    const el2 = document.getElementById(id);
    if (el2) el2.classList.add('hidden');
  });
  const res = document.getElementById('sp_wp_results');
  if (res) { res.innerHTML = ''; res.style.display = 'none'; }
  modal.classList.remove('hidden');
  setTimeout(() => document.getElementById('sp_amount').focus(), 100);
}

// Edit an existing Sparen entry - opens modal pre-filled
function editSparenEntry(id) {
  if (!requireUnlocked()) return;
  const entry = state.sparen.find(s => String(s.id) === String(id));
  if (!entry) return;
  // Mark editing mode
  state._editingSparenId = String(id);
  openSparenModal();
  // Pre-fill fields after modal is open
  setTimeout(() => {
    document.getElementById('sp_date').value     = entry.date || today();
    document.getElementById('sp_amount').value   = (Math.abs(+entry.amount) || 0).toFixed(2);
    document.getElementById('sp_kat').value      = entry.kategorie || 'Tagesgeld';
    document.getElementById('sp_anbieter').value = entry.depot || 'Trade Republic';
    document.getElementById('sp_note').value     = entry.note || '';
    // Trigger Kat handler (shows ETF section)
    onSparKatChange();
    const wp = entry.wertpapier || entry.etf || null;
    if (wp) {
      document.getElementById('sp_etf_custom').value = wp.name || '';
      document.getElementById('sp_ticker').value     = wp.symbol || wp.ticker || '';
      document.getElementById('sp_isin').value       = wp.isin || '';
      document.getElementById('sp_wkn').value        = wp.wkn || '';
      const wpTyp = document.getElementById('sp_wp_typ');
      if (wpTyp) wpTyp.value = wp.typ || 'etf';
      document.getElementById('sp_wp_search').value  = wp.name || '';
      // Set transaction details
      document.getElementById('sp_tx_type').value = entry.txType || (entry.amount < 0 ? 'verkauf' : 'kauf');
      spKontoFelder(entry.vonKonto || entry.kontoId || '');
      document.getElementById('sp_um').checked = !!entry.umschichtung;
      // Automatische Sparplan-Einträge zahlt schon die Fixkost – keine zweite Kontobuchung.
      if (entry.autoFromFixkostenId) document.getElementById('sp_konto_label').classList.add('hidden');
      if (entry.units) {
        document.getElementById('sp_tx_mode').value = 'units';
        onTxModeChange();
        document.getElementById('sp_tx_units').value = +Math.abs(+entry.units).toFixed(6);
        document.getElementById('sp_tx_price').value = +(+entry.price || 0).toFixed(6);
      }
      if (entry.fees) document.getElementById('sp_tx_fees').value = (+entry.fees).toFixed(2);
    }
    // Change modal title + button label
    const title = document.querySelector('#sparenModal .modal-title');
    if (title) title.textContent = 'Eintrag bearbeiten';
  }, 50);
}

window.editSparenEntry = editSparenEntry;

// ── WERTPAPIER SEARCH UI ────────────────────────────────────────────────
// Wurde nach einer ISIN gesucht, liefern die Treffer oft keine mit – dann gilt die Eingabe.
function isinAusSuche(text) {
  const q = String(text || '').trim().toUpperCase();
  return /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(q) ? q : '';
}

let _wpSearchDebounce = null;
function onWpSearchInput(query) {
  clearTimeout(_wpSearchDebounce);
  const resultsEl = document.getElementById('sp_wp_results');
  if (!resultsEl) return;
  if (!query || query.length < 1) {
    resultsEl.innerHTML = '';
    resultsEl.style.display = 'none';
    return;
  }
  resultsEl.innerHTML = '<div style="padding:12px;text-align:center;color:var(--muted);font-size:12px">Suche…</div>';
  resultsEl.style.display = 'block';
  _wpSearchDebounce = setTimeout(() => {
    searchWertpapier(query, (results) => {
      if (!results.length) {
        resultsEl.innerHTML = '<div style="padding:12px;text-align:center;color:var(--muted);font-size:12px">Keine Treffer.</div>';
        return;
      }
      resultsEl.innerHTML = results.map(r => {
        const name = (r.longname || r.shortname || r.symbol || '').replace(/"/g, '&quot;');
        const typeColors = { EQUITY: 'badge-blue', ETF: 'badge-green', MUTUALFUND: 'badge-muted' };
        const typeLabels = { EQUITY: 'Aktie', ETF: 'ETF', MUTUALFUND: 'Fonds' };
        const badge = '<span class="badge ' + (typeColors[r.quoteType]||'badge-muted') + '" style="font-size:10px">' + (typeLabels[r.quoteType]||r.quoteType) + '</span>';
        const exch = r.exchange ? '<span style="font-size:10px;color:var(--muted)"> · ' + r.exchange + '</span>' : '';
        return '<div style="padding:10px 14px;border-bottom:1px solid var(--border);cursor:pointer;display:flex;align-items:center;gap:10px" ' +
          'onmouseover="this.style.background=\'var(--surface)\'" onmouseout="this.style.background=\'\'" ' +
          'onclick="selectWertpapier(\'' + r.symbol + '\',\'' + name.replace(/'/g, '&#39;') + '\',\'' + (r.quoteType||'') + '\')">' +
          '<div style="flex:1;min-width:0">' +
            '<div style="font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + name + '</div>' +
            '<div style="font-size:11px;color:var(--muted);font-family:monospace">' + r.symbol + exch + '</div>' +
          '</div>' + badge +
          '</div>';
      }).join('');
    });
  }, 300);
}

async function selectWertpapier(symbol, name, quoteType) {
  // Hide results
  const res = document.getElementById('sp_wp_results');
  if (res) res.style.display = 'none';
  // Look up in local DB for full details (ISIN/WKN)
  const local = WERTPAPIER_DB.find(wp => wp.symbol === symbol);
  // Fill manual fields
  const gesuchteIsin = isinAusSuche(document.getElementById('sp_wp_search').value);
  if (gesuchteIsin) document.getElementById('sp_isin').value = gesuchteIsin;
  document.getElementById('sp_etf_custom').value = name;
  document.getElementById('sp_ticker').value = symbol;
  document.getElementById('sp_wp_search').value = name;
  if (local) {
    document.getElementById('sp_isin').value = local.isin || '';
    document.getElementById('sp_wkn').value  = local.wkn || '';
  }
  // Set type
  const wpTyp = document.getElementById('sp_wp_typ');
  if (wpTyp) {
    if (local?.typ) wpTyp.value = local.typ;
    else if (quoteType === 'EQUITY') wpTyp.value = 'aktie';
    else if (quoteType === 'ETF') wpTyp.value = 'etf';
    else if (quoteType === 'MUTUALFUND') wpTyp.value = 'fonds';
    else if (quoteType === 'CRYPTOCURRENCY') wpTyp.value = 'krypto';
  }
  // Try to fetch + cache current price (best-effort, often blocked)
  try {
    const k = await fetchWertpapierKurs(symbol);
    if (k) {
      state.etfKurse = state.etfKurse || {};
      state.etfKurse[symbol] = k;
      const priceEl = document.getElementById('sp_tx_price');
      if (priceEl && !priceEl.value) priceEl.value = (+k.kurs).toFixed(2);
    }
  } catch {}
}

function onTxModeChange() {
  const mode = document.getElementById('sp_tx_mode')?.value;
  const unitsLabel = document.getElementById('sp_tx_units_label');
  const priceLabel = document.getElementById('sp_tx_price_label');
  if (mode === 'units') {
    unitsLabel?.classList.remove('hidden');
    priceLabel?.classList.remove('hidden');
  } else {
    unitsLabel?.classList.add('hidden');
    priceLabel?.classList.add('hidden');
  }
}

window.onWpSearchInput = onWpSearchInput;
window.selectWertpapier = selectWertpapier;
window.onTxModeChange = onTxModeChange;

// Kontoauswahl und Häkchen passend zu Kauf/Verkauf/Bestand. gewaehlt = gespeichertes Konto.
function spKontoFelder(gewaehlt) {
  const type = document.getElementById('sp_tx_type')?.value;
  const sel = document.getElementById('sp_konto');
  if (!sel) return;
  const verkauf = type === 'verkauf';
  const anbieter = (document.getElementById('sp_anbieter')?.value || '').toLowerCase();
  const passend = getKonten().find(k => anbieter && (k.name || '').toLowerCase().includes(anbieter));
  sel.innerHTML = (verkauf ? '<option value="?">– bitte wählen –</option>' : '') +
    '<option value="">– keine Kontobuchung –</option>' +
    getKonten().map(k => '<option value="' + escapeHtml(k.id) + '">' + escapeHtml(k.name || 'Konto') + '</option>').join('');
  sel.value = gewaehlt !== undefined ? gewaehlt : verkauf ? '?' : (passend ? passend.id : '');
  document.getElementById('sp_konto_text').textContent = verkauf ? 'Erlös geht auf Konto' : 'Bezahlt von Konto';
  document.getElementById('sp_konto_label').classList.toggle('hidden', type === 'bestand');
  document.getElementById('sp_ganz_label').style.display = verkauf ? 'flex' : 'none';
  document.getElementById('sp_um_label').style.display = type === 'kauf' ? 'flex' : 'none';
}

function onSpTxTypeChange() {
  const type = document.getElementById('sp_tx_type')?.value;
  spKontoFelder();
  if (type === 'bestand') {
    // Force unit-mode (need stückzahl + kaufkurs to compute G/V correctly)
    const modeSel = document.getElementById('sp_tx_mode');
    if (modeSel) {
      modeSel.value = 'units';
      onTxModeChange();
    }
    showToast('Bestand-Modus: Bitte Stückzahl und damaligen Kaufkurs eintragen', 'info');
  }
}
window.onSpTxTypeChange = onSpTxTypeChange;

async function editEtfTicker(id) {
  if (!requireUnlocked()) return;
  const s = (state.sparen||[]).find(x=>String(x.id) === String(id));
  if (!s) return;
  const ticker = await uiPrompt({ title: 'ETF-Ticker', message: 'Ticker eingeben: ' + (s.etf?.name||'ETF') + ' — Beispiele: EUNL.DE, VWCE.DE, SXR8.DE', value: s.etf?.ticker || '', placeholder: 'z.B. VWCE.DE' });
  if (ticker === null) return; // cancelled
  if (!s.etf) s.etf = {};
  s.etf.ticker = ticker.trim().toUpperCase();
  saveData();
  renderPage();
  if (ticker.trim()) showToast('Ticker gespeichert: ' + s.etf.ticker);
}

function closeSparenModal() {
  const modal = document.getElementById('sparenModal');
  if (modal) modal.classList.add('hidden');
  state._editingSparenId = null;
  // Reset title back to default
  const title = document.querySelector('#sparenModal .modal-title');
  if (title) title.textContent = 'Neue Einzahlung';
}

// ── SPARPLAN MODAL (Fixkosten aus Sparen) ──────────────────────────────
let _sparplanContext = null; // { wertpapier, amount }

function openSparplanModal(wertpapier, amount) {
  _sparplanContext = { wertpapier, amount };
  const modal = document.getElementById('sparplanModal');
  if (!modal) return;
  // Pre-fill
  document.getElementById('spp_name').value   = 'Sparplan ' + (wertpapier.name || wertpapier.symbol);
  document.getElementById('spp_amount').value = (+amount).toFixed(2);
  document.getElementById('spp_day').value    = '1';
  document.getElementById('spp_start').value  = currentMonth;
  document.getElementById('spp_end').value    = getSelectedYear() + '-12';
  document.getElementById('spp_source').value = 'cashflow';
  // Show readonly Wertpapier info
  const info = document.getElementById('spp_wp_info');
  if (info) {
    const typLabel = wertpapier.typ === 'aktie' ? 'Aktie' : wertpapier.typ === 'etf' ? 'ETF' : wertpapier.typ === 'fonds' ? 'Fonds' : wertpapier.typ === 'krypto' ? 'Krypto' : 'Wertpapier';
    info.innerHTML = '<strong>' + (wertpapier.name || '') + '</strong><br>' +
      '<span style="font-family:monospace;font-size:11px;color:var(--muted)">' + (wertpapier.symbol || '') +
      (wertpapier.isin ? ' · ' + wertpapier.isin : '') + ' · ' + typLabel + '</span>';
  }
  modal.classList.remove('hidden');
}

function closeSparplanModal() {
  const modal = document.getElementById('sparplanModal');
  if (modal) modal.classList.add('hidden');
  _sparplanContext = null;
}

async function saveSparplanModal() {
  if (!_sparplanContext) { closeSparplanModal(); return; }
  const { wertpapier } = _sparplanContext;
  const name   = document.getElementById('spp_name').value?.trim() || 'Sparplan';
  const amount = +(document.getElementById('spp_amount').value) || 0;
  const day    = +(document.getElementById('spp_day').value) || 1;
  const start  = document.getElementById('spp_start').value || currentMonth;
  const end    = document.getElementById('spp_end').value || (getSelectedYear()+'-12');
  const source = document.getElementById('spp_source').value || 'cashflow';
  if (!amount || amount <= 0) {
    await uiAlert({ title: 'Betrag fehlt', icon: '⚠', message: 'Bitte gültigen Betrag eingeben.' });
    return;
  }
  if (start > end) {
    await uiAlert({ title: 'Zeitraum ungültig', icon: '⚠', message: '„Gültig von" muss vor „Gültig bis" liegen.' });
    return;
  }
  // Create Fixkosten entry with sparenLink
  const fk = {
    id: uid(),
    name,
    category: 'Sparen', cat: 'Sparen',
    amount, day, start, end,
    sparenLink: {
      sparTyp: wertpapier.typ || 'etf',
      source,
      symbol: wertpapier.symbol || '',
      name:   wertpapier.name || '',
      isin:   wertpapier.isin || '',
    },
  };
  state.fixkosten.push(fk);
  saveData();
  closeSparplanModal();
  renderPage();
  showToast('Sparplan angelegt – wird monatlich automatisch eingetragen');
  // Trigger auto-eintragung for all months in range
  await runSparenAutoEintragung();
}

window.openSparplanModal = openSparplanModal;
window.closeSparplanModal = closeSparplanModal;
window.saveSparplanModal = saveSparplanModal;
async function saveSparenModal() {
  if (!requireUnlocked()) return;
  const date    = document.getElementById('sp_date').value;
  let   amount  = +(document.getElementById('sp_amount').value) || 0;
  const kat     = document.getElementById('sp_kat').value;
  const katCustom = document.getElementById('sp_kat_custom')?.value || '';
  const anbieter = document.getElementById('sp_anbieter').value;
  const anbieterCustom = document.getElementById('sp_anbieter_custom')?.value || '';
  const note    = document.getElementById('sp_note').value;

  // Wertpapier-Felder (ETF/Aktien/Fonds/Krypto)
  const isWertpapier = ['ETF','Fonds','Aktien','Krypto'].includes(kat);
  let wertpapier = null, txType = 'kauf', units = 0, price = 0, fees = 0;
  if (isWertpapier) {
    const symbol = document.getElementById('sp_ticker')?.value?.trim() || '';
    const wpName = document.getElementById('sp_etf_custom')?.value?.trim() || '';
    if (!wpName) { await uiAlert({ title: 'Wertpapier fehlt', icon: '⚠', message: 'Bitte ein Wertpapier auswählen oder suchen.' }); return; }
    if (!symbol) {
      const cont = await uiConfirm({
        title: 'Symbol fehlt',
        icon: '⚠',
        message: 'Ohne Symbol/Ticker können keine Live-Kurse abgerufen werden. Trotzdem speichern?',
        details: ['Du kannst das Symbol später ergänzen', 'Stückzahl-Berechnung erfolgt dann manuell'],
        okLabel: 'Trotzdem speichern',
        cancelLabel: 'Abbrechen',
      });
      if (!cont) return;
    }
    wertpapier = {
      symbol,
      name: wpName,
      isin: document.getElementById('sp_isin')?.value?.trim() || '',
      wkn:  document.getElementById('sp_wkn')?.value?.trim() || '',
      typ:  document.getElementById('sp_wp_typ')?.value || 'etf',
    };
    txType = document.getElementById('sp_tx_type')?.value || 'kauf';
    fees = +(document.getElementById('sp_tx_fees')?.value) || 0;
    const mode = document.getElementById('sp_tx_mode')?.value || 'amount';
    const ganz = txType === 'verkauf' && document.getElementById('sp_ganz')?.checked;
    if (txType === 'verkauf' && document.getElementById('sp_konto')?.value === '?') {
      await uiAlert({ title: 'Konto fehlt', icon: '⚠', message: 'Bitte wählen, auf welches Konto der Erlös geht.' }); return;
    }
    if (ganz) {
      // Gesamten Bestand des Papiers ausbuchen (bevorzugt im gewählten Depot).
      const dep = document.getElementById('sp_anbieter')?.value || '';
      const alle = (state.sparen || []).filter(s => String(s.id) !== state._editingSparenId &&
        ((s.wertpapier || s.etf || {}).symbol || (s.etf || {}).ticker) === symbol);
      const imDepot = alle.filter(s => s.depot === dep);
      units = +(imDepot.length ? imDepot : alle).reduce((a, s) => a + (+s.units || 0), 0).toFixed(6);
      if (!symbol || units <= 0) { await uiAlert({ title: 'Kein Bestand', icon: '⚠', message: 'Zu diesem Wertpapier ist im gewählten Jahr kein Bestand erfasst.' }); return; }
      if (!amount) { await uiAlert({ title: 'Betrag fehlt', icon: '⚠', message: 'Bitte den ausgezahlten Betrag eingeben (Eingabemodus „Eingezahlter Betrag“).' }); return; }
      price = (amount + fees) / units;
    } else if (mode === 'units') {
      units = +(document.getElementById('sp_tx_units')?.value) || 0;
      price = +(document.getElementById('sp_tx_price')?.value) || 0;
      if (!units || !price) { await uiAlert({ title: 'Werte fehlen', icon: '⚠', message: 'Bitte Stückzahl und Kurs eingeben.' }); return; }
      amount = +(units * price + (txType === 'verkauf' ? -fees : fees)).toFixed(2);
    } else {
      // amount-Modus
      if (!amount) { await uiAlert({ title: 'Betrag fehlt', icon: '⚠', message: 'Bitte Betrag eingeben.' }); return; }
      // Try to get current price from cache to compute units
      const cached = symbol ? (state.etfKurse?.[symbol]) : null;
      if (cached?.kurs) {
        const usable = Math.max(0, txType === 'verkauf' ? amount + fees : amount - fees);
        price = +cached.kurs;
        units = +((usable / price).toFixed(6));
      }
    }
  } else {
    if (!amount) { await uiAlert({ title: 'Betrag fehlt', icon: '⚠', message: 'Bitte Betrag eingeben.' }); return; }
  }

  const entry = {
    id: uid(),
    date,
    amount: txType === 'verkauf' ? -Math.abs(amount) : amount,
    note,
    kategorie: kat === 'Sonstiges' ? katCustom || 'Sonstiges' : kat,
    depot: anbieter === 'Sonstiges' ? anbieterCustom || 'Sonstiges' : anbieter,
  };
  if (wertpapier) {
    entry.wertpapier = wertpapier;
    entry.txType = txType;
    entry.units  = txType === 'verkauf' ? -Math.abs(units) : units;
    entry.price  = price;
    entry.fees   = fees;
    const konto = document.getElementById('sp_konto')?.value;
    const auto = state._editingSparenId && (state.sparen.find(s => String(s.id) === state._editingSparenId) || {}).autoFromFixkostenId;
    if (konto && konto !== '?' && txType !== 'bestand' && !auto) entry.kontoId = konto;
    if (txType === 'kauf' && document.getElementById('sp_um')?.checked) entry.umschichtung = true;
    // Bestand-Übernahme zählt NICHT zum aktuellen Cashflow (rein historisch)
    if (txType === 'bestand') entry.skipCashflow = true;
    // Legacy compatibility for existing etfLive code
    entry.etf = {
      name:   wertpapier.name,
      ticker: wertpapier.symbol,
      isin:   wertpapier.isin,
      wkn:    wertpapier.wkn,
    };
  }
  // Edit-Mode: replace existing entry instead of pushing new one
  const editId = state._editingSparenId;
  if (editId) {
    const oldIdx = state.sparen.findIndex(s => String(s.id) === editId);
    if (oldIdx !== -1) {
      entry.id = state.sparen[oldIdx].id;
      // Preserve auto-Eintragung marker
      if (state.sparen[oldIdx].autoFromFixkostenId) entry.autoFromFixkostenId = state.sparen[oldIdx].autoFromFixkostenId;
      state.sparen[oldIdx] = entry;
    }
    state._editingSparenId = null;
  } else {
    state.sparen.push(entry);
  }
  saveData(); closeSparenModal(); renderPage();
  showToast((editId ? 'Bearbeitet' : (txType === 'verkauf' ? 'Verkauf' : 'Eintrag')) + ' gespeichert');

  // After saving a Wertpapier-Kauf: ask whether to create a monthly Sparplan via Fixkosten
  if (!editId && wertpapier && txType === 'kauf') {
    const sym = wertpapier.symbol || '';
    const wpName = wertpapier.name || '';
    const existingSparplan = (state.fixkosten||[]).find(f => f.sparenLink &&
      ((sym && f.sparenLink.symbol === sym) || (wpName && f.sparenLink.name === wpName))
    );
    if (!existingSparplan) {
      setTimeout(async () => {
        const ok = await uiConfirm({
          title: 'Monatlicher Sparplan?',
          icon: '💰',
          message: 'Soll <strong>' + wertpapier.name + '</strong> auch als monatliche Fixkosten angelegt werden?',
          details: ['Jeden Monat wird automatisch ein Eintrag in „Sparen & Depot" erstellt', 'Historischer Kurs zum Monatsersten wird genutzt', 'Kann später jederzeit angepasst werden'],
          okLabel: 'Ja, Sparplan anlegen',
          cancelLabel: 'Nein, danke',
        });
        if (ok) openSparplanModal(wertpapier, +amount);
      }, 400);
    }
  }
}
// Monats-Blöcke auf der Sparen-Seite auf-/zuklappen. Der Zustand wird
// gespeichert, damit er einen Seitenwechsel überlebt.
function toggleSparenMonat(m) {
  if (!state.config) state.config = {};
  const offen = state.config.sparenOffen || [currentMonth];
  const i = offen.indexOf(m);
  if (i >= 0) offen.splice(i, 1); else offen.push(m);
  state.config.sparenOffen = offen;
  saveData(); renderPage();
}
function toggleSparenAlle() {
  if (!state.config) state.config = {};
  const alle = [...new Set((state.sparen||[])
    .map(s => s.month || (s.date||'').slice(0,7)).filter(Boolean))];
  const offen = state.config.sparenOffen || [];
  state.config.sparenOffen = (offen.length >= alle.length) ? [] : alle;
  saveData(); renderPage();
}

function addSparen(){
  if (!requireUnlocked()) return; openSparenModal(); }

function updateSparen(id,f,v){
  if (!requireUnlocked()) return;const s=state.sparen.find(x=>String(x.id) === String(id));if(s){s[f]=v;saveData();}}
function deleteSpar(id){
  if (!requireUnlocked()) return; if(moveToTrash('sparen', id, 'Einzahlung')) { renderPage(); showToast('In Papierkorb verschoben','info'); } }

// ── PAGE: ZÄHLERSTÄNDE ────────────────────────────────────────────────────
function tabellen() {
  if (!tabellenAktiv()) {
    return '<div class="empty-state"><div class="empty-icon">📝</div>' +
      '<p>Der Bereich „Eigene Tabellen" ist nicht aktiviert.</p>' +
      '<button class="btn btn-primary" onclick="tabellenAktivieren()" style="margin-top:10px">Eigene Tabellen aktivieren</button></div>';
  }
  const tabs = state.tabellen || [];
  const tabsHtml = tabs.map((t,ti) => `
    <div class="card" style="margin-bottom:20px">
      <div class="card-header">
        <input type="text" value="${t.name||'Tabelle '+(ti+1)}" onchange="updateTabName('${t.id}',this.value)"
          style="font-size:14px;font-weight:700;border:none;background:transparent;padding:0;width:200px"/>
        <div class="actions">
          <button class="btn btn-ghost btn-sm" onclick="addTabColumn('${t.id}')">+ Spalte</button>
          <button class="btn btn-ghost btn-sm" onclick="addTabRow('${t.id}')">+ Zeile</button>
          <button class="btn btn-danger btn-sm" onclick="deleteTab('${t.id}')">Tabelle löschen</button>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr>
            ${(t.columns||[]).map(c => `<th style="position:relative">
              <input type="text" value="${c.name||'Spalte'}" onchange="updateColName('${t.id}','${c.id}',this.value)"
                style="font-size:11px;font-weight:700;color:var(--muted);background:transparent;border:none;text-transform:uppercase;letter-spacing:.04em;width:100%;padding:0"/>
              <select onchange="updateColType('${t.id}','${c.id}',this.value)"
                style="font-size:10px;border:none;background:transparent;color:var(--muted);cursor:pointer">
                <option value="text" ${c.type==='text'?'selected':''}>Text</option>
                <option value="number" ${c.type==='number'?'selected':''}>Zahl</option>
                <option value="date" ${c.type==='date'?'selected':''}>Datum</option>
                <option value="select" ${c.type==='select'?'selected':''}>Auswahl</option>
              </select>
              <button onclick="deleteTabColumn('${t.id}','${c.id}')" style="position:absolute;right:2px;top:2px;background:none;border:none;cursor:pointer;color:var(--text3);font-size:12px">×</button>
            </th>`).join('')}
            <th></th>
          </tr></thead>
          <tbody>
            ${(t.rows||[]).map(r => `<tr>
              ${(t.columns||[]).map(c => {
                const val = r.cells[c.id] || '';
                if (c.type==='number') return `${lockBanner()}
    <td style="white-space:nowrap"><input type="number" value="${val}" step="0.01" onchange="updateTabCell('${t.id}','${r.id}','${c.id}',this.value)" style="width:90px;text-align:right"/> ${currencySymbol()}</td>`;
                if (c.type==='date') return `<td><input type="date" value="${val}" onchange="updateTabCell('${t.id}','${r.id}','${c.id}',this.value)" style="width:145px"/></td>`;
                return `<td><input type="text" value="${val}" onchange="updateTabCell('${t.id}','${r.id}','${c.id}',this.value)" placeholder="–"/></td>`;
              }).join('')}
              <td><button class="btn-icon danger" onclick="deleteTabRow('${t.id}','${r.id}')">×</button></td>
            </tr>`).join('')}
          </tbody>
          ${(t.columns||[]).some(c=>c.type==='number') ? `<tfoot><tr>
            ${(t.columns||[]).map(c => c.type==='number'
              ? `<td class="amount" style="font-weight:700;padding:8px 12px">${fmtEur((t.rows||[]).reduce((s,r)=>s+(+r.cells[c.id]||0),0))}</td>`
              : `<td></td>`).join('')}<td></td>
          </tr></tfoot>` : ''}
        </table>
      </div>
    </div>`).join('');

  return `<div>
    <div style="display:flex;justify-content:flex-end;margin-bottom:16px">
      <button class="btn btn-primary" onclick="addTab()">+ Neue Tabelle</button>
    </div>
    ${tabs.length ? tabsHtml : '<div class="empty-state"><div class="empty-icon">📝</div><p>Noch keine eigenen Tabellen.<br>Klicke auf „+ Neue Tabelle" um zu starten.</p></div>'}
  </div>`;
}

// ── Tabellen CRUD ──────────────────────────────────────────────────────────
function addTab() {
  const t = { id: uid(), name: 'Neue Tabelle', columns: [
    { id: uid(), name: 'Datum', type: 'date' },
    { id: uid(), name: 'Beschreibung', type: 'text' },
    { id: uid(), name: 'Betrag', type: 'number' },
  ], rows: [] };
  state.tabellen = state.tabellen || [];
  state.tabellen.push(t);
  saveData(); renderPage();
}
async function deleteTab(id) {
  if (!requireUnlocked()) return;
  if (!await uiConfirm({ message: 'Tabelle wirklich löschen?', title: 'Tabelle löschen', icon: '🗑' })) return;
  state.tabellen = state.tabellen.filter(t=>String(t.id) !== String(id));
  saveData(); renderPage();
}
function updateTabName(id, name) {
  const t = state.tabellen.find(t=>String(t.id) === String(id)); if(t){t.name=name;saveData();}
}
function addTabColumn(tid) {
  if (!requireUnlocked()) return;
  const t = state.tabellen.find(t=>String(t.id) === String(tid)); if(!t) return;
  const col = { id: uid(), name: 'Spalte', type: 'text' };
  t.columns.push(col);
  // Add empty cell to all rows
  t.rows.forEach(r => r.cells[col.id] = '');
  saveData(); renderPage();
}
function deleteTabColumn(tid, cid) {
  if (!requireUnlocked()) return;
  const t = state.tabellen.find(t=>String(t.id) === String(tid)); if(!t) return;
  t.columns = t.columns.filter(c=>String(c.id) !== String(cid));
  t.rows.forEach(r => delete r.cells[cid]);
  saveData(); renderPage();
}
function updateColName(tid, cid, name) {
  const t = state.tabellen.find(t=>String(t.id) === String(tid)); if(!t) return;
  const c = t.columns.find(c=>String(c.id) === String(cid)); if(c){c.name=name;saveData();}
}
function updateColType(tid, cid, type) {
  const t = state.tabellen.find(t=>String(t.id) === String(tid)); if(!t) return;
  const c = t.columns.find(c=>String(c.id) === String(cid)); if(c){c.type=type;saveData();renderPage();}
}
function addTabRow(tid) {
  if (!requireUnlocked()) return;
  const t = state.tabellen.find(t=>String(t.id) === String(tid)); if(!t) return;
  const cells = {}; t.columns.forEach(c => cells[c.id]='');
  t.rows.push({ id: uid(), cells });
  saveData(); renderPage();
}
function deleteTabRow(tid, rid) {
  if (!requireUnlocked()) return;
  const t = state.tabellen.find(t=>String(t.id) === String(tid)); if(!t) return;
  t.rows = t.rows.filter(r=>String(r.id) !== String(rid));
  saveData(); renderPage();
}
function updateTabCell(tid, rid, cid, val) {
  if (!requireUnlocked()) return;
  const t = state.tabellen.find(t=>String(t.id) === String(tid)); if(!t) return;
  const r = t.rows.find(r=>String(r.id) === String(rid)); if(r){r.cells[cid]=val;saveData();}
}

// Aktuellen Ist-Stand eines Kontos setzen: fragt den echten Stand ab und legt
// eine Korrektur-Buchung (Einnahme oder Ausgabe) an, sodass der App-Saldo dem
// echten Stand entspricht. Historie bleibt erhalten, ab Stichtag stimmt das Konto.
// Schlüsselt auf, woraus sich der Saldo eines Kontos zusammensetzt.
function saldoBreakdown(kontoId) {
  const yr = getSelectedYear();
  const def = defaultKontoId();
  const heute = thisMonth();
  const jahrEnde = yr + '-12';
  const grenze = (heute <= jahrEnde && heute >= (yr + '-01')) ? heute : jahrEnde;
  const months = monthsBetween(yr + '-01', grenze);
  const k = kontoById(kontoId) || {};
  const b = { start: +k.start||0, gehalt:0, nebenjob:0, fixkosten:0, einkaeufe:0, spesen:0,
    einnahmen:0, regelEinnahmen:0, ausgaben:0, sparTransfer:0, umbuchungen:0, korrekturen:0 };

  // Einnahmen / Ausgaben (ohne Korrektur)
  (state.einnahmen||[]).forEach(e => {
    if ((e.kontoId||def)!==kontoId || e._korrektur || e.bar) return;
    if (['Gehalt','Nebenjob'].includes(e.type)) return;
    if ((e.month||'') > grenze || abgleichOffen(e)) return;
    b.einnahmen += (+e.amount||0);
  });
  (state.ausgaben||[]).forEach(a => {
    if ((a.kontoId||def)!==kontoId) return;
    if ((a.month||'') > grenze) return;
    if (a._korrektur) b.korrekturen -= (+a.amount||0);
    else b.ausgaben -= (+a.amount||0);
  });
  (state.einnahmen||[]).forEach(e => {
    if ((e.kontoId||def)!==kontoId || !e._korrektur) return;
    b.korrekturen += (+e.amount||0);
  });
  // Wiederkehrende Einnahmen
  (state.regelEinnahmen||[]).forEach(r => {
    if ((r.kontoId||def)!==kontoId) return;
    months.forEach(m => { if ((!r.startMonth||r.startMonth<=m)&&(!r.endMonth||r.endMonth>=m)&&abgleichZaehlt('regel', r.id, r.startTag, m, grenze)) b.regelEinnahmen += (+r.amount||0); });
  });
  // Sparpläne (intern) → Gutschrift Zielkonto
  (state.fixkosten||[]).forEach(f => {
    if (!f.sparenLink || f.sparenLink.extern || f.sparenLink.zielkonto!==kontoId) return;
    if (f.sparenLink.sparTyp && f.sparenLink.sparTyp!=='bargeld') return;
    months.forEach(m => { if (m<=grenze && fixkostenAktivImMonat(f, m) && abgleichZaehlt('fix', f.id, f.day, m, grenze)) b.sparTransfer += fixkostBetrag(f, m); });
  });
  // Umbuchungen
  (state.umbuchungen||[]).forEach(u => {
    const betrag = (+u.amount||0) * umbuchungFaktor(u, grenze);
    if (u.nachKonto===kontoId) b.umbuchungen += betrag;
    if (u.vonKonto===kontoId)  b.umbuchungen -= betrag;
  });
  // Gehalt/Nebenjob/Fixkosten/Einkäufe/Spesen
  months.forEach(m => {
    const inc = state.incomeByMonth[m] || { gehalt:0, nebenjob:0 };
    if (getGehaltKonto(yr)===kontoId   && incomeReceived(m,'gehalt'))   b.gehalt   += (+inc.gehalt||0);
    if (getNebenjobKonto(yr)===kontoId && incomeReceived(m,'nebenjob')) b.nebenjob += (+inc.nebenjob||0);
    (state.fixkosten||[]).forEach(f => {
      if ((f.kontoId||def)!==kontoId) return;
      if (fixkostenAktivImMonat(f, m) && abgleichZaehlt('fix', f.id, f.day, m, grenze)) b.fixkosten -= fixkostBetrag(f, m);
    });
    (state.einkaeufe||[]).forEach(e => { if (e.month===m && (e.kontoId||def)===kontoId) b.einkaeufe -= (+e.amount||0); });
    (state.spesen||[]).forEach(t => { if (t.month===m && (t.kontoId||def)===kontoId) b.spesen += (+(t.allowance||0) - +(t.ausgaben||0)); });
  });
  b.wertpapiere = -wertpapierFluss(kontoId, m => !!m && m <= grenze);
  b.total = Math.round((b.wertpapiere+b.start+b.gehalt+b.nebenjob+b.fixkosten+b.einkaeufe+b.spesen+b.einnahmen+b.regelEinnahmen+b.ausgaben+b.sparTransfer+b.umbuchungen+b.korrekturen)*100)/100;
  return b;
}

function zeigeSaldoDiagnose(kontoId) {
  const k = kontoById(kontoId); if (!k) return;
  const b = saldoBreakdown(kontoId);
  const row = (label, val, hint) => (Math.abs(val) < 0.005 ? '' :
    '<div style="display:flex;justify-content:space-between;padding:5px 0;border-bottom:1px solid var(--border)">' +
      '<span>' + label + (hint?(' <span style=\"color:var(--muted);font-size:11px\">'+hint+'</span>'):'') + '</span>' +
      '<span style="font-weight:600;color:' + (val>=0?'var(--green)':'var(--red)') + '">' + (val>=0?'+':'') + fmtEur(val) + '</span>' +
    '</div>');
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.7);z-index:99999;display:flex;align-items:center;justify-content:center;padding:20px;backdrop-filter:blur(4px)';
  overlay.innerHTML =
    '<div style="background:var(--surface);color:var(--text);border:1px solid var(--border);border-radius:12px;max-width:460px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.5)">' +
      '<div style="padding:18px 22px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:12px">' +
        '<div style="font-size:26px">🔍</div><h3 style="margin:0;font-size:16px">Saldo-Diagnose: ' + (k.name||'Konto') + '</h3>' +
      '</div>' +
      '<div style="padding:18px 22px;font-size:14px">' +
        '<div style="display:flex;justify-content:space-between;padding:5px 0;border-bottom:2px solid var(--border)"><span><strong>Startwert</strong></span><span style="font-weight:700">' + fmtEur(b.start) + '</span></div>' +
        row('Gehalt', b.gehalt) + row('Nebenjob', b.nebenjob) +
        row('Einnahmen', b.einnahmen, 'einmalig') + row('Wiederkehrende Einnahmen', b.regelEinnahmen) +
        row('Fixkosten', b.fixkosten) + row('Einkäufe', b.einkaeufe) + row('Spesen-Saldo', b.spesen) +
        row('Ausgaben', b.ausgaben) + row('Sparplan-Zuflüsse', b.sparTransfer, 'intern') + row('Wertpapiere', b.wertpapiere, 'Käufe und Verkäufe') +
        row('Umbuchungen', b.umbuchungen) + row('Kontostand-Korrekturen', b.korrekturen) +
        '<div style="display:flex;justify-content:space-between;padding:10px 0 2px;margin-top:6px;border-top:2px solid var(--border)"><span><strong>Saldo gesamt</strong></span><span style="font-weight:700;font-size:16px;color:' + (b.total>=0?'var(--green)':'var(--red)') + '">' + fmtEur(b.total) + '</span></div>' +
        (Math.abs(b.korrekturen) > 0.005 ? '<p style="margin:12px 0 0;font-size:12px;color:var(--muted)">💡 Es liegen alte Kontostand-Korrekturen vor (' + fmtEur(b.korrekturen) + '). Falls der Saldo nicht stimmt: „🧹 Korrekturen“ klicken und danach „🎯 Stand setzen“ neu.</p>' : '') +
      '</div>' +
      '<div style="padding:14px 22px;border-top:1px solid var(--border);display:flex;justify-content:flex-end;background:var(--surface-2);border-radius:0 0 12px 12px">' +
        '<button class="btn btn-primary" id="_diagClose">Schließen</button>' +
      '</div>' +
    '</div>';
  document.body.appendChild(overlay);
  overlay.querySelector('#_diagClose').addEventListener('click', () => overlay.remove());
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
}

async function resetKontoKorrekturen(kontoId) {
  if (!requireUnlocked()) return;
  const k = kontoById(kontoId); if (!k) return;
  const def = defaultKontoId();
  const treffer = [
    ...(state.einnahmen||[]).filter(e => e._korrektur && (e.kontoId||def)===kontoId),
    ...(state.ausgaben||[]).filter(a => a._korrektur && (a.kontoId||def)===kontoId),
  ];
  if (!treffer.length) { showToast('Keine Kontostand-Korrekturen bei ' + k.name, 'info'); return; }
  const summe = treffer.reduce((s,x)=> s + (x.desc!==undefined ? -(+x.amount||0) : (+x.amount||0)), 0);
  const ok = await uiConfirm({
    title: 'Korrekturen entfernen', icon: '🧹',
    message: treffer.length + ' Kontostand-Korrektur(en) bei „' + k.name + '“ entfernen (Wirkung: ' + (summe>=0?'+':'') + fmtEur(summe) + ')?',
    details: ['Deine echten Buchungen bleiben unberührt.', 'Danach „🎯 Stand setzen“ neu ausführen.'],
    okLabel: 'Entfernen', cancelLabel: 'Abbrechen',
  });
  if (!ok) return;
  state.einnahmen = (state.einnahmen||[]).filter(e => !(e._korrektur && (e.kontoId||def)===kontoId));
  state.ausgaben  = (state.ausgaben||[]).filter(a => !(a._korrektur && (a.kontoId||def)===kontoId));
  saveData(); if (typeof updateBadges==='function') updateBadges(); renderPage();
  showToast(k.name + ': ' + treffer.length + ' Korrektur(en) entfernt – jetzt neu „Stand setzen“', 'info');
}

function setKontoIstStand(kontoId) {
  if (!requireUnlocked()) return;
  const k = kontoById(kontoId);
  if (!k) return;
  const aktuell = kontoSaldo(kontoId);
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.7);z-index:99999;display:flex;align-items:center;justify-content:center;padding:20px;backdrop-filter:blur(4px)';
  overlay.innerHTML =
    '<div style="background:var(--surface);color:var(--text);border:1px solid var(--border);border-radius:12px;max-width:440px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.5)">' +
      '<div style="padding:18px 22px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:12px">' +
        '<div style="font-size:28px">🎯</div>' +
        '<h3 style="margin:0;font-size:16px;font-weight:600">Kontostand setzen: ' + (k.name||'Konto') + '</h3>' +
      '</div>' +
      '<div style="padding:18px 22px;font-size:14px;line-height:1.5">' +
        '<p style="margin:0 0 12px">App-Saldo aktuell: <strong>' + fmtEur(aktuell) + '</strong></p>' +
        '<label style="display:block;font-size:13px;margin-bottom:6px">Echter Kontostand heute (' + currencySymbol() + '):</label>' +
        '<input type="number" id="_istStandInput" step="0.01" value="' + aktuell.toFixed(2) + '" style="width:100%;padding:8px;border:1px solid var(--border);border-radius:6px;background:var(--surface-2);color:var(--text);font-size:15px;text-align:right" />' +
        '<p style="margin:10px 0 0;font-size:12px;color:var(--muted)">Die Differenz wird als datierte Korrektur-Buchung angelegt. Deine bisherigen Buchungen bleiben erhalten.</p>' +
      '</div>' +
      '<div style="padding:14px 22px;border-top:1px solid var(--border);display:flex;justify-content:flex-end;gap:8px;background:var(--surface-2);border-radius:0 0 12px 12px">' +
        '<button class="btn btn-ghost" id="_istCancel">Abbrechen</button>' +
        '<button class="btn btn-primary" id="_istOk">Stand setzen</button>' +
      '</div>' +
    '</div>';
  document.body.appendChild(overlay);
  const inp = overlay.querySelector('#_istStandInput');
  setTimeout(() => { inp?.focus(); inp?.select(); }, 50);
  function close() { overlay.remove(); }
  overlay.querySelector('#_istCancel').addEventListener('click', close);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  overlay.querySelector('#_istOk').addEventListener('click', () => {
    const ziel = parseFloat(inp.value);
    if (isNaN(ziel)) { showToast('Bitte einen gültigen Betrag eingeben', 'error'); return; }
    const diff = Math.round((ziel - aktuell) * 100) / 100;
    close();
    if (Math.abs(diff) < 0.01) { showToast('Saldo stimmt bereits', 'info'); return; }
    const datum = today();
    const monat = datum.slice(0, 7);
    // Alte Korrekturen dieses Kontos im selben Monat entfernen, statt sie zu
    // stapeln. Sonst summieren sich mehrere „Stand setzen"-Klicks auf und der
    // Saldo läuft immer weiter von der Realität weg.
    const vorher = (state.ausgaben||[]).filter(a => a._korrektur && a.kontoId === kontoId && a.month === monat).length
                 + (state.einnahmen||[]).filter(e => e._korrektur && e.kontoId === kontoId && e.month === monat).length;
    state.ausgaben  = (state.ausgaben||[]).filter(a => !(a._korrektur && a.kontoId === kontoId && a.month === monat));
    state.einnahmen = (state.einnahmen||[]).filter(e => !(e._korrektur && e.kontoId === kontoId && e.month === monat));
    // Nach dem Entfernen neu rechnen – der Zielwert bezieht sich auf den
    // Saldo OHNE die alten Korrekturen.
    const basis = kontoSaldo(kontoId);
    const diff2 = Math.round((ziel - basis) * 100) / 100;
    if (Math.abs(diff2) < 0.01) {
      saveData(); renderPage();
      showToast('Saldo stimmt bereits' + (vorher ? ' (alte Korrektur entfernt)' : ''), 'info');
      return;
    }
    if (diff2 > 0) {
      // zu wenig im App-Saldo → Einnahme als Korrektur
      state.einnahmen.push({ id: uid(), month: monat, date: datum,
        source: 'Kontostand-Abgleich', type: 'Sonstiges', amount: diff2,
        bar: false, kontoId: kontoId, _korrektur: true });
    } else {
      // zu viel im App-Saldo → Ausgabe als Korrektur
      state.ausgaben.push({ id: uid(), month: monat, date: datum,
        desc: 'Kontostand-Abgleich', category: 'Sonstige Ausgaben', amount: Math.abs(diff2),
        kontoId: kontoId, _korrektur: true });
    }
    saveData(); if (typeof updateBadges==='function') updateBadges(); renderPage();
    showToast(k.name + ': Stand auf ' + fmtEur(ziel) + ' gesetzt (Korrektur ' + (diff2>0?'+':'') + fmtEur(diff2) + ')'
      + (vorher ? ' · ' + vorher + ' alte ersetzt' : ''), 'info');
  });
}

// ── CSV: VORLAGEN, EXPORT & IMPORT ──────────────────────────────────────────
// Erzeugt CSV-Vorlagen (Semikolon-getrennt, UTF-8 mit BOM für deutsches Excel),
// exportiert bestehende Daten und importiert wieder – mit Vorschau vor dem
// Übernehmen. Import fügt NEUE Einträge hinzu; vorhandene bleiben unverändert.
const CSV_SEP = ';';
function csvCell(v) {
  v = (v == null ? '' : String(v));
  return /[";\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
}
function buildCSV(headers, rows) {
  const lines = [headers.map(csvCell).join(CSV_SEP)];
  (rows || []).forEach(r => lines.push(r.map(csvCell).join(CSV_SEP)));
  return '﻿' + lines.join('\r\n') + '\r\n'; // BOM + CRLF -> Excel/Umlaute OK
}
function parseCSV(text) {
  if (!text) return [];
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1); // BOM entfernen
  const firstLine = text.split(/\r?\n/)[0] || '';
  const sep = (firstLine.split(';').length >= firstLine.split(',').length) ? ';' : ',';
  const rows = []; let row = [], cur = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else inQ = false; }
      else cur += c;
    } else {
      if (c === '"') inQ = true;
      else if (c === sep) { row.push(cur); cur = ''; }
      else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
      else if (c === '\r') { /* ignorieren */ }
      else cur += c;
    }
  }
  if (cur.length || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
function csvToObjects(text) {
  const rows = parseCSV(text).filter(r => r.some(c => (c || '').trim() !== ''));
  if (!rows.length) return { headers: [], objects: [] };
  const headers = rows[0].map(h => (h || '').trim());
  const objects = rows.slice(1).map(r => {
    const o = {};
    headers.forEach((h, idx) => { o[h] = (r[idx] != null ? String(r[idx]).trim() : ''); });
    return o;
  });
  return { headers, objects };
}
function csvNum(v) {
  if (v == null) return 0;
  let s = String(v).trim().replace(/[€\s]/g, '');
  if (s === '') return 0;
  if (s.indexOf(',') > -1 && s.indexOf('.') > -1) s = s.replace(/\./g, '').replace(',', '.');
  else if (s.indexOf(',') > -1) s = s.replace(',', '.');
  const n = parseFloat(s);
  return isNaN(n) ? 0 : n;
}
function csvNormMonat(v) {
  const m = String(v || '').trim().match(/(\d{4})[-.\/](\d{1,2})/);
  return m ? m[1] + '-' + String(+m[2]).padStart(2, '0') : '';
}
function csvNormDatum(v) {
  v = String(v || '').trim(); if (!v) return '';
  let m = v.match(/(\d{4})[-.\/](\d{1,2})[-.\/](\d{1,2})/);
  if (m) return m[1] + '-' + String(+m[2]).padStart(2, '0') + '-' + String(+m[3]).padStart(2, '0');
  m = v.match(/(\d{1,2})[-.\/](\d{1,2})[-.\/](\d{4})/);
  if (m) return m[3] + '-' + String(+m[2]).padStart(2, '0') + '-' + String(+m[1]).padStart(2, '0');
  return v;
}
const CSV_ZW_INTERVAL = { 'monatlich':1, 'monat':1, 'vierteljährlich':3, 'vierteljahrlich':3, 'quartalsweise':3, 'quartal':3, 'halbjährlich':6, 'halbjahrlich':6, 'jährlich':12, 'jahrlich':12, 'jahr':12 };
function csvZwToInterval(v) { const k = String(v || '').toLowerCase().trim(); return CSV_ZW_INTERVAL[k] || (parseInt(v, 10) || 1); }
function csvIntervalToZw(n) { return ({ 1:'monatlich', 3:'vierteljährlich', 6:'halbjährlich', 12:'jährlich' })[+n] || 'monatlich'; }
function csvNormZwVers(v) {
  const k = String(v || '').toLowerCase().trim();
  if (/einmal/.test(k)) return 'einmalig';
  if (/monat/.test(k)) return 'monatlich';
  if (/viertel|quartal/.test(k)) return 'vierteljährlich';
  if (/halb/.test(k)) return 'halbjährlich';
  if (/jähr|jahr/.test(k)) return 'jährlich';
  return '';
}
function kontoByName(name) {
  const n = String(name || '').trim().toLowerCase(); if (!n) return null;
  return (getKonten() || []).find(k => String(k.name || '').trim().toLowerCase() === n) || null;
}

const CSV_DEFS = {
  fixkosten: {
    label: 'Fixkosten', coll: 'fixkosten',
    headers: ['Name','Betrag','Kategorie','Zahlweise','Fälligkeitstag','Start (JJJJ-MM)','Gültig bis (JJJJ-MM)','Vertragsende (JJJJ-MM)','Konto'],
    example: [
      ['Netflix','12,99','Abo','monatlich','1','2026-01','2026-12','','Girokonto'],
      ['KFZ-Versicherung','480,00','Versicherung','jährlich','1','2026-01','2026-12','','Girokonto'],
    ],
    toRow: f => [ f.name||'', f.amount!=null?f.amount:'', f.category||f.cat||'', csvIntervalToZw(f.interval), f.day||1, f.start||'', f.end||'', f.laufzeitEnde||'', (kontoById(f.kontoId)?.name)||'' ],
    fromObj: o => {
      const name = (o['Name']||'').trim(); if (!name) return null;
      const f = { id: uid(), name,
        category: (o['Kategorie']||'Sonstiges').trim() || 'Sonstiges',
        amount: csvNum(o['Betrag']),
        day: Math.min(31, Math.max(1, parseInt(o['Fälligkeitstag'],10) || 1)),
        interval: csvZwToInterval(o['Zahlweise']),
        start: csvNormMonat(o['Start (JJJJ-MM)']) || currentMonth,
        end: csvNormMonat(o['Gültig bis (JJJJ-MM)']) || (getSelectedYear()+'-12') };
      f.cat = f.category;
      const lze = csvNormMonat(o['Vertragsende (JJJJ-MM)']); if (lze) f.laufzeitEnde = lze;
      const k = kontoByName(o['Konto']); f.kontoId = k ? k.id : defaultKontoId();
      if (!f.amount) return null;
      return f;
    },
  },
  sparen: {
    label: 'Finanzprodukte', coll: 'sparen',
    headers: ['Datum (JJJJ-MM-TT)','Typ','Kategorie','Depot/Anbieter','Wertpapier','Symbol','ISIN','WKN','Stückzahl','Kurs','Gebühren','Betrag','Notiz'],
    example: [
      ['2026-01-15','Kauf','ETF','Trade Republic','MSCI World','EUNL','IE00B4L5Y983','','10','85,50','1,00','','Sparplan'],
      ['2026-01-31','Bestand','Bargeld','Tagesgeld','','','','','','','','5000,00','Rücklage'],
    ],
    toRow: s => {
      const typ = s.txType ? ({ kauf:'Kauf', verkauf:'Verkauf', bestand:'Bestand' }[s.txType] || s.txType) : '';
      return [ s.date||'', typ, s.kategorie||'', s.depot||'',
        s.wertpapier?.name||s.etf?.name||'', s.wertpapier?.symbol||s.etf?.ticker||'',
        s.wertpapier?.isin||s.etf?.isin||'', s.wertpapier?.wkn||s.etf?.wkn||'',
        s.units!=null?Math.abs(s.units):'', s.price!=null?s.price:'', s.fees!=null?s.fees:'',
        Math.abs(+s.amount||0), s.note||'' ];
    },
    fromObj: o => {
      const typRaw = (o['Typ']||'').toLowerCase().trim();
      const txType = typRaw.startsWith('verk') ? 'verkauf' : typRaw.startsWith('best') ? 'bestand' : typRaw.startsWith('kauf') ? 'kauf' : '';
      const wpName = (o['Wertpapier']||'').trim(), symbol = (o['Symbol']||'').trim(), isin = (o['ISIN']||'').trim(), wkn = (o['WKN']||'').trim();
      const hasWp = !!(wpName || symbol || isin);
      let units = csvNum(o['Stückzahl']), price = csvNum(o['Kurs']), fees = csvNum(o['Gebühren']);
      let amount = csvNum(o['Betrag']);
      if (hasWp && !amount && units && price) amount = +(units * price + fees).toFixed(2);
      if (!hasWp && !amount) return null;
      const entry = { id: uid(), date: csvNormDatum(o['Datum (JJJJ-MM-TT)']) || today(),
        note: (o['Notiz']||'').trim(),
        kategorie: (o['Kategorie']||'Sonstiges').trim() || 'Sonstiges',
        depot: (o['Depot/Anbieter']||'Sonstiges').trim() || 'Sonstiges',
        amount: (txType === 'verkauf' ? -Math.abs(amount) : amount) };
      if (hasWp) {
        const wp = { name: wpName || symbol || isin, symbol, isin, wkn };
        entry.wertpapier = wp; entry.txType = txType || 'kauf';
        entry.units = (entry.txType === 'verkauf' ? -Math.abs(units) : units);
        entry.price = price; entry.fees = fees;
        if (entry.txType === 'bestand') entry.skipCashflow = true;
        entry.etf = { name: wp.name, ticker: wp.symbol, isin: wp.isin, wkn: wp.wkn };
      }
      return entry;
    },
  },
  versicherungen: {
    label: 'Versicherungen', coll: 'versicherungen',
    headers: ['Name','Typ','Anbieter','Policennummer','Betrag','Zahlweise','Beginn (JJJJ-MM-TT)','Ende (JJJJ-MM-TT)','Notiz'],
    example: [
      ['Privathaftpflicht','Haftpflicht','HUK24','HP-12345678','79,90','jährlich','2024-05-01','','']
    ],
    toRow: v => [ v.name||'', v.typ||'', v.anbieter||'', v.police||'', v.amount!=null?v.amount:'', v.zahlweise||'', v.start||'', v.end||'', v.note||'' ],
    fromObj: o => {
      const name = (o['Name']||'').trim(); if (!name) return null;
      return { id: uid(), name, typ: (o['Typ']||'').trim(), anbieter: (o['Anbieter']||'').trim(),
        police: (o['Policennummer']||'').trim(), amount: csvNum(o['Betrag']),
        zahlweise: csvNormZwVers(o['Zahlweise']) || 'jährlich',
        start: csvNormDatum(o['Beginn (JJJJ-MM-TT)']) || '', end: csvNormDatum(o['Ende (JJJJ-MM-TT)']) || '',
        note: (o['Notiz']||'').trim(), docName: '', docPath: '', fixId: '' };
    },
  },
};

async function csvSave(content, defaultName) {
  if (!(window.EA && EA.saveFile)) {
    await uiAlert({ title: 'Nicht verfügbar', icon: '⚠', message: 'Das Speichern von Dateien wird von dieser App-Version noch nicht unterstützt. Bitte App aktualisieren.' });
    return false;
  }
  const r = await EA.saveFile({ defaultName, content, filters: [{ name: 'CSV', extensions: ['csv'] }] });
  if (r && r.ok) { showToast('Gespeichert: ' + (r.path ? r.path.split(/[\\/]/).pop() : defaultName)); return true; }
  if (r && r.canceled) return false;
  await uiAlert({ title: 'Fehler', icon: '⚠', message: 'Speichern fehlgeschlagen: ' + ((r && r.error) || 'unbekannt') });
  return false;
}
async function csvVorlage(key) {
  const d = CSV_DEFS[key]; if (!d) return;
  await csvSave(buildCSV(d.headers, d.example || []), d.label + '-Vorlage.csv');
}
async function csvExport(key) {
  const d = CSV_DEFS[key]; if (!d) return;
  const arr = state[d.coll] || [];
  if (!arr.length) { showToast('Keine ' + d.label + ' zum Exportieren', 'info'); return; }
  await csvSave(buildCSV(d.headers, arr.map(d.toRow)), d.label + '-Export.csv');
}
async function csvImport(key) {
  if (!requireUnlocked()) return;
  const d = CSV_DEFS[key]; if (!d) return;
  if (!(window.EA && EA.openFiles && EA.readFile)) {
    await uiAlert({ title: 'Nicht verfügbar', icon: '⚠', message: 'Der Datei-Import wird von dieser App-Version nicht unterstützt.' });
    return;
  }
  const files = await EA.openFiles(); if (!files || !files.length) return;
  const file = files.find(f => /\.(csv|txt)$/i.test(f.name)) || files[0];
  const res = await EA.readFile(file.path);
  const text = (res && res.type === 'text') ? res.data : '';
  if (!text) { await uiAlert({ title: 'Datei leer', icon: '⚠', message: 'Die Datei konnte nicht als Text gelesen werden. Bitte eine CSV-Datei wählen.' }); return; }
  const { objects } = csvToObjects(text);
  const parsed = [], errors = [];
  objects.forEach((o, i) => {
    try { const e = d.fromObj(o); if (e) parsed.push(e); else errors.push('Zeile ' + (i + 2) + ': übersprungen (Name/Betrag fehlt)'); }
    catch (err) { errors.push('Zeile ' + (i + 2) + ': ' + err.message); }
  });
  if (!parsed.length) {
    await uiAlert({ title: 'Nichts importiert', icon: '⚠', message: 'Keine gültigen Zeilen gefunden.' + (errors.length ? '<br><br>' + errors.slice(0, 8).join('<br>') : '') });
    return;
  }
  const esc = s => String(s == null ? '' : s).replace(/</g, '&lt;');
  const preview = parsed.slice(0, 12).map(d.toRow);
  const tbl = '<div style="max-height:280px;overflow:auto;border:1px solid var(--border);border-radius:8px">' +
    '<table style="width:100%;font-size:11px;border-collapse:collapse">' +
    '<thead><tr>' + d.headers.map(h => '<th style="text-align:left;padding:4px 6px;border-bottom:1px solid var(--border);white-space:nowrap;background:var(--surface-2)">' + esc(h) + '</th>').join('') + '</tr></thead>' +
    '<tbody>' + preview.map(r => '<tr>' + r.map(c => '<td style="padding:3px 6px;border-bottom:1px solid var(--border);white-space:nowrap">' + esc(c) + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>' +
    (parsed.length > 12 ? '<div style="font-size:11px;color:var(--muted);margin-top:6px">… und ' + (parsed.length - 12) + ' weitere</div>' : '') +
    (errors.length ? '<div style="font-size:11px;color:var(--red);margin-top:8px">' + errors.length + ' Zeile(n) übersprungen</div>' : '');
  const ok = await uiConfirm({ title: 'Import prüfen', icon: '📥',
    okLabel: 'Importieren (' + parsed.length + ')', cancelLabel: 'Abbrechen',
    message: '<strong>' + parsed.length + ' ' + d.label + '</strong> werden hinzugefügt (vorhandene bleiben unverändert). Vorschau:', html: tbl });
  if (!ok) return;
  state[d.coll] = state[d.coll] || [];
  parsed.forEach(e => state[d.coll].push(e));
  saveData(); renderPage();
  showToast(parsed.length + ' ' + d.label + ' importiert');
}
function csvImportUiRows() {
  return ['fixkosten', 'sparen', 'versicherungen'].map(k => {
    const label = CSV_DEFS[k].label;
    return '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:10px 0;border-top:1px solid var(--border)">' +
      '<strong style="font-size:13px;min-width:130px">' + label + '</strong>' +
      '<button class="btn btn-ghost btn-sm" onclick="csvVorlage(\'' + k + '\')" title="Leere Vorlage mit Beispielzeilen erzeugen">📄 Vorlage</button>' +
      '<button class="btn btn-ghost btn-sm" onclick="csvExport(\'' + k + '\')" title="Aktuelle Daten als CSV exportieren">⬇ Export</button>' +
      '<button class="btn btn-primary btn-sm" onclick="csvImport(\'' + k + '\')" title="CSV-Datei importieren (mit Vorschau)">📥 Import…</button>' +
      '</div>';
  }).join('');
}

// ── VERSICHERUNG AUS PDF VORAUSFÜLLEN (lokal, Best-Effort) ───────────────────
async function extractPdfText(fp) {
  const res = await EA.readFile(fp);
  if (!res || res.type !== 'base64' || !res.data) return '';
  const raw = atob(res.data);
  const arr = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
  const pdf = await pdfjsLib.getDocument({ data: arr }).promise;
  let out = '';
  const maxP = Math.min(pdf.numPages, 6);
  for (let p = 1; p <= maxP; p++) {
    const page = await pdf.getPage(p);
    const tc = await page.getTextContent();
    out += tc.items.map(it => it.str).join(' ') + '\n';
  }
  return out;
}
function guessVersFromText(text) {
  const g = {};
  const t = String(text || '').replace(/\s+/g, ' ');
  let m = t.match(/(?:Versicherungsschein(?:nummer)?|Versicherungsnummer|Policen?nummer|Police|Vertragsnummer|Schein-?Nr\.?)[^0-9A-Za-z]{0,12}([0-9][0-9A-Za-z\/\.\-]{3,24}[0-9A-Za-z])/i);
  if (m) g.police = m[1].trim();
  m = t.match(/(?:Jahresbeitrag|Gesamtbeitrag|Beitrag pro Jahr|Beitrag|Prämie|Praemie)[^0-9]{0,15}([0-9][0-9\.]*,[0-9]{2})/i);
  if (m) g.amount = csvNum(m[1]);
  if (/monatlich/i.test(t)) g.zahlweise = 'monatlich';
  else if (/vierteljährlich|quartal/i.test(t)) g.zahlweise = 'vierteljährlich';
  else if (/halbjährlich/i.test(t)) g.zahlweise = 'halbjährlich';
  else if (/jährlich|jahresbeitrag/i.test(t)) g.zahlweise = 'jährlich';
  m = t.match(/(?:Versicherungsbeginn|Vertragsbeginn|Beginn)[^0-9]{0,12}(\d{1,2}[.\/]\d{1,2}[.\/]\d{4})/i);
  if (m) g.start = csvNormDatum(m[1]);
  m = t.match(/(?:Ablauf|Vertragsende|Versicherungsende|Ende)[^0-9]{0,12}(\d{1,2}[.\/]\d{1,2}[.\/]\d{4})/i);
  if (m) g.end = csvNormDatum(m[1]);
  const anb = ['Allianz','AXA','HUK-COBURG','HUK24','HUK','ERGO','DEVK','R+V','Generali','Zurich','VHV','LVM','Debeka','Signal Iduna','Gothaer','Barmenia','Continentale','Provinzial','Württembergische','Alte Leipziger','Nürnberger','CosmosDirekt','DA Direkt','Verti','HanseMerkur','Techniker Krankenkasse','Barmer','DAK','AOK'];
  for (const a of anb) { if (new RegExp('\\b' + a.replace(/[+]/g, '\\+') + '\\b', 'i').test(t)) { g.anbieter = a; break; } }
  if (/Privathaftpflicht|Haftpflicht/i.test(t)) g.typ = 'Haftpflicht';
  else if (/Hausrat/i.test(t)) g.typ = 'Hausrat';
  else if (/Kfz|Kraftfahrt|Autoversicherung/i.test(t)) g.typ = 'Kfz';
  else if (/Rechtsschutz/i.test(t)) g.typ = 'Rechtsschutz';
  else if (/Zusatzversicherung|Zahnzusatz|Krankenzusatz/i.test(t)) g.typ = 'Zusatzversicherung';
  else if (/Berufsunfähigkeit/i.test(t)) g.typ = 'Berufsunfähigkeit';
  else if (/Unfall/i.test(t)) g.typ = 'Unfall';
  else if (/Risikoleben|Lebensversicherung|Leben/i.test(t)) g.typ = 'Leben';
  else if (/Kranken/i.test(t)) g.typ = 'Kranken';
  if (g.anbieter || g.typ) g.name = [g.anbieter, g.typ].filter(Boolean).join(' ');
  return g;
}
async function versAusPdf() {
  if (!requireUnlocked()) return;
  if (!(window.EA && EA.openFiles && EA.readFile)) {
    await uiAlert({ title: 'Nicht verfügbar', icon: '⚠', message: 'Das Auslesen wird von dieser App-Version nicht unterstützt.' });
    return;
  }
  const files = await EA.openFiles(); if (!files || !files.length) return;
  const file = files.find(f => /\.pdf$/i.test(f.name)) || files[0];
  if (!/\.pdf$/i.test(file.name)) { await uiAlert({ title: 'Kein PDF', icon: '⚠', message: 'Bitte eine PDF-Datei wählen.' }); return; }
  showToast('Lese Dokument…', 'info');
  let text = '';
  try { text = await extractPdfText(file.path); } catch (e) { text = ''; }
  const g = (text && text.trim()) ? guessVersFromText(text) : {};
  const v = { id: uid(),
    name: g.name || file.name.replace(/\.pdf$/i, ''),
    typ: g.typ || '', anbieter: g.anbieter || '', police: g.police || '',
    amount: g.amount || 0, zahlweise: g.zahlweise || 'jährlich',
    start: g.start || (currentMonth || new Date().toISOString().slice(0, 7)), end: g.end || '',
    note: '', docName: file.name, docPath: file.path, fixId: '' };
  state.versicherungen = state.versicherungen || [];
  state.versicherungen.push(v);
  selectedVersId = v.id;
  saveData();
  if (typeof currentPage !== 'undefined' && currentPage !== 'versicherungen') navigate('versicherungen'); else renderPage();
  const found = [];
  if (g.anbieter) found.push('Anbieter'); if (g.typ) found.push('Typ'); if (g.police) found.push('Police');
  if (g.start) found.push('Beginn'); if (g.end) found.push('Ende'); if (g.amount) found.push('Betrag');
  if (!text || !text.trim()) showToast('Kein Text im PDF gefunden (evtl. Scan) – bitte manuell ausfüllen', 'info');
  else showToast(found.length ? ('Erkannt: ' + found.join(', ') + ' – bitte prüfen') : 'Dokument angehängt – bitte Felder prüfen', 'info');
}

// ── Einstellungen: Tab-Verwaltung ───────────────────────────────────────────
// Der zuletzt geöffnete Tab wird in config.settingsTab gemerkt.
const SETTINGS_TABS = ['profil','konten','design','funktionen','daten','ueber'];
function settingsTab() {
  const t = (state.config || {}).settingsTab;
  return SETTINGS_TABS.includes(t) ? t : 'profil';
}
function setSettingsTab(tab) {
  if (!SETTINGS_TABS.includes(tab)) return;
  if (!state.config) state.config = {};
  state.config.settingsTab = tab;
  saveData();
  renderPage();
  const pc = el('pageContent');
  if (pc) pc.scrollTop = 0;
}

function einstellungen() {
  const meta = state.meta || {};
  const cfg  = state.config || {};
  const isDev = !!(window.EA && window.location && window.location.href.includes('localhost'));
  const _setTab = settingsTab();

  return `<div>

    <div class="settings-tabs"><div class="settings-tabs-inner">
        <button class="set-tab ${_setTab==='profil'?'set-tab-active':''}" onclick="setSettingsTab('profil')">👤 Profil</button>
        <button class="set-tab ${_setTab==='konten'?'set-tab-active':''}" onclick="setSettingsTab('konten')">🏦 Konten &amp; Jahre</button>
        <button class="set-tab ${_setTab==='design'?'set-tab-active':''}" onclick="setSettingsTab('design')">🎨 Darstellung</button>
        <button class="set-tab ${_setTab==='funktionen'?'set-tab-active':''}" onclick="setSettingsTab('funktionen')">⚙️ Funktionen</button>
        <button class="set-tab ${_setTab==='daten'?'set-tab-active':''}" onclick="setSettingsTab('daten')">💾 Daten &amp; Sicherheit</button>
        <button class="set-tab ${_setTab==='ueber'?'set-tab-active':''}" onclick="setSettingsTab('ueber')">ℹ️ Über</button>
    </div></div>

      <div class="settings-section" style="display:${_setTab==='profil'?'block':'none'}">
      <div class="settings-section-header">👤 Profil</div>
      <div class="card mb-2">
        <div class="form-grid form-grid-2">
          <label class="field">Name
            <input type="text" value="${meta.userName||''}" onchange="updateSetting('userName',this.value)" placeholder="Dein Name"/>
          </label>
          <label class="field">Straße & Nr. (für Kündigungen)
            <input type="text" value="${(meta.strasse||'').replace(/"/g,'&quot;')}" onchange="updateSetting('strasse',this.value)" placeholder="Musterstraße 1"/>
          </label>
          <label class="field">PLZ
            <input type="text" value="${(meta.plz||'').replace(/"/g,'&quot;')}" onchange="updateSetting('plz',this.value)" placeholder="72116"/>
          </label>
          <label class="field">Ort
            <input type="text" value="${(meta.ort||'').replace(/"/g,'&quot;')}" onchange="updateSetting('ort',this.value)" placeholder="Mössingen"/>
          </label>
          <label class="field">Startjahr
            <input type="number" value="${meta.year || new Date().getFullYear()}" min="2020" max="2040" onchange="updateSetting('year',+this.value)"/>
          </label>
          <label class="field">Währung
            <select onchange="updateSetting('waehrung',this.value)">
              ${['EUR','USD','CHF','GBP','JPY'].map(c=>'<option value="'+c+'"'+(( meta.waehrung||'EUR')===c?' selected':'')+'>'+c+'</option>').join('')}
            </select>
          </label>
          <label class="field">Startseite
            <select onchange="updateConfig('startPage',this.value)">
              ${[['dashboard','📊 Dashboard'],['jahresuebersicht','📅 Jahresübersicht'],['einkaeufe','🛒 Einkäufe'],['ausgaben','💸 Ausgaben'],['einnahmen','💰 Einnahmen']].map(([v,l])=>'<option value="'+v+'"'+((cfg.startPage||'dashboard')===v?' selected':'')+'>'+l+'</option>').join('')}
            </select>
          </label>
          <label class="field">Datumsformat
            <select onchange="updateConfig('dateFormat',this.value)">
              ${[['de','TT.MM.JJJJ'],['iso','JJJJ-MM-TT'],['us','MM/TT/JJJJ']].map(([v,l])=>'<option value="'+v+'"'+((cfg.dateFormat||'de')===v?' selected':'')+'>'+l+'</option>').join('')}
            </select>
          </label>
        </div>
        <div style="display:flex;align-items:center;gap:12px;margin-top:14px;padding-top:14px;border-top:1px solid var(--border)">
          <div class="div-switch ${(cfg.showStartupModal !== false) ? 'div-switch-on' : ''}" onclick="toggleConfig('showStartupModal')" style="cursor:pointer">
            <div class="div-switch-thumb"></div>
          </div>
          <div>
            <div style="font-size:13px;font-weight:500">Schnellerfassung beim App-Start öffnen</div>
            <div style="font-size:11px;color:var(--muted);margin-top:2px">Modal für neue Einkäufe/Ausgaben/Einnahmen erscheint automatisch nach dem Start</div>
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px;padding-top:14px;border-top:1px solid var(--border)">
          <button class="btn btn-ghost btn-sm" onclick="restartSetup()">🔄 Willkommensassistent erneut starten</button>
          <button class="btn btn-ghost btn-sm" onclick="startTour()">🧭 App-Tour erneut ansehen</button>
          <button class="btn btn-ghost btn-sm" onclick="showTermsModal(null, true)">📋 Nutzungsbedingungen anzeigen</button>
          <button class="btn btn-ghost btn-sm" onclick="showWhatsNewModal()">📝 Änderungsverlauf</button>
        </div>
      </div>
      </div>
      <div class="settings-section" style="display:${_setTab==='konten'?'block':'none'}">
      <div class="settings-section-header">🏦 Konten</div>
      <div class="card mb-2">
        <label class="field" style="max-width:320px">Startguthaben gesamt (${currencySymbol()})
          <input type="number" step="0.01" value="${(getYearData().startBalance ?? meta.startgeld ?? 0)}" onchange="updateSetting('startgeld',+this.value)"/>
          <span style="font-size:11px;color:var(--muted)">Summe aller Konten-Startwerte. Aufteilung unten bei „Konten".</span>
        </label>
        <div style="display:flex;justify-content:space-between;align-items:center;margin:16px 0 8px;padding-top:14px;border-top:1px solid var(--border)">
          <strong>Konten</strong>
          <button class="btn btn-sm btn-ghost" onclick="jwIstAbgleich()" title="Alle Konten und das Depot auf einmal mit den tatsächlichen Ständen zum 01.01. abgleichen">🎯 Ist-Stände zum 01.01.</button> <button class="btn btn-sm btn-ghost" onclick="abgleichDialog()">✅ Bank-Abgleich</button> <button class="btn btn-sm btn-primary" onclick="addKonto()">+ Konto</button>
        </div>
        <div style="font-size:12px;color:var(--muted);margin-bottom:10px">
          Lege deine Konten an (z.B. Girokonto, Trade). Häkchen „Cashflow" = Buchungen
          dieses Kontos zählen zum Monats-Cashflow. Konten ohne Häkchen (z.B. Reserve/Trade)
          laufen separat und beeinflussen den Cashflow nicht.
        </div>
        ${getKonten().map(k => `
          <div style="display:flex;gap:8px;align-items:center;margin-bottom:8px;flex-wrap:wrap">
            <input type="text" value="${(k.name||'').replace(/"/g,'&quot;')}" onchange="updateKonto('${k.id}','name',this.value)" placeholder="Kontoname" style="flex:1;min-width:120px" />
            <input type="number" value="${(+k.start||0).toFixed(2)}" step="0.01" onchange="updateKonto('${k.id}','start',+this.value)" style="width:110px;text-align:right" title="Startwert" /> ${currencySymbol()}
            <label style="display:flex;align-items:center;gap:5px;font-size:13px;white-space:nowrap;cursor:pointer">
              <input type="checkbox" ${k.cashflow?'checked':''} onchange="updateKonto('${k.id}','cashflow',this.checked)" /> Cashflow
            </label>
            <label style="display:flex;align-items:center;gap:5px;font-size:13px;white-space:nowrap" title="Zinssatz pro Jahr auf das Guthaben, jederzeit änderbar. 0 = keine Zinsen">Zins
              <input type="number" value="${+k.zinsSatz || 0}" step="0.05" min="0" onchange="updateKonto('${k.id}','zinsSatz',this.value)" style="width:70px;text-align:right" /> %</label>
            <span style="font-size:12px;color:var(--muted);white-space:nowrap">Saldo: ${fmtEur(kontoSaldo(k.id))}</span>
            <button class="btn-icon" onclick="setKontoIstStand('${k.id}')" title="Aktuellen Kontostand setzen – legt eine Korrektur-Buchung an, damit der Saldo deinem echten Stand entspricht" style="width:auto;min-width:0;padding:0 8px;font-size:12px;white-space:nowrap;gap:4px">🎯 Stand setzen</button>
            <button class="btn-icon" onclick="zeigeSaldoDiagnose('${k.id}')" title="Zeigt, woraus sich der Saldo zusammensetzt" style="width:auto;min-width:0;padding:0 8px;font-size:12px;white-space:nowrap;gap:4px">🔍 Diagnose</button>
            <button class="btn-icon" onclick="resetKontoKorrekturen('${k.id}')" title="Entfernt alle alten Kontostand-Korrekturen dieses Kontos (danach neu „Stand setzen“)" style="width:auto;min-width:0;padding:0 8px;font-size:12px;white-space:nowrap;gap:4px">🧹 Korrekturen</button>
            ${getKonten().length>1 ? `<button class="btn-icon danger" onclick="deleteKonto('${k.id}')" title="${deletePinIsSet()?'Konto löschen (PIN erforderlich)':'Konto löschen'}">${deletePinIsSet()?'🔒':'×'}</button>` : ''}
          </div>
`).join('')}
        <div style="margin-top:14px;padding:12px 14px;border:1px solid var(--border);border-radius:10px;background:var(--surface-2)">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <span style="font-size:16px">${deletePinIsSet()?'🔒':'🔓'}</span>
            <strong style="font-size:13px">Konto-Löschschutz</strong>
            <span style="font-size:12px;color:${deletePinIsSet()?'var(--green)':'var(--muted)'}">
              ${deletePinIsSet()?'aktiv – Löschen erfordert PIN':'nicht aktiv'}
            </span>
            <span style="flex:1"></span>
            ${deletePinIsSet()
              ? `<button class="btn btn-sm btn-ghost" onclick="changeDeletePin()">PIN ändern</button>
                 <button class="btn btn-sm btn-ghost" onclick="removeDeletePin()">Schutz entfernen</button>`
              : `<button class="btn btn-sm btn-primary" onclick="setDeletePin()">PIN festlegen</button>`}
          </div>
          <div style="font-size:12px;color:var(--muted);margin-top:8px">
            Schützt das Löschen von Konten mit einer PIN. Die PIN wird nur als Prüfsumme
            gespeichert, nicht im Klartext. Vergisst du sie, lässt sie sich nur mit der
            aktuellen PIN ändern – notiere sie dir sicher.
          </div>
        </div>
      </div>
      <div class="settings-section-header">📅 Jahres-Verwaltung</div>
      <div class="card mb-2">
        ${(() => {
          const sy = getSelectedYear();
          const yd = getYearData();
          const status = yd.status || 'active';
          const statusBadge = {
            active:  '<span class="badge badge-green">Aktiv</span>',
            closed:  '<span class="badge badge-muted">🔒 Abgeschlossen</span>',
            planned: '<span class="badge badge-blue">Geplant</span>'
          }[status];
          let html = '<div style="display:flex;align-items:center;gap:12px;margin-bottom:14px;flex-wrap:wrap">' +
            '<strong style="font-size:15px">Aktuell ausgewähltes Jahr: ' + sy + '</strong>' +
            statusBadge + '</div>';
          html += '<div style="display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:14px;font-size:12px">' +
            '<div><div style="font-size:10px;font-weight:700;color:var(--muted);text-transform:uppercase">Startguthaben</div>' +
              '<input type="number" step="0.01" value="' + (yd.startBalance||0) + '" ' +
              'onchange="updateYearField(\'startBalance\',+this.value)" style="width:100%;margin-top:4px" ' +
              (status === 'closed' && !state.yearEditUnlocked ? 'disabled' : '') + ' /></div>' +
            '<div><div style="font-size:10px;font-weight:700;color:var(--muted);text-transform:uppercase">Status</div>' +
              '<div style="margin-top:4px;font-size:13px">' + (status === 'active' ? 'Bearbeitung erlaubt' : status === 'closed' ? 'Schreibgeschützt' : 'In Vorbereitung') + '</div></div>' +
            '</div>';
          if (status === 'closed' && yd.closedAt) {
            html += '<p style="font-size:11px;color:var(--muted);margin-bottom:10px">Abgeschlossen am ' + new Date(yd.closedAt).toLocaleDateString('de-DE') + '</p>';
          }
          html += '<div style="display:flex;gap:8px;flex-wrap:wrap">';
          if (status === 'active') {
            html += '<button class="btn btn-ghost btn-sm" onclick="closeYear()">🔒 Jahr abschließen</button>';
          }
          if (status === 'closed') {
            html += '<button class="btn btn-ghost btn-sm" onclick="reopenYear()">🔓 ' + (state.yearEditUnlocked ? 'Sperren' : 'Entsperren') + '</button>';
          }
          html += '<button class="btn btn-ghost btn-sm" onclick="createNewYear()">+ Neues Jahr</button>';
          if (listYears().length > 1) {
            html += '<button class="btn-danger-outline" onclick="deleteYear()" style="margin-left:auto">🗑 Jahr löschen</button>';
          }
          html += '</div>';
          // List all years
          const years = listYears();
          if (years.length > 1) {
            html += '<div style="margin-top:14px;border-top:1px solid var(--border);padding-top:12px">' +
              '<div style="font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;margin-bottom:8px">Verfügbare Jahre</div>' +
              '<div style="display:flex;flex-wrap:wrap;gap:6px">';
            years.forEach(y => {
              const s = state.years[y]?.status || 'active';
              const icon = s === 'closed' ? '🔒' : s === 'planned' ? '📋' : '✏️';
              html += '<button class="btn ' + (y === sy ? 'btn-primary' : 'btn-ghost') + ' btn-sm" onclick="setSelectedYear(\'' + y + '\')">' + icon + ' ' + y + '</button>';
            });
            html += '</div></div>';
          }
          return html;
        })()}
      </div>
      <div class="card mb-2">
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          <button class="btn btn-ghost btn-sm" onclick="zwischenstandPdf()">📄 Zwischenstand als PDF</button>
          <button class="btn btn-ghost btn-sm" onclick="archiveYear()">📦 Jahr abschließen</button>
          <span style="font-size:12px;color:var(--muted)">Der Zwischenstand zeigt den heutigen Stand, ohne etwas zu verändern. Beim Abschluss folgen zusätzlich Backup und Neues-Jahr-Dialog.</span>
        </div>
      </div>
      </div>
      <div class="settings-section" style="display:${_setTab==='design'?'block':'none'}">
      <div class="settings-section-header">🎨 Aussehen & Design</div>
      <div class="card mb-2">
        <div class="form-grid form-grid-2">
          <label class="field">Theme
            <select onchange="applyTheme(this.value)">
              ${[['light','☀️ Hell'],['dark','🌙 Dunkel'],['system','💻 System']].map(([v,l])=>'<option value="'+v+'"'+((cfg.theme||'light')===v?' selected':'')+'>'+l+'</option>').join('')}
            </select>
          </label>

        </div>
        <div style="display:flex;align-items:center;gap:12px;margin-top:10px">
          <div class="div-switch ${cfg.compactMode?'div-switch-on':''}" onclick="toggleConfig('compactMode');document.body.classList.toggle('compact',(state.config||{}).compactMode)" style="cursor:pointer">
            <div class="div-switch-thumb"></div>
          </div>
          <span style="font-size:13px">Kompaktmodus (weniger Abstände)</span>
        </div>
      </div>

      <div class="settings-section-header">🌈 Farben</div>
      <div class="card mb-2">
        ${(() => {
          const c = farbCfg(), m = farbModus(), s = c[m];
          const modusName = m === 'dark' ? 'dunklen' : 'hellen';
          const aktiv = aktivePaletteId();
          const kBtn = kontrast(s.accent, lesbareSchrift(s.accent));
          const warnung = kBtn < 4.5
            ? '<div style="margin-top:10px;padding:9px 12px;border-radius:8px;background:var(--amber-bg);color:var(--amber);font-size:12px">Hinweis: Diese Akzentfarbe hat wenig Kontrast zur Schrift auf Buttons (' + kBtn.toFixed(1) + ':1). Empfohlen sind mindestens 4,5:1 &ndash; w&auml;hle einen kr&auml;ftigeren oder dunkleren Ton.</div>'
            : '';
          const feld = (k, label, hinweis) =>
            '<div style="display:flex;align-items:center;gap:10px;padding:9px 0">' +
              '<input type="color" value="' + s[k] + '"' +
                ' oninput="farbeVorschau(&quot;' + k + '&quot;,this.value)"' +
                ' onchange="farbeSetzen(&quot;' + k + '&quot;,this.value)"' +
                ' style="width:46px;height:32px;padding:2px;border:1px solid var(--border);border-radius:8px;background:var(--input-bg);cursor:pointer" />' +
              '<div style="flex:1;min-width:0">' +
                '<div style="font-size:13px;font-weight:500">' + label + '</div>' +
                '<div style="font-size:11px;color:var(--muted)">' + hinweis + '</div>' +
              '</div>' +
              '<code style="font-size:11px;color:var(--muted)">' + s[k].toUpperCase() + '</code>' +
            '</div>';
          const trenner = '<div style="height:1px;background:var(--border)"></div>';

          return '<p style="font-size:12px;color:var(--muted);margin-bottom:12px;line-height:1.5">Du bearbeitest gerade die Farben f&uuml;r den <strong>' + modusName + ' Modus</strong>. Heller und dunkler Modus werden getrennt gespeichert &ndash; wechsle oben das Theme, um den jeweils anderen anzupassen.</p>' +

            '<p style="font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.05em;margin-bottom:8px">Farbwelten</p>' +
            '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(112px,1fr));gap:8px;margin-bottom:18px">' +
              FARB_PALETTEN.map(pal =>
                '<button onclick="paletteAnwenden(&quot;' + pal.id + '&quot;)" style="display:flex;align-items:center;gap:8px;padding:8px 10px;cursor:pointer;border-radius:9px;font-family:inherit;font-size:12px;font-weight:600;text-align:left;background:var(--surface-2);color:var(--text);border:1.5px solid ' + (aktiv===pal.id ? pal[m].accent : 'var(--border)') + '">' +
                  '<span style="width:15px;height:15px;border-radius:50%;flex:0 0 auto;background:linear-gradient(135deg,' + pal[m].accent + ' 50%,' + pal[m].accent2 + ' 50%)"></span>' +
                  '<span style="overflow:hidden;text-overflow:ellipsis">' + pal.name + '</span>' +
                '</button>').join('') +
            '</div>' +

            '<p style="font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.05em;margin-bottom:2px">Eigene Farben</p>' +
            '<div style="border:1px solid var(--border);border-radius:10px;padding:4px 12px;background:var(--surface-2)">' +
              feld('accent','Akzentfarbe','Buttons, aktiver Men&uuml;punkt, Links') + trenner +
              feld('accent2','Zweitfarbe','Highlights, aktive Reiter, Diagramme') + trenner +
              feld('green','Positive Betr&auml;ge','Einnahmen, Gewinne, Guthaben') + trenner +
              feld('red','Negative Betr&auml;ge','Ausgaben, Verluste') +
            '</div>' + warnung +

            '<p style="font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.05em;margin:18px 0 2px">Hintergrund</p>' +
            '<div style="border:1px solid var(--border);border-radius:10px;padding:10px 12px;background:var(--surface-2)">' +
              '<div style="display:flex;align-items:center;gap:10px">' +
                '<input type="color" value="' + (s.bg || (m==='dark' ? (FARB_GRUNDTOENE.find(g=>g.id===c.grundton)||FARB_GRUNDTOENE[0]).bg : '#f0f4f2')) + '"' +
                  ' oninput="farbeVorschau(&quot;bg&quot;,this.value)"' +
                  ' onchange="farbeSetzen(&quot;bg&quot;,this.value)"' +
                  ' style="width:46px;height:32px;padding:2px;border:1px solid var(--border);border-radius:8px;background:var(--input-bg);cursor:pointer" />' +
                '<div style="flex:1;min-width:0">' +
                  '<div style="font-size:13px;font-weight:500">Eigener Hintergrund</div>' +
                  '<div style="font-size:11px;color:var(--muted)">Karten, Seitenleiste und Rahmen werden automatisch passend abgestuft</div>' +
                '</div>' +
                (s.bg ? '<button class="btn btn-ghost btn-sm" onclick="hintergrundZuruecksetzen()">Standard</button>'
                      : '<span style="font-size:11px;color:var(--muted)">Standard aktiv</span>') +
              '</div>' +
              (() => {
                if (!s.bg) return '';
                const kTxt = kontrast(s.bg, lesbareSchrift(s.bg));
                if (kTxt >= 4.5) return '';
                return '<div style="margin-top:9px;padding:9px 12px;border-radius:8px;background:var(--red-bg);color:var(--red);font-size:12px">'
                  + 'Dieser Hintergrund erreicht nur ' + kTxt.toFixed(1) + ':1 Textkontrast (empfohlen: 4,5:1). '
                  + 'Mittelhelle T&ouml;ne sind hier ung&uuml;nstig &ndash; w&auml;hle einen deutlich helleren oder dunkleren Ton.</div>';
              })() +
            '</div>' +

            (m === 'dark' ?
              '<p style="font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.05em;margin:18px 0 8px">Grundton (nur dunkler Modus)' +
                (s.bg ? ' <span style="font-weight:500;text-transform:none;letter-spacing:0">&ndash; wird vom eigenen Hintergrund &uuml;berschrieben</span>' : '') + '</p>' +
              '<div style="display:flex;flex-wrap:wrap;gap:8px">' +
                FARB_GRUNDTOENE.map(g =>
                  '<button onclick="grundtonSetzen(&quot;' + g.id + '&quot;)" style="display:flex;align-items:center;gap:8px;padding:8px 12px;cursor:pointer;border-radius:9px;font-family:inherit;font-size:12px;font-weight:600;background:var(--surface-2);color:var(--text);border:1.5px solid ' + (c.grundton===g.id ? 'var(--accent)' : 'var(--border)') + '">' +
                    '<span style="width:15px;height:15px;border-radius:4px;flex:0 0 auto;border:1px solid var(--border);background:' + g.bg + '"></span>' + g.name +
                  '</button>').join('') +
              '</div>' : '') +

            '<div style="margin-top:18px;padding-top:14px;border-top:1px solid var(--border)">' +
              '<p style="font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.05em;margin-bottom:8px">Vorschau</p>' +
              '<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:14px">' +
                '<button class="btn btn-primary btn-sm">Prim&auml;r</button>' +
                '<button class="btn btn-ghost btn-sm">Sekund&auml;r</button>' +
                '<span class="badge badge-muted">Kennzeichen</span>' +
                '<span style="color:var(--green);font-weight:700;font-size:13px">+1.250,00 ' + currencySymbol() + '</span>' +
                '<span style="color:var(--red);font-weight:700;font-size:13px">&minus;480,50 ' + currencySymbol() + '</span>' +
              '</div>' +
              '<button class="btn btn-ghost btn-sm" onclick="farbenZuruecksetzen()">Auf Standard zur&uuml;cksetzen</button>' +
            '</div>';
        })()}
      </div>
      ${navOrderCard()}
      </div>
      <div class="settings-section" style="display:${_setTab==='funktionen'?'block':'none'}">
      <div class="settings-section-header">🎯 Sparziel</div>
      <div class="card mb-2">
        <div style="display:flex;align-items:center;gap:12px">
          <div class="div-switch ${cfg.sparzielAktiv?'div-switch-on':''}" onclick="toggleConfig('sparzielAktiv')" style="cursor:pointer">
            <div class="div-switch-thumb"></div>
          </div>
          <span style="font-size:13px">Sparziel aktivieren (zeigt einen Fortschrittsbalken im Dashboard)</span>
        </div>
        ${cfg.sparzielAktiv ? `<div class="form-grid form-grid-2" style="margin-top:14px">
          <label class="field">Zielsumme (€ pro Jahr)
            <input type="number" step="100" min="0" value="${+cfg.sparzielSumme||0}" onchange="updateSparzielSumme(+this.value)" placeholder="z.B. 5000" />
          </label>
          <div class="field" style="justify-content:flex-end">
            <div style="font-size:12px;color:var(--muted);line-height:1.5">Der Fortschritt zählt das im laufenden Jahr Gesparte bis zum aktuellen Monat — z.B. im Mai 5× deine monatliche Sparrate.</div>
          </div>
        </div>` : ''}
      </div>

      <div class="settings-section-header">📈 ETF & Depot</div>
      <div class="card mb-2">
        <div style="display:flex;flex-direction:column;gap:12px">
          <div style="display:flex;align-items:center;gap:12px">
            <div class="div-switch ${cfg.etfLiveDaten?'div-switch-on':''}" onclick="toggleConfig('etfLiveDaten');etfAutoRefreshEinrichten()" style="cursor:pointer">
              <div class="div-switch-thumb"></div>
            </div>
            <span style="font-size:13px">ETF Live-Daten aktivieren</span>
          </div>
          <div style="display:flex;align-items:center;gap:12px">
            <div class="div-switch ${cfg.etfAutoRefresh?'div-switch-on':''}" onclick="toggleConfig('etfAutoRefresh')" style="cursor:pointer">
              <div class="div-switch-thumb"></div>
            </div>
            <span style="font-size:13px">Automatisch beim Start aktualisieren</span>
          </div>
          <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
            <span style="font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase">Intervall:</span>
            <select style="width:140px" onchange="updateConfig('etfInterval',+this.value);etfAutoRefreshEinrichten()">
              ${[[0,'Manuell'],[15,'Alle 15 min'],[30,'Alle 30 min'],[60,'Jede Stunde']].map(([v,l])=>'<option value="'+v+'"'+((cfg.etfInterval||0)===v?' selected':'')+'>'+l+'</option>').join('')}
            </select>
            <span class="badge ${cfg.etfLiveDaten?'badge-green':'badge-muted'}">${cfg.etfLiveDaten?'✓ Live-Daten aktiv':'Live-Daten inaktiv'}</span>
            ${cfg.etfLiveDaten && (+cfg.etfInterval>0)
              ? `<span class="badge badge-muted">Timer läuft: alle ${+cfg.etfInterval} min</span>` : ''}
          </div>
          ${etfLetzteAktualisierung()
            ? `<div style="font-size:11px;color:var(--muted)">Zuletzt aktualisiert: ${etfLetzteAktualisierung()}</div>` : ''}
        </div>
        <div style="margin-top:10px;background:var(--surface);border-radius:8px;padding:10px 12px">
          <p style="font-size:11px;color:var(--muted)">Datenquelle: Yahoo Finance (kein API-Key erforderlich) · Ticker z.B. EUNL.DE für MSCI World</p>
        </div>
      </div>

      <div class="settings-section-header">🧳 Spesensätze</div>
      <div class="card mb-2">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <strong style="font-size:13px">Aktueller Stand</strong>
          <span style="flex:1"></span>
          <button class="btn btn-sm btn-primary" id="spesenUpdateBtn" onclick="spesenUpdatePruefen()">Nach Aktualisierung suchen</button>
          ${state.spesenSaetze
            ? `<button class="btn btn-sm btn-ghost" onclick="spesenSaetzeZuruecksetzen()">Zurücksetzen</button>` : ''}
        </div>
        <div style="font-size:12px;color:var(--muted);margin-top:6px">
          ${aktiverSpesenStand()} · ${aktiveSpesenSaetze().length} Länder
          ${state.spesenSaetze ? ' · nachträglich geladen' : ' · mit der App ausgeliefert'}
        </div>
        <div style="display:flex;align-items:center;gap:12px;margin-top:12px;padding-top:12px;border-top:1px solid var(--border)">
          <div class="div-switch ${cfg.spesenAutoUpdate?'div-switch-on':''}" onclick="toggleConfig('spesenAutoUpdate')" style="cursor:pointer">
            <div class="div-switch-thumb"></div>
          </div>
          <div>
            <div style="font-size:13px">Wöchentlich automatisch nachsehen</div>
            <div style="font-size:11px;color:var(--muted);margin-top:2px">Meldet sich nur, wenn es tatsächlich neue Sätze gibt – übernommen wird nichts ohne deine Bestätigung</div>
          </div>
        </div>
        <div style="margin-top:10px;background:var(--surface);border-radius:8px;padding:10px 12px">
          <p style="font-size:11px;color:var(--muted)">
            Das Bundesfinanzministerium veröffentlicht die Pauschbeträge jährlich im Dezember,
            allerdings nur als PDF ohne maschinenlesbare Schnittstelle. Die App lädt deshalb eine
            geprüfte Fassung aus dem Projekt-Repository. Bereits erfasste Reisen behalten immer
            ihre gespeicherten Sätze.
          </p>
        </div>
      </div>

      <div class="settings-section-header">☀️ PV-Anlage</div>
      <div class="card mb-2">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <span style="font-size:16px">${pvAktiv()?'☀️':'🌥️'}</span>
          <strong style="font-size:13px">PV-Anlage</strong>
          <span style="font-size:12px;color:${pvAktiv()?'var(--green)':'var(--muted)'}">
            ${pvAktiv()?'aktiv – Menüpunkt sichtbar':'nicht aktiv'}
          </span>
          <span style="flex:1"></span>
          ${pvAktiv()
            ? `<button class="btn btn-sm btn-ghost" onclick="navigate('pv')">Öffnen</button>
               <button class="btn btn-sm btn-ghost" onclick="pvDeaktivieren()">Ausblenden</button>`
            : `<button class="btn btn-sm btn-primary" onclick="pvAktivieren()">Aktivieren</button>`}
        </div>
        <div style="font-size:12px;color:var(--muted);margin-top:8px">
          Eigener Bereich für Photovoltaik: Produktion, Verbrauch, Netzbezug und
          Einspeisung pro Monat – mit Autarkie, Eigenverbrauchsquote und
          Jahresvergleich. Beim Ausblenden bleiben alle Daten erhalten.
        </div>
      </div>

      <div class="settings-section-header">⏱️ Arbeitszeit (Nebenjob)</div>
      <div class="card mb-2">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <span style="font-size:16px">⏱️</span>
          <strong style="font-size:13px">Arbeitszeit-Erfassung</strong>
          <span style="font-size:12px;color:${azAktiv()?'var(--green)':'var(--muted)'}">
            ${azAktiv()?'aktiv – Menüpunkt sichtbar':'nicht aktiv'}
          </span>
          <span style="flex:1"></span>
          ${azAktiv()
            ? `<button class="btn btn-sm btn-ghost" onclick="navigate('arbeitszeit')">Öffnen</button>
               <button class="btn btn-sm btn-ghost" onclick="azDeaktivieren()">Ausblenden</button>`
            : `<button class="btn btn-sm btn-primary" onclick="azAktivieren()">Aktivieren</button>`}
        </div>
        <div style="font-size:12px;color:var(--muted);margin-top:8px">
          Arbeitstage des Minijobs erfassen: Die Nebenjob-Einnahme ergibt sich aus Stunden × Stundenlohn.
          Am Stichtag (20.) erstellt die App die DATEV-Stundenliste als Excel und öffnet einen Mail-Entwurf.
          Beim Ausblenden bleiben alle Daten erhalten.
        </div>
      </div>

      <div class="settings-section-header">📊 Analyse</div>
      <div class="card mb-2">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <span style="font-size:16px">📊</span>
          <strong style="font-size:13px">Analyse</strong>
          <span style="font-size:12px;color:${analyseAktiv()?'var(--green)':'var(--muted)'}">
            ${analyseAktiv()?'aktiv – Menüpunkt sichtbar':'nicht aktiv'}
          </span>
          <span style="flex:1"></span>
          ${analyseAktiv()
            ? `<button class="btn btn-sm btn-ghost" onclick="navigate('analyse')">Öffnen</button>
               <button class="btn btn-sm btn-ghost" onclick="analyseDeaktivieren()">Ausblenden</button>`
            : `<button class="btn btn-sm btn-primary" onclick="analyseAktivieren()">Aktivieren</button>`}
        </div>
        <div style="font-size:12px;color:var(--muted);margin-top:8px">
          Wertet deine Buchungen aus: Ausgaben je Kategorie im Monatsverlauf,
          Abweichungen vom eigenen Schnitt, Fixkosten- und Sparquote sowie
          Wertpapiere mit Wertentwicklung und Gewichtung. Rein rechnerisch –
          keine Finanz- oder Anlageberatung.
        </div>
      </div>

      <div class="settings-section-header">📝 Eigene Tabellen</div>
      <div class="card mb-2">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <span style="font-size:16px">📝</span>
          <strong style="font-size:13px">Eigene Tabellen</strong>
          <span style="font-size:12px;color:${tabellenAktiv()?'var(--green)':'var(--muted)'}">
            ${tabellenAktiv()?'aktiv – Menüpunkt sichtbar':'nicht aktiv'}
          </span>
          <span style="flex:1"></span>
          ${tabellenAktiv()
            ? `<button class="btn btn-sm btn-ghost" onclick="navigate('tabellen')">Öffnen</button>
               <button class="btn btn-sm btn-ghost" onclick="tabellenDeaktivieren()">Ausblenden</button>`
            : `<button class="btn btn-sm btn-primary" onclick="tabellenAktivieren()">Aktivieren</button>`}
        </div>
        <div style="font-size:12px;color:var(--muted);margin-top:8px">
          Frei gestaltbare Tabellen für eigene Aufstellungen, die nicht in die
          übrigen Bereiche passen. Beim Ausblenden bleiben alle Tabellen erhalten.
        </div>
      </div>

      <div class="settings-section-header">🔔 Erinnerungen</div>
      <div class="card mb-2">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;flex-wrap:wrap;gap:8px">
          <span style="font-size:13px;color:var(--muted-text)">Erinnere dich an wiederkehrende Aufgaben (z.B. Zählerstände erfassen). Fällige Erinnerungen erscheinen als Banner in der App.</span>
          <button class="btn btn-primary btn-sm" onclick="addReminder()">+ Erinnerung</button>
        </div>
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:12px;padding:10px 12px;background:var(--surface);border:1px solid var(--border);border-radius:8px;flex-wrap:wrap">
          <span style="font-size:13px;color:var(--text)">⏳ Ablauf-Vorwarnung für Versicherungen &amp; befristete Fixkosten:</span>
          <select onchange="setAblaufVorlauf(this.value)">
            ${[1,2,3,6].map(v=>`<option value="${v}" ${(Math.max(1,+((state.config&&state.config.ablaufVorlauf))||2))===v?'selected':''}>${v} Monat${v>1?'e':''} vorher</option>`).join('')}
          </select>
          <span style="font-size:11px;color:var(--muted-text);flex-basis:100%;line-height:1.4">Beim Start prüft die App, welche befristeten Verträge bald enden, und legt automatisch eine Erinnerung an (Fixkosten mit Ende im Dezember zählen als Jahresgrenze, nicht als Ablauf).</span>
        </div>
        ${getReminders().length ? `<div class="table-wrap"><table>
          <thead><tr><th>Bezeichnung</th><th>Zeitpunkt</th><th>Tag</th><th>Wiederholung</th><th>System-Hinweis</th><th>Aktiv</th><th></th></tr></thead>
          <tbody>${getReminders().map(r => `<tr>
            <td><input type="text" value="${(r.title||'').replace(/"/g,'&quot;')}" onchange="updateReminder('${r.id}','title',this.value)" style="background:transparent;border:none;color:var(--text);width:100%;font-size:13px" /></td>
            <td><select onchange="updateReminder('${r.id}','when',this.value)">
              <option value="monthEnd" ${r.when==='monthEnd'?'selected':''}>Monatsende</option>
              <option value="monthStart" ${r.when==='monthStart'?'selected':''}>Monatsanfang</option>
              <option value="day" ${r.when==='day'?'selected':''}>Bestimmter Tag</option>
            </select></td>
            <td>${r.when==='day' ? `<input type="number" min="1" max="31" value="${+r.day||1}" onchange="updateReminder('${r.id}','day',this.value)" style="width:56px" />` : '<span class="muted">–</span>'}</td>
            <td><select onchange="updateReminder('${r.id}','repeatMonths',this.value)">
              ${[[1,'monatlich'],[2,'alle 2 Monate'],[3,'alle 3 Monate'],[6,'alle 6 Monate'],[12,'jährlich']].map(([v,l])=>`<option value="${v}" ${(+r.repeatMonths||1)===v?'selected':''}>${l}</option>`).join('')}
            </select></td>
            <td><div class="div-switch ${r.notify?'div-switch-on':''}" onclick="updateReminder('${r.id}','notify',${r.notify?'false':'true'})" style="cursor:pointer;transform:scale(.85)"><div class="div-switch-thumb"></div></div></td>
            <td><div class="div-switch ${r.active?'div-switch-on':''}" onclick="updateReminder('${r.id}','active',${r.active?'false':'true'})" style="cursor:pointer;transform:scale(.85)"><div class="div-switch-thumb"></div></div></td>
            <td><button class="btn btn-ghost btn-sm" onclick="deleteReminder('${r.id}')" title="Löschen">✕</button></td>
          </tr>`).join('')}</tbody>
        </table></div>
        <p style="font-size:11px;color:var(--muted-text);margin-top:10px;line-height:1.5">„System-Hinweis" zeigt zusätzlich eine Windows-Benachrichtigung (funktioniert in der installierten App). Der In-App-Banner erscheint immer, wenn eine Erinnerung fällig ist.</p>` : '<div class="empty-state" style="padding:20px"><div class="empty-icon">🔔</div><p>Noch keine Erinnerungen. Lege eine an, um an wiederkehrende Aufgaben erinnert zu werden.</p></div>'}
      </div>

      <div class="settings-section-header">🏷️ Kategorien verwalten</div>
      ${['ausgabe','einnahme','einkauf'].map(group => {
        const labels = { ausgabe: ['💸 Ausgaben-Kategorien', 'Standardkategorien wie „Essen", „Auto" + eigene'],
                         einnahme: ['💰 Einnahmen-Typen', 'Standardtypen wie „Gehalt", „Verkauf" + eigene (gilt auch für wiederkehrende Einnahmen)'],
                         einkauf: ['🛒 Einkaufs-Kategorien', 'Standardkategorien wie „Supermarkt", „Drogerie" + eigene'] };
        const list = getCustomCats(group);
        const isOpen = (window._catOpen = window._catOpen || {})[group];
        return '<details class="card mb-2" style="padding:0;overflow:hidden"' + (isOpen ? ' open' : '') + ' ontoggle="window._catOpen[\'' + group + '\']=this.open">' +
          '<summary style="cursor:pointer;padding:14px 16px;display:flex;align-items:center;justify-content:space-between;gap:10px;list-style:none;user-select:none">' +
            '<span style="font-size:13px;font-weight:700">' + labels[group][0] + '</span>' +
            '<span class="badge badge-muted" style="font-size:10px">' + list.length + ' eigene</span>' +
          '</summary>' +
          '<div style="padding:0 16px 14px">' +
          '<p style="font-size:11px;color:var(--muted);margin-bottom:10px">' + labels[group][1] + '</p>' +
          (list.length > 0
            ? '<div class="table-wrap" style="margin-bottom:10px"><table><tbody>' + list.map((c,i) =>
                '<tr><td style="padding:8px 12px;font-size:13px">' + c + '</td>' +
                '<td style="padding:4px 8px;width:48px"><button class="btn-icon danger" onclick="removeCustomCatByGroup(&quot;' + group + '&quot;,' + i + ')">×</button></td></tr>'
              ).join('') + '</tbody></table></div>'
            : '<p style="font-size:11px;color:var(--muted);margin-bottom:10px">Noch keine eigenen Einträge in diesem Bereich.</p>') +
          '<div style="display:flex;gap:8px">' +
            '<input type="text" id="new_cat_' + group + '" placeholder="Neuer Eintrag…" style="flex:1" />' +
            '<button class="btn btn-primary btn-sm" onclick="addCustomCatByGroup(&quot;' + group + '&quot;)">+ Hinzufügen</button>' +
          '</div></div></details>';
      }).join('')}
      </div>
      <div class="settings-section" style="display:${_setTab==='daten'?'block':'none'}">
      <div class="settings-section-header">💾 Daten & Backup</div>
      <div class="card mb-2">
        <div style="display:flex;flex-direction:column;gap:12px">
          <div style="background:var(--surface);border-radius:8px;padding:12px 14px">
            <p style="font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;margin-bottom:4px">Speicherort</p>
            <code style="font-size:12px;color:var(--ink)">%APPDATA%\\finanzverwaltung-pro\\data.json</code>
            <div style="margin-top:8px;display:flex;gap:8px">
              <button class="btn btn-ghost btn-sm" onclick="openDataFolder()">📂 Ordner öffnen</button>
            </div>
          </div>
          <div style="display:flex;gap:10px;flex-wrap:wrap">
            <button class="btn btn-ghost btn-sm" onclick="exportBackup()">⬇️ Backup exportieren</button>
            <button class="btn btn-ghost btn-sm" onclick="importBackup()">⬆️ Backup importieren</button>
            <button class="btn btn-ghost btn-sm" onclick="exportCSV()">📊 Als CSV exportieren</button>
            <button class="btn btn-ghost btn-sm" onclick="exportJSON()">📄 Als JSON exportieren</button>
          </div>
          <div style="display:flex;flex-direction:column;gap:12px">
            <div style="display:flex;align-items:center;gap:12px">
              <div class="div-switch ${cfg.autoBackup?'div-switch-on':''}" onclick="onToggleAutoBackup()" style="cursor:pointer">
                <div class="div-switch-thumb"></div>
              </div>
              <span style="font-size:13px">Automatische Backups</span>
              ${cfg.lastBackup ? '<span style="font-size:11px;color:var(--muted);margin-left:auto">Letztes Backup: '+cfg.lastBackup+'</span>' : '<span style="font-size:11px;color:var(--muted);margin-left:auto">Noch kein Backup erstellt</span>'}
            </div>
            ${cfg.autoBackup ? `<div style="background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:12px 14px;display:grid;grid-template-columns:1fr 1fr;gap:14px;font-size:12px">
              <div>
                <div style="font-size:10px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.05em;margin-bottom:6px">Backup-Ordner</div>
                <div style="font-family:monospace;font-size:11px;word-break:break-all;margin-bottom:8px;color:var(--text)">${cfg.backupPath || '<span style="color:var(--red)">⚠ Kein Pfad gewählt</span>'}</div>
                <div style="display:flex;gap:6px;flex-wrap:wrap">
                  <button class="btn btn-ghost btn-sm" onclick="selectBackupPath()">📁 Ordner ändern</button>
                  ${cfg.backupPath ? '<button class="btn btn-ghost btn-sm" onclick="openBackupFolder()">↗ Öffnen</button>' : ''}
                </div>
              </div>
              <div>
                <div style="font-size:10px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.05em;margin-bottom:6px">Intervall</div>
                <select onchange="updateConfig('backupInterval',this.value)" style="width:100%">
                  <option value="">– Bitte wählen –</option>
                  <option value="daily" ${cfg.backupInterval==='daily'?'selected':''}>Täglich</option>
                  <option value="weekly" ${cfg.backupInterval==='weekly'?'selected':''}>Wöchentlich</option>
                  <option value="monthly" ${cfg.backupInterval==='monthly'?'selected':''}>Monatlich</option>
                </select>
                ${cfg.nextBackupAt ? '<div style="font-size:10px;color:var(--muted);margin-top:6px">Nächste Sicherung: ' + new Date(cfg.nextBackupAt).toLocaleDateString('de-DE') + '</div>' : ''}
              </div>
            </div>` : ''}
          </div>
        </div>
      </div>

      <div class="settings-section-header">📥 Kontoauszug importieren</div>
      <div class="card mb-2">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <span style="font-size:16px">📄</span>
          <strong style="font-size:13px">PDF-Import</strong>
          <span style="font-size:12px;color:var(--muted)">${(state.imports||[]).length} Dokument${(state.imports||[]).length===1?'':'e'} bisher</span>
          <span style="flex:1"></span>
          <button class="btn btn-sm btn-primary" onclick="navigate('importPage')">Öffnen</button>
        </div>
        <div style="font-size:12px;color:var(--muted);margin-top:8px">
          Liest textbasierte Kontoauszüge (PDF, CSV, TXT) ein und schlägt Buchungen
          samt Kategorie vor. Übernommen wird nichts ohne deine Bestätigung –
          eingescannte Auszüge ohne Textebene können nicht gelesen werden.
        </div>
      </div>

      <div class="settings-section-header">📄 Vorlagen & CSV-Import</div>
      <div class="card mb-2">
        <div style="font-size:12px;color:var(--muted);margin-bottom:4px">
          Erzeuge eine CSV-Vorlage, pflege sie bequem in Excel (Semikolon-getrennt,
          UTF-8 – Umlaute bleiben korrekt) und importiere sie wieder. Beim Import
          werden neue Einträge <strong>hinzugefügt</strong> – vorhandene bleiben
          unverändert. Vor dem Übernehmen siehst du eine Vorschau. Mit „Export"
          kannst du bestehende Daten herunterladen, außerhalb bearbeiten und
          wieder importieren.
        </div>
        ${csvImportUiRows()}
      </div>

      <div class="settings-section-header">🔄 Updates</div>
      <div class="card mb-2">
        <div style="display:flex;align-items:center;gap:12px;margin-bottom:14px">
          <div class="div-switch ${cfg.autoBackupBeforeUpdate?'div-switch-on':''}" onclick="toggleConfig('autoBackupBeforeUpdate')" style="cursor:pointer">
            <div class="div-switch-thumb"></div>
          </div>
          <span style="font-size:13px">Automatisches Backup vor jedem Update erstellen</span>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          <button class="btn btn-primary btn-sm" onclick="openUpdateManager()">🔄 Nach Updates suchen</button>
          <span style="font-size:12px;color:var(--muted)">Aktuelle Version: <span id="creditsVersion2">v1.01</span></span>
        </div>
        <p style="font-size:11px;color:var(--muted);margin-top:10px;line-height:1.5">Prüft, ob eine neuere Version verfügbar ist. Ist das Auto-Backup aktiviert, wird vor dem Einspielen automatisch eine Sicherung deiner Daten angelegt.</p>
      </div>

      <div class="settings-section-header">🖥️ System</div>
      <div class="card mb-2">
        <div style="display:flex;flex-direction:column;gap:10px">
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
            <button class="btn btn-ghost btn-sm" onclick="createDesktopShortcut()">🖥 Desktop-Verknüpfung erstellen</button>
            <span style="font-size:11px;color:var(--muted)">Falls die Verknüpfung vom Installationsprogramm gelöscht wurde</span>
          </div>
          <div style="font-size:11px;color:var(--muted)">
            <span id="creditsVersion">v1.01</span> · Finanzverwaltung Pro · <a href="mailto:marco.conrad00@gmail.com" style="color:var(--accent)">marco.conrad00@gmail.com</a>
          </div>
          <div style="background:var(--amber-bg);border-radius:6px;padding:8px 12px">
            <p style="font-size:11px;color:var(--amber);font-weight:600">⚠️ Diese App kann Bugs enthalten. Keine Haftung für fehlerhafte Berechnungen.</p>
          </div>
        </div>
      </div>

      <div class="settings-section-header">🗑️ Papierkorb</div>
      <div class="card mb-2">
        <p style="font-size:12px;color:var(--muted);margin-bottom:12px">Gelöschte Einträge bleiben 30 Tage wiederherstellbar.</p>
        ${(state.trash||[]).length ? `<div class="table-wrap" style="margin-bottom:12px"><table>
          <thead><tr><th>Typ</th><th>Beschreibung</th><th>Gelöscht am</th><th style="width:160px"></th></tr></thead>
          <tbody>` + (state.trash||[]).slice().reverse().map(t => {
            const d = t.data || {};
            const desc = d.store || d.desc || d.source || d.name || d.kunde || d.note || '–';
            const amt = d.amount !== undefined ? ' (' + fmtEur(d.amount) + ')' : '';
            const typeLabels = {einkaeufe:'🛒 Einkauf',ausgaben:'💸 Ausgabe',einnahmen:'💰 Einnahme',spesen:'✈️ Reise',sparen:'🏦 Sparen',zaehler:'⚡ Zähler',fixkosten:'📌 Fixkosten'};
            const yearBadge = t.year ? '<span class="badge badge-muted" style="font-size:10px;margin-left:6px">' + t.year + '</span>' : '';
            return '<tr>' +
              '<td>' + (typeLabels[t.originalType]||t.originalType) + yearBadge + '</td>' +
              '<td style="font-size:12px">' + desc + amt + '</td>' +
              '<td style="font-size:11px;color:var(--muted)">' + new Date(t.deletedAt).toLocaleDateString('de-DE') + '</td>' +
              '<td><button class="btn btn-ghost btn-sm" onclick="restoreFromTrash(\'' + t.id + '\')">↩ Wiederherstellen</button> ' +
              '<button class="btn-icon danger" onclick="deleteFromTrashForever(\'' + t.id + '\')" title="Endgültig löschen">×</button></td>' +
              '</tr>';
          }).join('') + `</tbody></table></div>
          <button class="btn btn-danger btn-sm" onclick="emptyTrash()">🗑 Papierkorb leeren</button>`
        : '<p style="font-size:12px;color:var(--muted)">Papierkorb ist leer.</p>'}
      </div>

      <div class="settings-section-header">Gefahrenzone</div>
      <div class="card" style="border-color:color-mix(in srgb,var(--red) 35%,var(--border))">
        <p style="font-size:13px;color:var(--text);margin-bottom:4px;font-weight:600">Unwiderrufliche Aktionen</p>
        <p style="font-size:12px;color:var(--muted);margin-bottom:14px;line-height:1.5">
          Die folgenden Aktionen löschen Daten dauerhaft und können nicht rückgängig
          gemacht werden. Lege vorher ein Backup an.
        </p>
        <p style="font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.05em;margin-bottom:8px">Einzelne Bereiche leeren (${getSelectedYear()})</p>
        <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;margin-bottom:16px">
          ${[['einkaeufe','Einkäufe'],['ausgaben','Ausgaben'],['einnahmen','Einnahmen'],
             ['spesen','Spesen'],['sparen','Sparen'],['zaehler','Zähler']].map(([k,l])=>{
            return '<button class="btn-danger-outline" onclick="clearSingle(&quot;'+k+'&quot;)">'+l+'</button>';
          }).join('')}
        </div>
        <div style="border-top:1px solid var(--border);padding-top:14px;display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn-danger-solid" onclick="clearAllData()">Alle Einträge löschen</button>
          <button class="btn-danger-solid" onclick="resetApp()">App komplett zurücksetzen</button>
        </div>
      </div>
      </div>
      <div class="settings-section" style="display:${_setTab==='ueber'?'block':'none'}">
      <div class="settings-section-header">💬 Feedback &amp; Ideen</div>
      <div class="card mb-2">
        <p style="font-size:13px;color:var(--muted-text);line-height:1.6;margin-bottom:14px">Hast du einen Fehler entdeckt, einen Wunsch oder eine Idee für eine neue Funktion? Ich freue mich über deine Rückmeldung! Ein Klick öffnet dein E-Mail-Programm mit einer vorbereiteten Nachricht.</p>
        <div style="display:flex;flex-wrap:wrap;gap:8px">
          <button class="btn btn-primary btn-sm" onclick="sendFeedback('bug')">🐞 Fehler melden</button>
          <button class="btn btn-ghost btn-sm" onclick="sendFeedback('wunsch')">💡 Wunsch / Idee</button>
          <button class="btn btn-ghost btn-sm" onclick="sendFeedback('erweiterung')">✨ Erweiterung vorschlagen</button>
        </div>
        <div style="display:flex;align-items:center;gap:8px;margin-top:12px;font-size:12px;color:var(--muted-text)">
          <span>Senden über:</span>
          <select onchange="updateConfig('feedbackVia',this.value);renderPage()" style="font-size:12px;padding:4px 8px">
            <option value="mailto" ${(state.config?.feedbackVia||'mailto')==='mailto'?'selected':''}>✉️ Standard-Mailprogramm</option>
            <option value="gmail" ${state.config?.feedbackVia==='gmail'?'selected':''}>🌐 Gmail im Browser</option>
          </select>
        </div>
        <div style="margin-top:14px;background:var(--surface-2);border-radius:8px;padding:10px 14px;display:flex;align-items:center;justify-content:space-between;gap:10px">
          <div>
            <p style="font-size:10px;font-weight:700;color:var(--muted-text);text-transform:uppercase;letter-spacing:.06em;margin-bottom:2px">E-Mail</p>
            <p style="font-size:13px;font-weight:600;color:var(--accent)">Marco.Conrad00@gmail.com</p>
          </div>
          <button class="btn btn-ghost btn-sm" onclick="navigator.clipboard.writeText('Marco.Conrad00@gmail.com').then(()=>showToast('E-Mail kopiert!'))">📋 Kopieren</button>
        </div>
        <p style="font-size:11px;color:var(--muted-text);margin-top:10px">Deine App-Version wird automatisch mitgesendet – das hilft mir bei der Zuordnung.</p>
      </div>

      <div class="settings-section-header">💖 Entwicklung unterstützen</div>      <div class="card mb-2" style="background:linear-gradient(135deg,color-mix(in srgb,var(--accent) 8%,var(--paper)),var(--paper));border-color:color-mix(in srgb,var(--accent) 30%,var(--border))">
        <div style="display:flex;align-items:flex-start;gap:16px;flex-wrap:wrap">
          <div style="flex:1;min-width:200px">
            <p style="font-size:14px;font-weight:700;margin-bottom:6px">Finanzverwaltung Pro</p>
            <p style="font-size:12px;color:var(--muted-text);margin-bottom:12px;line-height:1.6">Diese App wird privat entwickelt und kostenlos zur Verfügung gestellt. Wenn dir die App gefällt und du die Weiterentwicklung unterstützen möchtest, freue ich mich über eine kleine freiwillige Spende.</p>
            <div style="background:var(--surface-2);border-radius:8px;padding:10px 14px;display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px">
              <div>
                <p style="font-size:10px;font-weight:700;color:var(--muted-text);text-transform:uppercase;letter-spacing:.06em;margin-bottom:2px">PayPal</p>
                <p style="font-size:13px;font-weight:600;color:var(--accent)">Marco.Conrad00@gmail.com</p>
              </div>
              <button class="btn btn-ghost btn-sm" onclick="navigator.clipboard.writeText('Marco.Conrad00@gmail.com').then(()=>showToast('E-Mail kopiert!'))">📋 Kopieren</button>
            </div>
            <p style="font-size:11px;color:var(--muted-text)">Jede Unterstützung wird wertgeschätzt 🙏</p>
          </div>
        </div>
      </div>
      </div>

  </div>`;
}

// ── CSS THEME & CONFIG ──────────────────────────────────────────────────────
function toggleConfig(key) {
  if (!state.config) state.config = {};
  state.config[key] = !state.config[key];
  try {
    saveData();
    if (currentPage === 'einstellungen') {
      const pc = document.getElementById('pageContent');
      const scrollTop = pc ? pc.scrollTop : 0;
      renderPage();
      if (pc) pc.scrollTop = scrollTop;
      showToast('Einstellungen gespeichert');
    }
  } catch (e) {
    console.error('toggleConfig:', e);
    showToast('Fehler beim Speichern', 'error');
  }
}

function updateConfig(key, val) {
  if (!state.config) state.config = {};
  state.config[key] = val;
  try {
    saveData();
    if (key === 'theme') {
      try { localStorage.setItem('fv_theme', JSON.stringify({ theme: val })); } catch(e) {}
    }
    // Show toast on settings page only (avoid noise elsewhere)
    if (currentPage === 'einstellungen') showToast('Einstellungen gespeichert');
  } catch (e) {
    console.error('updateConfig:', e);
    showToast('Fehler beim Speichern', 'error');
  }
}

// ════════════════════════════════════════════════════════════════════════════
// FARB-SYSTEM (modular, pro Theme getrennt einstellbar)
// ════════════════════════════════════════════════════════════════════════════
// Gespeichert in state.config.farben = {
//   light: { accent, accent2, green, red }, dark: { … }, grundton: 'slate'|…
// }  – 'config' steht bereits in der loadData-Allowlist.
const ACCENT_DARKS = {
  '#0f766e':'#0d6560','#2563eb':'#1d4ed8','#7c3aed':'#6d28d9',
  '#dc2626':'#b91c1c','#ea580c':'#c2410c','#16a34a':'#15803d',
};

// Fertige Paletten – je Theme abgestimmt (Akzent + heller Zweitakzent).
const FARB_PALETTEN = [
  { id:'tuerkis', name:'Türkis',    light:{accent:'#0f766e',accent2:'#14b8a6'}, dark:{accent:'#0EA5E9',accent2:'#22D3EE'} },
  { id:'blau',    name:'Blau',      light:{accent:'#2563eb',accent2:'#3b82f6'}, dark:{accent:'#3B82F6',accent2:'#60A5FA'} },
  { id:'indigo',  name:'Indigo',    light:{accent:'#4f46e5',accent2:'#6366f1'}, dark:{accent:'#6366F1',accent2:'#A5B4FC'} },
  { id:'violett', name:'Violett',   light:{accent:'#7c3aed',accent2:'#8b5cf6'}, dark:{accent:'#8B5CF6',accent2:'#C4B5FD'} },
  { id:'pink',    name:'Beere',     light:{accent:'#be185d',accent2:'#db2777'}, dark:{accent:'#EC4899',accent2:'#F9A8D4'} },
  { id:'rot',     name:'Rot',       light:{accent:'#dc2626',accent2:'#ef4444'}, dark:{accent:'#F87171',accent2:'#FCA5A5'} },
  { id:'bernstein',name:'Bernstein',light:{accent:'#d97706',accent2:'#f59e0b'}, dark:{accent:'#F59E0B',accent2:'#FCD34D'} },
  { id:'gruen',   name:'Grün',      light:{accent:'#16a34a',accent2:'#22c55e'}, dark:{accent:'#22C55E',accent2:'#86EFAC'} },
  { id:'oliv',    name:'Oliv',      light:{accent:'#4d7c0f',accent2:'#65a30d'}, dark:{accent:'#84CC16',accent2:'#BEF264'} },
  { id:'grafit',  name:'Grafit',    light:{accent:'#475569',accent2:'#64748b'}, dark:{accent:'#94A3B8',accent2:'#CBD5E1'} },
];

// Grundtöne = Hintergrundwelt im Dark-Mode (Kontraste bleiben geprüft erhalten).
const FARB_GRUNDTOENE = [
  { id:'slate',  name:'Slate (Standard)', bg:'#0F172A', surface:'#1E293B', surface2:'#273449', sidebar:'#111827', border:'#334155', input:'#172033' },
  { id:'neutral',name:'Neutralgrau',      bg:'#141414', surface:'#1F1F1F', surface2:'#2A2A2A', sidebar:'#0D0D0D', border:'#3A3A3A', input:'#1A1A1A' },
  { id:'marine', name:'Marineblau',       bg:'#0B1220', surface:'#152238', surface2:'#1E2E48', sidebar:'#080E19', border:'#2A3B57', input:'#101B2E' },
  { id:'kohle',  name:'Anthrazit',        bg:'#12151A', surface:'#1C2027', surface2:'#262B34', sidebar:'#0C0F13', border:'#333A45', input:'#171B22' },
];

const FARB_STANDARD = {
  // bg:'' bedeutet: kein eigener Hintergrund → Grundton bzw. CSS-Standard gilt
  light: { accent:'#0f766e', accent2:'#14b8a6', green:'#16a34a', red:'#dc2626', bg:'' },
  dark:  { accent:'#0EA5E9', accent2:'#22D3EE', green:'#22C55E', red:'#EF4444', bg:'' },
  grundton: 'slate',
};

function farbCfg() {
  if (!state.config) state.config = {};
  const f = state.config.farben;
  if (!f || typeof f !== 'object') {
    state.config.farben = JSON.parse(JSON.stringify(FARB_STANDARD));
    // Alte Einzel-Einstellung übernehmen, damit nichts verloren geht
    if (state.config.accent) state.config.farben.light.accent = state.config.accent;
  }
  const c = state.config.farben;
  ['light','dark'].forEach(m => {
    if (!c[m] || typeof c[m] !== 'object') c[m] = { ...FARB_STANDARD[m] };
    ['accent','accent2','green','red'].forEach(k => {
      if (!/^#[0-9a-fA-F]{6}$/.test(c[m][k] || '')) c[m][k] = FARB_STANDARD[m][k];
    });
    // bg darf leer sein (= Grundton/CSS), sonst muss es ein gültiger Hex sein
    if (c[m].bg && !/^#[0-9a-fA-F]{6}$/.test(c[m].bg)) c[m].bg = '';
    if (c[m].bg === undefined) c[m].bg = '';
  });
  if (!FARB_GRUNDTOENE.some(g => g.id === c.grundton)) c.grundton = 'slate';
  return c;
}
function istDarkAktiv() { return document.documentElement.classList.contains('theme-dark'); }
function farbModus() { return istDarkAktiv() ? 'dark' : 'light'; }

// ── Farb-Hilfen: Aufhellen/Abdunkeln und Kontrastprüfung ───────────────────
function hexToRgb(hex) {
  const h = String(hex||'').replace('#','');
  if (h.length !== 6) return null;
  return { r:parseInt(h.slice(0,2),16), g:parseInt(h.slice(2,4),16), b:parseInt(h.slice(4,6),16) };
}
function rgbToHex(r,g,b) {
  const c = v => Math.max(0,Math.min(255,Math.round(v))).toString(16).padStart(2,'0');
  return '#' + c(r) + c(g) + c(b);
}
function farbeMischen(hex, ziel, anteil) {
  const a = hexToRgb(hex), b = hexToRgb(ziel);
  if (!a || !b) return hex;
  return rgbToHex(a.r+(b.r-a.r)*anteil, a.g+(b.g-a.g)*anteil, a.b+(b.b-a.b)*anteil);
}
function farbeDunkler(hex, anteil) { return farbeMischen(hex, '#000000', anteil); }
// Relative Leuchtdichte nach WCAG
function leuchtdichte(hex) {
  const c = hexToRgb(hex); if (!c) return 0;
  const f = v => { v/=255; return v<=0.03928 ? v/12.92 : Math.pow((v+0.055)/1.055,2.4); };
  return 0.2126*f(c.r) + 0.7152*f(c.g) + 0.0722*f(c.b);
}
function kontrast(hex1, hex2) {
  const a = leuchtdichte(hex1), b = leuchtdichte(hex2);
  const hell = Math.max(a,b), dunkel = Math.min(a,b);
  return (hell + 0.05) / (dunkel + 0.05);
}
// Liefert Schwarz oder Weiß – je nachdem, was auf der Farbe besser lesbar ist.
function lesbareSchrift(hex) {
  return kontrast(hex, '#FFFFFF') >= kontrast(hex, '#0F172A') ? '#FFFFFF' : '#0F172A';
}

// ── Farben auf die Oberfläche anwenden ─────────────────────────────────────
// WICHTIG: Die Klasse 'theme-dark' liegt auf <html> UND <body>. Ein Inline-Style
// nur auf <html> wird deshalb von '.theme-dark' auf <body> überschrieben
// (Klasse am näheren Element gewinnt). Darum werden die Variablen auf BEIDE
// Elemente gesetzt.
function farbenAnwenden() {
  const ziele = [document.documentElement, document.body].filter(Boolean);
  const c = farbCfg();
  const m = farbModus();
  const s = c[m];

  const setzen = (name, wert) => ziele.forEach(z => z.style.setProperty(name, wert));
  const loeschen = (name) => ziele.forEach(z => z.style.removeProperty(name));

  setzen('--accent',       s.accent);
  setzen('--accent2',      s.accent2);
  setzen('--accent-dark',  ACCENT_DARKS[s.accent] || farbeDunkler(s.accent, 0.18));
  setzen('--accent-hover', ACCENT_DARKS[s.accent] || farbeDunkler(s.accent, 0.18));
  setzen('--accent-light', m === 'dark' ? farbeMischen(s.accent,'#000000',0.72) : s.accent + '20');
  setzen('--green', s.green);
  setzen('--red',   s.red);
  // Button-Schrift automatisch lesbar halten
  setzen('--accent-text', lesbareSchrift(s.accent));

  // ── Hintergrund ────────────────────────────────────────────────────────
  const HG_VARS = ['--bg','--surface','--surface-2','--paper','--sidebar','--border','--input-bg','--input-border'];
  HG_VARS.forEach(loeschen);

  if (s.bg && /^#[0-9a-fA-F]{6}$/.test(s.bg)) {
    // Eigener Hintergrund: abgestufte Flächen automatisch daraus ableiten,
    // damit Karten, Sidebar und Rahmen zueinander passen.
    const dunkel = leuchtdichte(s.bg) < 0.18;
    const hin    = dunkel ? '#FFFFFF' : '#000000';   // Richtung für Abstufungen
    setzen('--bg',           s.bg);
    setzen('--surface',      farbeMischen(s.bg, hin, dunkel ? 0.06 : 0.04));
    setzen('--paper',        farbeMischen(s.bg, hin, dunkel ? 0.06 : 0.07));
    setzen('--surface-2',    farbeMischen(s.bg, hin, dunkel ? 0.11 : 0.08));
    setzen('--sidebar',      farbeMischen(s.bg, dunkel ? '#000000' : '#FFFFFF', 0.35));
    setzen('--border',       farbeMischen(s.bg, hin, dunkel ? 0.17 : 0.14));
    setzen('--input-bg',     farbeMischen(s.bg, dunkel ? '#000000' : '#FFFFFF', 0.30));
    setzen('--input-border', farbeMischen(s.bg, hin, dunkel ? 0.17 : 0.14));
    // Textfarbe nach tatsächlichem Kontrast wählen. Bei mittleren Tönen
    // (z.B. #7a7a7a) ist der Kontrast physikalisch begrenzt – dort wird reines
    // Schwarz/Weiß genommen, um das Maximum herauszuholen. Die Einstellungen
    // warnen zusätzlich, wenn 4,5:1 nicht erreicht wird.
    const txt = lesbareSchrift(s.bg);
    setzen('--text',       txt);
    setzen('--input-text', txt);
    setzen('--muted',      farbeMischen(txt, s.bg, 0.38));
  } else {
    // Kein eigener Hintergrund → Textfarben aus dem CSS gelten wieder
    ['--text','--input-text','--muted'].forEach(loeschen);
    if (m === 'dark') {
      // Gewählter Grundton (Slate = CSS-Standard, daher keine Inline-Werte)
      const g = FARB_GRUNDTOENE.find(x => x.id === c.grundton) || FARB_GRUNDTOENE[0];
      if (g.id !== 'slate') {
        setzen('--bg',           g.bg);
        setzen('--surface',      g.surface);
        setzen('--paper',        g.surface);
        setzen('--surface-2',    g.surface2);
        setzen('--sidebar',      g.sidebar);
        setzen('--border',       g.border);
        setzen('--input-bg',     g.input);
        setzen('--input-border', g.border);
      }
    }
  }
}

// ── Bedienung aus den Einstellungen ────────────────────────────────────────
function farbeSetzen(schluessel, wert, sofortSpeichern) {
  const c = farbCfg();
  const m = farbModus();
  if (!/^#[0-9a-fA-F]{6}$/.test(wert)) return;
  c[m][schluessel] = wert.toLowerCase();
  farbenAnwenden();
  if (sofortSpeichern !== false) { saveData(); renderPage(); }
}
// Live-Vorschau während des Ziehens im Farbwähler (ohne Speichern/Neu-Rendern)
function farbeVorschau(schluessel, wert) { farbeSetzen(schluessel, wert, false); }
function paletteAnwenden(id) {
  const p = FARB_PALETTEN.find(x => x.id === id);
  if (!p) return;
  const c = farbCfg();
  const m = farbModus();
  c[m].accent  = p[m].accent;
  c[m].accent2 = p[m].accent2;
  farbenAnwenden();
  saveData(); renderPage();
  showToast('Farbwelt „' + p.name + '" übernommen','info');
}
function hintergrundZuruecksetzen() {
  const c = farbCfg();
  c[farbModus()].bg = '';
  farbenAnwenden();
  saveData(); renderPage();
  showToast('Hintergrund auf Standard zurückgesetzt','info');
}
function grundtonSetzen(id) {
  const c = farbCfg();
  c.grundton = id;
  farbenAnwenden();
  saveData(); renderPage();
}
async function farbenZuruecksetzen() {
  const ok = await uiConfirm({
    title: 'Farben zurücksetzen', icon: '🎨',
    message: 'Alle Farbanpassungen auf die Standardwerte zurücksetzen?',
    details: ['Betrifft hellen und dunklen Modus sowie den Grundton.'],
    okLabel: 'Zurücksetzen', cancelLabel: 'Abbrechen',
  });
  if (!ok) return;
  state.config.farben = JSON.parse(JSON.stringify(FARB_STANDARD));
  farbenAnwenden();
  saveData(); renderPage();
  showToast('Farben zurückgesetzt','info');
}
// Welche Palette entspricht der aktuellen Einstellung? (für die Markierung)
function aktivePaletteId() {
  const c = farbCfg(), m = farbModus();
  const t = FARB_PALETTEN.find(p => p[m].accent.toLowerCase() === (c[m].accent||'').toLowerCase()
                                 && p[m].accent2.toLowerCase() === (c[m].accent2||'').toLowerCase());
  return t ? t.id : null;
}

function applyTheme(theme) {
  updateConfig('theme', theme);
  const root = document.documentElement;
  const body = document.body;
  root.classList.remove('theme-dark');
  body.classList.remove('theme-dark');
  if (theme === 'dark') {
    root.classList.add('theme-dark');
    body.classList.add('theme-dark');
  } else if (theme === 'system') {
    const dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    if (dark) { root.classList.add('theme-dark'); body.classList.add('theme-dark'); }
    // Live system changes
    try {
      window.matchMedia('(prefers-color-scheme: dark)').onchange = (e) => {
        if ((state.config||{}).theme === 'system') {
          document.documentElement.classList.toggle('theme-dark', e.matches);
          document.body.classList.toggle('theme-dark', e.matches);
          farbenAnwenden();
        }
      };
    } catch(e) {}
  }
  try { localStorage.setItem('fv_theme', JSON.stringify({ theme })); } catch(e) {}
  // Farben für das nun aktive Theme setzen (hell und dunkel getrennt gespeichert)
  farbenAnwenden();
}
function applyAccent(color) {
  // Beibehalten für Altaufrufe: setzt den Akzent des aktiven Modus.
  farbeSetzen('accent', color);
}

function applySettings() {
  const cfg = state.config || {};
  if (cfg.theme) applyTheme(cfg.theme);
  else farbenAnwenden();
  document.body.classList.toggle('compact', !!cfg.compactMode);
  try { localStorage.setItem('fv_theme', JSON.stringify({ theme: cfg.theme||'light' })); } catch(e) {}
}

function addCustomCat() {
  // Legacy fallback - default to 'ausgabe' group
  addCustomCatByGroup('ausgabe');
}

function addCustomCatByGroup(group) {
  const inp = document.getElementById('new_cat_' + group);
  const val = (inp?.value||'').trim();
  if (!val) return;
  const existing = getCustomCats(group);
  if (existing.some(c => c.toLowerCase() === val.toLowerCase())) {
    showToast('Eintrag existiert bereits', 'info');
    if (inp) inp.value = '';
    return;
  }
  setCustomCats(group, [...existing, val]);
  saveData();
  showToast('Hinzugefügt: ' + val);
  renderPage();
}

function removeCustomCatByGroup(group, idx) {
  const list = getCustomCats(group);
  if (idx < 0 || idx >= list.length) return;
  const removed = list[idx];
  setCustomCats(group, list.filter((_,i) => i !== idx));
  saveData();
  showToast('Entfernt: ' + removed);
  renderPage();
}

function removeCustomCat(cat) {
  state.customCats = (state.customCats||[]).filter(c=>c!==cat);
  saveData(); renderPage();
}
function removeCustomCatByIndex(idx) {
  state.customCats = (state.customCats||[]).filter((_,i)=>i!==idx);
  saveData();
  showToast('Kategorie entfernt');
  renderPage();
}

async function clearSingle(key) {
  const labels = { einkaeufe:'Einkäufe', ausgaben:'Ausgaben', einnahmen:'Einnahmen', spesen:'Spesen', sparen:'Sparen & Depot', zaehler:'Zählerstände' };
  const icons  = { einkaeufe:'🛒', ausgaben:'💸', einnahmen:'💰', spesen:'✈️', sparen:'🏦', zaehler:'⚡' };
  const label = labels[key] || key;
  const count = (state[key]||[]).length;
  const ok = await uiConfirm({
    title: label + ' löschen?',
    icon: icons[key] || '🗑',
    danger: true,
    message: '<strong>' + count + ' Einträge</strong> in „' + label + '" (Jahr ' + getSelectedYear() + ') werden unwiderruflich gelöscht.',
    okLabel: 'Endgültig löschen',
    cancelLabel: 'Abbrechen',
  });
  if (!ok) return;
  state[key] = [];
  saveData(); renderPage();
  showToast(label + ' wurden gelöscht');
}

async function restartSetup() {
  if (!await uiConfirm({ message: 'Willkommensassistenten erneut starten? Deine Daten bleiben erhalten.', title: 'Setup erneut starten', icon: '🔄' })) return;
  state.meta.setupDone = false;
  saveData();
  showSetupScreen();
}

function openDataFolder() {
  if (window.EA && window.EA.openDataFolder) {
    window.EA.openDataFolder();
  } else {
    uiAlert('Speicherort:\n%APPDATA%\\finanzverwaltung-pro\\data.json');
  }
}

function exportBackup() {
  const blob = new Blob([JSON.stringify(state, null, 2)], {type:'application/json'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); 
  a.href = url; 
  a.download = 'Finanzverwaltung_Backup_' + today() + '.json'; 
  a.click();
  URL.revokeObjectURL(url);
  updateConfig('lastBackup', new Date().toLocaleDateString('de-DE'));
  renderPage();
}

function exportCSV() {
  const month = currentMonth;
  const rows = [['Datum','Beschreibung','Betrag','Kategorie','Typ']];
  state.einkaeufe.filter(e=>e.month===month).forEach(e=>rows.push([e.date,e.store,e.amount,'Einkauf','Ausgabe']));
  state.ausgaben.filter(a=>a.month===month).forEach(a=>rows.push([a.date,a.desc,a.amount,a.category,'Ausgabe']));
  state.einnahmen.filter(e=>e.month===month).forEach(e=>rows.push([e.date,e.source,e.amount,e.type,'Einnahme']));
  const csv = rows.map(r=>r.map(v=>'"'+String(v||'').replace(/"/g,'""')+'"').join(',')).join('\n');
  const blob = new Blob([csv], {type:'text/csv;charset=utf-8;'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = 'Finanzverwaltung_'+month+'.csv'; a.click();
  URL.revokeObjectURL(url);
}

function exportJSON() {
  exportBackup();
}

async function importBackup() {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = '.json';
  inp.onchange = async (e) => {
    const file = e.target.files[0]; if (!file) return;
    const text = await file.text();
    try {
      const data = JSON.parse(text);
      if (!await uiConfirm({ message: 'Backup importieren? Alle aktuellen Daten werden überschrieben!', title: 'Backup importieren', icon: '⚠' })) return;
      Object.assign(state, data);
      saveData();
      location.reload();
    } catch { uiAlert('Fehler: Ungültige Backup-Datei.'); }
  };
  inp.click();
}

function updateSetting(key, val) {
  if (!state.meta) state.meta = {};
  state.meta[key] = val;
  if (key === 'startgeld') {
    const yd = getYearData(); if (yd) {
      yd.startBalance = +val || 0;
      const ks = getKonten();
      const sum = ks.reduce((s,k)=>s+(+k.start||0),0);
      const diff = (+val||0) - sum;
      if (Math.abs(diff) > 0.001 && ks.length) {
        const target = ks.find(k=>k.cashflow) || ks[0];
        target.start = Math.round(((+target.start||0) + diff) * 100) / 100;
      }
    }
  }
  if (key === 'userName') {
    const un = document.getElementById('userName');
    if (un) un.textContent = val;
  }
  try {
    saveData();
    if (key === 'waehrung') {
      const pc = document.getElementById('pageContent');
      const scrollTop = pc ? pc.scrollTop : 0;
      renderPage();
      if (pc) pc.scrollTop = scrollTop;
      showToast('Währung geändert: ' + val);
    } else {
      showToast('Einstellungen gespeichert');
    }
  } catch (e) {
    console.error('updateSetting:', e);
    showToast('Fehler beim Speichern: ' + e.message, 'error');
  }
}

async function clearAllData() {
  const ok = await uiConfirm({
    title: 'Alle Einträge löschen?',
    icon: '🗑',
    danger: true,
    message: 'Diese Aktion löscht <strong>alle Einträge im aktuell ausgewählten Jahr</strong> (' + getSelectedYear() + ').',
    details: [
      'Einkäufe, Ausgaben, Einnahmen',
      'Spesen, Sparen, Zähler',
      'Fixkosten, Finanzprodukte, Tabellen',
      'Papierkorb wird geleert',
    ],
    okLabel: 'Weiter',
    cancelLabel: 'Abbrechen',
  });
  if (!ok) return;
  const ok2 = await uiConfirm({
    title: 'Letzte Sicherheitsabfrage',
    icon: '⚠',
    danger: true,
    message: 'Diese Aktion kann nicht rückgängig gemacht werden. Wirklich alle Einträge löschen?',
    okLabel: 'Ja, jetzt löschen',
    cancelLabel: 'Abbrechen',
  });
  if (!ok2) return;
  // Clear all movement data
  state.transactions    = [];
  state.einkaeufe       = [];
  state.ausgaben        = [];
  state.einnahmen       = [];
  state.regelEinnahmen  = [];
  state.spesen          = [];
  state.erstattungen    = [];
  state.sparen          = [];
  state.zaehler         = [];
  state.fixkosten       = [];
  state.tabellen        = [];
  state.finanzprodukte  = [];
  state.trash           = [];
  state.imports         = [];
  // KEEP: meta, config, customCats, etfKurse, incomeByMonth structure (but zero values)
  if (state.incomeByMonth) {
    Object.keys(state.incomeByMonth).forEach(k => {
      state.incomeByMonth[k] = { gehalt: 0, nebenjob: 0 };
    });
  }
  saveData();
  showToast('Alle Einträge gelöscht');
  navigate('dashboard');
}

async function resetApp() {
  const ok1 = await uiConfirm({
    title: 'App komplett zurücksetzen?',
    icon: '💀',
    danger: true,
    message: 'Diese Aktion löscht <strong>alle Daten und Einstellungen</strong> aus allen Jahren.',
    details: [
      'Profil, Name, Startguthaben',
      'Alle Einträge in allen Jahren',
      'Theme, Währung, Backup-Einstellungen',
      'Kategorien, Papierkorb, Import-Historie',
    ],
    okLabel: 'Weiter',
    cancelLabel: 'Abbrechen',
  });
  if (!ok1) return;
  const ok2 = await uiConfirm({
    title: 'Letzte Sicherheitsabfrage',
    icon: '⚠',
    danger: true,
    message: 'Wirklich alles löschen? Die Willkommensmaske erscheint beim nächsten Start wieder.',
    okLabel: 'Ja, komplett zurücksetzen',
    cancelLabel: 'Abbrechen',
  });
  if (!ok2) return;
  Object.assign(state, JSON.parse(JSON.stringify(DEFAULT_DATA)));
  // PV liegt bewusst außerhalb der Jahresstruktur und ist nicht in DEFAULT_DATA
  // → beim Werksreset explizit mit entfernen.
  state.pv = {};
  state.pvConfig = { jahre: [], chartJahre: [], vergleichAktiv: false };
  state.arbeitszeitConfig = {};
  state.abgleich = { aktiv: false, status: {} };
  saveData();
  // Clear saved data on disk too
  if (window.EA) window.EA.saveData('{}').catch(()=>{});
  else { try { localStorage.removeItem('fv_pro_data'); } catch {} }
  // Show setup screen immediately
  const un = document.getElementById('userName');
  if (un) un.textContent = '';
  showSetupScreen();
}

// ════════════════════════════════════════════════════════════════════════════
// FINANZPRODUKTE: Beiträge aus Fixkosten + Fondsbewertung
// ════════════════════════════════════════════════════════════════════════════
// Ein Finanzprodukt kann mit einer Fixkosten-Position verknüpft werden
// (fp.fixkostenId). Die eingezahlten Beiträge werden dann automatisch
// fortgeschrieben – ausgehend vom Stichtag der letzten Standmitteilung.
//
// Der VERTRAGSWERT wird bewusst NICHT einfach hochgezählt: Von jedem Beitrag
// gehen Abschluss- und Verwaltungskosten ab, und die hinterlegten Fonds
// schwanken. Stattdessen werden – falls Fondsanteile hinterlegt sind – die
// aktuellen Kurse verwendet. Ohne Fondsdaten bleibt der Wert vom Stichtag
// stehen, ergänzt um einen Hinweis, wie alt er ist.

function fpBeitraegeSeitStichtag(fp) {
  if (!fp || !fp.fixkostenId || !fp.stichtag) return { summe: 0, monate: 0 };
  const fk = (state.fixkosten || []).find(f => String(f.id) === String(fp.fixkostenId));
  if (!fk) return { summe: 0, monate: 0 };
  const von = fp.stichtag.slice(0, 7);
  const bis = (typeof currentMonth !== 'undefined' && currentMonth) ? currentMonth : thisMonth();
  if (bis < von) return { summe: 0, monate: 0 };
  let summe = 0, monate = 0;
  // Der Stichtagsmonat zählt MIT: „Gezahlte Beiträge bis zum 01.08." meint den
  // Stand vor der Augustzahlung – der Beitrag dieses Monats fehlt also noch.
  monthsBetween(von, bis).forEach(m => {
    if (!fixkostenAktivImMonat(fk, m)) return;
    summe += fixkostBetrag(fk, m); monate++;
  });
  return { summe: Math.round(summe * 100) / 100, monate };
}

// Aktueller Fondswert, falls Anteile hinterlegt sind.
function fpFondswert(fp) {
  if (!fp || !Array.isArray(fp.fonds) || !fp.fonds.length) return null;
  const kurse = state.etfKurse || {};
  let wert = 0, fehlend = 0;
  fp.fonds.forEach(f => {
    const k = kurse[f.symbol] || kurse[f.isin];
    if (k && k.kurs && f.anteile) wert += f.anteile * kursEUR(k);
    else fehlend++;
  });
  if (fehlend) return null;                      // lieber nichts als halb gerechnet
  return Math.round(wert * 100) / 100;
}

// Liefert die anzuzeigenden Zahlen eines Produkts.
function fpKennzahlen(fp) {
  const b = fpBeitraegeSeitStichtag(fp);
  const eingezahlt = Math.round(((+fp.eingezahlt || 0) + b.summe) * 100) / 100;
  const fonds = fpFondswert(fp);
  const wert = (fonds !== null) ? fonds : (+fp.wert || 0);
  let alter = null;
  if (fp.stichtag) {
    const t = Date.parse(fp.stichtag);
    if (isFinite(t)) alter = Math.floor((Date.now() - t) / 86400000);
  }
  return {
    eingezahlt, wert, nachgetragen: b.summe, monate: b.monate,
    quelle: (fonds !== null) ? 'fonds' : 'stichtag',
    alterTage: alter,
    gv: Math.round((wert - eingezahlt) * 100) / 100,
  };
}

// Fondskurse eines Produkts aktualisieren (nutzt den ISIN-Abruf).
// Allgemeiner Auswahldialog (Liste beliebiger Optionen).
function askAuswahl(opts) {
  return new Promise((resolve) => {
    const o = opts || {};
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.7);z-index:99999;display:flex;align-items:center;justify-content:center;padding:20px;backdrop-filter:blur(4px)';
    const liste = (o.options||[]).map(op =>
      '<button class="_aw-btn" data-val="' + op.id + '" style="display:flex;justify-content:space-between;' +
        'align-items:center;width:100%;text-align:left;padding:12px 14px;margin:6px 0;border:1px solid var(--border);' +
        'border-radius:8px;background:transparent;color:var(--text);cursor:pointer;font-size:14px;font-family:inherit">' +
        '<span><strong>' + op.label + '</strong>' +
          (op.sub ? '<div style="font-size:11px;color:var(--muted);margin-top:2px">' + op.sub + '</div>' : '') +
        '</span>' +
      '</button>').join('');
    overlay.innerHTML =
      '<div style="background:var(--surface);color:var(--text);border:1px solid var(--border);border-radius:12px;max-width:520px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.5)">' +
        '<div style="padding:18px 22px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:12px">' +
          '<div style="font-size:28px;line-height:1">' + (o.icon||'🔗') + '</div>' +
          '<h3 style="margin:0;font-size:16px;font-weight:600">' + (o.title||'Auswahl') + '</h3>' +
        '</div>' +
        '<div style="padding:16px 22px;max-height:60vh;overflow:auto">' +
          (o.message ? '<p style="margin:0 0 10px;font-size:13px">' + o.message + '</p>' : '') +
          liste +
        '</div>' +
        '<div style="padding:14px 22px;border-top:1px solid var(--border);display:flex;justify-content:flex-end;background:var(--surface-2);border-radius:0 0 12px 12px">' +
          '<button class="btn btn-ghost" id="_awCancel">Abbrechen</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(overlay);
    const fertig = (v) => { overlay.remove(); resolve(v); };
    overlay.querySelectorAll('._aw-btn').forEach(b =>
      b.addEventListener('click', () => fertig(b.getAttribute('data-val'))));
    overlay.querySelector('#_awCancel').addEventListener('click', () => fertig(null));
    overlay.addEventListener('click', (e) => { if (e.target === overlay) fertig(null); });
  });
}

// Finanzprodukt mit einer Fixkosten-Position verknüpfen.
async function fpVerknuepfen(id) {
  const fp = (state.finanzprodukte || []).find(x => String(x.id) === String(id));
  if (!fp) return;
  const kandidaten = (state.fixkosten || []);
  if (!kandidaten.length) {
    await uiAlert({ title:'Keine Fixkosten', icon:'⚠',
      message:'Lege zuerst die monatlichen Beiträge als Fixkosten an.' });
    return;
  }
  const wahl = await askAuswahl({
    title: 'Beiträge verknüpfen', icon: '🔗',
    message: 'Welche Fixkosten-Position enthält die Beiträge für „' + escapeHtml(fp.name) + '"?',
    options: kandidaten.map(f => ({
      id: String(f.id),
      label: escapeHtml(f.name) + ' · ' + fmtEur(+f.amount||0) + '/Monat',
      sub: (f.start||'') + ' bis ' + (f.end||'offen'),
    })).concat([{ id:'__keine__', label:'Verknüpfung entfernen',
                  sub:'Beiträge nicht automatisch fortschreiben' }]),
  });
  if (!wahl) return;
  if (wahl === '__keine__') { delete fp.fixkostenId; }
  else {
    fp.fixkostenId = wahl;
    if (!fp.stichtag) fp.stichtag = fp.datum || today();
  }
  saveData(); renderPage();
  showToast(wahl === '__keine__' ? 'Verknüpfung entfernt' : 'Beiträge werden jetzt fortgeschrieben', 'info');
}

async function fpKurseLaden(id) {
  const fp = (state.finanzprodukte || []).find(x => String(x.id) === String(id));
  if (!fp || !Array.isArray(fp.fonds) || !fp.fonds.length) {
    showToast('Für dieses Produkt sind keine Fonds hinterlegt', 'info');
    return;
  }
  if (!state.etfKurse) state.etfKurse = {};
  let ok = 0, fehler = 0;
  for (const f of fp.fonds) {
    const sym = f.symbol || f.isin;
    const r = await fetchEtfKurs(sym, f.isin);
    if (r && !r.fehler) { state.etfKurse[sym] = r; ok++; }
    else fehler++;
  }
  saveData(); renderPage();
  showToast(ok + ' Fondskurs' + (ok === 1 ? '' : 'e') + ' aktualisiert'
    + (fehler ? ', ' + fehler + ' fehlgeschlagen' : ''), fehler && !ok ? 'error' : 'info');
}

function finanzprodukte() {
  const items = [...(state.finanzprodukte||[])].sort((a,b)=>b.jahr-a.jahr||(b.datum||'').localeCompare(a.datum||''));
  
  // Group by product name
  const byName = {};
  items.forEach(fp => {
    if (!byName[fp.name]) byName[fp.name] = [];
    byName[fp.name].push(fp);
  });

  const totalWert = items.reduce((s,fp)=>s+(+fp.wert||0),0);
  const totalEingezahlt = items.reduce((s,fp)=>s+(+fp.eingezahlt||0),0);
  // Latest entry per product
  const latestPerProduct = {};
  items.forEach(fp => {
    if (!latestPerProduct[fp.name] || fp.jahr > latestPerProduct[fp.name].jahr) latestPerProduct[fp.name] = fp;
  });
  // Kennzahlen je Produkt: Beiträge fortgeschrieben, Fondswert falls möglich
  const kz = {};
  Object.values(latestPerProduct).forEach(fp => { kz[fp.id] = fpKennzahlen(fp); });
  const latestWert = Object.values(latestPerProduct).reduce((s,fp)=>s+kz[fp.id].wert,0);
  const latestEingezahlt = Object.values(latestPerProduct).reduce((s,fp)=>s+kz[fp.id].eingezahlt,0);
  const gwl = latestWert - latestEingezahlt;

  const productSections = Object.entries(byName).map(([name, entries]) => {
    const latest = entries[0];
    const K = kz[latest.id] || fpKennzahlen(latest);
    const gwlProd = K.gv;
    const gwlPct = K.eingezahlt ? (gwlProd / K.eingezahlt * 100) : 0;
    const rows = entries.map(fp => {
      const g = (+fp.wert||0)-(+fp.eingezahlt||0);
      const pct = fp.eingezahlt ? (g/fp.eingezahlt*100) : 0;
      return '<tr>' +
        '<td>' + fp.jahr + '</td>' +
        '<td style="font-size:11px;color:var(--muted)">' + (fp.datum||'') + '</td>' +
        '<td><span class="badge badge-muted" style="font-size:10px">' + (fp.typ||'') + '</span></td>' +
        '<td>' + (fp.anbieter||'–') + '</td>' +
        '<td style="text-align:right">' + fmtEur(+fp.eingezahlt||0) + '</td>' +
        '<td style="text-align:right;font-weight:600">' + fmtEur(+fp.wert||0) + '</td>' +
        '<td style="text-align:right;color:' + (g>=0?'var(--green)':'var(--red)') + ';font-weight:600">' + (g>=0?'+':'') + fmtEur(g) + '</td>' +
        '<td style="text-align:right;color:' + (pct>=0?'var(--green)':'var(--red)') + '">' + (pct>=0?'+':'') + pct.toFixed(2) + '%</td>' +
        '<td style="font-size:11px;color:var(--muted)">' + (fp.notiz||'') + '</td>' +
        '<td style="white-space:nowrap">' +
          '<button class="btn-icon" onclick="editFinanzprodukt(\'' + fp.id + '\')" title="Diesen Stand bearbeiten">✎</button>' +
          '<button class="btn-icon danger" onclick="deleteFinanzprodukt(\'' + fp.id + '\')" title="Diesen Stand löschen">×</button>' +
        '</td>' +
        '</tr>';
    }).join('');
    return '<div class="card mb-2">' +
      '<div class="card-header">' +
        '<div><h3>' + name + '</h3>' +
          '<div style="font-size:12px;color:var(--muted)">' + (latest.typ||'') + (latest.anbieter?' · '+latest.anbieter:'') + '</div></div>' +
        '<div class="actions">' +
          (K.quelle === 'fonds'
            ? '<span class="badge badge-green" title="Wert aus aktuellen Fondskursen berechnet">📈 live</span>'
            : (K.alterTage !== null && K.alterTage > 365
                ? '<span class="badge badge-amber" title="Standmitteilung ist älter als ein Jahr">⚠ Stand ' + Math.floor(K.alterTage/30) + ' Mon. alt</span>'
                : '')) +
          (K.nachgetragen > 0
            ? '<span class="badge badge-muted" title="' + K.monate + ' Beiträge seit dem Stichtag automatisch ergänzt">+' + fmtEur(K.nachgetragen) + ' Beiträge</span>'
            : '') +
          '<span class="badge ' + (gwlProd>=0?'badge-green':'badge-red') + '">' + (gwlPct>=0?'+':'') + gwlPct.toFixed(1) + '%</span>' +
          '<span class="badge badge-muted" title="Eingezahlt inkl. fortgeschriebener Beiträge">Eingezahlt: ' + fmtEur(K.eingezahlt) + '</span>' +
          '<span class="badge badge-muted">Aktuell: ' + fmtEur(K.wert) + '</span>' +
          (Array.isArray(latest.fonds) && latest.fonds.length
            ? '<button class="btn btn-ghost btn-sm" onclick="fpKurseLaden(\'' + latest.id + '\')">↻ Kurse</button>' : '') +
          '<button class="btn btn-ghost btn-sm" onclick="neuerStandFinanzprodukt(\'' + latest.id + '\')" ' +
            'title="Neuen Stichtag erfassen – Stammdaten werden übernommen">+ Stand</button>' +
          '<button class="btn btn-ghost btn-sm" onclick="fpVerknuepfen(\'' + latest.id + '\')" ' +
            'title="' + (latest.fixkostenId ? 'Beiträge sind verknüpft – klicken zum Ändern' : 'Beiträge mit Fixkosten verknüpfen') + '">' +
            (latest.fixkostenId ? '🔗' : 'Verknüpfen') + '</button>' +
        '</div>' +
      '</div>' +
      (K.nachgetragen > 0 || K.quelle === 'fonds' ?
        '<div style="font-size:11px;color:var(--muted);padding:0 0 8px">' +
          (K.nachgetragen > 0
            ? 'Eingezahlt enthält ' + K.monate + ' Beiträge seit ' + escapeHtml(latest.stichtag || '') +
              ' (' + fmtEur(K.nachgetragen) + '), automatisch aus den Fixkosten fortgeschrieben. ' : '') +
          (K.quelle === 'fonds'
            ? 'Der Vertragswert wird aus den hinterlegten Fondskursen berechnet. Solange die Kurse nicht aktualisiert sind, ' +
              'stammt er vom Stichtag – die zwischenzeitlichen Beiträge sind darin noch nicht enthalten, weshalb die ' +
              'Prozentangabe zu niedrig ausfallen kann. Ein Klick auf „↻ Kurse" holt aktuelle Werte.'
            : 'Der Vertragswert stammt aus der letzten Standmitteilung und wird nicht hochgerechnet, da Kosten und Kursschwankungen ihn beeinflussen.') +
        '</div>' : '') +
      '<div class="table-wrap"><table>' +
        '<thead><tr><th>Jahr</th><th>Stichtag</th><th>Typ</th><th>Anbieter</th><th style="text-align:right">Eingezahlt<div style="font-size:9px;font-weight:400;color:var(--muted)">zum Stichtag</div></th><th style="text-align:right">Wert<div style="font-size:9px;font-weight:400;color:var(--muted)">zum Stichtag</div></th><th style="text-align:right">G/V</th><th style="text-align:right">G/V %</th><th>Notiz</th><th></th></tr></thead>' +
        '<tbody>' + rows + '</tbody>' +
      '</table></div>' +
    '</div>';
  }).join('');

  return '<div>' +
    lockBanner() +
    '<div class="kpi-grid kpi-grid-3 mb-2">' +
      '<div class="kpi"><div class="kpi-label">Aktueller Gesamtwert</div><div class="kpi-value ' + (latestWert>=latestEingezahlt?'positive':'negative') + '">' + fmtEur(latestWert) + '</div></div>' +
      '<div class="kpi"><div class="kpi-label">Eingezahlt gesamt</div><div class="kpi-value">' + fmtEur(latestEingezahlt) + '</div></div>' +
      '<div class="kpi"><div class="kpi-label">Gewinn / Verlust</div><div class="kpi-value ' + (gwl>=0?'positive':'negative') + '">' + (gwl>=0?'+':'') + fmtEur(gwl) + '</div></div>' +
    '</div>' +
    '<div style="display:flex;justify-content:flex-end;margin-bottom:14px">' +
      '<button class="btn btn-primary" onclick="openFinanzproduktModal()" ${lockAttr()}>+ Neues Produkt</button>' +
    '</div>' +
    (items.length ? productSections : '<div class="empty-state"><div class="empty-icon">📋</div><p>Noch keine Finanzprodukte erfasst.<br>Klicke auf „+ Neues Produkt" um zu starten.</p></div>') +
  '</div>';
}

function onFpTypChange() {
  const typ = document.getElementById('fp_typ')?.value;
  const cl  = document.getElementById('fp_typ_custom_label');
  if (cl) cl.classList.toggle('hidden', typ !== 'Sonstiges');
}
// Finanzprodukt bearbeiten – lädt den Eintrag ins Formular.
let _fpEditId = null;
function editFinanzprodukt(id) {
  if (!requireUnlocked()) return;
  const fp = (state.finanzprodukte || []).find(x => String(x.id) === String(id));
  if (!fp) return;
  const modal = document.getElementById('finanzproduktModal');
  if (!modal) return;
  _fpEditId = String(fp.id);
  const setv = (i, v) => { const e = document.getElementById(i); if (e) e.value = v; };
  setv('fp_jahr', fp.jahr || new Date().getFullYear());
  setv('fp_datum', fp.datum || today());
  setv('fp_name', fp.name || '');
  setv('fp_anbieter', fp.anbieter || '');
  setv('fp_vertrag', fp.vertrag || '');
  setv('fp_eingezahlt', fp.eingezahlt || '');
  setv('fp_wert', fp.wert || '');
  setv('fp_notiz', fp.notiz || '');
  // Typ: bekannte Auswahl oder Freitext
  const sel = document.getElementById('fp_typ');
  const bekannt = sel ? [...sel.options].map(o => o.value) : [];
  if (bekannt.includes(fp.typ)) { setv('fp_typ', fp.typ); setv('fp_typ_custom', ''); }
  else { setv('fp_typ', 'Sonstiges'); setv('fp_typ_custom', fp.typ || ''); }
  onFpTypChange();
  const t = modal.querySelector('.modal-title, h3');
  if (t) t.textContent = 'Finanzprodukt bearbeiten';
  modal.classList.remove('hidden');
  setTimeout(() => document.getElementById('fp_name')?.focus(), 100);
}

// Neuen Stand für ein bestehendes Produkt erfassen: Stammdaten werden
// übernommen, nur Datum und Werte sind neu. So entsteht die Historie.
function neuerStandFinanzprodukt(id) {
  if (!requireUnlocked()) return;
  const fp = (state.finanzprodukte || []).find(x => String(x.id) === String(id));
  if (!fp) return;
  const modal = document.getElementById('finanzproduktModal');
  if (!modal) return;
  _fpEditId = null;                       // neuer Eintrag, keine Bearbeitung
  const setv = (i, v) => { const e = document.getElementById(i); if (e) e.value = v; };
  setv('fp_jahr', new Date().getFullYear());
  setv('fp_datum', today());
  setv('fp_name', fp.name || '');         // Name identisch -> gleiche Historie
  setv('fp_anbieter', fp.anbieter || '');
  setv('fp_vertrag', fp.vertrag || '');
  setv('fp_eingezahlt', '');              // bewusst leer: neue Werte eintragen
  setv('fp_wert', '');
  setv('fp_notiz', '');
  const sel = document.getElementById('fp_typ');
  const bekannt = sel ? [...sel.options].map(o => o.value) : [];
  if (bekannt.includes(fp.typ)) { setv('fp_typ', fp.typ); setv('fp_typ_custom', ''); }
  else { setv('fp_typ', 'Sonstiges'); setv('fp_typ_custom', fp.typ || ''); }
  onFpTypChange();
  const t = modal.querySelector('.modal-title, h3');
  if (t) t.textContent = 'Neuer Stand: ' + (fp.name || '');
  modal.classList.remove('hidden');
  setTimeout(() => document.getElementById('fp_eingezahlt')?.focus(), 100);
}

function openFinanzproduktModal() {
  _fpEditId = null;
  const t = document.getElementById('finanzproduktModal')?.querySelector('.modal-title, h3');
  if (t) t.textContent = 'Neues Finanzprodukt';
  if (!requireUnlocked()) return;
  const modal = document.getElementById('finanzproduktModal');
  if (!modal) return;
  const yr = new Date().getFullYear();
  document.getElementById('fp_jahr').value = yr;
  document.getElementById('fp_datum').value = today();
  ['fp_name','fp_anbieter','fp_vertrag','fp_notiz','fp_typ_custom'].forEach(id => { const el2=document.getElementById(id); if(el2) el2.value=''; });
  ['fp_eingezahlt','fp_wert'].forEach(id => { const el2=document.getElementById(id); if(el2) el2.value=''; });
  document.getElementById('fp_typ').value = 'AVWL';
  document.getElementById('fp_typ_custom_label')?.classList.add('hidden');
  modal.classList.remove('hidden');
  setTimeout(() => document.getElementById('fp_name')?.focus(), 100);
}
function closeFinanzproduktModal() {
  document.getElementById('finanzproduktModal')?.classList.add('hidden');
}
function saveFinanzproduktModal() {
  if (!requireUnlocked()) return;
  const name = (document.getElementById('fp_name')?.value||'').trim();
  const typ  = document.getElementById('fp_typ')?.value || '';
  const typCustom = document.getElementById('fp_typ_custom')?.value || '';
  const jahr = +(document.getElementById('fp_jahr')?.value) || new Date().getFullYear();
  if (!name) { uiAlert('Bitte Produktname eingeben.'); return; }
  const fp = {
    id: uid(), jahr, datum: document.getElementById('fp_datum')?.value||today(),
    name, typ: typ==='Sonstiges'?typCustom||'Sonstiges':typ,
    anbieter: document.getElementById('fp_anbieter')?.value||'',
    vertrag: document.getElementById('fp_vertrag')?.value||'',
    eingezahlt: +(document.getElementById('fp_eingezahlt')?.value)||0,
    wert: +(document.getElementById('fp_wert')?.value)||0,
    notiz: document.getElementById('fp_notiz')?.value||'',
  };
  state.finanzprodukte = state.finanzprodukte || [];
  if (_fpEditId) {
    // Bearbeiten: bestehenden Eintrag ersetzen, Zusatzfelder erhalten
    const i = state.finanzprodukte.findIndex(x => String(x.id) === _fpEditId);
    if (i >= 0) {
      const alt = state.finanzprodukte[i];
      fp.id = alt.id;
      // Felder, die nicht im Formular stehen, nicht verlieren
      ['fonds','fixkostenId','stichtag'].forEach(k => { if (alt[k] !== undefined) fp[k] = alt[k]; });
      state.finanzprodukte[i] = fp;
    }
    _fpEditId = null;
    saveData(); closeFinanzproduktModal(); renderPage();
    showToast('Finanzprodukt aktualisiert');
    return;
  }
  state.finanzprodukte.push(fp);
  saveData(); closeFinanzproduktModal(); renderPage();
  showToast('Finanzprodukt gespeichert');
}
async function deleteFinanzprodukt(id) {
  if (!requireUnlocked()) return;
  if (!await uiConfirm({ message: 'Eintrag löschen?', title: 'Löschen', icon: '🗑' })) return;
  state.finanzprodukte = (state.finanzprodukte||[]).filter(fp=>String(fp.id) !== String(id));
  saveData(); renderPage();
}

// ════════════════════════════════════════════════════════════════════════════
// PV-ANLAGE (optional aktivierbar, Menüpunkt erscheint erst nach Aktivierung)
// ════════════════════════════════════════════════════════════════════════════
// Datenmodell BEWUSST entkoppelt vom Finanzjahr: state.pv = { '2024': [12 Monate], ... }
// Grund: PV-Jahre (z.B. ab Inbetriebnahme 2024) sind unabhängig von den
// Finanz-Jahren der App. 'pv' + 'pvConfig' stehen in der loadData-Allowlist.
// Je Monat: { produktion, verbrauch, bezug, einspeisung }  (alle kWh, '' = leer)
const PV_MONATE = ['Januar','Februar','März','April','Mai','Juni','Juli','August','September','Oktober','November','Dezember'];

function pvAktiv() { return !!(state.config && state.config.pvAktiv); }
function pvStore() {
  if (!state.pv || typeof state.pv !== 'object' || Array.isArray(state.pv)) state.pv = {};
  return state.pv;
}
function pvCfg() {
  if (!state.pvConfig || typeof state.pvConfig !== 'object') {
    state.pvConfig = { jahre: [], chartJahre: [], vergleichAktiv: false };
  }
  if (!Array.isArray(state.pvConfig.jahre))       state.pvConfig.jahre = [];
  if (!Array.isArray(state.pvConfig.chartJahre))  state.pvConfig.chartJahre = [];
  return state.pvConfig;
}
function pvLeeresJahr() {
  return Array.from({length:12}, () => ({ produktion:'', verbrauch:'', bezug:'', einspeisung:'' }));
}
function pvJahrDaten(jahr) {
  const st = pvStore();
  if (!Array.isArray(st[jahr]) || st[jahr].length !== 12) st[jahr] = pvLeeresJahr();
  // Fehlende Felder nachziehen (Robustheit bei alten Datenständen)
  st[jahr] = st[jahr].map(m => ({
    produktion:  m && m.produktion  !== undefined ? m.produktion  : '',
    verbrauch:   m && m.verbrauch   !== undefined ? m.verbrauch   : '',
    bezug:       m && m.bezug       !== undefined ? m.bezug       : '',
    einspeisung: m && m.einspeisung !== undefined ? m.einspeisung : '',
  }));
  return st[jahr];
}
function pvJahre() { return pvCfg().jahre.slice().sort(); }
function pvNum(v) { const n = parseFloat(v); return isFinite(n) ? n : null; }
// Autarkie = (Verbrauch − Bezug) / Verbrauch – nur wenn beide Werte vorhanden.
function pvAutarkie(m) {
  const v = pvNum(m.verbrauch), b = pvNum(m.bezug);
  if (v === null || b === null || v <= 0) return null;
  return (v - b) / v;
}
// Eigenverbrauchsquote = (Produktion − Einspeisung) / Produktion
function pvEigenverbrauch(m) {
  const p = pvNum(m.produktion), e = pvNum(m.einspeisung);
  if (p === null || e === null || p <= 0) return null;
  return (p - e) / p;
}
function pvJahresSumme(jahr) {
  const d = pvJahrDaten(jahr);
  const s = { produktion:0, verbrauch:0, bezug:0, einspeisung:0 };
  let hat = { produktion:false, verbrauch:false, bezug:false, einspeisung:false };
  d.forEach(m => {
    ['produktion','verbrauch','bezug','einspeisung'].forEach(f => {
      const n = pvNum(m[f]);
      if (n !== null) { s[f] += n; hat[f] = true; }
    });
  });
  ['produktion','verbrauch','bezug','einspeisung'].forEach(f => { if (!hat[f]) s[f] = null; });
  // Ø Autarkie über die Monate, in denen sie berechenbar ist
  const aWerte = d.map(pvAutarkie).filter(x => x !== null);
  s.autarkie = aWerte.length ? aWerte.reduce((a,b)=>a+b,0) / aWerte.length : null;
  const eWerte = d.map(pvEigenverbrauch).filter(x => x !== null);
  s.eigenverbrauch = eWerte.length ? eWerte.reduce((a,b)=>a+b,0) / eWerte.length : null;
  return s;
}
// Ampelfarben wie im Google-Sheet: >=80% grün, 50–80% gelb, <50% rot
function pvAmpel(q) {
  if (q === null) return { bg:'transparent', fg:'var(--muted)' };
  if (q >= 0.8)  return { bg:'rgba(34,197,94,.14)',  fg:'var(--green)' };
  if (q >= 0.5)  return { bg:'rgba(234,179,8,.14)',  fg:'#a86b00' };
  return { bg:'rgba(239,68,68,.14)', fg:'var(--red)' };
}
function pvPct(q) { return q === null ? '–' : (q*100).toFixed(1).replace('.', ',') + ' %'; }
function pvFmt(n) { return n === null ? '–' : fmt(n); }

// ── PV: Aktivierung / Jahre verwalten ──────────────────────────────────────
async function pvAktivieren() {
  if (!state.config) state.config = {};
  state.config.pvAktiv = true;
  const cfg = pvCfg();
  if (!cfg.jahre.length) {
    const j = String(new Date().getFullYear());
    cfg.jahre = [j];
    pvJahrDaten(j);
  }
  saveData();
  spesenNeuBerechnen();
  pvNavSichtbarkeit();
  tabellenNavSichtbarkeit();
  analyseNavSichtbarkeit();
  etfAutoRefreshEinrichten();
  etfStartRefresh().catch(e => console.error(e));
  spesenAutoPruefung().catch(e => console.error(e));
  navigate('pv');
  showToast('PV-Bereich aktiviert','info');
}
async function pvDeaktivieren() {
  const ok = await uiConfirm({
    title: 'PV-Bereich ausblenden', icon: '☀️',
    message: 'Den Menüpunkt „PV-Anlage" ausblenden?',
    details: ['Deine erfassten PV-Daten bleiben vollständig erhalten.',
              'Du kannst den Bereich jederzeit in den Einstellungen wieder einblenden.'],
    okLabel: 'Ausblenden', cancelLabel: 'Abbrechen',
  });
  if (!ok) return;
  state.config.pvAktiv = false;
  saveData();
  pvNavSichtbarkeit();
  navigate('einstellungen');
  showToast('PV-Bereich ausgeblendet – Daten bleiben gespeichert','info');
}
// Blendet den Sidebar-Eintrag je nach Aktivierung ein/aus.
function pvNavSichtbarkeit() {
  const btn = document.getElementById('navPv');
  if (btn) btn.style.display = pvAktiv() ? '' : 'none';
}
async function pvJahrHinzufuegen() {
  const cfg = pvCfg();
  const vorschlag = cfg.jahre.length
    ? String(Math.max(...cfg.jahre.map(Number)) + 1)
    : String(new Date().getFullYear());
  const eingabe = await uiPrompt({
    title: 'PV-Jahr hinzufügen', icon: '📅', type: 'number',
    message: 'Welches Jahr soll erfasst werden?',
    value: vorschlag, placeholder: 'z.B. 2024', okLabel: 'Hinzufügen',
  });
  if (eingabe === null) return;
  const j = String(parseInt(eingabe, 10));
  if (!/^\d{4}$/.test(j)) { await uiAlert({ title:'Ungültig', icon:'⚠', message:'Bitte eine vierstellige Jahreszahl eingeben.' }); return; }
  if (cfg.jahre.includes(j)) { showToast('Jahr ' + j + ' ist bereits angelegt','info'); return; }
  cfg.jahre.push(j);
  cfg.jahre.sort();
  pvJahrDaten(j);
  saveData(); renderPage();
  showToast('Jahr ' + j + ' angelegt','info');
}
async function pvJahrEntfernen(jahr) {
  const ok = await uiConfirm({
    title: 'PV-Jahr entfernen', icon: '🗑️', danger: true,
    message: 'Jahr ' + jahr + ' mit allen erfassten PV-Werten löschen?',
    details: ['Dies kann nicht rückgängig gemacht werden.'],
    okLabel: 'Löschen', cancelLabel: 'Abbrechen',
  });
  if (!ok) return;
  const cfg = pvCfg();
  cfg.jahre = cfg.jahre.filter(j => j !== jahr);
  cfg.chartJahre = cfg.chartJahre.filter(j => j !== jahr);
  delete pvStore()[jahr];
  saveData(); renderPage();
  showToast('Jahr ' + jahr + ' entfernt','info');
}
function pvUpdate(jahr, monatIdx, feld, wert) {
  const d = pvJahrDaten(jahr);
  const i = parseInt(monatIdx, 10);
  if (!d[i]) return;
  const s = String(wert).trim().replace(',', '.');
  d[i][feld] = s === '' ? '' : (isFinite(parseFloat(s)) ? parseFloat(s) : '');
  saveData();
  renderPage();
}
function pvToggleChartJahr(jahr) {
  const cfg = pvCfg();
  const i = cfg.chartJahre.indexOf(jahr);
  if (i >= 0) cfg.chartJahre.splice(i, 1); else cfg.chartJahre.push(jahr);
  saveData(); renderPage();
}
function pvToggleVergleich() {
  const cfg = pvCfg();
  cfg.vergleichAktiv = !cfg.vergleichAktiv;
  saveData(); renderPage();
}

// ════════════════════════════════════════════════════════════════════════════
// ANALYSE
// ════════════════════════════════════════════════════════════════════════════
// Zeigt Auffälligkeiten aus den eigenen Zahlen. Bewusst beschreibend statt
// bewertend: Die App rechnet und stellt gegenüber, die Schlüsse zieht der Nutzer.
// KEINE Anlageberatung – bei Wertpapieren werden nur Kennzahlen dargestellt.
function analyseAktiv() { return !!(state.config && state.config.analyseAktiv); }
function analyseNavSichtbarkeit() {
  const btn = document.getElementById('navAnalyse');
  if (btn) btn.style.display = analyseAktiv() ? '' : 'none';
}
async function analyseAktivieren() {
  if (!state.config) state.config = {};
  state.config.analyseAktiv = true;
  saveData(); analyseNavSichtbarkeit(); navigate('analyse');
  showToast('Analyse aktiviert','info');
}
async function analyseDeaktivieren() {
  const ok = await uiConfirm({
    title: 'Analyse ausblenden', icon: '📊',
    message: 'Den Menüpunkt „Analyse" ausblenden?',
    details: ['Es werden keine Daten gelöscht – die Analyse rechnet ohnehin nur aus vorhandenen Buchungen.'],
    okLabel: 'Ausblenden', cancelLabel: 'Abbrechen' });
  if (!ok) return;
  state.config.analyseAktiv = false;
  saveData(); analyseNavSichtbarkeit(); navigate('einstellungen');
  showToast('Analyse ausgeblendet','info');
}

// Monate mit Buchungen im laufenden Jahr
function analyseMonate() {
  const jetzt = currentMonth;
  return allMonths2026.filter(m => m <= jetzt);
}
// Ausgaben je Kategorie und Monat
function analyseKategorien() {
  const proKat = {};
  const proKatMonat = {};
  const zaehler = {};
  const erfasse = (kat, betrag, monat) => {
    proKat[kat] = (proKat[kat] || 0) + betrag;
    proKatMonat[kat] = proKatMonat[kat] || {};
    proKatMonat[kat][monat] = (proKatMonat[kat][monat] || 0) + betrag;
    zaehler[kat] = (zaehler[kat] || 0) + 1;
  };
  (state.ausgaben || []).forEach(a => {
    if (a._korrektur) return;
    erfasse(a.category || 'Ohne Kategorie', +a.amount || 0, a.month || '');
  });
  (state.einkaeufe || []).forEach(e => {
    erfasse('Einkauf Lebensmittel', +e.amount || 0, e.month || '');
  });
  const monate = analyseMonate();
  const n = Math.max(1, monate.length);
  return Object.keys(proKat).map(k => {
    const summe = proKat[k];
    const schnitt = summe / n;
    const letzter = (proKatMonat[k] || {})[currentMonth] || 0;
    const abw = schnitt > 0 ? ((letzter - schnitt) / schnitt) * 100 : null;
    return {
      kat: k, summe, schnitt, letzter, abw,
      anzahl: zaehler[k] || 0,
      proBuchung: (zaehler[k] ? summe / zaehler[k] : 0),
      verlauf: proKatMonat[k] || {},
    };
  }).sort((a, b) => b.summe - a.summe);
}
// Einnahmen, Fixkostenquote, Sparquote
function analyseKennzahlen() {
  const monate = analyseMonate();
  let einnahmen = 0, fix = 0, ausgaben = 0, eink = 0;
  monate.forEach(m => {
    const f = monthFinancials(m);
    einnahmen += f.totalIncome;
    fix += f.fixTotal; ausgaben += f.ausgTotal; eink += f.einkTotal;
  });
  const gespart = sparenKumuliertBisMonat(currentMonth);
  const gesamtAus = fix + ausgaben + eink;
  return {
    monate: monate.length, einnahmen, fix, ausgaben, eink, gesamtAus, gespart,
    fixQuote: einnahmen > 0 ? (fix / einnahmen) * 100 : null,
    sparQuote: einnahmen > 0 ? (gespart / einnahmen) * 100 : null,
    uebrig: einnahmen - gesamtAus,
  };
}
// Auffällige Einzelbuchungen. Vergleich gegen den MEDIAN der Kategorie, nicht
// gegen den Mittelwert: Ein einzelner großer Posten zieht den Mittelwert nach
// oben und würde sich dadurch selbst verstecken.
function analyseAusreisser() {
  const proKat = {};
  const alle = [
    ...(state.ausgaben || []).filter(a => !a._korrektur)
      .map(a => ({ desc: a.desc || '—', kat: a.category || 'Ohne Kategorie', v: +a.amount || 0, date: a.date || '' })),
    ...(state.einkaeufe || [])
      .map(e => ({ desc: e.desc || e.store || 'Einkauf', kat: 'Einkauf Lebensmittel', v: +e.amount || 0, date: e.date || '' })),
  ];
  alle.forEach(x => { (proKat[x.kat] = proKat[x.kat] || []).push(x.v); });
  const median = {};
  Object.keys(proKat).forEach(k => {
    const w = proKat[k].slice().sort((a, b) => a - b);
    const m = w.length % 2
      ? w[(w.length - 1) / 2]
      : (w[w.length / 2 - 1] + w[w.length / 2]) / 2;
    median[k] = m;
  });
  return alle
    .map(x => ({ ...x, faktor: median[x.kat] > 0 ? x.v / median[x.kat] : 0 }))
    .filter(x => x.faktor >= 2 && x.v >= 50)
    .sort((a, b) => b.v - a.v)
    .slice(0, 10);
}
// Depot: Positionen mit Rendite und Haltedauer
function analyseDepot() {
  const kurse = state.etfKurse || {};
  const pos = {};
  (state.sparen || []).forEach(s => {
    const wp = s.wertpapier || s.etf;
    if (!wp || !(wp.symbol || wp.ticker)) return;
    const sym = wp.symbol || wp.ticker;
    if (!pos[sym]) pos[sym] = {
      symbol: sym, name: wp.name || sym, isin: wp.isin || '',
      typ: wp.typ || 'wertpapier', invested: 0, units: 0,
      erstesDatum: null, trades: 0,
    };
    const p = pos[sym];
    p.invested += (+s.amount) || 0;
    if (typeof s.units === 'number') p.units += s.units;
    p.trades++;
    const d = s.date || '';
    if (d && (!p.erstesDatum || d < p.erstesDatum)) p.erstesDatum = d;
  });
  const liste = Object.values(pos).map(p => {
    const k = kurse[p.symbol];
    const kurs = kursEUR(k);
    const wert = (kurs !== null && p.units) ? p.units * kurs : null;
    const gv = (wert !== null) ? wert - p.invested : null;
    const gvPct = (gv !== null && p.invested > 0) ? (gv / p.invested) * 100 : null;
    // Annualisiert: (Endwert/Einsatz)^(1/Jahre) − 1
    let jahre = null, annual = null;
    if (p.erstesDatum) {
      const tage = (Date.now() - new Date(p.erstesDatum).getTime()) / 86400000;
      jahre = tage / 365.25;
      if (jahre >= 0.25 && wert !== null && p.invested > 0) {
        annual = (Math.pow(wert / p.invested, 1 / jahre) - 1) * 100;
      }
    }
    return { ...p, kurs, wert, gv, gvPct, jahre, annual, kursFehlt: kurs === null };
  }).sort((a, b) => (b.wert || 0) - (a.wert || 0));
  const gesamtWert = liste.reduce((s, p) => s + (p.wert || 0), 0);
  const gesamtInv = liste.reduce((s, p) => s + p.invested, 0);
  liste.forEach(p => { p.gewicht = gesamtWert > 0 && p.wert ? (p.wert / gesamtWert) * 100 : null; });
  return { liste, gesamtWert, gesamtInv,
    gesamtGv: gesamtWert > 0 ? gesamtWert - gesamtInv : null };
}

// ── Beobachtungen ──────────────────────────────────────────────────────────
// Formulierungen bleiben beschreibend. Die App stellt Zahlen gegenüber und
// benennt, was auffällt – sie bewertet keine Lebensentscheidungen.
function analyseBeobachtungen() {
  const out = [];
  const kz = analyseKennzahlen();
  const kats = analyseKategorien();
  if (kz.fixQuote !== null && kz.fixQuote > 50) {
    out.push({ art:'hinweis', text:'Deine Fixkosten binden ' + kz.fixQuote.toFixed(0) +
      ' % der Einnahmen. Alles darüber hinaus ist frei verfügbar – je höher dieser Anteil, desto weniger Spielraum bleibt bei schwankenden Einnahmen.' });
  }
  if (kz.uebrig < 0) {
    out.push({ art:'warnung', text:'In den bisherigen ' + kz.monate + ' Monaten liegen die Ausgaben um ' +
      fmtEur(Math.abs(kz.uebrig)) + ' über den Einnahmen.' });
  }
  if (kz.sparQuote !== null && kz.sparQuote > 0) {
    out.push({ art:'info', text:'Sparquote im laufenden Jahr: ' + kz.sparQuote.toFixed(1).replace('.', ',') +
      ' % der Einnahmen (' + fmtEur(kz.gespart) + ').' });
  }
  // Stärkster Zuwachs gegenüber dem eigenen Schnitt
  const steigend = kats.filter(k => k.abw !== null && k.abw > 30 && k.letzter >= 30)
    .sort((a, b) => b.abw - a.abw).slice(0, 3);
  steigend.forEach(k => {
    out.push({ art:'hinweis', text:'„' + k.kat + '" liegt im ' + monthLabel(currentMonth) +
      ' bei ' + fmtEur(k.letzter) + ' – das sind ' + k.abw.toFixed(0) +
      ' % über deinem Monatsschnitt von ' + fmtEur(k.schnitt) + '.' });
  });
  // Größter Ausgabenblock
  if (kats.length) {
    const top = kats[0];
    const anteil = kz.gesamtAus > 0 ? (top.summe / kz.gesamtAus) * 100 : 0;
    if (anteil >= 20) {
      out.push({ art:'info', text:'Größter Ausgabenblock ist „' + top.kat + '" mit ' +
        fmtEur(top.summe) + ' (' + anteil.toFixed(0) + ' % aller Ausgaben, ' + top.anzahl + ' Buchungen).' });
    }
  }
  // Viele kleine Buchungen
  const kleinteilig = kats.filter(k => k.anzahl >= 10 && k.proBuchung > 0 && k.proBuchung < 25 && k.summe >= 150);
  kleinteilig.slice(0, 2).forEach(k => {
    out.push({ art:'hinweis', text:'„' + k.kat + '": ' + k.anzahl + ' Buchungen mit im Schnitt ' +
      fmtEur(k.proBuchung) + ' summieren sich auf ' + fmtEur(k.summe) + '.' });
  });
  // Depot-Klumpen
  const dep = analyseDepot();
  const klumpen = dep.liste.filter(p => p.gewicht !== null && p.gewicht > 40);
  klumpen.forEach(p => {
    out.push({ art:'hinweis', text:'„' + p.name + '" macht ' + p.gewicht.toFixed(0) +
      ' % deines Depotwerts aus. Ein hoher Anteil einzelner Positionen erhöht die Abhängigkeit von deren Entwicklung.' });
  });
  if (dep.liste.some(p => p.kursFehlt)) {
    out.push({ art:'info', text:'Für einzelne Positionen fehlt ein aktueller Kurs – Rendite und Gewichtung lassen sich dort nicht berechnen.' });
  }
  if (!out.length) out.push({ art:'info', text:'Keine Auffälligkeiten in den bisher erfassten Daten.' });
  return out;
}

function analyse() {
  if (!analyseAktiv()) {
    return '<div class="empty-state"><div class="empty-icon">📊</div>' +
      '<p>Die Analyse ist nicht aktiviert.</p>' +
      '<button class="btn btn-primary" onclick="analyseAktivieren()" style="margin-top:10px">Analyse aktivieren</button></div>';
  }
  const kz = analyseKennzahlen();
  const kats = analyseKategorien();
  const dep = analyseDepot();
  const aus = analyseAusreisser();
  const beob = analyseBeobachtungen();
  const monate = analyseMonate();

  const pct = v => v === null ? '–' : v.toFixed(1).replace('.', ',') + ' %';

  // Beobachtungen
  const farbe = a => a === 'warnung' ? 'var(--red)' : a === 'hinweis' ? '#a86b00' : 'var(--muted)';
  const icon  = a => a === 'warnung' ? '⚠' : a === 'hinweis' ? '›' : 'ℹ';
  const beobHtml = beob.map(b =>
    '<div style="display:flex;gap:9px;padding:9px 0;border-bottom:1px solid var(--border)">' +
      '<span style="color:' + farbe(b.art) + ';font-weight:700;flex:0 0 auto">' + icon(b.art) + '</span>' +
      '<span style="font-size:13px;line-height:1.5">' + b.text + '</span>' +
    '</div>').join('');

  // Kennzahlen
  const kpi = [
    ['Einnahmen', fmtEur(kz.einnahmen), null],
    ['Ausgaben', fmtEur(kz.gesamtAus), null],
    ['Übrig', fmtEur(kz.uebrig), kz.uebrig >= 0 ? 'var(--green)' : 'var(--red)'],
    ['Fixkostenquote', pct(kz.fixQuote), null],
    ['Sparquote', pct(kz.sparQuote), null],
    ['Betrachtete Monate', String(kz.monate), null],
  ].map(([l, v, c]) =>
    '<div class="kpi"><div class="kpi-label">' + l + '</div>' +
    '<div class="kpi-value"' + (c ? ' style="color:' + c + '"' : '') + '>' + v + '</div></div>').join('');

  // Kategorietabelle mit Monatsverlauf
  const monatsKopf = monate.map(m => '<th class="r" style="font-size:9px">' + monthLabel(m).slice(0,3) + '</th>').join('');
  const katZeilen = kats.map(k => {
    const anteil = kz.gesamtAus > 0 ? (k.summe / kz.gesamtAus) * 100 : 0;
    const trend = k.abw === null ? '–'
      : '<span style="color:' + (k.abw > 15 ? 'var(--red)' : k.abw < -15 ? 'var(--green)' : 'var(--muted)') + '">' +
        (k.abw >= 0 ? '+' : '') + k.abw.toFixed(0) + ' %</span>';
    return '<tr>' +
      '<td>' + escapeHtml(k.kat) + '</td>' +
      '<td class="r">' + fmtEur(k.summe) + '</td>' +
      '<td class="r">' + anteil.toFixed(1).replace('.', ',') + ' %</td>' +
      '<td class="r">' + fmtEur(k.schnitt) + '</td>' +
      '<td class="r">' + fmtEur(k.letzter) + '</td>' +
      '<td class="r">' + trend + '</td>' +
      '<td class="r">' + k.anzahl + '</td>' +
      '<td class="r">' + fmtEur(k.proBuchung) + '</td>' +
      monate.map(m => '<td class="r" style="font-size:10px;color:var(--muted)">' +
        ((k.verlauf[m] || 0) ? fmt(k.verlauf[m]) : '·') + '</td>').join('') +
    '</tr>';
  }).join('');

  // Depot
  const depZeilen = dep.liste.map(p =>
    '<tr>' +
      '<td>' + escapeHtml(p.name) + '<div style="font-size:10px;color:var(--muted);font-family:monospace">' + escapeHtml(p.symbol) + '</div></td>' +
      '<td class="r">' + fmtEur(p.invested) + '</td>' +
      '<td class="r">' + (p.units ? p.units.toFixed(4).replace('.', ',') : '–') + '</td>' +
      '<td class="r">' + (p.kurs !== null ? fmtEur(p.kurs) : '<span style="color:var(--muted)">Kurs fehlt</span>') + '</td>' +
      '<td class="r">' + (p.wert !== null ? fmtEur(p.wert) : '–') + '</td>' +
      '<td class="r" style="color:' + (p.gv === null ? 'var(--muted)' : p.gv >= 0 ? 'var(--green)' : 'var(--red)') + '">' +
        (p.gv === null ? '–' : (p.gv >= 0 ? '+' : '') + fmtEur(p.gv)) + '</td>' +
      '<td class="r" style="color:' + (p.gvPct === null ? 'var(--muted)' : p.gvPct >= 0 ? 'var(--green)' : 'var(--red)') + '">' +
        (p.gvPct === null ? '–' : (p.gvPct >= 0 ? '+' : '') + p.gvPct.toFixed(1).replace('.', ',') + ' %') + '</td>' +
      '<td class="r">' + (p.annual === null ? '–' : (p.annual >= 0 ? '+' : '') + p.annual.toFixed(1).replace('.', ',') + ' %') + '</td>' +
      '<td class="r">' + (p.jahre === null ? '–' : p.jahre.toFixed(1).replace('.', ',') + ' J.') + '</td>' +
      '<td class="r">' + (p.gewicht === null ? '–' : p.gewicht.toFixed(1).replace('.', ',') + ' %') + '</td>' +
    '</tr>').join('');

  // Ausreißer
  const ausZeilen = aus.map(x =>
    '<tr><td class="muted" style="white-space:nowrap">' + escapeHtml(x.date || '–') + '</td>' +
    '<td>' + escapeHtml(x.desc) + '</td>' +
    '<td>' + escapeHtml(x.kat) + '</td>' +
    '<td class="r">' + fmtEur(x.v) + '</td>' +
    '<td class="r">' + x.faktor.toFixed(1).replace('.', ',') + '×</td></tr>').join('');

  // Aufteilung nach Anlageklasse (aus den vorhandenen Depot-Daten)
  const klasseLabel = { etf:'ETF', aktie:'Einzelaktien', fonds:'Fonds', krypto:'Krypto', wertpapier:'Sonstige' };
  const klassen = {};
  dep.liste.forEach(p => {
    if (p.wert === null) return;
    const key = klasseLabel[p.typ] || 'Sonstige';
    if (!klassen[key]) klassen[key] = { wert:0, invested:0, anzahl:0 };
    klassen[key].wert += p.wert; klassen[key].invested += p.invested; klassen[key].anzahl++;
  });
  const klassenArr = Object.keys(klassen).map(k => ({ name:k, wert:klassen[k].wert, invested:klassen[k].invested, anzahl:klassen[k].anzahl })).sort((a,b)=>b.wert-a.wert);
  const klassenGesamt = klassenArr.reduce((s,k)=>s+k.wert,0);
  const farbenAK = ['#0f766e','#2563eb','#d97706','#7c3aed','#16a34a','#64716d'];
  const klassenBalken = klassenArr.map((k,i)=>{ const a=klassenGesamt>0?(k.wert/klassenGesamt)*100:0; return '<div style="height:100%;width:'+a+'%;background:'+farbenAK[i%farbenAK.length]+'" title="'+escapeHtml(k.name)+' '+a.toFixed(0)+' %"></div>'; }).join('');
  const klassenZeilen = klassenArr.map((k,i)=>{
    const anteil = klassenGesamt>0 ? (k.wert/klassenGesamt)*100 : 0;
    const gv = k.wert - k.invested; const gvPct = k.invested>0 ? (gv/k.invested)*100 : null;
    return '<tr>' +
      '<td><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:'+farbenAK[i%farbenAK.length]+';margin-right:6px"></span>'+escapeHtml(k.name)+'</td>' +
      '<td class="r">'+k.anzahl+'</td>' +
      '<td class="r">'+fmtEur(k.wert)+'</td>' +
      '<td class="r">'+anteil.toFixed(1).replace('.',',')+' %</td>' +
      '<td class="r" style="color:'+(gv>=0?'var(--green)':'var(--red)')+'">'+(gv>=0?'+':'')+fmtEur(gv)+(gvPct!==null?' ('+(gvPct>=0?'+':'')+gvPct.toFixed(1).replace('.',',')+' %)':'')+'</td>' +
    '</tr>';
  }).join('');

  return '<div>' +
    '<div class="card mb-2">' +
      '<div class="card-header"><h3>📊 Beobachtungen</h3>' +
        '<span class="badge badge-muted">' + monate.length + ' Monate ausgewertet</span></div>' +
      beobHtml +
      '<div style="font-size:11px;color:var(--muted);margin-top:10px">' +
        'Alle Angaben sind rechnerische Auswertungen deiner eigenen Buchungen. ' +
        'Sie stellen keine Finanz- oder Anlageberatung dar.' +
      '</div>' +
    '</div>' +

    '<div class="kpi-grid" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr));margin-bottom:14px">' + kpi + '</div>' +

    '<div class="card mb-2">' +
      '<div class="card-header"><h3>Ausgaben nach Kategorie</h3></div>' +
      (kats.length ? '<div class="table-wrap"><table><thead><tr>' +
        '<th>Kategorie</th><th class="r">Gesamt</th><th class="r">Anteil</th>' +
        '<th class="r">Ø/Monat</th><th class="r">' + monthLabel(currentMonth).slice(0,3) + '</th>' +
        '<th class="r">vs. Ø</th><th class="r">Anzahl</th><th class="r">Ø/Buchung</th>' +
        monatsKopf + '</tr></thead><tbody>' + katZeilen + '</tbody></table></div>'
        : '<div class="empty-state"><p>Noch keine Ausgaben erfasst.</p></div>') +
    '</div>' +

    '<div class="card mb-2">' +
      '<div class="card-header"><h3>Wertpapiere</h3>' +
        (dep.liste.length ? '<div style="display:flex;gap:8px;align-items:center">' +
          '<span class="badge badge-muted">Wert ' + fmtEur(dep.gesamtWert) + '</span>' +
          (dep.gesamtGv !== null ? '<strong style="font-size:13px;color:' +
            (dep.gesamtGv >= 0 ? 'var(--green)' : 'var(--red)') + '">' +
            (dep.gesamtGv >= 0 ? '+' : '') + fmtEur(dep.gesamtGv) + '</strong>' : '') +
        '</div>' : '') +
      '</div>' +
      (dep.liste.length ? '<div class="table-wrap"><table><thead><tr>' +
        '<th>Position</th><th class="r">Investiert</th><th class="r">Stücke</th>' +
        '<th class="r">Kurs</th><th class="r">Wert</th><th class="r">G/V</th>' +
        '<th class="r">G/V %</th><th class="r">p.a.</th><th class="r">Dauer</th>' +
        '<th class="r">Anteil</th></tr></thead><tbody>' + depZeilen + '</tbody></table></div>' +
        '<div style="font-size:11px;color:var(--muted);margin-top:10px">' +
          '„p.a." ist die auf ein Jahr umgerechnete Wertentwicklung seit dem ersten Kauf ' +
          '(erst ab drei Monaten Haltedauer). Kosten, Steuern und Ausschüttungen sind nicht enthalten. ' +
          'Die Anzeige dient der Übersicht und ist keine Anlageberatung.' +
        '</div>'
        : '<div class="empty-state"><p>Keine Wertpapiere erfasst.</p></div>') +
    '</div>' +

    (dep.liste.length && klassenArr.length ? '<div class="card mb-2">' +
      '<div class="card-header"><h3>Aufteilung nach Anlageklasse</h3></div>' +
      '<div style="display:flex;height:14px;border-radius:7px;overflow:hidden;margin-bottom:12px;border:1px solid var(--border)">' + klassenBalken + '</div>' +
      '<div class="table-wrap"><table><thead><tr><th>Anlageklasse</th><th class="r">Positionen</th>' +
      '<th class="r">Wert</th><th class="r">Anteil</th><th class="r">G/V</th></tr></thead><tbody>' + klassenZeilen + '</tbody></table></div>' +
      '<div style="font-size:11px;color:var(--muted);margin-top:10px">Verteilung deines Depotwerts nach Anlageklasse. Nur zur Übersicht – keine Anlageberatung.</div>' +
    '</div>' : '') +

    (aus.length ? '<div class="card mb-2">' +
      '<div class="card-header"><h3>Auffällige Einzelbuchungen</h3></div>' +
      '<div class="table-wrap"><table><thead><tr><th>Datum</th><th>Beschreibung</th>' +
      '<th>Kategorie</th><th class="r">Betrag</th><th class="r">vs. Ø</th></tr></thead>' +
      '<tbody>' + ausZeilen + '</tbody></table></div>' +
      '<div style="font-size:11px;color:var(--muted);margin-top:10px">' +
        'Buchungen, die mindestens das 2,5-fache des Durchschnitts ihrer Kategorie betragen.' +
      '</div>' +
    '</div>' : '') +
  '</div>';
}

// ── Eigene Tabellen: optional aktivierbar (wie PV) ─────────────────────────
function tabellenAktiv() { return !!(state.config && state.config.tabellenAktiv); }
function tabellenNavSichtbarkeit() {
  const btn = document.getElementById('navTabellen');
  if (btn) btn.style.display = tabellenAktiv() ? '' : 'none';
}
async function tabellenAktivieren() {
  if (!state.config) state.config = {};
  state.config.tabellenAktiv = true;
  saveData();
  tabellenNavSichtbarkeit();
  navigate('tabellen');
  showToast('Eigene Tabellen aktiviert','info');
}
async function tabellenDeaktivieren() {
  const ok = await uiConfirm({
    title: 'Eigene Tabellen ausblenden', icon: '📝',
    message: 'Den Menüpunkt „Eigene Tabellen" ausblenden?',
    details: ['Deine angelegten Tabellen bleiben vollständig erhalten.',
              'Du kannst den Bereich jederzeit in den Einstellungen wieder einblenden.'],
    okLabel: 'Ausblenden', cancelLabel: 'Abbrechen',
  });
  if (!ok) return;
  state.config.tabellenAktiv = false;
  saveData();
  tabellenNavSichtbarkeit();
  navigate('einstellungen');
  showToast('Eigene Tabellen ausgeblendet – Daten bleiben gespeichert','info');
}

// ── PV: Seite ──────────────────────────────────────────────────────────────
function pv() {
  if (!pvAktiv()) {
    return '<div class="empty-state"><div class="empty-icon">☀️</div>' +
      '<p>Der PV-Bereich ist nicht aktiviert.</p>' +
      '<button class="btn btn-primary" onclick="pvAktivieren()" style="margin-top:10px">PV-Bereich aktivieren</button></div>';
  }
  const jahre = pvJahre();
  const cfg = pvCfg();

  const kopf =
    '<div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;margin-bottom:14px">' +
      '<div style="font-size:13px;color:var(--muted)">' +
        'Autarkie = (Verbrauch − Bezug) ÷ Verbrauch &nbsp;·&nbsp; ' +
        'Eigenverbrauch = (Produktion − Einspeisung) ÷ Produktion' +
      '</div>' +
      '<button class="btn btn-primary btn-sm" onclick="pvJahrHinzufuegen()">+ Jahr</button>' +
    '</div>';

  if (!jahre.length) {
    return '<div>' + kopf + '<div class="empty-state"><div class="empty-icon">📅</div>' +
      '<p>Noch kein PV-Jahr angelegt.</p></div></div>';
  }

  // Mehrjahresvergleich (Chart) – Auswahl
  const vergleich =
    '<div style="margin-bottom:14px;padding:12px 14px;background:var(--surface);border:1px solid var(--border);border-radius:10px">' +
      '<div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center">' +
        '<span style="font-size:12px;font-weight:700;color:var(--muted)">Monatsvergleich:</span>' +
        jahre.map(j => '<label style="display:inline-flex;align-items:center;gap:5px;font-size:13px;cursor:pointer">' +
          '<input type="checkbox" ' + (cfg.chartJahre.includes(j)?'checked':'') +
          ' onchange="pvToggleChartJahr(\'' + j + '\')" style="width:16px;height:16px;accent-color:var(--accent)"/>' + j + '</label>').join('') +
        (cfg.chartJahre.length ? '' : '<span style="font-size:12px;color:var(--muted)">– Jahre auswählen für den Monatsvergleich</span>') +
      '</div>' +
      (cfg.chartJahre.length ?
        '<div style="height:230px;position:relative;margin-top:12px"><canvas id="pvChartVergleich"></canvas></div>' : '') +
    '</div>';

  // Jahresübersicht (2 Charts wie im Sheet)
  const uebersicht = jahre.length ?
    '<div class="card mb-2"><div class="card-header"><h3>📊 Jahresübersicht</h3></div>' +
      '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:14px;padding:14px">' +
        '<div style="height:240px;position:relative"><canvas id="pvChartProd"></canvas></div>' +
        '<div style="height:240px;position:relative"><canvas id="pvChartAut"></canvas></div>' +
      '</div></div>' : '';

  const jahrBloecke = jahre.map(jahr => {
    const d = pvJahrDaten(jahr);
    const s = pvJahresSumme(jahr);
    const zeilen = d.map((m, i) => {
      const a = pvAutarkie(m), ev = pvEigenverbrauch(m);
      const amp = pvAmpel(a);
      const inp = (feld, val) =>
        '<input type="number" step="0.1" value="' + (val === '' ? '' : val) + '" ' +
        'onchange="pvUpdate(\'' + jahr + '\',' + i + ',\'' + feld + '\',this.value)" ' +
        'placeholder="–" style="width:100%;text-align:right"/>';
      return '<tr>' +
        '<td style="white-space:nowrap">' + PV_MONATE[i] + '</td>' +
        '<td>' + inp('produktion',  m.produktion)  + '</td>' +
        '<td>' + inp('verbrauch',   m.verbrauch)   + '</td>' +
        '<td>' + inp('bezug',       m.bezug)       + '</td>' +
        '<td>' + inp('einspeisung', m.einspeisung) + '</td>' +
        '<td style="text-align:right;font-weight:600;background:' + amp.bg + ';color:' + amp.fg + '">' + pvPct(a) + '</td>' +
        '<td style="text-align:right;color:var(--muted)">' + pvPct(ev) + '</td>' +
      '</tr>';
    }).join('');
    const sAmp = pvAmpel(s.autarkie);
    return '<div class="card mb-2">' +
      '<div class="card-header"><h3>☀️ ' + jahr + '</h3>' +
        '<div style="display:flex;gap:8px;align-items:center">' +
          '<span class="badge badge-muted">Σ ' + pvFmt(s.produktion) + ' kWh</span>' +
          '<button class="btn-icon danger" onclick="pvJahrEntfernen(\'' + jahr + '\')" title="Jahr entfernen">×</button>' +
        '</div>' +
      '</div>' +
      '<div class="table-wrap"><table>' +
      '<thead><tr>' +
        '<th>Monat</th><th style="text-align:right">Produktion kWh</th><th style="text-align:right">Verbrauch kWh</th>' +
        '<th style="text-align:right">Bezug kWh</th><th style="text-align:right">Einspeisung kWh</th>' +
        '<th style="text-align:right">Autarkie</th><th style="text-align:right">Eigenverbr.</th>' +
      '</tr></thead>' +
      '<tbody>' + zeilen + '</tbody>' +
      '<tfoot><tr style="font-weight:700;background:var(--surface-2)">' +
        '<td>Summe / Ø</td>' +
        '<td style="text-align:right">' + pvFmt(s.produktion) + '</td>' +
        '<td style="text-align:right">' + pvFmt(s.verbrauch) + '</td>' +
        '<td style="text-align:right">' + pvFmt(s.bezug) + '</td>' +
        '<td style="text-align:right">' + pvFmt(s.einspeisung) + '</td>' +
        '<td style="text-align:right;background:' + sAmp.bg + ';color:' + sAmp.fg + '">' + pvPct(s.autarkie) + '</td>' +
        '<td style="text-align:right;color:var(--muted)">' + pvPct(s.eigenverbrauch) + '</td>' +
      '</tr></tfoot>' +
      '</table></div></div>';
  }).join('');

  return '<div>' + kopf + vergleich + uebersicht + jahrBloecke + '</div>';
}

// ── PV: Diagramme ──────────────────────────────────────────────────────────
function renderPvCharts() {
  if (typeof Chart === 'undefined' || !pvAktiv()) return;
  const jahre = pvJahre();
  if (!jahre.length) return;
  const css = getComputedStyle(document.documentElement);
  const accent  = (css.getPropertyValue('--accent')  || '#0EA5E9').trim();
  const accent2 = (css.getPropertyValue('--accent2') || '#22D3EE').trim();
  const green   = (css.getPropertyValue('--green')   || '#22C55E').trim();
  const textCol = (css.getPropertyValue('--text')    || '#e5e7eb').trim();
  const gridCol = (css.getPropertyValue('--border')  || '#334155').trim();
  const achse = {
    x: { ticks:{ color:textCol, font:{size:10} }, grid:{ color: gridCol + '55' } },
    y: { ticks:{ color:textCol, font:{size:10} }, grid:{ color: gridCol + '55' }, beginAtZero:true },
  };
  const legende = { labels:{ color:textCol, font:{size:11}, boxWidth:12 } };

  // 1) Jahresproduktion (Balken)
  const cProd = document.getElementById('pvChartProd');
  if (cProd) {
    try {
      chartInstances.pvProd = new Chart(cProd.getContext('2d'), {
        type:'bar',
        data:{ labels: jahre, datasets:[{
          label:'Jahresproduktion (kWh)',
          data: jahre.map(j => { const v = pvJahresSumme(j).produktion; return v === null ? 0 : v; }),
          backgroundColor: accent + 'cc', borderColor: accent, borderWidth:1,
        }]},
        options:{ responsive:true, maintainAspectRatio:false,
          plugins:{ legend:{ display:false }, title:{ display:true, text:'Jahresproduktion (kWh)', color:textCol, font:{size:12} },
            tooltip:{ callbacks:{ label:(c)=>' ' + fmt(c.parsed.y) + ' kWh' } } },
          scales: achse },
      });
    } catch(e) { console.error('PV-Chart Produktion:', e); }
  }
  // 2) Ø Autarkie pro Jahr (Linie, 0–100 %)
  const cAut = document.getElementById('pvChartAut');
  if (cAut) {
    try {
      chartInstances.pvAut = new Chart(cAut.getContext('2d'), {
        type:'line',
        data:{ labels: jahre, datasets:[{
          label:'Ø Autarkie',
          data: jahre.map(j => { const a = pvJahresSumme(j).autarkie; return a === null ? null : +(a*100).toFixed(1); }),
          borderColor: green, backgroundColor: green + '22', borderWidth:2,
          pointBackgroundColor: green, pointRadius:4, tension:0.25, fill:true, spanGaps:true,
        }]},
        options:{ responsive:true, maintainAspectRatio:false,
          plugins:{ legend:{ display:false }, title:{ display:true, text:'Ø Autarkie pro Jahr', color:textCol, font:{size:12} },
            tooltip:{ callbacks:{ label:(c)=> c.parsed.y === null ? ' –' : ' ' + String(c.parsed.y).replace('.',',') + ' %' } } },
          scales:{ x: achse.x, y:{ ...achse.y, min:0, max:100, ticks:{ ...achse.y.ticks, callback:(v)=>v+' %' } } } },
      });
    } catch(e) { console.error('PV-Chart Autarkie:', e); }
  }
  // 3) Monatsvergleich ausgewählter Jahre (Produktion)
  const cVgl = document.getElementById('pvChartVergleich');
  const sel = pvCfg().chartJahre.filter(j => jahre.includes(j)).sort();
  if (cVgl && sel.length) {
    const farben = [accent, accent2, green, '#f59e0b', '#a78bfa', '#f472b6'];
    try {
      chartInstances.pvVgl = new Chart(cVgl.getContext('2d'), {
        type:'line',
        data:{ labels: PV_MONATE, datasets: sel.map((j, i) => {
          const d = pvJahrDaten(j);
          const col = farben[i % farben.length];
          return {
            label: j, data: d.map(m => pvNum(m.produktion)),
            borderColor: col, backgroundColor: col + '22',
            borderWidth:2, pointRadius:3, tension:0.25, fill:false, spanGaps:true,
          };
        })},
        options:{ responsive:true, maintainAspectRatio:false,
          plugins:{ legend: legende, title:{ display:true, text:'Produktion je Monat im Jahresvergleich (kWh)', color:textCol, font:{size:12} },
            tooltip:{ callbacks:{ label:(c)=> ' ' + c.dataset.label + ': ' + (c.parsed.y===null?'–':fmt(c.parsed.y) + ' kWh') } } },
          scales: achse },
      });
    } catch(e) { console.error('PV-Chart Vergleich:', e); }
  }
}

function zaehlerMonthlyBreakdown(entries) {
  // entries sorted by date; compute consumption distributed across months
  const monthly = {}; // { '2026-01': kWh }
  for (let i = 1; i < entries.length; i++) {
    const prev = entries[i-1], curr = entries[i];
    if (!prev.date || !curr.date) continue;
    const d1 = new Date(prev.date), d2 = new Date(curr.date);
    const totalDays = Math.max(1, Math.round((d2 - d1) / 86400000));
    const consumption = (curr.value||0) - (prev.value||0);
    const perDay = consumption / totalDays;
    // Walk through days and assign to months
    let cursor = new Date(d1);
    while (cursor < d2) {
      const mKey = cursor.toISOString().slice(0,7);
      monthly[mKey] = (monthly[mKey] || 0) + perDay;
      cursor.setDate(cursor.getDate() + 1);
    }
  }
  return monthly;
}

function zaehler() {
  const items = [...state.zaehler].sort((a,b)=>(a.date||'').localeCompare(b.date||''));

  // Group by type
  const byType = {};
  items.forEach(z => {
    const t = z.type || 'Strom';
    if (!byType[t]) byType[t] = [];
    byType[t].push(z);
  });

  const typeIcons = { Strom:'⚡', Warmwasser:'🔥', Kaltwasser:'💧', 'Wasser allgemein':'🌊', Sonstiges:'📊' };

  const typeHtml = Object.keys(byType).map(type => {
    const rows = byType[type];
    const rowsHtml = rows.map((z,i) => {
      const prev = rows[i-1];
      const diff = prev ? (z.value - prev.value) : null;
      const einheit = z.einheit || (type === 'Strom' ? 'kWh' : 'm³');
      const einheitOpts = ['kWh','Liter / L','m³','Sonstiges'].map(e =>
        '<option value="' + e + '"' + (e===einheit?' selected':'') + '>' + e + '</option>').join('');
      const typeOpts = ['Strom','Warmwasser','Kaltwasser','Wasser allgemein','Sonstiges'].map(t =>
        '<option value="' + t + '"' + (t===z.type?' selected':'') + '>' + t + '</option>').join('');
      return '<tr id="zaeh_' + z.id + '">' +
        '<td><input type="date" value="' + (z.date||'') + '" onchange="updateZaehler(\'' + z.id + '\',\'date\',this.value)" style="width:135px"/></td>' +
        '<td><input type="time" value="' + (z.time||'') + '" onchange="updateZaehler(\'' + z.id + '\',\'time\',this.value)" style="width:95px"/></td>' +
        '<td><select onchange="updateZaehler(\'' + z.id + '\',\'type\',this.value)" style="width:140px">' + typeOpts + '</select></td>' +
        '<td><input type="number" value="' + (z.value||0) + '" step="0.001" onchange="updateZaehler(\'' + z.id + '\',\'value\',+this.value)" style="width:100px;text-align:right"/></td>' +
        '<td><select onchange="updateZaehlerEinheit(\'' + z.id + '\',this.value)" style="width:90px">' + einheitOpts + '</select>' +
        (z.einheitCustom ? '<input type="text" value="' + z.einheitCustom + '" onchange="updateZaehler(\'' + z.id + '\',\'einheitCustom\',this.value)" style="width:80px;margin-left:4px" placeholder="Einheit…"/>' : '') +
        '</td>' +
        '<td class="amount ' + (diff !== null ? (diff >= 0 ? 'positive' : 'negative') : '') + '">' +
        (diff !== null ? (diff >= 0 ? '+' : '') + fmt(diff) + ' ' + einheit : '–') + '</td>' +
        '<td><input type="text" value="' + (z.note||'') + '" onchange="updateZaehler(\'' + z.id + '\',\'note\',this.value)" placeholder="Notiz…"/></td>' +
        '<td><button class="btn-icon danger" onclick="deleteZaehler(\'' + z.id + '\')">×</button></td>' +
        '</tr>';
    }).join('');

    // Schnell-Eingabezeile am Ende der Tabelle (neuen Stand eintragen ohne hochzuscrollen)
    const zTypeKey = type.replace(/[^a-zA-Z0-9]/g, '_');
    const zLastEinheit = rows[rows.length-1]?.einheit || (type === 'Strom' ? 'kWh' : 'm³');
    const addRowHtml =
      '<tr class="zaehler-add-row" style="background:var(--surface)">' +
      '<td><input type="date" id="zadd_date_' + zTypeKey + '" value="' + today() + '" style="width:135px"/></td>' +
      '<td><input type="time" id="zadd_time_' + zTypeKey + '" value="' + nowTime() + '" style="width:95px"/></td>' +
      '<td style="color:var(--muted);font-size:11px;font-weight:600">Neuer Stand</td>' +
      '<td><input type="number" id="zadd_val_' + zTypeKey + '" step="0.001" placeholder="Wert…" style="width:100px;text-align:right" ' +
        'onkeydown="if(event.key===\'Enter\'){document.getElementById(\'zaddbtn_' + zTypeKey + '\').click();}"/></td>' +
      '<td style="color:var(--muted);font-size:11px">' + zLastEinheit + '</td>' +
      '<td></td>' +
      '<td><input type="text" id="zadd_note_' + zTypeKey + '" placeholder="Notiz…" ' +
        'onkeydown="if(event.key===\'Enter\'){document.getElementById(\'zaddbtn_' + zTypeKey + '\').click();}"/></td>' +
      '<td><button id="zaddbtn_' + zTypeKey + '" class="btn-icon" style="color:#0f766e;font-weight:800;font-size:18px" ' +
        'data-ztype="' + encodeURIComponent(type) + '" data-zeinheit="' + encodeURIComponent(zLastEinheit) + '" data-zkey="' + zTypeKey + '" ' +
        'onclick="quickAddZaehler(this)" title="Zählerstand hinzufügen">+</button></td>' +
      '</tr>';
    // Monatliche Aufschlüsselung
    const monthly = zaehlerMonthlyBreakdown(rows);
    const monthKeys = Object.keys(monthly).sort();
    const einheit0 = rows[0]?.einheit || (type === 'Strom' ? 'kWh' : 'm³');
    const monthlyHtml = monthKeys.length ? 
      '<div style="padding:10px 14px;background:var(--surface);border-top:1px solid var(--border)">' +
        '<p style="font-size:10px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.05em;margin-bottom:8px">Verbrauch pro Monat (zeitanteilig)</p>' +
        '<div style="display:flex;flex-wrap:wrap;gap:8px">' +
        monthKeys.map(mk => '<span class="badge badge-muted" style="font-size:11px">' + monthLabel(mk) + ': <strong>' + fmt(monthly[mk]) + ' ' + einheit0 + '</strong></span>').join('') +
        '</div></div>' : '';
    return '<div class="card mb-2">' +
      '<div class="card-header"><h3>' + (typeIcons[type]||'📊') + ' ' + type + '</h3>' +
      '<span class="badge badge-muted">' + rows.length + ' Einträge</span></div>' +
      (rows.length >= 2 ? '<div style="padding:14px 14px 4px"><div style="height:160px;position:relative"><canvas id="zChart_' + type.replace(/[^a-zA-Z0-9]/g,'_') + '"></canvas></div></div>' : '') +
      '<div class="table-wrap"><table>' +
      '<thead><tr><th>Datum</th><th>Uhrzeit</th><th>Typ</th><th>Zählerstand</th><th>Einheit</th><th>Verbrauch</th><th>Notiz</th><th></th></tr></thead>' +
      '<tbody>' + rowsHtml + addRowHtml + '</tbody></table></div>' + monthlyHtml + '</div>';
  }).join('');

  const yearsAvail = (typeof listYears==='function' ? listYears() : []).filter(y => y !== getSelectedYear());
  const ctrlBar =
    '<div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-bottom:14px;padding:10px 14px;background:var(--surface);border:1px solid var(--border);border-radius:10px">' +
      '<span style="font-size:12px;font-weight:700;color:var(--muted)">Grafik:</span>' +
      '<div style="display:inline-flex;border:1px solid var(--border);border-radius:8px;overflow:hidden">' +
        '<button class="btn btn-sm ' + (zChartOpts.mode==='stand'?'btn-primary':'btn-ghost') + '" onclick="zSetMode(\'stand\')" style="border-radius:0">📈 Zählerstand</button>' +
        '<button class="btn btn-sm ' + (zChartOpts.mode==='verbrauch'?'btn-primary':'btn-ghost') + '" onclick="zSetMode(\'verbrauch\')" style="border-radius:0">📊 Verbrauch</button>' +
      '</div>' +
      (yearsAvail.length ?
        '<button class="btn btn-ghost btn-sm" onclick="zToggleYearPicker()">📅 Vorjahre' + (zChartOpts.years.length?' ('+zChartOpts.years.length+')':'') + '</button>' : '') +
    '</div>' +
    (zChartOpts.showYearPicker && yearsAvail.length ?
      '<div style="margin:-8px 0 14px;padding:12px 14px;background:var(--surface);border:1px solid var(--border);border-radius:10px">' +
        '<div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-bottom:10px">' +
          '<span style="font-size:12px;color:var(--muted)">Zusätzlich anzeigen:</span>' +
          yearsAvail.map(y => '<label style="display:inline-flex;align-items:center;gap:5px;font-size:13px;cursor:pointer"><input type="checkbox" ' + (zChartOpts.years.includes(y)?'checked':'') + ' onchange="zToggleYear(\'' + y + '\')" style="width:16px;height:16px;accent-color:var(--accent)"/>' + y + '</label>').join('') +
        '</div>' +
        (zChartOpts.years.length ?
          '<div style="display:flex;gap:10px;align-items:center">' +
            '<span style="font-size:12px;color:var(--muted)">Darstellung:</span>' +
            '<label style="display:inline-flex;align-items:center;gap:5px;font-size:13px;cursor:pointer"><input type="radio" name="zym" ' + (zChartOpts.yearMode==='durchgehend'?'checked':'') + ' onchange="zSetYearMode(\'durchgehend\')" style="accent-color:var(--accent)"/> durchgehend</label>' +
            '<label style="display:inline-flex;align-items:center;gap:5px;font-size:13px;cursor:pointer"><input type="radio" name="zym" ' + (zChartOpts.yearMode==='vergleich'?'checked':'') + ' onchange="zSetYearMode(\'vergleich\')" style="accent-color:var(--accent)"/> Jahre vergleichen</label>' +
          '</div>' : '') +
      '</div>' : '');

  return '<div>' +
    '<div style="display:flex;justify-content:flex-end;margin-bottom:14px">' +
    '<button class="btn btn-primary" onclick="openZaehlerModal()" ${lockAttr()}>+ Zählerstand</button></div>' +
    (Object.keys(byType).length ? (ctrlBar + typeHtml) :
      '<div class="empty-state"><div class="empty-icon">⚡</div><p>Noch keine Zählerstände erfasst.</p></div>') +
    '</div>';
}

function updateZaehlerModalEinheit() {
  const EINH_MAP = {
    'Strom':            ['kWh','Wh','MWh'],
    'Warmwasser':       ['m³','Liter / L'],
    'Kaltwasser':       ['m³','Liter / L'],
    'Wasser allgemein': ['m³','Liter / L'],
    'Gas':              ['m³','kWh'],
    'Heizung / Wärme':  ['kWh','MWh'],
    'Sonstiges':        ['kWh','Wh','MWh','Liter / L','m³','ml','kg','g','Stück','Sonstiges'],
  };
  const DEF_MAP = {
    'Strom':'kWh','Warmwasser':'m³','Kaltwasser':'m³','Wasser allgemein':'m³',
    'Gas':'m³','Heizung / Wärme':'kWh','Sonstiges':'kWh'
  };
  const type = document.getElementById('zm_type')?.value || 'Strom';
  const einheitSel = document.getElementById('zm_einheit');
  const customLabel = document.getElementById('zm_type_custom_label');
  if (customLabel) customLabel.classList.toggle('hidden', type !== 'Sonstiges');
  if (!einheitSel) return;
  const einheiten = EINH_MAP[type] || EINH_MAP['Sonstiges'];
  const defaultE = DEF_MAP[type] || einheiten[0];
  einheitSel.innerHTML = einheiten.map(e => '<option value="' + e + '">' + e + '</option>').join('');
  einheitSel.value = defaultE;
  onZmEinheitChange();
}
function onZmEinheitChange() {
  const val = document.getElementById('zm_einheit')?.value;
  const cl  = document.getElementById('zm_einheit_custom_label');
  if (cl) cl.classList.toggle('hidden', val !== 'Sonstiges');
}
function openZaehlerModal() {
  if (!requireUnlocked()) return;
  const modal = document.getElementById('zaehlerModal');
  if (!modal) return;
  document.getElementById('zm_date').value  = today();
  const zmTime = document.getElementById('zm_time'); if (zmTime) zmTime.value = nowTime();
  document.getElementById('zm_type').value  = 'Strom';
  document.getElementById('zm_value').value = '';
  document.getElementById('zm_note').value  = '';
  updateZaehlerModalEinheit();
  ['zm_type_custom_label','zm_einheit_custom_label'].forEach(id => {
    const el2 = document.getElementById(id);
    if (el2) el2.classList.add('hidden');
  });
  modal.classList.remove('hidden');
  setTimeout(() => document.getElementById('zm_value').focus(), 100);
}
function closeZaehlerModal() {
  const modal = document.getElementById('zaehlerModal');
  if (modal) modal.classList.add('hidden');
}
function saveZaehlerModal() {
  if (!requireUnlocked()) return;
  const type    = document.getElementById('zm_type').value;
  const typeCustom = document.getElementById('zm_type_custom')?.value || '';
  const einheit = document.getElementById('zm_einheit').value;
  const einheitCustom = document.getElementById('zm_einheit_custom')?.value || '';
  const value   = +(document.getElementById('zm_value').value) || 0;
  const date    = document.getElementById('zm_date').value;
  const time    = document.getElementById('zm_time')?.value || nowTime();
  const note    = document.getElementById('zm_note').value;
  if (!value) { uiAlert('Bitte Zählerstand eingeben.'); return; }
  state.zaehler.push({
    id: uid(), date, time, value, note,
    type:    type    === 'Sonstiges' ? typeCustom    || 'Sonstiges' : type,
    einheit: einheit === 'Sonstiges' ? einheitCustom || 'Sonstiges' : einheit,
  });
  saveData(); closeZaehlerModal(); renderPage();
}
// ── Zähler-Grafik: Optionen (global für alle Zählertypen) ───────────────────
const zChartOpts = {
  mode: 'stand',        // 'stand' = Zählerstand (Linie), 'verbrauch' = Verbrauch (Balken)
  years: [],            // zusätzlich anzuzeigende Jahre (neben dem gewählten)
  yearMode: 'durchgehend', // 'durchgehend' = eine Linie über alle Jahre, 'vergleich' = Jahre übereinander
  showYearPicker: false,
};
function zSetMode(m) { zChartOpts.mode = m; renderPage(); }
function zSetYearMode(m) { zChartOpts.yearMode = m; renderPage(); }
function zToggleYearPicker() { zChartOpts.showYearPicker = !zChartOpts.showYearPicker; renderPage(); }
function zToggleYear(y) {
  y = String(y);
  const i = zChartOpts.years.indexOf(y);
  if (i >= 0) zChartOpts.years.splice(i, 1); else zChartOpts.years.push(y);
  renderPage();
}

function renderZaehlerCharts() {
  if (typeof Chart === 'undefined') return;
  const css = getComputedStyle(document.documentElement);
  const accent  = (css.getPropertyValue('--accent') || '#0EA5E9').trim();
  const accent2 = (css.getPropertyValue('--accent2') || accent).trim();
  const textCol = (css.getPropertyValue('--muted') || '#94A3B8').trim();
  const gridCol = (css.getPropertyValue('--border') || '#334155').trim();
  const green   = (css.getPropertyValue('--green') || '#22C55E').trim();
  // Farbpalette für mehrere Jahre (Vergleichsmodus)
  const yearColors = [accent, '#22D3EE', '#a78bfa', '#f59e0b', '#f472b6', '#4ade80'];

  const curYear = getSelectedYear();
  const selectedYears = [curYear, ...zChartOpts.years.filter(y => y !== curYear)].sort();

  // Zählerstände je Jahr laden: { jahr: [ {date,value,einheit,type}, ... ] }
  function zaehlerOfYear(y) {
    try { return (getYearData(y).zaehler || []); } catch { return []; }
  }

  // Alle im aktuellen Jahr vorkommenden Typen (damit für jeden ein Chart existiert)
  const typesNow = {};
  zaehlerOfYear(curYear).forEach(z => { typesNow[z.type || 'Strom'] = true; });

  Object.keys(typesNow).forEach(type => {
    const id = 'zChart_' + type.replace(/[^a-zA-Z0-9]/g,'_');
    const ctx = document.getElementById(id);
    if (!ctx) return;

    // Pro Jahr die Reihen dieses Typs sammeln, chronologisch
    const perYear = {};
    selectedYears.forEach(y => {
      const rows = zaehlerOfYear(y).filter(z => (z.type||'Strom') === type)
        .sort((a,b)=>(a.date||'').localeCompare(b.date||''));
      if (rows.length) perYear[y] = rows;
    });
    const anyRows = Object.values(perYear).flat();
    if (anyRows.length < 2) return;
    const einheit = anyRows[0]?.einheit || '';

    let config;
    const isVerbrauch = zChartOpts.mode === 'verbrauch';

    if (zChartOpts.yearMode === 'vergleich' && selectedYears.length > 1) {
      // Jahre übereinander: X = Monat (1–12), ein Datensatz je Jahr
      const monthLabels = ['Jan','Feb','Mär','Apr','Mai','Jun','Jul','Aug','Sep','Okt','Nov','Dez'];
      const datasets = Object.keys(perYear).map((y, idx) => {
        const rows = perYear[y];
        // Wert je Monat (letzter Stand im Monat) bzw. Verbrauch je Monat
        const monthVal = new Array(12).fill(null);
        if (isVerbrauch) {
          for (let i = 1; i < rows.length; i++) {
            const m = parseInt((rows[i].date||'').split('-')[1],10) - 1;
            if (m>=0 && m<12) monthVal[m] = (monthVal[m]||0) + (rows[i].value - rows[i-1].value);
          }
        } else {
          rows.forEach(z => { const m = parseInt((z.date||'').split('-')[1],10)-1; if (m>=0&&m<12) monthVal[m] = z.value; });
        }
        const col = yearColors[idx % yearColors.length];
        return {
          label: y,
          data: monthVal,
          borderColor: col,
          backgroundColor: isVerbrauch ? col + 'cc' : col + '22',
          borderWidth: 2, pointRadius: isVerbrauch ? 0 : 3,
          tension: 0.25, fill: !isVerbrauch, spanGaps: true,
        };
      });
      config = { type: isVerbrauch ? 'bar' : 'line', data: { labels: monthLabels, datasets } };
    } else {
      // Durchgehend: alle Jahre hintereinander, X = Datum
      const rows = selectedYears.flatMap(y => perYear[y] || [])
        .sort((a,b)=>(a.date||'').localeCompare(b.date||''));
      const labels = rows.map(z => { const p=(z.date||'').split('-'); return p.length===3?(p[2]+'.'+p[1]+'.'+p[0].slice(2)):z.date; });
      if (isVerbrauch) {
        // Verbrauch = Differenz zum Vorwert (Balken), erster Punkt entfällt
        const vals = [], vlabels = [];
        for (let i = 1; i < rows.length; i++) { vals.push(rows[i].value - rows[i-1].value); vlabels.push(labels[i]); }
        config = { type: 'bar', data: { labels: vlabels, datasets: [{
          label: 'Verbrauch' + (einheit?' ('+einheit+')':''), data: vals,
          backgroundColor: accent + 'cc', borderColor: accent, borderWidth: 1,
        }]}};
      } else {
        config = { type: 'line', data: { labels, datasets: [{
          label: 'Zählerstand' + (einheit?' ('+einheit+')':''), data: rows.map(z=>z.value||0),
          borderColor: accent, backgroundColor: accent + '22', borderWidth: 2,
          pointBackgroundColor: accent2, pointRadius: 3, tension: 0.25, fill: true,
        }]}};
      }
    }

    config.options = {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { display: true, labels: { color: textCol, font: { size: 11, family: 'Inter' }, boxWidth: 12 } },
        tooltip: { callbacks: { label: (c) => ' ' + (c.dataset.label ? c.dataset.label + ': ' : '') + fmt(c.parsed.y) + (einheit ? ' ' + einheit : '') } }
      },
      scales: {
        x: { ticks: { color: textCol, font: { size: 10 } }, grid: { color: gridCol + '55' } },
        y: { ticks: { color: textCol, font: { size: 10 } }, grid: { color: gridCol + '55' } }
      }
    };

    try { chartInstances['z_' + id] = new Chart(ctx, config); }
    catch (e) { console.error('Zähler-Chart:', e); }
  });
}

function updateZaehlerEinheit(id, val) {
  const z = state.zaehler.find(x=>String(x.id) === String(id));
  if (z) { z.einheit = val; saveData(); renderPage(); }
}
function addZaehler(){
  if (!requireUnlocked()) return; openZaehlerModal(); }

function updateZaehler(id,f,v){
  if (!requireUnlocked()) return;const z=state.zaehler.find(x=>String(x.id) === String(id));if(z){z[f]=v;saveData();}}
function deleteZaehler(id){
  if (!requireUnlocked()) return; if(moveToTrash('zaehler', id, 'Zählerstand')) { renderPage(); showToast('In Papierkorb verschoben','info'); } }
function quickAddZaehler(btn){
  if (!requireUnlocked()) return;
  const type    = decodeURIComponent(btn.dataset.ztype || '');
  const einheit = decodeURIComponent(btn.dataset.zeinheit || '');
  const key     = btn.dataset.zkey;
  const dateEl  = document.getElementById('zadd_date_' + key);
  const timeEl  = document.getElementById('zadd_time_' + key);
  const valEl   = document.getElementById('zadd_val_'  + key);
  const noteEl  = document.getElementById('zadd_note_' + key);
  const value   = +(valEl && valEl.value) || 0;
  if (!value) { showToast('Bitte Zählerstand eingeben','error'); if (valEl) valEl.focus(); return; }
  state.zaehler.push({
    id: uid(),
    date: (dateEl && dateEl.value) || today(),
    time: (timeEl && timeEl.value) || nowTime(),
    value,
    note: (noteEl && noteEl.value) || '',
    type,
    einheit,
  });
  saveData(); renderPage(); showToast('Zählerstand hinzugefügt');
}

// ── PAGE: PDF IMPORT ──────────────────────────────────────────────────────

let _toastTimer = null;
// ── CUSTOM CONFIRM MODAL ──────────────────────────────────────────────
// Replaces native confirm()/uiAlert() with theme-styled modals
let _modalResolvers = [];

function uiConfirm(opts) {
  return new Promise((resolve) => {
    const o = typeof opts === 'string' ? { message: opts } : (opts || {});
    const title    = o.title    || 'Bestätigung';
    const message  = o.message  || '';
    const details  = o.details  || [];  // array of strings to list
    const extraHtml = o.html   || '';   // optionaler HTML-Block unter der Nachricht
    const okLabel  = o.okLabel  || 'OK';
    const cancelLabel = o.cancelLabel || 'Abbrechen';
    const danger   = !!o.danger;
    const icon     = o.icon || (danger ? '⚠' : '?');

    let detailsHtml = '';
    if (details.length) {
      detailsHtml = '<ul style="margin:10px 0 0 0;padding:0 0 0 20px;font-size:13px;color:var(--text)">' +
        details.map(d => '<li style="margin-bottom:4px">' + d + '</li>').join('') + '</ul>';
    }

    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.7);z-index:99999;display:flex;align-items:center;justify-content:center;padding:20px;backdrop-filter:blur(4px)';
    overlay.innerHTML =
      '<div style="background:var(--surface);color:var(--text);border:1px solid var(--border);border-radius:12px;padding:0;max-width:480px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.5);animation:fadeIn .15s ease-out">' +
        '<div style="padding:18px 22px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:12px">' +
          '<div style="font-size:28px;line-height:1">' + icon + '</div>' +
          '<h3 style="margin:0;font-size:16px;font-weight:600;color:var(--text)">' + title + '</h3>' +
        '</div>' +
        '<div style="padding:18px 22px;font-size:14px;line-height:1.5;color:var(--text)">' +
          message + detailsHtml + (extraHtml ? '<div style="margin-top:12px">' + extraHtml + '</div>' : '') +
        '</div>' +
        '<div style="padding:14px 22px;border-top:1px solid var(--border);display:flex;justify-content:flex-end;gap:8px;background:var(--surface-2);border-radius:0 0 12px 12px">' +
          '<button class="btn btn-ghost" data-ui-action="cancel">' + cancelLabel + '</button>' +
          '<button class="' + (danger ? 'btn-danger-solid' : 'btn btn-primary') + '" data-ui-action="ok">' + okLabel + '</button>' +
        '</div>' +
      '</div>';

    document.body.appendChild(overlay);

    function cleanup(result) {
      overlay.removeEventListener('keydown', keyHandler);
      document.removeEventListener('keydown', keyHandler);
      overlay.remove();
      resolve(result);
    }
    function keyHandler(e) {
      if (e.key === 'Escape') { e.preventDefault(); cleanup(false); }
      else if (e.key === 'Enter') { e.preventDefault(); cleanup(true); }
    }
    overlay.querySelector('[data-ui-action="ok"]').addEventListener('click', () => cleanup(true));
    overlay.querySelector('[data-ui-action="cancel"]').addEventListener('click', () => cleanup(false));
    document.addEventListener('keydown', keyHandler);
    // Auto-focus OK button
    setTimeout(() => overlay.querySelector('[data-ui-action="ok"]')?.focus(), 50);
  });
}

function uiAlert(opts) {
  const o = typeof opts === 'string' ? { message: opts } : (opts || {});
  o.cancelLabel = '';  // no cancel
  return new Promise((resolve) => {
    const title   = o.title   || 'Hinweis';
    const message = o.message || '';
    const icon    = o.icon || 'ℹ';
    const okLabel = o.okLabel || 'OK';

    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML =
      '<div class="modal" style="max-width:440px;padding:0;animation:fadeIn .15s ease-out" onclick="event.stopPropagation()">' +
        '<div style="padding:18px 22px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:12px">' +
          '<div style="font-size:28px;line-height:1">' + icon + '</div>' +
          '<h3 style="margin:0;font-size:16px;font-weight:600;color:var(--text)">' + title + '</h3>' +
        '</div>' +
        '<div style="padding:18px 22px;font-size:14px;line-height:1.5;color:var(--text)">' + message + '</div>' +
        '<div style="padding:14px 22px;border-top:1px solid var(--border);display:flex;justify-content:flex-end;background:var(--surface);border-radius:0 0 14px 14px">' +
          '<button class="btn btn-primary" data-ui-action="ok">' + okLabel + '</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(overlay);
    function cleanup() { document.removeEventListener('keydown', kh); overlay.remove(); resolve(); }
    function kh(e) { if (e.key === 'Escape' || e.key === 'Enter') { e.preventDefault(); cleanup(); } }
    overlay.querySelector('[data-ui-action="ok"]').addEventListener('click', cleanup);
    document.addEventListener('keydown', kh);
    setTimeout(() => overlay.querySelector('[data-ui-action="ok"]')?.focus(), 50);
  });
}

// ── UPDATE-MANAGER ──────────────────────────────────────────────────────────
let _updateProgressBound = false;
async function openUpdateManager() {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.id = '_updateModal';
  overlay.innerHTML =
    '<div class="modal" style="max-width:460px;padding:0;animation:fadeIn .15s ease-out" onclick="event.stopPropagation()">' +
      '<div style="padding:18px 22px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:12px">' +
        '<div style="font-size:26px;line-height:1">🔄</div>' +
        '<h3 style="margin:0;font-size:16px;font-weight:600;color:var(--text)">Update-Manager</h3>' +
      '</div>' +
      '<div style="padding:20px 22px" id="_updateBody">' +
        '<div id="_updateStatus" style="font-size:14px;color:var(--text);margin-bottom:14px">Bereit, nach Updates zu suchen.</div>' +
        '<div id="_updateBarWrap" style="height:12px;border-radius:7px;background:var(--surface-2);overflow:hidden;display:none;margin-bottom:8px">' +
          '<div id="_updateBar" style="height:100%;width:0%;border-radius:7px;background:linear-gradient(90deg,var(--accent),var(--green));transition:width .3s ease"></div>' +
        '</div>' +
        '<div id="_updatePct" style="font-size:12px;color:var(--muted);text-align:right;display:none">0%</div>' +
      '</div>' +
      '<div style="padding:14px 22px;border-top:1px solid var(--border);display:flex;justify-content:flex-end;gap:8px;background:var(--surface);border-radius:0 0 14px 14px">' +
        '<button class="btn btn-ghost" id="_updateClose">Schließen</button>' +
        '<button class="btn btn-primary" id="_updateCheck">Nach Updates suchen</button>' +
      '</div>' +
    '</div>';
  document.body.appendChild(overlay);

  const statusEl = overlay.querySelector('#_updateStatus');
  const barWrap  = overlay.querySelector('#_updateBarWrap');
  const bar      = overlay.querySelector('#_updateBar');
  const pctEl    = overlay.querySelector('#_updatePct');
  const checkBtn = overlay.querySelector('#_updateCheck');

  function close() { overlay.remove(); }
  overlay.querySelector('#_updateClose').addEventListener('click', close);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });

  // Fortschritts-Events aus dem Main-Prozess (nur einmal binden)
  if (window.EA && window.EA.onUpdateProgress && !_updateProgressBound) {
    _updateProgressBound = true;
    window.EA.onUpdateProgress((d) => {
      const wrap = document.getElementById('_updateBarWrap');
      const b = document.getElementById('_updateBar');
      const p = document.getElementById('_updatePct');
      const s = document.getElementById('_updateStatus');
      if (wrap) wrap.style.display = 'block';
      if (p) p.style.display = 'block';
      if (b) b.style.width = (d.percent||0) + '%';
      if (p) p.textContent = (d.percent||0) + '%';
      if (s) s.textContent = 'Update wird heruntergeladen…';
    });
  }
  if (window.EA && window.EA.onUpdateAvailable) {
    window.EA.onUpdateAvailable((d) => {
      const s = document.getElementById('_updateStatus');
      if (s) s.textContent = 'Neue Version ' + (d.version||'') + ' gefunden – wird geladen…';
    });
  }

  checkBtn.addEventListener('click', async () => {
    checkBtn.disabled = true;

    // Optional: Backup vor dem Update
    if (state.config && state.config.autoBackupBeforeUpdate) {
      statusEl.textContent = 'Erstelle Sicherung vor dem Update…';
      try {
        if (window.EA && window.EA.writeBackup && state.config.backupPath) {
          await window.EA.writeBackup(state.config.backupPath, JSON.stringify(state, null, 2));
          statusEl.textContent = '✓ Backup erstellt. Suche nach Updates…';
        } else {
          // Kein Backup-Ordner → als Datei-Download sichern
          exportBackup();
          statusEl.textContent = '✓ Backup heruntergeladen. Suche nach Updates…';
        }
      } catch (e) {
        statusEl.textContent = '⚠ Backup fehlgeschlagen, suche trotzdem…';
      }
    } else {
      statusEl.textContent = 'Suche nach Updates…';
    }

    // Update-Check über Main-Prozess
    if (!window.EA || !window.EA.checkForUpdates) {
      statusEl.textContent = 'Update-Funktion nur in der installierten App verfügbar (nicht im Entwicklungsmodus).';
      checkBtn.disabled = false;
      return;
    }
    try {
      const r = await window.EA.checkForUpdates();
      if (r && r.ok && r.version) {
        statusEl.textContent = 'Version ' + r.version + ' verfügbar – wird im Hintergrund geladen. Du wirst gefragt, sobald sie bereit ist.';
        barWrap.style.display = 'block';
        pctEl.style.display = 'block';
      } else if (r && r.reason === 'dev') {
        statusEl.textContent = 'Kein Update-Check im Entwicklungsmodus (npm start). In der installierten App aktiv.';
        checkBtn.disabled = false;
      } else {
        statusEl.textContent = '✓ Du hast bereits die neueste Version.';
        checkBtn.disabled = false;
      }
    } catch (e) {
      statusEl.textContent = 'Fehler bei der Update-Suche: ' + (e.message || e);
      checkBtn.disabled = false;
    }
  });

  setTimeout(() => checkBtn?.focus(), 50);
}

// Theme-styled prompt: gibt eingegebenen Text zurück, oder null bei Abbruch.
function uiPrompt(opts) {  const o = typeof opts === 'string' ? { message: opts } : (opts || {});
  return new Promise((resolve) => {
    const title    = o.title    || 'Eingabe';
    const message  = o.message  || '';
    const icon     = o.icon     || '✏️';
    const okLabel  = o.okLabel  || 'OK';
    const cancelLabel = o.cancelLabel || 'Abbrechen';
    const initial  = o.value != null ? String(o.value) : '';
    const placeholder = o.placeholder || '';
    const inputType = o.type || 'text';

    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML =
      '<div class="modal" style="max-width:440px;padding:0;animation:fadeIn .15s ease-out" onclick="event.stopPropagation()">' +
        '<div style="padding:18px 22px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:12px">' +
          '<div style="font-size:28px;line-height:1">' + icon + '</div>' +
          '<h3 style="margin:0;font-size:16px;font-weight:600;color:var(--text)">' + title + '</h3>' +
        '</div>' +
        '<div style="padding:18px 22px;font-size:14px;line-height:1.5;color:var(--text)">' +
          (message ? '<p style="margin:0 0 12px">' + message + '</p>' : '') +
          '<input type="' + inputType + '" id="_uiPromptInput" value="' + initial.replace(/"/g,'&quot;') + '" placeholder="' + placeholder.replace(/"/g,'&quot;') + '" style="width:100%;padding:9px 11px;border:1px solid var(--border);border-radius:8px;background:var(--surface-2);color:var(--text);font-size:14px" />' +
        '</div>' +
        '<div style="padding:14px 22px;border-top:1px solid var(--border);display:flex;justify-content:flex-end;gap:8px;background:var(--surface);border-radius:0 0 14px 14px">' +
          '<button class="btn btn-ghost" data-ui-action="cancel">' + cancelLabel + '</button>' +
          '<button class="btn btn-primary" data-ui-action="ok">' + okLabel + '</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(overlay);
    const input = overlay.querySelector('#_uiPromptInput');
    function cleanup(val) { document.removeEventListener('keydown', kh); overlay.remove(); resolve(val); }
    function ok() { cleanup(input.value); }
    function cancel() { cleanup(null); }
    function kh(e) {
      if (e.key === 'Escape') { e.preventDefault(); cancel(); }
      else if (e.key === 'Enter') { e.preventDefault(); ok(); }
    }
    overlay.querySelector('[data-ui-action="ok"]').addEventListener('click', ok);
    overlay.querySelector('[data-ui-action="cancel"]').addEventListener('click', cancel);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) cancel(); });
    document.addEventListener('keydown', kh);
    setTimeout(() => { input?.focus(); input?.select(); }, 50);
  });
}

function showToast(msg, type) {
  const toast = document.getElementById('appToast');
  if (!toast) return;
  // Only change text and color - no layout-affecting properties
  toast.textContent = (type !== 'error' && type !== 'info' ? '✓  ' : '') + msg;
  toast.style.background = type === 'error' ? '#dc2626' : type === 'info' ? '#334155' : '#0f766e';
  toast.style.color = '#fff';
  toast.style.opacity = '1';
  toast.style.transform = 'translateY(0)';
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(10px)';
  }, 2000);
}

// Vorschau der erkannten Buchungen – erst nach Bestätigung werden sie
// übernommen. Verhindert, dass ein Fehlparse still in die Daten läuft.
function importVorschauHtml() {
  const v = state._importVorschau;
  if (!v || !v.buchungen || !v.buchungen.length) return '';
  const b = v.buchungen;
  const gewaehlt = b.filter(x => x.uebernehmen);
  const summe = gewaehlt.reduce((s, x) => s + (+x.amount || 0), 0);
  const zeilen = b.map(x => {
    const cl = classify(x.desc, x.amount);
    const kat = cl ? cl.cat : 'wird übersprungen (Umbuchung)';
    return '<tr style="opacity:' + (x.uebernehmen ? '1' : '.45') + '">' +
      '<td style="width:34px"><input type="checkbox" ' + (x.uebernehmen ? 'checked' : '') +
        ' onchange="importVorschauUmschalten(\'' + x.id + '\')" style="width:16px;height:16px;accent-color:var(--accent)"/></td>' +
      '<td class="muted" style="white-space:nowrap">' + escapeHtml(x.date) + '</td>' +
      '<td>' + escapeHtml(x.desc) + '</td>' +
      '<td style="font-size:12px;color:var(--muted)">' + escapeHtml(kat) + '</td>' +
      '<td class="amount ' + (x.amount < 0 ? 'negative' : 'positive') + '" style="text-align:right;white-space:nowrap">' +
        fmtEur(x.amount) + '</td>' +
    '</tr>';
  }).join('');
  return '<div class="card mb-2" style="border-color:color-mix(in srgb,var(--accent) 40%,var(--border))">' +
    '<div class="card-header">' +
      '<h3>Vorschau – bitte prüfen</h3>' +
      '<div style="display:flex;gap:8px;align-items:center">' +
        '<span class="badge badge-muted">' + gewaehlt.length + ' von ' + b.length + ' ausgewählt</span>' +
        '<strong style="font-size:13px">' + fmtEur(summe) + '</strong>' +
      '</div>' +
    '</div>' +
    '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">' +
      '<button class="btn btn-ghost btn-sm" onclick="importVorschauAlle(\'an\')">Alle auswählen</button>' +
      '<button class="btn btn-ghost btn-sm" onclick="importVorschauAlle(\'aus\')">Keine</button>' +
      '<span style="flex:1"></span>' +
      '<button class="btn btn-ghost btn-sm" onclick="importVorschauVerwerfen()">Verwerfen</button>' +
      '<button class="btn btn-primary btn-sm" onclick="importVorschauUebernehmen()">Übernehmen</button>' +
    '</div>' +
    '<div class="table-wrap" style="max-height:420px;overflow:auto"><table>' +
      '<thead><tr><th></th><th>Datum</th><th>Beschreibung</th><th>Kategorie</th>' +
      '<th style="text-align:right">Betrag</th></tr></thead>' +
      '<tbody>' + zeilen + '</tbody></table></div>' +
    '<div style="font-size:11px;color:var(--muted);margin-top:10px">' +
      'Negative Beträge werden zu Ausgaben, positive zu Einnahmen. Umbuchungen ' +
      'zwischen eigenen Konten werden automatisch übersprungen.' +
    '</div>' +
  '</div>';
}

function importPage() {
  const imports = (state.imports || []).sort((a,b) => (b.month||'').localeCompare(a.month||''));

  // Group by month
  const byMonth = {};
  imports.forEach(imp => {
    const m = imp.month || 'Unbekannt';
    if (!byMonth[m]) byMonth[m] = [];
    byMonth[m].push(imp);
  });

  const monthsHtml = Object.keys(byMonth).sort((a,b) => b.localeCompare(a)).map(month => `
    <div style="margin-bottom:16px">
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px">
        <span class="badge badge-blue">${monthLabel(month)}</span>
        <span style="font-size:12px;color:var(--muted)">${byMonth[month].length} Dokument${byMonth[month].length>1?'e':''}</span>
      </div>
      <div style="display:flex;flex-direction:column;gap:6px">
        ${byMonth[month].map(imp => `
          <div style="display:flex;align-items:center;gap:10px;background:var(--surface);border:1px solid var(--line);border-radius:8px;padding:10px 14px">
            <span style="font-size:20px">📄</span>
            <div style="flex:1;min-width:0">
              <div style="font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${imp.filename}</div>
              <div style="font-size:11px;color:var(--muted)">Importiert am ${imp.date} · ${imp.count} Buchungen</div>
            </div>
            <button class="btn-icon danger" onclick="deleteImport('${imp.id}')" title="Import löschen">×</button>
          </div>`).join('')}
      </div>
    </div>`).join('');

  return `${lockBanner()}
    <div>
    <div class="card mb-2">
      <div class="card-header"><h3>Kontoauszug importieren</h3></div>
      <label class="field" style="max-width:340px;margin-bottom:12px">Zielkonto für diesen Import
        <select id="import_zielkonto">${getKonten().map(k => '<option value="'+k.id+'"'+(k.id===defaultKontoId()?' selected':'')+'>'+(k.name||'Konto')+(k.cashflow?' (Cashflow)':' (Reserve)')+'</option>').join('')}</select>
        <span style="font-size:11px;color:var(--muted)">Alle Buchungen aus dem importierten Auszug werden diesem Konto zugeordnet. Für ING und Trade also getrennt importieren.</span>
      </label>
      <div class="dropzone" id="importDrop" onclick="triggerImport()">
        <div class="drop-icon">📄</div>
        <h3>PDF, CSV oder TXT hier ablegen</h3>
        <p>ING, Sparkasse, Volksbank – textbasierte Kontoauszüge werden automatisch erkannt und dem richtigen Monat zugewiesen</p>
        <button class="btn btn-secondary" style="margin-top:14px" onclick="event.stopPropagation();triggerImport()">Dateien auswählen</button>
      </div>
      <div id="importLog" style="margin-top:12px;font-size:13px;color:var(--muted)"></div>
    </div>

    ${importVorschauHtml()}

    <div class="card">
      <div class="card-header">
        <h3>Importierte Dokumente</h3>
        <span class="badge badge-muted">${imports.length} Gesamt</span>
      </div>
      ${imports.length ? monthsHtml : '<div class="empty-state"><div class="empty-icon">📂</div><p>Noch keine Dokumente importiert.</p></div>'}
    </div>
  </div>`;
}

async function deleteImport(id) {
  if (!await uiConfirm({ message: 'Diesen Import-Eintrag löschen? (Die importierten Buchungen bleiben erhalten)', title: 'Import-Eintrag löschen', icon: '🗑' })) return;
  state.imports = (state.imports||[]).filter(i => String(i.id) !== String(id));
  saveData();
  renderPage();
}

async function triggerImport() {
  if (!window.EA) return;
  const files = await window.EA.openFiles();
  if (!files || !files.length) return;
  if (el('importLog')) el('importLog').textContent = 'Lese Dateien…';
  const gefunden = [];
  const dateien = [];
  for (const f of files) {
    try {
      const res = await window.EA.readFile(f.path);
      let text = '';
      if (res.type === 'base64') {
        if (typeof pdfjsLib === 'undefined') {
          if (el('importLog')) el('importLog').textContent = 'PDF.js nicht geladen (Internetverbindung prüfen)';
          continue;
        }
        const buf = Uint8Array.from(atob(res.data), c => c.charCodeAt(0));
        const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
        for (let i = 1; i <= pdf.numPages; i++) {
          const page = await pdf.getPage(i);
          const ct = await page.getTextContent();
          text += pdfSeiteZuZeilen(ct).join('\n') + '\n';
        }
      } else { text = res.data; }
      const treffer = buchungenAusText(text);
      treffer.forEach(t => { t.datei = f.name; });
      gefunden.push(...treffer);
      dateien.push({ name: f.name, size: f.size, count: treffer.length });
      if (el('importLog')) el('importLog').textContent = f.name + ': ' + treffer.length + ' Buchungen erkannt';
    } catch (e) {
      if (el('importLog')) el('importLog').textContent = 'Fehler bei ' + f.name + ': ' + e.message;
    }
  }
  if (!gefunden.length) {
    if (el('importLog')) el('importLog').textContent = 'Keine Buchungen erkannt. Prüfe, ob es sich um einen Textbasierten Kontoauszug handelt (kein Scan).';
    return;
  }
  // Vorschau statt direktem Schreiben – nichts landet ungeprüft in den Daten.
  state._importVorschau = { buchungen: gefunden, dateien };
  if (el('importLog')) el('importLog').textContent = gefunden.length + ' Buchungen erkannt – bitte prüfen und übernehmen.';
  renderPage();
}

function importVorschauUmschalten(id) {
  const v = state._importVorschau;
  if (!v) return;
  const b = v.buchungen.find(x => String(x.id) === String(id));
  if (b) { b.uebernehmen = !b.uebernehmen; renderPage(); }
}
function importVorschauAlle(anAus) {
  const v = state._importVorschau;
  if (!v) return;
  v.buchungen.forEach(b => { b.uebernehmen = (anAus === 'an'); });
  renderPage();
}
function importVorschauVerwerfen() {
  delete state._importVorschau;
  if (el('importLog')) el('importLog').textContent = 'Import verworfen.';
  renderPage();
}
async function importVorschauUebernehmen() {
  const v = state._importVorschau;
  if (!v) return;
  const zielkonto = document.getElementById('import_zielkonto')?.value || defaultKontoId();
  const gewaehlt = v.buchungen.filter(b => b.uebernehmen);
  if (!gewaehlt.length) { showToast('Keine Buchung ausgewählt', 'info'); return; }
  const ok = await uiConfirm({
    title: 'Buchungen übernehmen', icon: '📥',
    message: gewaehlt.length + ' von ' + v.buchungen.length + ' Buchungen übernehmen?',
    details: ['Zielkonto: ' + ((kontoById(zielkonto) || {}).name || '—'),
              'Bereits vorhandene Buchungen werden nicht erkannt – doppelte Importe bitte vermeiden.'],
    okLabel: 'Übernehmen', cancelLabel: 'Abbrechen',
  });
  if (!ok) return;
  const count = uebernehmeBuchungen(gewaehlt, zielkonto);
  if (!state.imports) state.imports = [];
  const zk = kontoById(zielkonto);
  (v.dateien || []).forEach(d => {
    state.imports.push({
      id: uid(), filename: d.name, month: currentMonth, date: today(),
      count: count, size: d.size, kontoName: zk ? zk.name : '',
    });
  });
  delete state._importVorschau;
  saveData(); updateBadges(); renderPage();
  showToast(count + ' Buchungen importiert', 'info');
}

// Baut aus den Textfragmenten einer PDF-Seite echte Zeilen. PDF.js liefert
// die Fragmente einzeln mit Position; ein simples join(' ') würde die ganze
// Seite zu EINER Zeile machen und der zeilenweise Parser fände dann nur die
// letzte Buchung. Deshalb wird über die Y-Koordinate gruppiert.
function pdfSeiteZuZeilen(textContent) {
  const frag = (textContent.items || [])
    .filter(it => it && typeof it.str === 'string' && it.str.trim() !== '')
    .map(it => ({
      x: it.transform ? it.transform[4] : 0,
      y: it.transform ? it.transform[5] : 0,
      s: it.str,
    }));
  if (!frag.length) return [];
  // Nach Y gruppieren (2pt Toleranz, da Zeichen einer Zeile leicht versetzt sind)
  const zeilen = [];
  frag.sort((a, b) => (b.y - a.y) || (a.x - b.x));
  frag.forEach(f => {
    const z = zeilen.find(z => Math.abs(z.y - f.y) <= 2);
    if (z) z.teile.push(f);
    else zeilen.push({ y: f.y, teile: [f] });
  });
  return zeilen.map(z =>
    z.teile.sort((a, b) => a.x - b.x)
      .map(t => t.s).join(' ')
      .replace(/\s{2,}/g, ' ').trim()
  ).filter(Boolean);
}

function parseAndImport(text, zielkonto) {
  const treffer = buchungenAusText(text);
  return uebernehmeBuchungen(treffer, zielkonto);
}

// ── Zeile → Buchung ────────────────────────────────────────────────────────
// Erkennt die gängigen Kontoauszug-Formate:
//   05.07.2026 REWE -52,30
//   05.07.2026 06.07.2026 REWE 52,30 S        (Valuta + Soll/Haben)
//   05.07.26  REWE 52,30 EUR
//   05.07.2026 REWE -52,30 1.234,56           (Saldo am Ende → wird ignoriert)
const RE_DATUM = /\b(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})\b/g;
const RE_BETRAG = /(-|\+)?\s?(\d{1,3}(?:\.\d{3})+|\d+),(\d{2})\s*(EUR|€)?\s*(S|H|Soll|Haben)?/gi;

function jahrVoll(j) {
  const n = +j;
  return j.length === 4 ? n : (n >= 70 ? 1900 + n : 2000 + n);
}
function buchungenAusText(text) {
  const out = [];
  String(text || '').split('\n').forEach(roh => {
    const line = roh.replace(/\s{2,}/g, ' ').trim();
    if (!line || line.length < 8) return;
    // Kopf-/Fußzeilen überspringen
    if (/^(kontoauszug|seite|iban|bic|blz|kontonummer|saldo|übertrag|uebertrag|summe|alter kontostand|neuer kontostand)/i.test(line)) return;

    RE_DATUM.lastIndex = 0;
    const daten = [...line.matchAll(RE_DATUM)];
    if (!daten.length) return;
    const d = daten[0];                       // erstes Datum = Buchungstag
    const jahr = jahrVoll(d[3]);
    const mon = String(+d[2]).padStart(2, '0');
    const tag = String(+d[1]).padStart(2, '0');
    if (+d[2] < 1 || +d[2] > 12 || +d[1] < 1 || +d[1] > 31) return;

    RE_BETRAG.lastIndex = 0;
    const betraege = [...line.matchAll(RE_BETRAG)].map(m => {
      const wert = parseFloat((m[2] + '.' + m[3]).replace(/\.(?=\d{3}\b)/g, ''));
      const zahl = parseFloat(m[2].replace(/\./g, '') + '.' + m[3]);
      let v = zahl;
      if (m[1] === '-') v = -v;
      const kz = (m[5] || '').toUpperCase();
      if (kz === 'S' || kz === 'SOLL') v = -Math.abs(v);
      if (kz === 'H' || kz === 'HABEN') v = Math.abs(v);
      return { wert: v, roh: m[0], index: m.index, hatKz: !!kz || m[1] === '-' || m[1] === '+' };
    }).filter(b => isFinite(b.wert));
    if (!betraege.length) return;

    // Bei mehreren Beträgen ist der letzte meist der laufende Saldo.
    // Als Buchungsbetrag gilt dann der vorletzte – ein Saldo trägt nie ein
    // Soll/Haben-Kennzeichen oder Vorzeichen, ein Buchungsbetrag oft schon.
    let gewaehlt = betraege[betraege.length - 1];
    if (betraege.length > 1) {
      const mitKz = betraege.filter(b => b.hatKz);
      gewaehlt = mitKz.length ? mitKz[mitKz.length - 1] : betraege[betraege.length - 2];
    }
    const amount = gewaehlt.wert;
    if (!isFinite(amount) || Math.abs(amount) < 0.01) return;

    // Beschreibung: alle Datums- und Betragsfundstellen entfernen
    let desc = line;
    daten.forEach(m => { desc = desc.replace(m[0], ' '); });
    betraege.forEach(b => { desc = desc.replace(b.roh, ' '); });
    desc = desc.replace(/\b(EUR|€|S|H)\b/gi, ' ')
               .replace(/\s{2,}/g, ' ').trim().slice(0, 80);
    if (!desc || desc.length < 2) return;

    out.push({
      id: uid(),
      date: jahr + '-' + mon + '-' + tag,
      month: jahr + '-' + mon,
      desc, amount,
      uebernehmen: true,
    });
  });
  return out;
}

function uebernehmeBuchungen(liste, zielkonto) {
  const kontoId = zielkonto || defaultKontoId();
  let count = 0;
  (liste || []).forEach(b => {
    if (!b || b.uebernehmen === false) return;
    const cl = classify(b.desc, b.amount);
    if (!cl) return;                        // Umbuchungen überspringen
    currentMonth = b.month;
    if (b.amount < 0 && ['Einkauf Lebensmittel','Einkauf Haushalt'].includes(cl.cat)) {
      state.einkaeufe.push({ id: uid(), month: b.month, date: b.date, store: b.desc, amount: Math.abs(b.amount) });
    } else if (b.amount < 0) {
      state.ausgaben.push({ id: uid(), month: b.month, date: b.date, desc: b.desc, category: cl.cat, amount: Math.abs(b.amount), kontoId });
    } else if (cl.income) {
      const type = cl.cat === 'Gehalt' ? 'Gehalt' : cl.cat === 'Verkauf' ? 'Verkauf' : 'Sonstiges';
      state.einnahmen.push({ id: uid(), month: b.month, date: b.date, source: b.desc, type, amount: b.amount, bar: false, kontoId });
    } else return;
    count++;
  });
  return count;
}

// ── QUICK ADD ─────────────────────────────────────────────────────────────
function openQuickAdd(forceTab) {
  if (!requireUnlocked()) return;
  const modal = el('quickAddModal');
  if (!modal) return;
  el('qa_date').value = today();
  el('qa_month').value = currentMonth;
  // Jeder Aufruf beginnt leer – sonst bucht man den letzten Eintrag leicht doppelt
  ['qa_amount', 'qa_desc'].forEach(id => { el(id).value = ''; el(id).style.borderColor = ''; });
  el('qa_date').style.borderColor = '';
  modal.classList.remove('hidden');
  // Auto-select tab based on current page
  const tabMap = {
    einkaeufe: 'einkauf',
    ausgaben: 'ausgabe',
    einnahmen: 'einnahme',
  };
  const autoTab = forceTab || tabMap[currentPage] || 'ausgabe';
  switchQuickTab(autoTab);
  setTimeout(() => { const a = el('qa_amount'); if(a) a.focus(); }, 100);
}

function closeQuickAdd() {
  const modal = el('quickAddModal');
  if (modal) { modal.classList.add('hidden'); }
}

function switchQuickTab(type) {
  quickAddType = type;
  // Remove supermarkt grid if switching away
  const oldGrid = document.getElementById('sm_grid');
  if (oldGrid) oldGrid.remove();
  // Reset category label column
  const catSel0 = el('qa_category');
  if (catSel0) {
    const catLabel0 = catSel0.closest('label') || catSel0.parentElement;
    if (catLabel0) catLabel0.style.gridColumn = '';
  }
  document.querySelectorAll('.tab-btn').forEach((b,i) => b.classList.toggle('active', ['ausgabe','einkauf','einnahme','verkauf'][i] === type));

  const catSel = el('qa_category');
  if (type === 'ausgabe') {
    catSel.innerHTML = EXPENSE_CATS.map(c => `<option value="${c}">${c}</option>`).join('');
  } else if (type === 'einkauf') {
    catSel.innerHTML = EINKAUF_CATS.map(c => `<option value="${c}">${c}</option>`).join('');
  } else if (type === 'einnahme') {
    catSel.innerHTML = INCOME_TYPES.map(c => `<option value="${c}">${c}</option>`).join('');
  } else {
    const verkaufCats = [...VERKAUF_CATS_DEFAULT];
    const seen = new Set(verkaufCats.map(c => c.toLowerCase()));
    getCustomCats('einnahme').forEach(c => { if (!seen.has(c.toLowerCase())) verkaufCats.push(c); });
    catSel.innerHTML = verkaufCats.map(c => `<option value="${c}">${c}</option>`).join('');
  }

  el('qa_desc').placeholder = {
    ausgabe: 'Beschreibung…',
    einkauf: 'Optional: eigene Notiz zum Einkauf',
    einnahme: 'Quelle / Beschreibung…',
    verkauf: 'Was wurde verkauft?',
  }[type];
  // Show label change for einkauf
  const catLabel = document.querySelector('.field label, label.field');
  const catFieldEl = el('qa_category').closest('label') || el('qa_category').parentElement;
  if (type === 'einkauf') {
    const existing = document.getElementById('qa_cat_label');
    if (!existing && catFieldEl) {
      const span = document.createElement('span');
      span.textContent = 'SUPERMARKT / HÄNDLER';
    }
  }

  // Update category label for einkauf
  const catLabelEl = document.getElementById('qa_cat_label_text');
  if (catLabelEl) catLabelEl.textContent = type === 'einkauf' ? 'SUPERMARKT / HÄNDLER' : 'KATEGORIE';

  // Show/hide wiederkehrend option for einnahme
  const extraFields = el('qa_extra_fields');
  if (extraFields) {
    if (type === 'einnahme' || type === 'verkauf') {
      extraFields.innerHTML = '<label class="field" style="grid-column:1/-1">Häufigkeit' +
        '<select id="qa_freq" onchange="toggleWiederkehrendOptions()">' +
        '<option value="einmalig">💰 Einmalig – kommt nur einmal vor</option>' +
        '<option value="wiederkehrend">🔁 Wiederkehrend – kommt regelmäßig</option>' +
        '</select></label>' +
        '<div id="qa_wiederkehrend_opts" style="display:none;grid-column:1/-1">' +
        '<label class="field">Gültig ab <input type="month" id="qa_w_start" style="width:150px"/></label>' +
        '<label class="field">Gültig bis (leer = unbegrenzt) <input type="month" id="qa_w_end" placeholder="Kein Ende" /></label>' +
        '</div>';
      // Set default start month
      setTimeout(() => {
        const s = document.getElementById('qa_w_start');
        if (s) s.value = el('qa_month').value || currentMonth;
      }, 50);
    } else {
      extraFields.innerHTML = '';
    }
  }
  // Positionen-Bereich zurücksetzen (nur Ausgabe/Einkauf zeigen ihn)
  qaPositions = [];
  if (typeof qaRenderPositions === 'function') qaRenderPositions();
}


// ── DUPLIKATERKENNUNG ───────────────────────────────────────────────────────
function checkDuplicate(collection, entry) {
  const arr = state[collection] || [];
  const descField = { einkaeufe:'store', ausgaben:'desc', einnahmen:'source', sparen:'note' }[collection];
  if (!descField) return null;
  return arr.find(x => {
    if (x.id === entry.id) return false;
    const sameAmount = Math.abs((+x.amount||0) - (+entry.amount||0)) < 0.005;
    const sameDate = (x.date||'') === (entry.date||'');
    const d1 = (x[descField]||'').toLowerCase().trim();
    const d2 = (entry[descField]||'').toLowerCase().trim();
    const sameDesc = d1 && d2 && d1 === d2;
    return sameAmount && sameDate && sameDesc;
  }) || null;
}

async function saveQuickAdd(andClose) {
  // Default to closing - safer behavior
  if (andClose === undefined) andClose = true;

  const saveBtn = document.getElementById('qa_save_btn');
  if (saveBtn && saveBtn.disabled) return; // prevent double-click
  if (saveBtn) saveBtn.disabled = true;

  try {
    const dateEl   = el('qa_date');
    const amountEl = el('qa_amount');
    const descEl   = el('qa_desc');
    const catEl    = el('qa_category');
    const monthEl  = el('qa_month');

    if (!dateEl || !amountEl || !descEl) {
      console.error('saveQuickAdd: required fields missing');
      uiAlert('Fehler: Formularfelder nicht gefunden.');
      return;
    }

    const date   = dateEl.value;
    const amount = Math.abs(parseFloat(amountEl.value) || 0);
    const desc   = (descEl.value || '').trim();
    const cat    = catEl ? catEl.value : '';
    const month  = monthEl ? monthEl.value : (date||'').slice(0,7);

    // Validation
    let valid = true;
    descEl.style.borderColor = '';
    amountEl.style.borderColor = '';
    dateEl.style.borderColor = '';
    if (!desc) { descEl.style.borderColor = 'var(--red)'; valid = false; }
    if (!amount) { amountEl.style.borderColor = 'var(--red)'; valid = false; }
    if (!date) { dateEl.style.borderColor = 'var(--red)'; valid = false; }
    if (!valid) {
      uiAlert('Bitte alle Pflichtfelder ausfüllen (Datum, Beschreibung, Betrag).');
      return;
    }

    const freq = document.getElementById('qa_freq');
    const isWiederkehrend = freq && freq.value === 'wiederkehrend';

    // Duplicate check
    const dupCollMap = { einkauf:'einkaeufe', ausgabe:'ausgaben', einnahme:'einnahmen', verkauf:'einnahmen' };
    const dupColl = dupCollMap[quickAddType];
    if (dupColl && !isWiederkehrend) {
      const descField = { einkaeufe:'store', ausgaben:'desc', einnahmen:'source' }[dupColl];
      const probe = { date, amount }; probe[descField] = desc;
      const dup = checkDuplicate(dupColl, probe);
      if (dup) {
        if (!await uiConfirm({ title: 'Möglicher Doppel-Eintrag', icon: '⚠',
          message: 'Möglicherweise ist dieser Eintrag bereits vorhanden:<br><br>' +
          (dup[descField]||'') + ' – ' + fmtEur(dup.amount) + ' am ' + (dup.date||'') +
          '<br><br>Trotzdem speichern?', okLabel: 'Trotzdem speichern', cancelLabel: 'Abbrechen' })) return;
      }
    }

    // Ensure collections exist
    state.einkaeufe = state.einkaeufe || [];
    state.ausgaben  = state.ausgaben  || [];
    state.einnahmen = state.einnahmen || [];
    state.regelEinnahmen = state.regelEinnahmen || [];

    // Save to correct collection
    let saved = null;
    if (quickAddType === 'einkauf') {
      saved = { id: uid(), month, date, store: desc, amount };
      state.einkaeufe.push(saved);
    } else if (quickAddType === 'ausgabe') {
      saved = { id: uid(), month, date, desc, category: cat || 'Sonstiges', amount, kontoId: defaultKontoId() };
      if (amount >= 100) { saved._kontoGefragt = true; _pendingAusgabeAsk = saved; }
      state.ausgaben.push(saved);
    } else if (quickAddType === 'einnahme' || quickAddType === 'verkauf') {
      if (isWiederkehrend) {
        const startM = (document.getElementById('qa_w_start') || {}).value || month;
        const endM   = (document.getElementById('qa_w_end')   || {}).value || '';
        saved = { id: uid(), source: desc, amount, type: cat||'Sonstiges', startMonth: startM, endMonth: endM, note: '' };
        state.regelEinnahmen.push(saved);
      } else {
        saved = { id: uid(), month, date, source: desc, type: quickAddType === 'verkauf' ? 'Verkauf' : (cat||'Sonstiges'), amount, bar: false, kontoId: defaultKontoId() };
        state.einnahmen.push(saved);
        _pendingBarAsk = saved;//MARKqa
      }
    } else {
      console.error('saveQuickAdd: unknown quickAddType', quickAddType);
      uiAlert('Fehler: Unbekannter Buchungstyp.');
      return;
    }

    // Positionen aus dem Modal übernehmen (nur Ausgabe/Einkauf)
    if ((quickAddType === 'ausgabe' || quickAddType === 'einkauf') && saved && qaPositions.length) {
      const posClean = qaPositions.map(p => ({ desc: (p.desc||'').trim(), amount: +p.amount||0 }))
                                  .filter(p => p.desc || p.amount);
      if (posClean.length) {
        saved.positionen = posClean;
        saved.amount = Math.round(posClean.reduce((s,p) => s + p.amount, 0) * 100) / 100;
      }
    }

    if (month !== currentMonth) { currentMonth = month; buildMonthSelector(); }
    // Bar/Konto-Abfrage für gerade erstellte Einnahme (nach Render)
    if (_pendingBarAsk) { const _p = _pendingBarAsk; _pendingBarAsk = null; setTimeout(() => askEinnahmeKonto(_p), 50); }
    if (_pendingAusgabeAsk) { const _pa = _pendingAusgabeAsk; _pendingAusgabeAsk = null; setTimeout(() => askAusgabeKonto(_pa), 60); }
    saveData();
    updateBadges();
    renderPage();

    if (!andClose) {
      // Speichern & Weiter: keep modal open, clear fields
      qaPositions = []; qaRenderPositions();
      amountEl.value = '';
      descEl.value = '';
      setTimeout(() => descEl.focus(), 50);
      showToast('Gespeichert · weiter geht\'s');
    } else {
      // Speichern: close modal
      closeQuickAdd();
      showToast('Eintrag gespeichert');
    }
  } catch(err) {
    console.error('saveQuickAdd error:', err);
    uiAlert('Eintrag konnte nicht gespeichert werden: ' + err.message);
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
}

function saveQuickAddClose() { saveQuickAdd(true); } // legacy compat

// ── Positionen direkt im Quick-Add-Modal (nur Ausgabe & Einkauf) ────────────
let qaPositions = [];
function qaPosSum() { return qaPositions.reduce((s,p) => s + (+p.amount||0), 0); }
function qaSyncAmount() {
  const a = el('qa_amount'); if (!a) return;
  if (qaPositions.length) { a.value = qaPosSum().toFixed(2); a.readOnly = true; a.style.opacity = '.7'; a.title = 'Ergibt sich aus der Summe der Positionen'; }
  else { a.readOnly = false; a.style.opacity = ''; a.title = ''; }
}
function qaRenderPositions() {
  const box = el('qa_pos_section'); if (!box) return;
  if (quickAddType !== 'ausgabe' && quickAddType !== 'einkauf') { box.innerHTML = ''; qaPositions = []; qaSyncAmount(); return; }
  if (!qaPositions.length) {
    box.innerHTML = '<button type="button" class="btn btn-ghost btn-sm" onclick="qaAddPosition()">⊞ In Positionen aufteilen</button>';
    qaSyncAmount(); return;
  }
  const rows = qaPositions.map((p, idx) =>
    '<div style="display:flex;gap:6px;align-items:center;margin-bottom:6px">' +
    '<input type="text" value="' + (p.desc||'').replace(/"/g,'&quot;') + '" oninput="qaUpdatePosition(' + idx + ',\'desc\',this.value)" placeholder="Position…" style="flex:1"/>' +
    '<input type="number" step="0.01" value="' + (+p.amount||0) + '" oninput="qaUpdatePosition(' + idx + ',\'amount\',+this.value)" placeholder="0,00" style="width:100px;text-align:right"/>' +
    '<span style="color:var(--muted);font-size:12px">' + currencySymbol() + '</span>' +
    '<button type="button" class="btn-icon danger" onclick="qaDeletePosition(' + idx + ')" title="Position entfernen">×</button>' +
    '</div>').join('');
  box.innerHTML =
    '<div style="border:1px solid var(--border);border-radius:8px;padding:10px 12px;background:var(--surface)">' +
      '<div style="font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.05em;margin-bottom:8px">Positionen</div>' +
      rows +
      '<div style="display:flex;gap:10px;align-items:center;margin-top:6px;flex-wrap:wrap">' +
        '<button type="button" class="btn btn-ghost btn-sm" onclick="qaAddPosition()">+ Position</button>' +
        '<span style="font-size:12px;color:var(--muted)">Summe: <strong id="qa_pos_sum">' + fmtEur(qaPosSum()) + '</strong></span>' +
        '<button type="button" class="btn btn-ghost btn-sm" onclick="qaClearPositions()" style="margin-left:auto" title="Positionen entfernen">Zurücksetzen</button>' +
      '</div>' +
    '</div>';
  qaSyncAmount();
}
function qaAddPosition() {
  if (!qaPositions.length) {
    const cur = Math.abs(parseFloat((el('qa_amount')||{}).value) || 0);
    const d = ((el('qa_desc')||{}).value || '').trim();
    qaPositions.push({ desc: d || '', amount: cur || 0 });
  } else {
    qaPositions.push({ desc: '', amount: 0 });
  }
  qaRenderPositions();
}
function qaUpdatePosition(idx, field, val) {
  if (!qaPositions[idx]) return;
  qaPositions[idx][field] = val;
  if (field === 'amount') { const s = el('qa_pos_sum'); if (s) s.textContent = fmtEur(qaPosSum()); qaSyncAmount(); }
}
function qaDeletePosition(idx) { qaPositions.splice(idx, 1); qaRenderPositions(); }
function qaClearPositions() { qaPositions = []; qaRenderPositions(); }

// ── INIT ──────────────────────────────────────────────────────────────────
// ════════════════════════════════════════════════════════════════════════════
// JAHRESBERICHT / ZWISCHENSTAND ALS PDF
// ════════════════════════════════════════════════════════════════════════════
// Mehrseitig im Design der App. Seite 1: Übersicht + Monatstabelle,
// Seite 2: Konten, Kategorien, Sparen/Depot, Seite 3: Zähler + PV.
const PDF_FARBEN = {
  akzent:'#0EA5E9', akzent2:'#0891b2', dunkel:'#0F172A', text:'#1e293b',
  grau:'#64748b', linie:'#e2e8f0', flaeche:'#f8fafc',
  gruen:'#059669', rot:'#dc2626',
};

function pdfKpi(label, wert, farbe) {
  return '<div class="kpi"><div class="kpi-label">' + label + '</div>' +
    '<div class="kpi-val"' + (farbe ? ' style="color:' + farbe + '"' : '') + '>' + wert + '</div></div>';
}
function pdfTabelle(kopf, zeilen, opt) {
  const o = opt || {};
  if (!zeilen.length) return '<p class="leer">' + (o.leer || 'Keine Daten erfasst.') + '</p>';
  return '<table><thead><tr>' +
    kopf.map((h,i) => '<th' + (i>0 ? ' class="r"' : '') + '>' + h + '</th>').join('') +
    '</tr></thead><tbody>' + zeilen.join('') + '</tbody></table>';
}

function buildJahresberichtHTML(year, userName, totals, rows, opt) {
  const o = opt || {};
  const istAbschluss = o.typ !== 'zwischenstand';
  const stichtag = new Date().toLocaleDateString('de-DE', { day:'2-digit', month:'long', year:'numeric' });
  const C = PDF_FARBEN;

  // ── Seite 1: Kennzahlen + Monatstabelle ─────────────────────────────────
  const einnahmenGes = totals.gehalt + totals.nj;
  const kpiBlock = [
    ['Einnahmen gesamt', fmtEur(einnahmenGes), C.gruen],
    ['Ausgaben gesamt', fmtEur(totals.ausg + totals.fix + totals.eink), C.rot],
    ['Cashflow gesamt', fmtEur(totals.cf), totals.cf >= 0 ? C.gruen : C.rot],
    ['Gehalt', fmtEur(totals.gehalt), null],
    ['Fixkosten', fmtEur(totals.fix), null],
    ['Einkäufe', fmtEur(totals.eink), null],
  ].map(x => pdfKpi(x[0], x[1], x[2])).join('');

  const monatsZeilen = rows.map(function(item, i) {
    const m = item.m, f = item.f, inc = item.inc;
    return '<tr' + (i % 2 ? ' class="alt"' : '') + '>' +
      '<td>' + monthLabel(m) + '</td>' +
      '<td class="r">' + fmtEur(inc.gehalt || 0) + '</td>' +
      '<td class="r">' + fmtEur(inc.nebenjob || 0) + '</td>' +
      '<td class="r">' + fmtEur(f.fixTotal) + '</td>' +
      '<td class="r">' + fmtEur(f.einkTotal) + '</td>' +
      '<td class="r" style="color:' + C.rot + '">' + fmtEur(f.ausgTotal) + '</td>' +
      '<td class="r b" style="color:' + (f.cashflow >= 0 ? C.gruen : C.rot) + '">' + fmtEur(f.cashflow) + '</td>' +
    '</tr>';
  }).join('') +
  '<tr class="sum">' +
    '<td>Gesamt ' + year + '</td>' +
    '<td class="r">' + fmtEur(totals.gehalt) + '</td>' +
    '<td class="r">' + fmtEur(totals.nj) + '</td>' +
    '<td class="r">' + fmtEur(totals.fix) + '</td>' +
    '<td class="r">' + fmtEur(totals.eink) + '</td>' +
    '<td class="r" style="color:' + C.rot + '">' + fmtEur(totals.ausg) + '</td>' +
    '<td class="r" style="color:' + (totals.cf >= 0 ? C.gruen : C.rot) + '">' + fmtEur(totals.cf) + '</td>' +
  '</tr>';

  // ── Seite 2: Konten ─────────────────────────────────────────────────────
  let kontenZeilen = [];
  try {
    kontenZeilen = getKonten().map(function(k, i) {
      return '<tr' + (i % 2 ? ' class="alt"' : '') + '>' +
        '<td>' + escapeHtml(k.name || 'Konto') + '</td>' +
        '<td>' + (k.cashflow ? 'Cashflow' : 'Reserve') + '</td>' +
        '<td class="r">' + fmtEur(+k.start || 0) + '</td>' +
        '<td class="r b">' + fmtEur(kontoSaldo(k.id)) + '</td>' +
      '</tr>';
    });
  } catch (e) { console.error('PDF Konten:', e); }

  // ── Seite 2: Ausgaben nach Kategorie ────────────────────────────────────
  let katZeilen = [];
  try {
    const grp = {};
    (state.ausgaben || []).filter(a => !a._korrektur).forEach(a => {
      const k = a.category || 'Ohne Kategorie';
      grp[k] = (grp[k] || 0) + (+a.amount || 0);
    });
    (state.einkaeufe || []).forEach(e => {
      grp['Einkauf Lebensmittel'] = (grp['Einkauf Lebensmittel'] || 0) + (+e.amount || 0);
    });
    const ges = Object.values(grp).reduce((s, v) => s + v, 0) || 1;
    katZeilen = Object.keys(grp).sort((x, y) => grp[y] - grp[x]).map(function(k, i) {
      const anteil = (grp[k] / ges) * 100;
      return '<tr' + (i % 2 ? ' class="alt"' : '') + '>' +
        '<td>' + escapeHtml(k) + '</td>' +
        '<td class="r">' + fmtEur(grp[k]) + '</td>' +
        '<td class="r">' + anteil.toFixed(1).replace('.', ',') + ' %</td>' +
        '<td><div class="bar"><span style="width:' + Math.min(100, anteil) + '%"></span></div></td>' +
      '</tr>';
    });
  } catch (e) { console.error('PDF Kategorien:', e); }

  // ── Seite 2: Sparen & Depot ─────────────────────────────────────────────
  let sparZeilen = [];
  try {
    sparZeilen = (state.sparen || []).map(function(sp, i) {
      const kurs = (typeof getEtfKursInfo === 'function') ? getEtfKursInfo(sp) : null;
      const wert = (kurs && kurs.preis && sp.etf && sp.etf.anteile)
        ? kurs.preis * sp.etf.anteile : null;
      return '<tr' + (i % 2 ? ' class="alt"' : '') + '>' +
        '<td>' + escapeHtml(sp.name || sp.ziel || 'Sparposten') + '</td>' +
        '<td class="r">' + fmtEur(+sp.betrag || +sp.amount || 0) + '</td>' +
        '<td class="r">' + (wert !== null ? fmtEur(wert) : '–') + '</td>' +
      '</tr>';
    });
  } catch (e) { console.error('PDF Sparen:', e); }

  // ── Seite 3: Zählerstände ───────────────────────────────────────────────
  let zaehlerBloecke = '';
  try {
    const items = [...(state.zaehler || [])].sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    const byType = {};
    items.forEach(z => { const t = z.type || 'Strom'; (byType[t] = byType[t] || []).push(z); });
    zaehlerBloecke = Object.keys(byType).map(function(typ) {
      const list = byType[typ];
      const erster = list[0], letzter = list[list.length - 1];
      const diff = (letzter && erster) ? (+letzter.value || 0) - (+erster.value || 0) : 0;
      const zeilen = list.map(function(z, i) {
        const vorher = i > 0 ? (+z.value || 0) - (+list[i-1].value || 0) : null;
        return '<tr' + (i % 2 ? ' class="alt"' : '') + '>' +
          '<td>' + escapeHtml(z.date || '–') + '</td>' +
          '<td class="r">' + fmt(+z.value || 0) + '</td>' +
          '<td class="r">' + (vorher !== null ? '+' + fmt(vorher) : '–') + '</td>' +
          '<td>' + escapeHtml(z.note || '') + '</td>' +
        '</tr>';
      });
      return '<h3>' + escapeHtml(typ) + '</h3>' +
        '<p class="hint">' + list.length + ' Ablesung' + (list.length === 1 ? '' : 'en') +
        (list.length > 1 ? ' · Verbrauch gesamt: <b>' + fmt(diff) + '</b>' : '') + '</p>' +
        pdfTabelle(['Datum', 'Zählerstand', 'Verbrauch', 'Notiz'], zeilen);
    }).join('');
  } catch (e) { console.error('PDF Zähler:', e); }

  // ── Seite 3: PV-Anlage ──────────────────────────────────────────────────
  let pvBlock = '';
  try {
    if (typeof pvAktiv === 'function' && pvAktiv() && typeof pvJahre === 'function') {
      const jahre = pvJahre();
      if (jahre.length) {
        const zeilen = jahre.map(function(j, i) {
          const su = pvJahresSumme(j);
          return '<tr' + (i % 2 ? ' class="alt"' : '') + '>' +
            '<td>' + j + '</td>' +
            '<td class="r">' + (su.produktion === null ? '–' : fmt(su.produktion)) + '</td>' +
            '<td class="r">' + (su.verbrauch === null ? '–' : fmt(su.verbrauch)) + '</td>' +
            '<td class="r">' + (su.bezug === null ? '–' : fmt(su.bezug)) + '</td>' +
            '<td class="r">' + (su.einspeisung === null ? '–' : fmt(su.einspeisung)) + '</td>' +
            '<td class="r b">' + (su.autarkie === null ? '–' : (su.autarkie*100).toFixed(1).replace('.', ',') + ' %') + '</td>' +
          '</tr>';
        });
        pvBlock = '<h3>PV-Anlage</h3>' +
          pdfTabelle(['Jahr','Produktion kWh','Verbrauch kWh','Bezug kWh','Einspeisung kWh','Ø Autarkie'], zeilen);
      }
    }
  } catch (e) { console.error('PDF PV:', e); }

  // ── Seite 3: Reisen / Spesen ────────────────────────────────────────────
  let spesenBlock = '';
  try {
    const sp = (state.spesen || []);
    if (sp.length) {
      const zeilen = sp.map(function(x, i) {
        return '<tr' + (i % 2 ? ' class="alt"' : '') + '>' +
          '<td>' + escapeHtml(x.dateFrom || '–') + '</td>' +
          '<td>' + escapeHtml(x.country || '–') + '</td>' +
          '<td>' + escapeHtml(x.customer || x.kunde || '') + '</td>' +
          '<td class="r">' + fmtEur(+x.allowance || 0) + '</td>' +
        '</tr>';
      });
      const ges = sp.reduce((s, x) => s + (+x.allowance || 0), 0);
      spesenBlock = '<h3>Geschäftsreisen</h3>' +
        '<p class="hint">' + sp.length + ' Reise' + (sp.length === 1 ? '' : 'n') +
        ' · Verpflegungspauschalen gesamt: <b>' + fmtEur(ges) + '</b></p>' +
        pdfTabelle(['Anreise','Land','Kunde','Pauschale'], zeilen);
    }
  } catch (e) { console.error('PDF Spesen:', e); }

  const titel = istAbschluss ? 'Jahresbericht ' + year : 'Zwischenstand ' + year;
  const untertitel = istAbschluss
    ? 'Abschluss des Jahres ' + year
    : 'Stand: ' + stichtag;

  return '<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><style>' +
    '@page{size:A4;margin:14mm 12mm}' +
    '*{box-sizing:border-box;margin:0;padding:0}' +
    'body{font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;font-size:9.5px;color:' + C.text + ';line-height:1.45}' +
    '.kopf{display:flex;align-items:flex-end;justify-content:space-between;' +
      'border-bottom:3px solid ' + C.akzent + ';padding-bottom:10px;margin-bottom:16px}' +
    'h1{font-size:22px;font-weight:800;color:' + C.dunkel + ';letter-spacing:-.3px}' +
    '.sub{color:' + C.grau + ';font-size:10px;margin-top:2px}' +
    '.marke{text-align:right;font-size:9px;color:' + C.grau + '}' +
    '.marke b{display:block;font-size:11px;color:' + C.akzent + '}' +
    'h2{font-size:13px;font-weight:700;color:' + C.dunkel + ';margin:18px 0 8px;' +
      'padding-left:8px;border-left:3px solid ' + C.akzent + '}' +
    'h3{font-size:11px;font-weight:700;color:' + C.dunkel + ';margin:14px 0 5px}' +
    '.hint{color:' + C.grau + ';font-size:9px;margin-bottom:6px}' +
    '.leer{color:' + C.grau + ';font-size:9px;font-style:italic;padding:6px 0}' +
    '.kpis{display:grid;grid-template-columns:repeat(3,1fr);gap:7px;margin-bottom:6px}' +
    '.kpi{background:' + C.flaeche + ';border:1px solid ' + C.linie + ';border-radius:7px;padding:9px 11px}' +
    '.kpi-label{font-size:8px;text-transform:uppercase;letter-spacing:.06em;color:' + C.grau + ';font-weight:700}' +
    '.kpi-val{font-size:14px;font-weight:800;margin-top:3px;color:' + C.dunkel + '}' +
    'table{width:100%;border-collapse:collapse;margin-bottom:4px}' +
    'th{background:' + C.dunkel + ';color:#fff;font-size:8px;text-transform:uppercase;' +
      'letter-spacing:.05em;padding:6px 7px;text-align:left;font-weight:700}' +
    'td{padding:5px 7px;border-bottom:1px solid ' + C.linie + '}' +
    'tr.alt td{background:' + C.flaeche + '}' +
    'tr.sum td{background:#e0f2fe;font-weight:800;border-top:2px solid ' + C.akzent + ';' +
      'border-bottom:none;padding:7px}' +
    '.r{text-align:right}.b{font-weight:700}' +
    '.bar{background:' + C.linie + ';border-radius:3px;height:7px;width:100%;overflow:hidden}' +
    '.bar span{display:block;height:100%;background:' + C.akzent + ';border-radius:3px}' +
    '.seite{page-break-before:always;padding-top:2mm}' +
    '.fuss{margin-top:14px;padding-top:8px;border-top:1px solid ' + C.linie + ';' +
      'color:' + C.grau + ';font-size:8px;display:flex;justify-content:space-between}' +
    '</style></head><body>' +

    // Seite 1
    '<div class="kopf"><div><h1>' + titel + '</h1>' +
      '<div class="sub">' + escapeHtml(userName) + ' · ' + untertitel + '</div></div>' +
      '<div class="marke"><b>Finanzverwaltung Pro</b>Erstellt am ' + stichtag + '</div></div>' +
    '<h2>Kennzahlen</h2><div class="kpis">' + kpiBlock + '</div>' +
    '<h2>Monatsübersicht</h2>' +
    '<table><thead><tr><th>Monat</th><th class="r">Gehalt</th><th class="r">Nebenjob</th>' +
      '<th class="r">Fixkosten</th><th class="r">Einkäufe</th><th class="r">Ausgaben</th>' +
      '<th class="r">Cashflow</th></tr></thead><tbody>' + monatsZeilen + '</tbody></table>' +
    '<div class="fuss"><span>Finanzverwaltung Pro · ' + escapeHtml(userName) + '</span><span>Seite 1</span></div>' +

    // Seite 2
    '<div class="seite">' +
      '<h2>Konten</h2>' +
      pdfTabelle(['Konto','Art','Startwert','Saldo'], kontenZeilen, { leer:'Keine Konten angelegt.' }) +
      '<h2>Ausgaben nach Kategorie</h2>' +
      pdfTabelle(['Kategorie','Betrag','Anteil',''], katZeilen, { leer:'Keine Ausgaben erfasst.' }) +
      (sparZeilen.length ? '<h2>Sparen &amp; Depot</h2>' +
        pdfTabelle(['Position','Sparbetrag','Aktueller Wert'], sparZeilen) : '') +
      '<div class="fuss"><span>Finanzverwaltung Pro · ' + escapeHtml(userName) + '</span><span>Seite 2</span></div>' +
    '</div>' +

    // Seite 3
    ((zaehlerBloecke || pvBlock || spesenBlock) ?
      '<div class="seite">' +
        '<h2>Zähler &amp; Verbrauch</h2>' +
        (zaehlerBloecke || '<p class="leer">Keine Zählerstände erfasst.</p>') +
        pvBlock + spesenBlock +
        '<div class="fuss"><span>Finanzverwaltung Pro · ' + escapeHtml(userName) + '</span><span>Seite 3</span></div>' +
      '</div>' : '') +

    '</body></html>';
}

// Sammelt die Kennzahlen für den Bericht.
function berichtDatenSammeln(year) {
  const rows = allMonths2026.map(m => ({ m, f: monthFinancials(m), inc: state.incomeByMonth[m] || {} }));
  const totals = rows.reduce((acc, r) => {
    acc.gehalt += r.inc.gehalt || 0; acc.nj += r.inc.nebenjob || 0;
    acc.fix += r.f.fixTotal; acc.eink += r.f.einkTotal;
    acc.ausg += r.f.ausgTotal; acc.cf += r.f.cashflow;
    return acc;
  }, { gehalt:0, nj:0, fix:0, eink:0, ausg:0, cf:0 });
  return { rows, totals };
}

// Nur PDF erzeugen, nichts abschließen.
async function zwischenstandPdf() {
  const year = getSelectedYear();
  const { rows, totals } = berichtDatenSammeln(year);
  const html = buildJahresberichtHTML(year, state.meta.userName || 'Nutzer', totals, rows, { typ:'zwischenstand' });
  if (window.EA && window.EA.printToPdf) {
    await window.EA.printToPdf({ html, filename: 'Zwischenstand_' + year + '.pdf' });
    showToast('Zwischenstand erstellt', 'info');
  } else {
    await uiAlert({ title:'Nicht verfügbar', icon:'⚠', message:'Der PDF-Export benötigt die Desktop-App.' });
  }
}

async function archiveYear() {
  const year = getSelectedYear();

  // Erst fragen, was gewünscht ist – ein Jahresabschluss ist etwas anderes
  // als ein Zwischenstand zum heutigen Tag.
  const abschluss = await uiConfirm({
    title: 'Bericht für ' + year, icon: '📄',
    message: 'Was möchtest du erstellen?',
    html:
      '<div style="display:flex;flex-direction:column;gap:10px;font-size:13px">' +
        '<div style="padding:11px 13px;border:1px solid var(--border);border-radius:9px;background:var(--surface-2)">' +
          '<div style="font-weight:700;margin-bottom:3px">📄 Zwischenstand</div>' +
          '<div style="color:var(--muted);font-size:12px">' +
            'PDF mit dem heutigen Stand – Kennzahlen, Konten, Kategorien, Zähler. ' +
            'Das Jahr bleibt offen, es wird nichts verändert.' +
          '</div>' +
        '</div>' +
        '<div style="padding:11px 13px;border:1px solid var(--border);border-radius:9px;background:var(--surface-2)">' +
          '<div style="font-weight:700;margin-bottom:3px">📦 Jahr abschließen</div>' +
          '<div style="color:var(--muted);font-size:12px">' +
            'Erstellt denselben Bericht als Jahresabschluss, sichert zusätzlich ein ' +
            'JSON-Backup und bietet danach an, das Folgejahr anzulegen.' +
          '</div>' +
        '</div>' +
      '</div>',
    okLabel: '📦 Jahr abschließen',
    cancelLabel: '📄 Nur Zwischenstand',
  });

  const { rows, totals } = berichtDatenSammeln(year);
  const userName = state.meta.userName || 'Nutzer';

  if (!abschluss) {
    // Abbrechen-Schaltfläche = Zwischenstand. Zusätzlich Escape abfangen:
    // uiConfirm liefert bei Escape ebenfalls false, deshalb hier noch einmal
    // kurz rückfragen, damit niemand ungewollt ein PDF erzeugt.
    const willPdf = await uiConfirm({
      title: 'Zwischenstand erstellen', icon: '📄',
      message: 'PDF mit dem heutigen Stand von ' + year + ' erstellen?',
      details: ['Es wird nichts abgeschlossen und nichts verändert.'],
      okLabel: 'PDF erstellen', cancelLabel: 'Abbrechen',
    });
    if (!willPdf) return;
    const html = buildJahresberichtHTML(year, userName, totals, rows, { typ:'zwischenstand' });
    if (window.EA && window.EA.printToPdf) {
      await window.EA.printToPdf({ html, filename: 'Zwischenstand_' + year + '.pdf' });
      showToast('Zwischenstand erstellt', 'info');
    } else {
      await uiAlert({ title:'Nicht verfügbar', icon:'⚠', message:'Der PDF-Export benötigt die Desktop-App.' });
    }
    return;
  }

  // ── Jahresabschluss ────────────────────────────────────────────────────
  const html = buildJahresberichtHTML(year, userName, totals, rows, { typ:'abschluss' });
  if (window.EA && window.EA.printToPdf) {
    await window.EA.printToPdf({ html, filename: 'Jahresbericht_' + year + '.pdf' });
  }

  // JSON-Backup: bevorzugt still in den Backup-Ordner, sonst Download
  let backupZiel = '';
  const json = JSON.stringify(state, null, 2);
  if (window.EA && window.EA.writeBackup && state.config && state.config.backupPath) {
    try {
      const r = await window.EA.writeBackup(state.config.backupPath, json);
      if (r && r.ok) backupZiel = state.config.backupPath;
    } catch {}
  }
  if (!backupZiel) {
    const blob = new Blob([json], { type:'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'Finanzverwaltung_' + year + '_Backup.json'; a.click();
    URL.revokeObjectURL(url);
  }

  // (KEIN Zurücksetzen der Daten – das alte Verhalten konnte im
  //  Mehrjahres-System zu Datenverlust führen.)
  const weiter = await uiConfirm({
    title: 'Jahr ' + year + ' archiviert', icon: '✅',
    message: 'Jahresbericht erstellt' +
      (backupZiel ? '<br>Backup gespeichert in:<br><b>' + escapeHtml(backupZiel) + '</b>'
                  : '<br>Backup als Download gespeichert') +
      '<br><br>Möchtest du jetzt das <b>nächste Jahr anlegen</b>? Dort kannst du per Häkchen ' +
      'Endsaldo, <b>Fixkosten</b>, wiederkehrende Einnahmen und Konten übernehmen.',
    okLabel: 'Neues Jahr anlegen', cancelLabel: 'Später' });
  if (weiter) createNewYear();
}

// ── ONBOARDING: Nutzungsbedingungen + Spotlight-Tour ────────────────────────
// ▼▼▼ NUTZUNGSBEDINGUNGEN ▼▼▼
// Unterstützt: Absätze (Leerzeile trennt), Aufzählung (Zeile beginnt mit "- "),
// Überschrift (Zeile beginnt mit "# ").
// Wird die Version erhöht, muss der Nutzer die Bedingungen erneut bestätigen.
const NUTZUNGSBEDINGUNGEN_VERSION = 2;
const NUTZUNGSBEDINGUNGEN = `# Willkommen bei Finanzverwaltung Pro
Bitte lies die folgenden Hinweise sorgfältig durch, bevor du die App nutzt.

# Zweck der App
Finanzverwaltung Pro dient der privaten Verwaltung und Übersicht deiner Finanzen. Die App unterstützt dich dabei, Einnahmen, Ausgaben, Budgets, Kontostände und finanzielle Entwicklungen besser nachzuvollziehen. Sie dient ausschließlich der persönlichen Orientierung.

# Keine Anlage-, Steuer- oder Rechtsberatung
Finanzverwaltung Pro stellt keine Anlageberatung, Steuerberatung, Rechtsberatung oder sonstige verbindliche Beratung dar. Alle Auswertungen, Übersichten, Budgets, Prognosen und Berechnungen basieren auf den von dir eingegebenen Daten und dienen ausschließlich der privaten Information. Sie stellen keine Empfehlung dar, bestimmte Finanzprodukte zu kaufen oder zu verkaufen, Verträge abzuschließen oder konkrete finanzielle Entscheidungen zu treffen.

# Keine Gewähr
Alle Berechnungen und Auswertungen erfolgen nach bestem Wissen, jedoch ohne Gewähr auf Richtigkeit, Vollständigkeit oder Aktualität. Die Verantwortung für die eingegebenen Daten sowie deren Nutzung liegt vollständig bei dir.

# Datenschutz und lokale Speicherung
Deine Daten werden lokal auf deinem Gerät gespeichert. Es erfolgt keine automatische Übertragung deiner Finanzdaten an Dritte, keine Cloud-Synchronisierung und keine serverseitige Verarbeitung durch Finanzverwaltung Pro. Bitte beachte, dass du selbst für den Schutz deines Geräts und deiner gespeicherten Daten verantwortlich bist.

# Datensicherung und Geräteschutz
Da deine Daten lokal gespeichert werden, bist du selbst für regelmäßige Sicherungen verantwortlich. Bitte erstelle bei Bedarf Backups und stelle sicher, dass dein Gerät ausreichend geschützt ist, zum Beispiel durch ein sicheres Benutzerkonto, Passwort, Virenschutz und regelmäßige Systemupdates.

# Import und Export von Daten
Sofern du Daten importierst oder exportierst, bist du selbst dafür verantwortlich, die Richtigkeit der Daten zu prüfen und exportierte Dateien sicher aufzubewahren.

# Verfügbarkeit und Änderungen
Es wird keine Garantie übernommen, dass die App jederzeit fehlerfrei, vollständig oder dauerhaft verfügbar ist. Funktionen können im Rahmen von Updates geändert, erweitert oder entfernt werden.

# Nutzung auf eigenes Risiko
Die Nutzung von Finanzverwaltung Pro erfolgt auf eigenes Risiko. Für finanzielle Entscheidungen, fehlerhafte Eingaben, unvollständige Daten, Datenverluste oder sonstige Schäden, die durch die Nutzung der App entstehen, wird keine Haftung übernommen.

Mit der Nutzung der App bestätigst du, dass du diese Hinweise gelesen und verstanden hast.

Stand: Juli 2026`;
// ▲▲▲ ENDE NUTZUNGSBEDINGUNGEN ▲▲▲

function termsToHtml(txt) {
  const esc = s => s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  const blocks = txt.split('\n');
  let html = '', inList = false;
  for (let line of blocks) {
    line = line.replace(/\r/g,'');
    const t = line.trim();
    if (/^-\s+/.test(t)) {
      if (!inList) { html += '<ul style="margin:6px 0 10px 18px;padding:0">'; inList = true; }
      html += '<li style="margin:4px 0">' + esc(t.replace(/^-\s+/,'')) + '</li>';
      continue;
    }
    if (inList) { html += '</ul>'; inList = false; }
    if (!t) continue;
    if (/^#\s/.test(t)) {
      html += '<div style="font-weight:700;font-size:15px;color:var(--text);margin:16px 0 6px">' + esc(t.replace(/^#\s/,'')) + '</div>';
    } else {
      html += '<p style="margin:6px 0;color:var(--muted-text);line-height:1.6">' + esc(t) + '</p>';
    }
  }
  if (inList) html += '</ul>';
  return html;
}

function showTermsModal(onAccept, viewOnly) {
  // viewOnly: nur ansehen (aus Einstellungen) – ändert den bestätigten Status NICHT.
  // Wird nichts übergeben, aber Bedingungen sind schon in aktueller Version akzeptiert,
  // automatisch als "nur ansehen" behandeln.
  if (viewOnly === undefined && typeof onAccept !== 'function') viewOnly = true;
  if (viewOnly === undefined && termsAcceptedCurrent() && typeof onAccept === 'function') {
    // aus Einstellungen mit leerem Callback -> ansehen
    viewOnly = true;
  }
  const overlay = document.createElement('div');
  overlay.id = 'termsOverlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:linear-gradient(135deg,var(--accent) 0%,#1a1916 100%);z-index:10000;display:flex;align-items:center;justify-content:center;padding:20px';
  const footer = viewOnly
    ? `<div style="padding:16px 26px;border-top:1px solid var(--border);background:var(--surface);display:flex;justify-content:flex-end">
         <button class="btn btn-primary" onclick="document.getElementById('termsOverlay')?.remove()" style="padding:12px 24px">Schließen</button>
       </div>`
    : `<div style="padding:16px 26px;border-top:1px solid var(--border);background:var(--surface)">
        <label id="termsCheckWrap" style="display:flex;align-items:center;gap:10px;font-size:13px;color:var(--muted-text);opacity:.5;cursor:not-allowed;margin-bottom:12px">
          <input type="checkbox" id="termsCheck" disabled style="width:18px;height:18px;accent-color:var(--accent)" />
          <span id="termsCheckLabel">Bitte scrolle bis zum Ende, um zu bestätigen</span>
        </label>
        <button id="termsAcceptBtn" disabled onclick="_acceptTerms()"
          style="width:100%;padding:14px;background:var(--accent);color:#fff;border:none;border-radius:8px;font-size:15px;font-weight:700;cursor:not-allowed;opacity:.5;font-family:inherit">
          Akzeptieren und fortfahren
        </button>
      </div>`;
  overlay.innerHTML = `
    <div style="background:var(--paper);border-radius:16px;width:min(560px,94vw);max-height:88vh;display:flex;flex-direction:column;box-shadow:0 24px 60px rgba(0,0,0,.4);overflow:hidden">
      <div style="padding:20px 26px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:12px">
        <span style="font-size:26px">📋</span>
        <h2 style="margin:0;font-size:18px;font-weight:700;color:var(--text)">Nutzungsbedingungen</h2>
      </div>
      <div id="termsScroll" style="padding:20px 26px;overflow-y:auto;flex:1;font-size:13px">${termsToHtml(NUTZUNGSBEDINGUNGEN)}</div>
      ${footer}
    </div>`;
  document.body.appendChild(overlay);
  _termsAcceptCb = onAccept;
  if (viewOnly) return; // keine Scroll-/Checkbox-Logik nötig

  const scroll = overlay.querySelector('#termsScroll');
  const check = overlay.querySelector('#termsCheck');
  const wrap = overlay.querySelector('#termsCheckWrap');
  const label = overlay.querySelector('#termsCheckLabel');
  const btn = overlay.querySelector('#termsAcceptBtn');

  function enableCheckbox() {
    check.disabled = false;
    wrap.style.opacity = '1';
    wrap.style.cursor = 'pointer';
    label.textContent = 'Ich habe die Nutzungsbedingungen gelesen und akzeptiere sie';
  }
  // Scroll-Ende erkennen (oder wenn Text kurz genug ist, direkt freigeben)
  function checkScrolled() {
    if (scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 8) enableCheckbox();
  }
  scroll.addEventListener('scroll', checkScrolled);
  setTimeout(checkScrolled, 100); // falls kein Scrollbalken nötig

  check.addEventListener('change', () => {
    const on = check.checked;
    btn.disabled = !on;
    btn.style.cursor = on ? 'pointer' : 'not-allowed';
    btn.style.opacity = on ? '1' : '.5';
  });
}
let _termsAcceptCb = null;
function _acceptTerms() {
  state.meta = state.meta || {};
  state.meta.termsAccepted = true;
  state.meta.termsAcceptedAt = new Date().toISOString();
  state.meta.termsAcceptedVersion = NUTZUNGSBEDINGUNGEN_VERSION;
  saveData();
  const o = document.getElementById('termsOverlay');
  if (o) o.remove();
  const cb = _termsAcceptCb; _termsAcceptCb = null;
  if (typeof cb === 'function') cb();
}

// Sind die Bedingungen in der AKTUELLEN Version bestätigt?
function termsAcceptedCurrent() {
  return !!state.meta && state.meta.termsAccepted === true
    && (state.meta.termsAcceptedVersion || 1) >= NUTZUNGSBEDINGUNGEN_VERSION;
}

// ── SPOTLIGHT-TOUR ──────────────────────────────────────────────────────────
const TOUR_STEPS = [
  { sel: null, title: 'Willkommen! 👋', text: 'Ich zeige dir in wenigen Schritten, wo du was findest. Du kannst die Tour jederzeit über „Überspringen" beenden.' },
  { nav: 'dashboard', title: '📊 Dashboard', text: 'Dein Überblick: Cashflow pro Konto, Sparfortschritt und die wichtigsten Zahlen des Monats.' },
  { nav: 'einkaeufe', title: '🛒 Einkäufe & Ausgaben', text: 'Hier erfasst du alltägliche Ausgaben – schnell, kategorisiert und einem Konto zugeordnet.' },
  { nav: 'einnahmen', title: '💰 Einnahmen', text: 'Gehalt, Nebenjob und einmalige Einnahmen trägst du hier ein.' },
  { nav: 'fixkosten', title: '🔁 Fixkosten', text: 'Wiederkehrende Kosten mit Rhythmus (monatlich, quartalsweise …) und optionaler Sparplan-Verknüpfung.' },
  { nav: 'sparen', title: '🏦 Sparen & Depot', text: 'Sparpläne und dein Wertpapierdepot mit aktuellen Kursen.' },
  { nav: 'umbuchungen', title: '🔄 Umbuchungen', text: 'Verschiebe Geld zwischen deinen Konten, ohne dass es als Ausgabe zählt.' },
  { nav: 'suche', title: '🔍 Suche', text: 'Finde jede Buchung über alle Monate und Typen hinweg.' },
  { nav: 'einstellungen', title: '⚙️ Einstellungen', text: 'Konten, Sparziel, Erinnerungen, Backups und Updates – alles zentral hier. Die Tour kannst du hier später erneut starten.' },
  { sel: null, title: 'Fertig! 🎉', text: 'Das war der Rundgang. Leg einfach los – und wenn du etwas suchst, schau in die Einstellungen. Viel Erfolg!' },
];
let _tourIndex = 0;

function startTour() {
  _tourIndex = 0;
  renderTourStep();
}
function endTour() {
  document.getElementById('tourOverlay')?.remove();
  document.getElementById('tourSpot')?.remove();
  state.meta.tourDone = true;
  saveData();
}
function tourNext() { _tourIndex++; if (_tourIndex >= TOUR_STEPS.length) { endTour(); return; } renderTourStep(); }
function tourPrev() { if (_tourIndex > 0) { _tourIndex--; renderTourStep(); } }

function renderTourStep() {
  const step = TOUR_STEPS[_tourIndex];
  if (!step) { endTour(); return; }
  // Zielelement finden (robust: fehlt es, wird ohne Highlight zentriert gezeigt)
  let target = null;
  if (step.nav) {
    target = document.querySelector(`.nav-item[onclick*="navigate('${step.nav}')"]`);
    if (target) { try { navigate(step.nav); } catch {} }
  }
  // Overlay (abdunkeln)
  let overlay = document.getElementById('tourOverlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'tourOverlay';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:10001;transition:.2s';
    document.body.appendChild(overlay);
  }
  let spot = document.getElementById('tourSpot');
  if (spot) spot.remove();

  // Sprechblase
  const total = TOUR_STEPS.length;
  const isFirst = _tourIndex === 0;
  const isLast = _tourIndex === total - 1;
  const bubble = document.createElement('div');
  bubble.id = 'tourSpot';
  bubble.style.cssText = 'position:fixed;z-index:10002;background:var(--paper);border-radius:14px;padding:18px 20px;width:min(340px,86vw);box-shadow:0 20px 50px rgba(0,0,0,.45)';

  bubble.innerHTML = `
    <div style="font-size:16px;font-weight:700;color:var(--text);margin-bottom:6px">${step.title}</div>
    <div style="font-size:13px;color:var(--muted-text);line-height:1.55;margin-bottom:14px">${step.text}</div>
    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px">
      <span style="font-size:12px;color:var(--muted-text)">${_tourIndex+1} / ${total}</span>
      <div style="display:flex;gap:8px">
        <button class="btn btn-ghost btn-sm" onclick="endTour()">Überspringen</button>
        ${!isFirst ? '<button class="btn btn-ghost btn-sm" onclick="tourPrev()">Zurück</button>' : ''}
        <button class="btn btn-primary btn-sm" onclick="tourNext()">${isLast ? 'Fertig' : 'Weiter'}</button>
      </div>
    </div>`;
  document.body.appendChild(bubble);

  // Position: neben dem Zielelement, sonst zentriert
  if (target) {
    const r = target.getBoundingClientRect();
    // Highlight-Rahmen um das Element
    const hl = document.createElement('div');
    hl.id = 'tourHl';
    document.getElementById('tourHl')?.remove();
    hl.style.cssText = `position:fixed;z-index:10001;left:${r.left-4}px;top:${r.top-4}px;width:${r.width+8}px;height:${r.height+8}px;border:2px solid var(--accent);border-radius:8px;box-shadow:0 0 0 4px color-mix(in srgb,var(--accent) 30%,transparent);pointer-events:none;transition:.2s`;
    overlay.appendChild(hl);
    // Bubble rechts neben die Sidebar
    let left = r.right + 16;
    let top = Math.max(12, Math.min(r.top, window.innerHeight - 200));
    if (left + 340 > window.innerWidth) left = Math.max(12, r.left - 356);
    bubble.style.left = left + 'px';
    bubble.style.top = top + 'px';
  } else {
    bubble.style.left = '50%';
    bubble.style.top = '50%';
    bubble.style.transform = 'translate(-50%,-50%)';
  }
}

function showSetupScreen() {  const overlay = document.getElementById('setupOverlay');
  if (overlay) { overlay.style.display = 'flex'; return; }

  const div = document.createElement('div');
  div.id = 'setupOverlay';
  div.style.cssText = 'position:fixed;inset:0;background:linear-gradient(135deg,var(--accent) 0%,#1a1916 100%);z-index:9999;display:flex;align-items:center;justify-content:center;';
  div.innerHTML = `
    <div style="background:#fff;border-radius:16px;padding:40px;width:min(480px,90vw);box-shadow:0 24px 60px rgba(0,0,0,.35)">
      <div style="text-align:center;margin-bottom:28px">
        <div style="font-size:48px;margin-bottom:12px">💼</div>
        <h1 style="font-size:24px;font-weight:700;color:#1a1916;margin-bottom:6px">Willkommen!</h1>
        <p style="font-size:14px;color:#64716d">Richte deine persönliche Finanzverwaltung ein.</p>
      </div>
      <div style="display:flex;flex-direction:column;gap:16px">
        <label style="display:flex;flex-direction:column;gap:6px;font-size:11px;font-weight:700;color:#64716d;text-transform:uppercase;letter-spacing:.08em">
          Dein Name
          <input id="setup_name" type="text" placeholder="Dein Name"
            style="padding:12px 14px;border:2px solid #dfe8e4;border-radius:8px;font-size:15px;font-family:inherit;outline:none;transition:border .15s"
            onfocus="this.style.borderColor='#0f766e'" onblur="this.style.borderColor='#dfe8e4'" />
        </label>
        <label style="display:flex;flex-direction:column;gap:6px;font-size:11px;font-weight:700;color:#64716d;text-transform:uppercase;letter-spacing:.08em">
          Aktuelles Jahr
          <select id="setup_year"
            style="padding:12px 14px;border:2px solid #dfe8e4;border-radius:8px;font-size:15px;font-family:inherit;outline:none;background:#fff">
            ${[2024,2025,2026,2027,2028].map(y => '<option value="'+y+'" '+(y===new Date().getFullYear()?'selected':'')+'>'+y+'</option>').join('')}
          </select>
        </label>
        <div style="display:flex;flex-direction:column;gap:6px">
          <span style="font-size:11px;font-weight:700;color:#64716d;text-transform:uppercase;letter-spacing:.08em">Konten & Kontostände zu Jahresbeginn (${currencySymbol()})</span>
          <div id="setup_konten"></div>
          <span style="font-size:11px;color:#64716d;line-height:1.4">„CF" = zählt zum monatlichen Cashflow (z.B. Girokonto). Reserve-/Sparkonten ohne Haken. Du kannst Konten auch später in den Einstellungen ändern.</span>
        </div>
      </div>
      <button onclick="completeSetup()"
        style="margin-top:24px;width:100%;padding:14px;background:var(--accent);color:#fff;border:none;border-radius:8px;font-size:15px;font-weight:700;cursor:pointer;font-family:inherit;transition:opacity .15s"
        onmouseover="this.style.opacity='.85'" onmouseout="this.style.opacity='1'">
        Loslegen →
      </button>
    </div>`;
  document.body.appendChild(div);
  if (!setupKonten.length) setupKonten = [{ name: 'Girokonto', start: 0, cashflow: true }];
  renderSetupKonten();
  setTimeout(() => { const n = document.getElementById('setup_name'); if(n) n.focus(); }, 100);
}

// ── Konten-Liste im Onboarding ──────────────────────────────────────────────
let setupKonten = [{ name: 'Girokonto', start: 0, cashflow: true }];
function renderSetupKonten() {
  const box = document.getElementById('setup_konten'); if (!box) return;
  box.innerHTML = setupKonten.map((k, i) =>
    '<div style="display:flex;gap:6px;align-items:center;margin-bottom:8px">' +
      '<input type="text" value="' + (k.name||'').replace(/"/g,'&quot;') + '" oninput="setupUpdateKonto(' + i + ',\'name\',this.value)" placeholder="Kontoname" ' +
        'style="flex:1;min-width:0;padding:10px 12px;border:2px solid #dfe8e4;border-radius:8px;font-size:14px;font-family:inherit;outline:none;color:#1a1916" />' +
      '<input type="number" step="0.01" value="' + (+k.start||0) + '" oninput="setupUpdateKonto(' + i + ',\'start\',+this.value)" placeholder="0,00" ' +
        'style="width:105px;padding:10px 12px;border:2px solid #dfe8e4;border-radius:8px;font-size:14px;font-family:inherit;outline:none;text-align:right;color:#1a1916" />' +
      '<label style="display:flex;align-items:center;gap:4px;font-size:11px;color:#64716d;white-space:nowrap;cursor:pointer" title="Zählt zum monatlichen Cashflow">' +
        '<input type="checkbox" ' + (k.cashflow?'checked':'') + ' onchange="setupUpdateKonto(' + i + ',\'cashflow\',this.checked)" /> CF</label>' +
      (setupKonten.length > 1 ? '<button type="button" onclick="setupRemoveKonto(' + i + ')" title="Konto entfernen" style="border:none;background:#fee2e2;color:#b42318;border-radius:6px;width:30px;height:30px;cursor:pointer;font-size:16px;flex-shrink:0">×</button>' : '') +
    '</div>').join('') +
    '<div style="display:flex;justify-content:space-between;align-items:center;margin-top:2px">' +
      '<button type="button" onclick="setupAddKonto()" style="border:1px solid #dfe8e4;background:#f6f8f6;color:#0f766e;border-radius:8px;padding:8px 12px;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit">+ Konto</button>' +
      '<span style="font-size:12px;color:#64716d">Summe: <strong id="setup_konten_sum">' + fmtEur(setupKonten.reduce((s,k)=>s+(+k.start||0),0)) + '</strong></span>' +
    '</div>';
}
function setupAddKonto() { setupKonten.push({ name: '', start: 0, cashflow: false }); renderSetupKonten(); }
function setupUpdateKonto(i, f, v) {
  if (!setupKonten[i]) return;
  setupKonten[i][f] = v;
  if (f === 'start') { const el2 = document.getElementById('setup_konten_sum'); if (el2) el2.textContent = fmtEur(setupKonten.reduce((s,k)=>s+(+k.start||0),0)); }
}
function setupRemoveKonto(i) {
  setupKonten.splice(i, 1);
  if (!setupKonten.length) setupKonten.push({ name: 'Girokonto', start: 0, cashflow: true });
  renderSetupKonten();
}

function completeSetup() {
  const name = (document.getElementById('setup_name').value || '').trim();
  const year = +(document.getElementById('setup_year').value) || new Date().getFullYear();
  // Konten aus dem Onboarding zusammenstellen (mind. eines, mind. ein Cashflow-Konto)
  let konten = (setupKonten || []).map((k, i) => ({
    id: i === 0 ? 'k_giro' : 'k_' + uid(),
    name: (k.name || '').trim() || (i === 0 ? 'Girokonto' : 'Konto ' + (i + 1)),
    start: +k.start || 0,
    cashflow: !!k.cashflow,
  }));
  if (!konten.length) konten = [{ id: 'k_giro', name: 'Girokonto', start: 0, cashflow: true }];
  if (!konten.some(k => k.cashflow)) konten[0].cashflow = true;
  const startgeld = Math.round(konten.reduce((s, k) => s + (+k.start || 0), 0) * 100) / 100;

  if (!name) {
    const inp = document.getElementById('setup_name');
    inp.style.borderColor = '#b42318';
    inp.placeholder = 'Bitte Namen eingeben!';
    inp.focus();
    return;
  }

  state.meta.userName = name;
  state.meta.year = year;
  state.meta.startgeld = startgeld;
  state.meta.setupDone = true;
  // Startgeld tatsächlich als Startguthaben des gewählten Jahres speichern
  // (sonst überschreibt saveData meta.startgeld wieder mit dem 0-Wert des Jahres)
  state.selectedYear = year; state.currentYear = year;
  try { const yd = getYearData(String(year)); yd.startBalance = startgeld; yd.konten = konten; } catch(e) { console.error('Setup Konten:', e); }

  // Update displayed name
  const un = document.getElementById('userName');
  if (un) un.textContent = name;

  // Update months for selected year
  const yr = String(year);
  if (yr !== '2026') {
    const newIncome = {};
    Object.keys(state.incomeByMonth).forEach(k => {
      newIncome[k.replace('2026', yr)] = state.incomeByMonth[k];
    });
    state.incomeByMonth = newIncome;
    state.fixkosten = state.fixkosten.map(f => ({
      ...f,
      start: f.start.replace('2026', yr),
      end: f.end.replace('2026', yr)
    }));
    allMonths2026.splice(0, allMonths2026.length, ...monthsBetween(yr+'-01', yr+'-12'));
    currentMonth = yr + '-01';
  }

  saveData();

  // Remove overlay
  const overlay = document.getElementById('setupOverlay');
  if (overlay) overlay.remove();

  buildMonthSelector();
  navigate('dashboard');
  // Nach dem Setup: Spotlight-Tour starten (nur wenn noch nicht gesehen).
  if (!state.meta.tourDone) {
    setTimeout(() => startTour(), 400);
  } else if (state.config?.showStartupModal !== false) {
    openQuickAdd();
  }
}

async function editUserName() {
  const current = state.meta.userName || 'Nutzer';
  const name = await uiPrompt({ title: 'Name ändern', message: 'Wie möchtest du angezeigt werden?', value: current, placeholder: 'Dein Name' });
  if (name && name.trim()) {
    state.meta.userName = name.trim();
    const el2 = document.getElementById('userName');
    if (el2) el2.textContent = name.trim();
    saveData();
  }
}

async function createDesktopShortcut() {
  if (!window.EA || !window.EA.createShortcut) {
    await uiAlert({ title:'Nicht verfügbar', icon:'⚠', message:'Diese Funktion gibt es nur in der Desktop-App.' });
    return;
  }
  const r = await window.EA.createShortcut();
  if (r && r.ok) {
    await uiAlert({ title:'Verknüpfung erstellt', icon:'✅',
      message:'Auf dem Desktop liegt jetzt „Finanzverwaltung Pro".' });
  } else {
    await uiAlert({ title:'Fehlgeschlagen', icon:'⚠',
      message:'Die Verknüpfung konnte nicht angelegt werden.<br><br><span style="color:var(--muted)">' +
        escapeHtml((r && r.error) || 'Unbekannter Fehler') + '</span>' });
  }
}


// QR Code für Einstellungen
// ── ETF LIVE DATEN ─────────────────────────────────────────────────────────
// Fonds sind bei Yahoo Finance meist nicht abrufbar (kein Börsenhandel, nur
// täglicher Anteilwert). Als Rückfallebene wird die öffentlich erreichbare
// Kursabfrage der ING genutzt, die auch ISINs kennt.
// Hinweis: undokumentierte Schnittstelle – kann sich ändern. Deshalb nur als
// Fallback und mit sauberer Fehlerbehandlung.
async function fetchKursPerIsin(isin) {
  if (!/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(String(isin || '').toUpperCase())) {
    return { fehler: 'Keine gültige ISIN' };
  }
  const url = 'https://component-api.wertpapiere.ing.de/api/v1/components/instrumentheader/'
            + encodeURIComponent(isin.toUpperCase());
  try {
    let data = null;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(7000) });
      if (!res.ok) throw new Error('Status ' + res.status);
      data = await res.json();
    } catch {
      const proxy = 'https://api.allorigins.win/raw?url=' + encodeURIComponent(url);
      const res2 = await fetch(proxy, { signal: AbortSignal.timeout(9000) });
      data = await res2.json();
    }
    const kurs = +(data && (data.price ?? data.lastPrice));
    if (!isFinite(kurs) || kurs <= 0) return { fehler: 'Kein Kurs zu ' + isin };
    const vortag = +(data.previousClose ?? data.closingPrice ?? 0) || kurs;
    return {
      kurs: +kurs.toFixed(4),
      vortag: +vortag.toFixed(4),
      waehrung: data.currencyIsoCode || data.currency || 'EUR',
      name: data.name || data.instrumentName || isin,
      aktualisiert: new Date().toLocaleString('de-DE'),
      ticker: isin,
      quelle: 'isin',
    };
  } catch (e) {
    if (e.name === 'AbortError' || e.name === 'TimeoutError') return { fehler: 'Zeitüberschreitung' };
    return { fehler: 'Fehler: ' + e.message };
  }
}

async function fetchEtfKurs(ticker, isin) {
  if (!ticker) return { fehler: 'Kein Ticker angegeben' };
  // Sieht der "Ticker" selbst wie eine ISIN aus? Dann direkt dort abfragen.
  if (/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(String(ticker).toUpperCase())) {
    const r = await fetchKursPerIsin(ticker);
    if (!r.fehler) return r;
  }
  try {
    const url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(ticker) + '?interval=1d&range=2d';
    // Try direct first (works in Electron), then proxy
    let data = null;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
      data = await res.json();
    } catch {
      const proxy = 'https://api.allorigins.win/raw?url=' + encodeURIComponent(url);
      const res2 = await fetch(proxy, { signal: AbortSignal.timeout(8000) });
      data = await res2.json();
    }
    const result = data?.chart?.result?.[0];
    const meta = result?.meta;
    if (!meta || !meta.regularMarketPrice) {
      // Yahoo kennt das Papier nicht → über die ISIN versuchen
      if (isin) {
        const r = await fetchKursPerIsin(isin);
        if (!r.fehler) return r;
      }
      return { fehler: 'Kurs nicht gefunden (' + ticker + ')' };
    }
    return {
      kurs:         +meta.regularMarketPrice.toFixed(4),
      vortag:       +(meta.chartPreviousClose || meta.previousClose || 0).toFixed(4),
      waehrung:     meta.currency || 'EUR',
      name:         meta.shortName || meta.longName || ticker,
      aktualisiert: new Date().toLocaleString('de-DE'),
      ticker:       ticker,
    };
  } catch(e) {
    if (isin) {
      const r = await fetchKursPerIsin(isin);
      if (!r.fehler) return r;
    }
    if (e.name === 'AbortError' || e.name === 'TimeoutError') return { fehler: 'Zeitüberschreitung – keine Verbindung' };
    return { fehler: 'Fehler: ' + e.message };
  }
}

async function refreshEtfKurse(still) {
  const etfBtn = still ? null : document.getElementById('etf_refresh_btn');
  if (etfBtn) { etfBtn.textContent = '⏳ Lädt…'; etfBtn.disabled = true; }
  if (!state.etfKurse) state.etfKurse = {};
  // Ticker samt ISIN sammeln – die ISIN dient als Rückfallebene für Fonds,
  // die bei Yahoo Finance nicht gelistet sind.
  const tickerMap = new Map();
  (state.sparen||[]).forEach(s => {
    const wp = s.wertpapier || s.etf;
    const t = (wp && (wp.symbol || wp.ticker)) || (s.etf && s.etf.ticker);
    if (!t) return;
    if (!tickerMap.has(t)) tickerMap.set(t, (wp && wp.isin) || '');
    else if (!tickerMap.get(t) && wp && wp.isin) tickerMap.set(t, wp.isin);
  });
  const tickers = [...tickerMap.keys()];
  if (!tickers.length) {
    if (!still) showToast('Kein ETF mit Ticker gefunden', 'info');
    if (etfBtn) { etfBtn.textContent='🔄 Kurse laden'; etfBtn.disabled=false; }
    return { loaded:0, errors:0, leer:true };
  }
  let loaded = 0, errors = 0;
  for (const ticker of tickers) {
    const data = await fetchEtfKurs(ticker, tickerMap.get(ticker));
    if (data && !data.fehler) { state.etfKurse[ticker] = data; loaded++; }
    else { state.etfKurse[ticker] = data || { fehler: 'Unbekannter Fehler' }; errors++; }
  }
  if (!state.config) state.config = {};
  state.config.etfLastRefresh = new Date().toISOString();
  saveData();
  // Im Hintergrund nur neu zeichnen, wenn die Depot-Seite gerade offen ist –
  // sonst würde ein Timer die Eingabe auf anderen Seiten stören.
  if (!still || currentPage === 'sparen') renderPage();
  if (etfBtn) { etfBtn.textContent = '🔄 Kurse laden'; etfBtn.disabled = false; }
  if (!still) {
    if (errors === 0) showToast(loaded + ' ETF-Kurs' + (loaded>1?'e':'') + ' geladen');
    else showToast(loaded + ' geladen, ' + errors + ' Fehler', errors>0&&loaded===0?'error':'info');
  }
  return { loaded, errors };
}

// ── ETF-Kurse automatisch aktualisieren ────────────────────────────────────
// Hinweis: Bisher wurden 'etfAutoRefresh' und 'etfInterval' zwar gespeichert und
// angezeigt, aber nirgends ausgewertet – es gab weder Start-Abruf noch Timer.
let _etfTimer = null;
function etfAutoRefreshEinrichten() {
  if (_etfTimer) { clearInterval(_etfTimer); _etfTimer = null; }
  const cfg = state.config || {};
  if (!cfg.etfLiveDaten) return;              // Live-Daten komplett aus
  const min = +cfg.etfInterval || 0;
  if (min > 0) {
    _etfTimer = setInterval(() => {
      // Nur laufen, wenn Live-Daten weiterhin aktiv sind und Ticker existieren
      const c = state.config || {};
      if (!c.etfLiveDaten || !(+c.etfInterval > 0)) { etfAutoRefreshEinrichten(); return; }
      if (!(state.sparen||[]).some(s => s.etf && s.etf.ticker)) return;
      refreshEtfKurse(true).catch(e => console.error('ETF-Auto-Refresh:', e));
    }, min * 60 * 1000);
  }
}
// Beim Programmstart einmal aktualisieren (wenn gewünscht und sinnvoll)
async function etfStartRefresh() {
  const cfg = state.config || {};
  if (!cfg.etfLiveDaten || !cfg.etfAutoRefresh) return;
  if (!(state.sparen||[]).some(s => s.etf && s.etf.ticker)) return;
  // Nicht öfter als alle 10 Minuten, damit ein Neustart nicht jedes Mal lädt
  const last = Date.parse(cfg.etfLastRefresh || 0);
  if (isFinite(last) && (Date.now() - last) < 10*60*1000) return;
  try { await refreshEtfKurse(true); } catch(e) { console.error('ETF-Start-Refresh:', e); }
}
function etfLetzteAktualisierung() {
  const t = (state.config||{}).etfLastRefresh;
  if (!t) return null;
  const d = new Date(t);
  if (isNaN(d)) return null;
  const min = Math.round((Date.now() - d.getTime()) / 60000);
  if (min < 1)  return 'gerade eben';
  if (min < 60) return 'vor ' + min + ' Min.';
  const std = Math.round(min/60);
  if (std < 24) return 'vor ' + std + ' Std.';
  return d.toLocaleDateString('de-DE') + ' ' + d.toLocaleTimeString('de-DE',{hour:'2-digit',minute:'2-digit'});
}

// ════════════════════════════════════════════════════════════════════════════
// SPESENSÄTZE AKTUALISIEREN
// ════════════════════════════════════════════════════════════════════════════
// Das BMF veröffentlicht die Sätze nur als PDF ohne maschinenlesbare Schnittstelle.
// Ein PDF-Parser in der App wäre fragil (Ländername und Beträge stehen dort in
// getrennten Zeilen) – ein stiller Parsing-Fehler bei steuerrelevanten Zahlen
// wäre schlimmer als eine veraltete Tabelle. Deshalb liest die App eine geprüfte
// JSON aus dem Projekt-Repository.
const SPESEN_UPDATE_URL = 'https://raw.githubusercontent.com/Marco-Conrad-00/FinanzverwaltungPro-/main/spesen/index.json';

function aktiveSpesenSaetze() {
  const e = (state.spesenSaetze && Array.isArray(state.spesenSaetze.laender))
    ? state.spesenSaetze.laender : null;
  return (e && e.length) ? e : SPESEN_LAENDER;
}
function aktiverSpesenStand() {
  return (state.spesenSaetze && state.spesenSaetze.stand) || SPESEN_STAND;
}
// Nachschlagen mit BMF-Rückfallregel: Für nicht aufgeführte Länder gilt der
// Pauschbetrag für Luxemburg (BMF-Schreiben vom 05.12.2025, Seite 2).
function spesenSatzFuer(land) {
  const liste = aktiveSpesenSaetze();
  const t = liste.find(x => x.land === land);
  if (t) return t;
  return liste.find(x => x.land === 'Luxemburg') || null;
}

async function spesenUpdatePruefen(still) {
  if (!window.EA || !window.EA.fetchUrl) {
    if (!still) await uiAlert({ title:'Nicht verfügbar', icon:'⚠',
      message:'Die Update-Prüfung benötigt die Desktop-App.' });
    return;
  }
  const btn = document.getElementById('spesenUpdateBtn');
  if (btn) { btn.textContent = '⏳ Prüfe…'; btn.disabled = true; }
  const fertig = () => { if (btn) { btn.textContent = 'Nach Aktualisierung suchen'; btn.disabled = false; } };
  try {
    const r = await window.EA.fetchUrl(SPESEN_UPDATE_URL + '?t=' + Date.now());
    if (!r || !r.ok) throw new Error('Serverantwort ' + (r && r.status || '—'));
    let idx;
    try { idx = JSON.parse(r.body); }
    catch { throw new Error('Antwort war kein gültiges JSON'); }
    if (!idx || !idx.version || !Array.isArray(idx.laender)) {
      throw new Error('Datei hat ein unerwartetes Format');
    }
    // Plausibilität, bevor irgendetwas übernommen wird
    const ungueltig = idx.laender.filter(l =>
      !l || typeof l.land !== 'string' || !l.land ||
      typeof l.ganz !== 'number' || typeof l.halb !== 'number' ||
      l.ganz <= 0 || l.halb <= 0 || l.halb > l.ganz);
    if (ungueltig.length) throw new Error(ungueltig.length + ' fehlerhafte Einträge in der Datei');
    if (idx.laender.length < 100) throw new Error('Datei enthält nur ' + idx.laender.length + ' Länder – vermutlich unvollständig');

    const aktuellVersion = (state.spesenSaetze && state.spesenSaetze.version) || SPESEN_VERSION;
    if (String(idx.version) === String(aktuellVersion)) {
      fertig();
      if (!still) await uiAlert({ title:'Bereits aktuell', icon:'✅',
        message:'Deine Spesensätze sind auf dem neuesten Stand.<br><br><span style="color:var(--muted)">' + aktiverSpesenStand() + '</span>' });
      return;
    }
    // Änderungen ermitteln
    const alt = {}; aktiveSpesenSaetze().forEach(l => alt[l.land] = [l.ganz, l.halb]);
    const geaendert = [], neu = [];
    idx.laender.forEach(l => {
      if (!(l.land in alt)) neu.push(l);
      else if (alt[l.land][0] !== l.ganz || alt[l.land][1] !== l.halb)
        geaendert.push([l.land, alt[l.land][0], alt[l.land][1], l.ganz, l.halb]);
    });
    const entfallen = Object.keys(alt).filter(k => !idx.laender.some(l => l.land === k));
    fertig();
    if (still && !geaendert.length && !neu.length) return;

    const bsp = geaendert.slice(0, 12).map(([l,ag,ah,ng,nh]) =>
      '<tr><td>' + escapeHtml(l) + '</td><td style="text-align:right;color:var(--muted)">' + ag + '/' + ah +
      '</td><td style="text-align:right;font-weight:600">' + ng + '/' + nh + '</td></tr>').join('');

    const ok = await uiConfirm({
      title: 'Neue Spesensätze verfügbar', icon: '🧳',
      message: 'Neuer Stand: <strong>' + escapeHtml(idx.stand || idx.version) + '</strong>',
      html: '<div style="font-size:12px;color:var(--muted);margin-bottom:10px">' +
              geaendert.length + ' geänderte Sätze · ' + neu.length + ' neu · ' + entfallen.length + ' entfallen' +
            '</div>' +
            (bsp ? '<div class="table-wrap" style="max-height:230px;overflow:auto"><table>' +
              '<thead><tr><th>Land</th><th style="text-align:right">bisher</th><th style="text-align:right">neu</th></tr></thead>' +
              '<tbody>' + bsp + '</tbody></table></div>' +
              (geaendert.length > 12 ? '<div style="font-size:11px;color:var(--muted);margin-top:6px">… und ' + (geaendert.length-12) + ' weitere</div>' : '')
            : '') +
            (entfallen.length ? '<div style="font-size:11px;color:var(--muted);margin-top:10px">Für entfallene Länder gilt weiterhin der Satz für Luxemburg.</div>' : '') +
            '<div style="font-size:11px;color:var(--muted);margin-top:10px">Bereits erfasste Reisen behalten ihre gespeicherten Sätze.</div>',
      okLabel: 'Übernehmen', cancelLabel: 'Später',
    });
    if (!ok) return;
    state.spesenSaetze = {
      version: String(idx.version),
      stand: idx.stand || String(idx.version),
      quelle: idx.quelle || '',
      geladenAm: new Date().toISOString(),
      laender: idx.laender,
    };
    saveData(); renderPage();
    showToast('Spesensätze aktualisiert (' + idx.laender.length + ' Länder)','info');
  } catch (e) {
    fertig();
    console.error('Spesen-Update:', e);
    if (!still) await uiAlert({ title:'Aktualisierung fehlgeschlagen', icon:'⚠',
      message:'Die Spesensätze konnten nicht geladen werden.<br><br><span style="color:var(--muted)">' + escapeHtml(e.message) + '</span><br><br>Deine bisherigen Sätze bleiben unverändert.' });
  }
}
async function spesenSaetzeZuruecksetzen() {
  const ok = await uiConfirm({
    title: 'Spesensätze zurücksetzen', icon: '↩',
    message: 'Auf die mit der App ausgelieferten Sätze zurücksetzen?',
    details: ['Aktiv wird wieder: ' + SPESEN_STAND],
    okLabel: 'Zurücksetzen', cancelLabel: 'Abbrechen',
  });
  if (!ok) return;
  delete state.spesenSaetze;
  saveData(); renderPage();
  showToast('Spesensätze zurückgesetzt','info');
}
// Höchstens einmal pro Woche im Hintergrund nachsehen
async function spesenAutoPruefung() {
  const cfg = state.config || {};
  if (!cfg.spesenAutoUpdate) return;
  const last = Date.parse(cfg.spesenLastCheck || 0);
  if (isFinite(last) && (Date.now() - last) < 7*24*60*60*1000) return;
  if (!state.config) state.config = {};
  state.config.spesenLastCheck = new Date().toISOString();
  saveData();
  try { await spesenUpdatePruefen(true); } catch(e) { console.error(e); }
}

function getEtfKursInfo(s) {
  if (!s.etf || !s.etf.ticker || !state.etfKurse) return null;
  return state.etfKurse[s.etf.ticker] || null;
}

// ── WÄHRUNGSUMRECHNUNG (Depotwerte in EUR) ──────────────────────────────────
// Börsenkurse kommen je nach Handelsplatz in Fremdwährung (z.B. US-Aktien in
// USD, ASX in AUD). Für den Depotwert in Euro wird mit dem Wechselkurs
// (EUR je 1 Einheit Fremdwährung) multipliziert. Kurse werden live geholt
// (refreshFxKurse, ECB via frankfurter.app), Fallback = FX_DEFAULT.
const FX_DEFAULT = { EUR:1, USD:0.92, CHF:1.06, GBP:1.17, JPY:0.0060, AUD:0.60, CAD:0.68, SEK:0.088, NOK:0.086, DKK:0.134, PLN:0.23, HKD:0.118 };
function fxToEur(waehrung) {
  const w = String(waehrung || 'EUR').toUpperCase();
  if (!w || w === 'EUR') return 1;
  const live = state.fxKurse && state.fxKurse[w];
  if (typeof live === 'number' && live > 0) return live;
  return (typeof FX_DEFAULT[w] === 'number') ? FX_DEFAULT[w] : 1;
}
// Kurs eines Wertpapiers in EUR (oder null, wenn kein Kurs vorhanden).
function kursEUR(kInfo) {
  if (!kInfo || !kInfo.kurs) return null;
  return kInfo.kurs * fxToEur(kInfo.waehrung);
}
async function refreshFxKurse(silent) {
  try {
    if (!(window.EA && window.EA.fetchUrl)) return;
    const need = new Set();
    Object.values(state.etfKurse || {}).forEach(k => {
      const w = (k && k.waehrung) ? String(k.waehrung).toUpperCase() : '';
      if (w && w !== 'EUR') need.add(w);
    });
    if (!need.size) return;
    state.fxKurse = state.fxKurse || {};
    for (const w of need) {
      try {
        const r = await window.EA.fetchUrl('https://api.frankfurter.app/latest?from=' + encodeURIComponent(w) + '&to=EUR');
        if (r && r.ok && r.body) {
          const j = JSON.parse(r.body);
          const rate = j && j.rates && j.rates.EUR;
          if (typeof rate === 'number' && rate > 0) state.fxKurse[w] = rate;
        }
      } catch (e) { /* Fallback FX_DEFAULT bleibt */ }
    }
    state.fxKurse._stand = new Date().toISOString().slice(0,10);
    saveData();
    if (!silent && currentPage === 'sparen') renderPage();
  } catch (e) { /* ignore */ }
}

// ── GLOBAL EXPORTS für onclick Handler in dynamisch gerenderten Tabellen ──
window.navigate          = navigate;
window.selectVers        = selectVers;
window.addVersicherung   = addVersicherung;
window.updateVers        = updateVers;
window.deleteVersicherung = deleteVersicherung;
window.versPickDoc       = versPickDoc;
window.versRemoveDoc     = versRemoveDoc;
window.versOpenDoc       = versOpenDoc;
window.versLinkFixkost   = versLinkFixkost;
window.versKuendigen     = versKuendigen;
window.updateSuche       = updateSuche;
window.resetSuche        = resetSuche;
window.openQuickAdd      = openQuickAdd;
window.closeQuickAdd     = closeQuickAdd;
window.saveQuickAdd      = saveQuickAdd;
window.saveQuickAddClose = saveQuickAddClose;
window.switchQuickTab    = switchQuickTab;
window.qaAddPosition     = qaAddPosition;
window.qaUpdatePosition  = qaUpdatePosition;
window.qaDeletePosition  = qaDeletePosition;
window.qaClearPositions  = qaClearPositions;
window.onMonthChange     = onMonthChange;
window.showSetupScreen       = showSetupScreen;
window.completeSetup         = completeSetup;
window.setupAddKonto         = setupAddKonto;
window.setupUpdateKonto      = setupUpdateKonto;
window.setupRemoveKonto      = setupRemoveKonto;
window.editUserName          = editUserName;
window.updateSetting         = updateSetting;
window.addKonto          = addKonto;
window.setKontoIstStand  = setKontoIstStand;
window.zeigeSaldoDiagnose = zeigeSaldoDiagnose;
window.resetKontoKorrekturen = resetKontoKorrekturen;
window.updateKonto       = updateKonto;
window.deleteKonto       = deleteKonto;
window.pvAktivieren      = pvAktivieren;
window.pvDeaktivieren    = pvDeaktivieren;
window.pvJahrHinzufuegen = pvJahrHinzufuegen;
window.pvJahrEntfernen   = pvJahrEntfernen;
window.pvUpdate          = pvUpdate;
window.pvToggleChartJahr = pvToggleChartJahr;
window.pvToggleVergleich = pvToggleVergleich;
window.pvNavSichtbarkeit = pvNavSichtbarkeit;
window.tabellenAktiv     = tabellenAktiv;
window.tabellenAktivieren = tabellenAktivieren;
window.tabellenDeaktivieren = tabellenDeaktivieren;
window.tabellenNavSichtbarkeit = tabellenNavSichtbarkeit;
window.analyseAktiv      = analyseAktiv;
window.analyseAktivieren = analyseAktivieren;
window.analyseDeaktivieren = analyseDeaktivieren;
window.analyseNavSichtbarkeit = analyseNavSichtbarkeit;
window.analyseKennzahlen = analyseKennzahlen;
window.analyseKategorien = analyseKategorien;
window.analyseDepot      = analyseDepot;
window.spesenSatzFuer    = spesenSatzFuer;
window.spesenNeuBerechnen = spesenNeuBerechnen;
window.importVorschauUmschalten = importVorschauUmschalten;
window.importVorschauAlle = importVorschauAlle;
window.importVorschauVerwerfen = importVorschauVerwerfen;
window.importVorschauUebernehmen = importVorschauUebernehmen;
window.importVorschauHtml = importVorschauHtml;
window.zwischenstandPdf  = zwischenstandPdf;
window.berichtDatenSammeln = berichtDatenSammeln;
window.buildJahresberichtHTML = buildJahresberichtHTML;
window.buchungenAusText  = buchungenAusText;
window.pdfSeiteZuZeilen  = pdfSeiteZuZeilen;
window.fetchKursPerIsin  = fetchKursPerIsin;
window.depotUebersichtHtml = depotUebersichtHtml;
window.spesenSaetzeFuerReise = spesenSaetzeFuerReise;
window.spesenUpdatePruefen = spesenUpdatePruefen;
window.spesenSaetzeZuruecksetzen = spesenSaetzeZuruecksetzen;
window.aktiverSpesenStand = aktiverSpesenStand;
window.aktiveSpesenSaetze = aktiveSpesenSaetze;
window.etfAutoRefreshEinrichten = etfAutoRefreshEinrichten;
window.etfLetzteAktualisierung = etfLetzteAktualisierung;
window.pvAktiv           = pvAktiv;
window.setSettingsTab    = setSettingsTab;
window.farbeSetzen       = farbeSetzen;
window.farbeVorschau     = farbeVorschau;
window.paletteAnwenden   = paletteAnwenden;
window.grundtonSetzen    = grundtonSetzen;
window.hintergrundZuruecksetzen = hintergrundZuruecksetzen;
window.dashChartSetzen   = dashChartSetzen;
window.dashChartWechseln = dashChartWechseln;
window.dashChartIdx      = dashChartIdx;
window.dashDrillOeffnen  = dashDrillOeffnen;
window.dashDrillSchliessen = dashDrillSchliessen;
window.dashDrilldownHtml = dashDrilldownHtml;
window.farbenZuruecksetzen = farbenZuruecksetzen;
window.farbenAnwenden    = farbenAnwenden;
window.farbCfg           = farbCfg;
window.farbModus         = farbModus;
window.aktivePaletteId   = aktivePaletteId;
window.kontrast          = kontrast;
window.lesbareSchrift    = lesbareSchrift;
window.settingsTab       = settingsTab;
window.setDeletePin      = setDeletePin;
window.changeDeletePin   = changeDeletePin;
window.removeDeletePin   = removeDeletePin;
window.deletePinIsSet    = deletePinIsSet;
window.clearAllData          = clearAllData;
window.resetApp              = resetApp;
window.updateConfig          = updateConfig;
window.toggleConfig          = toggleConfig;
window.updateSparzielSumme   = updateSparzielSumme;
window.openUpdateManager     = openUpdateManager;
window.addReminder           = addReminder;
window.setAblaufVorlauf      = setAblaufVorlauf;
window.updateReminder        = updateReminder;
window.deleteReminder        = deleteReminder;
window.reminderDone          = reminderDone;
window.reminderSnooze        = reminderSnooze;
window.openCalc              = openCalc;
window.calcPress             = calcPress;
window.calcApply             = calcApply;
window.closeCalc             = closeCalc;
window._acceptTerms          = _acceptTerms;
window.showTermsModal        = showTermsModal;
window.startTour             = startTour;
window.endTour               = endTour;
window.tourNext              = tourNext;
window.tourPrev              = tourPrev;
window.showWhatsNewModal     = showWhatsNewModal;
window.uiConfirm = uiConfirm;
window.uiAlert = uiAlert;
window.uiPrompt = uiPrompt;
window.showToast             = showToast;
window.applyTheme            = applyTheme;
window.applyAccent           = applyAccent;
window.addCustomCatByGroup    = addCustomCatByGroup;
window.removeCustomCatByGroup = removeCustomCatByGroup;
window.addCustomCat          = addCustomCat;
window.removeCustomCat          = removeCustomCat;
window.removeCustomCatByIndex   = removeCustomCatByIndex;
window.clearSingle           = clearSingle;
window.restoreFromTrash      = restoreFromTrash;
window.deleteFromTrashForever = deleteFromTrashForever;
window.emptyTrash            = emptyTrash;
window.onToggleAutoBackup    = onToggleAutoBackup;
window.selectBackupPath      = selectBackupPath;
window.openBackupFolder      = openBackupFolder;
window.doGlobalSearch        = doGlobalSearch;
window.restartSetup          = restartSetup;
window.openDataFolder        = openDataFolder;
window.exportBackup          = exportBackup;
window.exportCSV             = exportCSV;
window.exportJSON            = exportJSON;
window.importBackup          = importBackup;
window.createDesktopShortcut = createDesktopShortcut;
window.archiveYear       = archiveYear;

// Einkäufe
window.addEinkauf           = addEinkauf;
window.updateEinkaufStore   = updateEinkaufStore;
window.updateEinkauf     = updateEinkauf;
window.deleteEinkauf     = deleteEinkauf;
window.pickEinkaufKonto  = pickEinkaufKonto;

// Ausgaben
window.addAusgabe        = addAusgabe;
window.updateAusgabe     = updateAusgabe;
window.deleteAusgabe     = deleteAusgabe;
window.togglePos         = togglePos;
window.splitStart        = splitStart;
window.addPosition       = addPosition;
window.updatePosition    = updatePosition;
window.deletePosition    = deletePosition;
window.removeSplit       = removeSplit;
window.unmergeRow        = unmergeRow;
window.speseTogglePos    = speseTogglePos;
window.speseSplitStart   = speseSplitStart;
window.speseAddPos       = speseAddPos;
window.speseUpdatePos    = speseUpdatePos;
window.speseDeletePos    = speseDeletePos;
window.speseRemoveSplit  = speseRemoveSplit;
window.csvVorlage        = csvVorlage;
window.csvExport         = csvExport;
window.csvImport         = csvImport;
window.versAusPdf        = versAusPdf;
window.mergeSelected     = mergeSelected;
window.pickEinnahmeKonto = pickEinnahmeKonto;
window.pickFixkZielkonto = pickFixkZielkonto;
window.pickFixkKonto = pickFixkKonto;
window.pickRegelEinnahmeKonto = pickRegelEinnahmeKonto;
window.pickAusgabeKonto  = pickAusgabeKonto;

// Einnahmen
window.addEinnahme       = addEinnahme;
window.updateEinnahme    = updateEinnahme;
window.deleteEinnahme    = deleteEinnahme;
window.toggleEinnahmeBar     = toggleEinnahmeBar;
window.updateFixedIncome = updateFixedIncome;
window.updateIncomeKonto = updateIncomeKonto;
window.toggleIncomeReceived = toggleIncomeReceived;

// Spesen
window.addSpese          = addSpese;
window.openSpeseModal    = openSpeseModal;
window.closeSpeseModal   = closeSpeseModal;
window.saveSpeseModal    = saveSpeseModal;
window.updateSpese       = updateSpese;
window.updateSpeseDate   = updateSpeseDate;
window.updateSpeseCountry= updateSpeseCountry;
window.deleteSpese       = deleteSpese;
window.pickSpeseKonto    = pickSpeseKonto;
window.toggleSpeseReceived = toggleSpeseReceived;
window.quickAddErstattung = quickAddErstattung;
window.updateErstattung   = updateErstattung;
window.setErstattungStatus = setErstattungStatus;
window.deleteErstattung   = deleteErstattung;
window.pickErstattungKonto = pickErstattungKonto;
window.recalcSpeseRow    = recalcSpeseRow;
window.moveNavItem       = moveNavItem;
window.resetNavOrder     = resetNavOrder;

// Fixkosten
window.addFixkosten         = addFixkosten;
window.setFixkostenFilter   = setFixkostenFilter;
window.openFixkostenModal   = openFixkostenModal;
window.closeFixkostenModal  = closeFixkostenModal;
window.saveFixkostenModal   = saveFixkostenModal;
window.onFkCatChange        = onFkCatChange;
window.onFkSparTypChange    = onFkSparTypChange;
window.onFkWpSearch         = onFkWpSearch;
window.updateFixk        = updateFixk;
window.linkSparplanDepot = linkSparplanDepot;
window.deleteFixk        = deleteFixk;

// Sparen
window.addSparen                = addSparen;
window.editEtfTicker           = editEtfTicker;
window.openSparenModal          = openSparenModal;
window.closeSparenModal         = closeSparenModal;
window.saveSparenModal          = saveSparenModal;
window.onSparKatChange          = onSparKatChange;
window.onSparAnbieterChange     = onSparAnbieterChange;
window.onEtfChange              = onEtfChange;
window.refreshEtfKurse          = refreshEtfKurse;
window.updateSparen             = updateSparen;
window.deleteSpar               = deleteSpar;
window.toggleSparenMonat        = toggleSparenMonat;
window.toggleSparenAlle         = toggleSparenAlle;
window.umbuchungen              = umbuchungen;
window.addUmbuchung             = addUmbuchung;
window.updateUmbuchung          = updateUmbuchung;
window.deleteUmbuchung          = deleteUmbuchung;
window.toggleUmbWiederkehrend   = toggleUmbWiederkehrend;
window.umbuchungAbgelaufen      = umbuchungAbgelaufen;
window.umbuchungAktivImMonat    = umbuchungAktivImMonat;

// Zähler
window.addZaehler                = addZaehler;
window.zSetMode                  = zSetMode;
window.zSetYearMode              = zSetYearMode;
window.zToggleYearPicker         = zToggleYearPicker;
window.zToggleYear               = zToggleYear;
window.sendFeedback              = sendFeedback;
window.openFinanzproduktModal   = openFinanzproduktModal;
window.closeFinanzproduktModal  = closeFinanzproduktModal;
window.saveFinanzproduktModal   = saveFinanzproduktModal;
window.onFpTypChange            = onFpTypChange;
window.deleteFinanzprodukt      = deleteFinanzprodukt;
window.fpKurseLaden      = fpKurseLaden;
window.fpKennzahlen      = fpKennzahlen;
window.fpBeitraegeSeitStichtag = fpBeitraegeSeitStichtag;
window.fpFondswert       = fpFondswert;
window.fpVerknuepfen     = fpVerknuepfen;
window.editFinanzprodukt = editFinanzprodukt;
window.jahresChartSetzen = jahresChartSetzen;
window.jahresChartWechseln = jahresChartWechseln;
window.jahresVergleichToggle = jahresVergleichToggle;
window.jahresChartHtml   = jahresChartHtml;
window.jahresMonatswerte = jahresMonatswerte;
window.neuerStandFinanzprodukt = neuerStandFinanzprodukt;
window.askAuswahl        = askAuswahl;
window.openZaehlerModal          = openZaehlerModal;
window.closeZaehlerModal         = closeZaehlerModal;
window.saveZaehlerModal          = saveZaehlerModal;
window.updateZaehlerModalEinheit = updateZaehlerModalEinheit;
window.onZmEinheitChange         = onZmEinheitChange;
window.updateZaehlerEinheit      = updateZaehlerEinheit;
window.updateZaehler             = updateZaehler;
window.deleteZaehler             = deleteZaehler;
window.quickAddZaehler           = quickAddZaehler;

// Eigene Tabellen
window.addTab            = addTab;
window.deleteTab         = deleteTab;
window.updateTabName     = updateTabName;
window.addTabColumn      = addTabColumn;
window.deleteTabColumn   = deleteTabColumn;
window.updateColName     = updateColName;
window.updateColType     = updateColType;
window.addTabRow         = addTabRow;
window.deleteTabRow      = deleteTabRow;
window.updateTabCell     = updateTabCell;

// Import
window.triggerImport     = triggerImport;
window.deleteImport          = deleteImport;
window.toggleWiederkehrendOptions = toggleWiederkehrendOptions;
window.openRegelEinnahmeModal     = openRegelEinnahmeModal;
window.closeRegelEinnahmeModal    = closeRegelEinnahmeModal;
window.saveRegelEinnahmeModal     = saveRegelEinnahmeModal;
window.updateRegelEinnahme   = updateRegelEinnahme;
window.deleteRegelEinnahme   = deleteRegelEinnahme;

// ════════════════════════════════════════════════════════════════════════════
// VERTRÄGE: BETRAG ÄNDERN AB DATUM + „VERTRÄGE PRÜFEN"
// ════════════════════════════════════════════════════════════════════════════
// Bezugsmonat für „aktuell": der echte Monat, wenn er im gewählten Jahr liegt.
function vpBezugsMonat() {
  const h = thisMonth();
  return h.slice(0, 4) === getSelectedYear() ? h : currentMonth;
}
// Trägt eine Betragsänderung ein (ersetzt eine Änderung im selben Monat) und
// überträgt sie auf eine verknüpfte Versicherung (umgerechnet auf deren Zahlweise).
function fixkostBetragSetzen(f, ab, amount, ohneSync) {
  if (!f || !/^\d{4}-\d{2}$/.test(ab || '') || !(amount >= 0)) return false;
  const l = (Array.isArray(f.betraege) ? f.betraege : []).filter(a => a.ab !== ab);
  l.push({ ab, amount: Math.round(amount * 100) / 100, am: today() });
  l.sort((a, b) => a.ab.localeCompare(b.ab));
  f.betraege = l;
  if (!ohneSync) { const v = versFuerFix(f); if (v) versBetragSetzen(v, ab, fixZuVers(f, v, amount), true); }
  return true;
}
function fixkostBetragLoeschen(f, ab, ohneSync) {
  if (!f || !Array.isArray(f.betraege)) return;
  f.betraege = f.betraege.filter(a => a.ab !== ab);
  if (!f.betraege.length) delete f.betraege;
  if (!ohneSync) { const v = versFuerFix(f); if (v) versBetragLoeschen(v, ab, true); }
}

// ── Kopplung Versicherung ↔ Fixkost ────────────────────────────────────────
// Die Versicherung ist global (über alle Jahre), Fixkosten gibt es je Jahr. Die
// Verknüpfung steht deshalb an der Fixkost (f.versId) – sie wird beim
// Jahreswechsel mitkopiert. v.fixId ist der alte Verweis (nur noch Fallback).
// Beträge: Versicherung je Zahlweise (z.B. 420 €/Jahr), Fixkost je Abbuchung im
// eigenen Rhythmus (z.B. 35 €/Monat) → Umrechnung über die Monate.
// v.anteil (%, Standard 100): Die Versicherung führt den vollen Beitrag, die
// Fixkost nur den eigenen Anteil (z.B. 50 %, wenn jemand anderes die Hälfte erstattet).
const ZW_MONATE = { 'monatlich': 1, 'vierteljährlich': 3, 'halbjährlich': 6, 'jährlich': 12 };
function zwMonate(z) { return ZW_MONATE[z] || 1; }
function versAnteil(v) { const a = parseFloat(v && v.anteil); return a > 0 && a <= 100 ? a : 100; }
function versZuFix(v, f, betrag) { return Math.round((+betrag || 0) / zwMonate(v.zahlweise) * (+f.interval || 1) * versAnteil(v) / 100 * 100) / 100; }
function fixZuVers(f, v, betrag) { return Math.round((+betrag || 0) / (+f.interval || 1) * zwMonate(v.zahlweise) * 100 / versAnteil(v) * 100) / 100; }
function versFuerFix(f) {
  if (!f) return null;
  const l = getVersicherungen();
  return (f.versId != null && l.find(v => String(v.id) === String(f.versId))) ||
         l.find(v => v.fixId != null && v.fixId !== '' && String(v.fixId) === String(f.id)) || null;
}
// Betrag der Versicherung im Monat m (Grundbetrag + Änderungen ab Datum).
function versBetrag(v, m) {
  let amt = +v.amount || 0, best = '';
  (v.betraege || []).forEach(a => { if (a && a.ab && a.ab <= m && a.ab >= best) { best = a.ab; amt = +a.amount || 0; } });
  return amt;
}
function versBetragSetzen(v, ab, amount, ohneSync) {
  if (!v || !/^\d{4}-\d{2}$/.test(ab || '') || !(amount >= 0)) return false;
  const l = (Array.isArray(v.betraege) ? v.betraege : []).filter(a => a.ab !== ab);
  l.push({ ab, amount: Math.round(amount * 100) / 100, am: today() });
  l.sort((a, b) => a.ab.localeCompare(b.ab));
  v.betraege = l;
  if (!ohneSync) versFixAlle(v).forEach(f => fixkostBetragSetzen(f, ab, versZuFix(v, f, amount), true));
  return true;
}
function versBetragLoeschen(v, ab, ohneSync) {
  if (!v || !Array.isArray(v.betraege)) return;
  v.betraege = v.betraege.filter(a => a.ab !== ab);
  if (!v.betraege.length) delete v.betraege;
  if (!ohneSync) versFixAlle(v).forEach(f => fixkostBetragLoeschen(f, ab, true));
}
// Alle verknüpften Fixkosten (über alle Jahre) – eine Änderung ab einem Monat
// gilt auch für Folgejahre, in denen der Vertrag schon angelegt ist.
function versFixAlle(v) {
  const out = [];
  Object.keys(state.years || {}).forEach(y => {
    const yd = state.years[y];
    if (!yd || yd.status === 'closed') return;
    (yd.fixkosten || []).forEach(f => { if (versFuerFix(f) === v) out.push(f); });
  });
  return out;
}
// Einmalig beim Start: alte Verknüpfungen (v.fixId) an die Fixkost schreiben und
// Betragsänderungen, die bisher nur an einer Seite stehen, abgleichen.
function versLinksMigrieren() {
  let geaendert = false;
  getVersicherungen().forEach(v => {
    Object.keys(state.years || {}).forEach(y => {
      (state.years[y].fixkosten || []).forEach(f => {
        if (f.versId == null && v.fixId != null && v.fixId !== '' && String(v.fixId) === String(f.id)) { f.versId = v.id; geaendert = true; }
      });
    });
    versFixAlle(v).forEach(f => {
      (f.betraege || []).forEach(a => {
        if (!(v.betraege || []).some(b => b.ab === a.ab)) {
          versBetragSetzen(v, a.ab, fixZuVers(f, v, a.amount), true);
          if (a.am) v.betraege.find(b => b.ab === a.ab).am = a.am;
          geaendert = true;
        }
      });
      (v.betraege || []).forEach(b => {
        if (b.ab >= (f.start || '') && b.ab <= (f.end || '9999') && !(f.betraege || []).some(a => a.ab === b.ab)) {
          fixkostBetragSetzen(f, b.ab, versZuFix(v, f, b.amount), true);
          if (b.am) f.betraege.find(a => a.ab === b.ab).am = b.am;
          geaendert = true;
        }
      });
    });
  });
  if (geaendert) saveData();
}
// Text „neu ab … (geändert am …)" für eine Änderungsliste.
function aenderungHinweis(liste, m, fmt) {
  const l = (liste || []).slice().sort((a, b) => a.ab.localeCompare(b.ab));
  const next = l.find(a => a.ab > m);
  const last = l.filter(a => a.ab <= m).pop();
  const am = a => a.am ? ', geändert am ' + a.am.split('-').reverse().join('.') : '';
  if (next) return '✏️ neu ab ' + monthLabel(next.ab) + ': ' + fmt(next.amount) + am(next);
  if (last) return '✏️ seit ' + monthLabel(last.ab) + ': ' + fmt(last.amount) + am(last);
  return '';
}
const datumDE = iso => String(iso || '').split('-').reverse().join('.');
// Betrag einer Versicherung im Detail ändern → fragt „gilt ab" und zieht die
// verknüpfte Fixkost mit. Der allererste Betrag wird ohne Rückfrage gesetzt.
async function versBetragAendern(id, neu) {
  const v = getVersicherungen().find(x => String(x.id) === String(id));
  if (!v) return;
  const m = thisMonth(), alt = versBetrag(v, m);
  if (!(neu >= 0) || Math.abs(neu - alt) < 0.005) { renderPage(); return; }
  if (!alt && !(v.betraege || []).length) {
    v.amount = Math.round(neu * 100) / 100;
    versFixAlle(v).forEach(f => { if (!(f.betraege || []).length) f.amount = versZuFix(v, f, neu); });
    saveData(); renderPage(); return;
  }
  const f = versFixLinked(v);
  const ab = await uiPrompt({ title: 'Ab wann gilt der neue Betrag?', icon: '📅', type: 'month', value: m, okLabel: 'Übernehmen',
    message: escapeHtml(v.name || 'Vertrag') + ': ' + fmtEur(alt) + ' → <strong>' + fmtEur(neu) + '</strong> je ' + escapeHtml(v.zahlweise || 'Zahlung') +
      '. Frühere Monate behalten den alten Betrag.' + (f ? ' Die verknüpfte Fixkost „' + escapeHtml(f.name || '') + '" wird mit angepasst.' : '') });
  if (ab === null || !/^\d{4}-\d{2}$/.test(ab)) { renderPage(); return; }
  versBetragSetzen(v, ab, neu);
  saveData();
  if (typeof updateBadges === 'function') updateBadges();
  renderPage();
  showToast((v.name || 'Vertrag') + ': ' + fmtEur(neu) + ' ab ' + monthLabel(ab) + (f ? ' – Fixkost angepasst' : ''));
}
// Hinweise im Versicherungs-Detail: Verlauf, Abweichung zur Fixkost, Kündigung, Folgetarif.
function versDetailHinweise(v, f) {
  const box = (farbe, html) => '<div style="margin-top:10px;padding:8px 12px;border-radius:8px;font-size:12px;border:1px solid ' + farbe + '">' + html + '</div>';
  let out = '';
  if (v.gekuendigtZum) {
    const nf = v.nachfolgerId && getVersicherungen().find(x => String(x.id) === String(v.nachfolgerId));
    out += box('var(--red)', '🚫 <strong>Gekündigt zum ' + datumDE(v.gekuendigtZum) + '</strong>' + (v.gekuendigtAm ? ' (eingetragen am ' + datumDE(v.gekuendigtAm) + ')' : '') +
      (nf ? ' · Folgetarif: <a href="#" onclick="selectVers(\'' + nf.id + '\');return false">' + escapeHtml(nf.name || '') + '</a> ab ' + monthLabel(nf.start) : ''));
  }
  if (v.vorgaengerId) {
    const vg = getVersicherungen().find(x => String(x.id) === String(v.vorgaengerId));
    if (vg) out += box('var(--border)', '↪ Ersetzt <a href="#" onclick="selectVers(\'' + vg.id + '\');return false">' + escapeHtml(vg.name || '') + '</a>' + (vg.gekuendigtZum ? ' (gekündigt zum ' + datumDE(vg.gekuendigtZum) + ')' : ''));
  }
  if ((v.betraege || []).length) {
    const l = v.betraege.slice().sort((a, b) => b.ab.localeCompare(a.ab));
    out += box('var(--border)', '<strong>Beitragsverlauf</strong><br>' + l.map(a => 'ab ' + monthLabel(a.ab) + ': ' + fmtEur(a.amount) + (a.am ? ' <span style="color:var(--muted)">(geändert am ' + datumDE(a.am) + ')</span>' : '')).join('<br>') +
      '<br><span style="color:var(--muted)">davor: ' + fmtEur(+v.amount || 0) + '</span>');
  }
  if (f && !hatAktiveDynamik(f)) {
    const m = vpBezugsMonat(), soll = versZuFix(v, f, versBetrag(v, m)), ist = fixkostBetrag(f, m);
    if (Math.abs(soll - ist) >= 0.01) {
      out += box('#d97706', '⚠ Die Fixkost „' + escapeHtml(f.name || '') + '" bucht in ' + monthLabel(m) + ' <strong>' + fmtEur(ist) + '</strong>, laut Vertrag wären es <strong>' + fmtEur(soll) + '</strong>. ' +
        '<button class="btn btn-ghost btn-sm" onclick="versAngleichen(\'' + v.id + '\')">Fixkost angleichen</button>');
    }
  }
  return out;
}
async function versAngleichen(id) {
  const v = getVersicherungen().find(x => String(x.id) === String(id));
  const f = v && versFixLinked(v);
  if (!f || !requireUnlocked()) return;
  const ab = await uiPrompt({ title: 'Fixkost angleichen', icon: '🔗', type: 'month', value: vpBezugsMonat(), okLabel: 'Angleichen',
    message: 'Ab welchem Monat soll „' + escapeHtml(f.name || '') + '" den Betrag laut Vertrag buchen?' });
  if (ab === null || !/^\d{4}-\d{2}$/.test(ab)) return;
  fixkostBetragSetzen(f, ab, versZuFix(v, f, versBetrag(v, ab)), true);
  saveData(); renderPage();
  showToast('Fixkost angeglichen ab ' + monthLabel(ab));
}
// Kleine Zusatzinfos in der Fixkosten-Tabelle (Verknüpfung, Kündigung, Folgetarif).
function fixVertragsInfo(f) {
  const t = [];
  const v = versFuerFix(f);
  if (v) t.push('<span title="Verknüpft mit Vertrag „' + escapeHtml(v.name || '') + '" – Betragsänderungen gelten für beide">' + vtArtInfo(vtArt(v))[1] + ' ' + escapeHtml(v.name || 'Vertrag') + '</span>');
  const fi = v && vtFristInfo(v);
  if (fi && fi.kuendBis && fi.tage <= 90) t.push('<span style="color:' + (fi.tage <= 30 ? 'var(--red)' : '#d97706') + '">✂️ kündbar bis ' + datumDE(fi.kuendBis) + '</span>');
  if (f.gekuendigtZum) t.push('<span style="color:var(--red)">🚫 gekündigt zum ' + datumDE(f.gekuendigtZum) + '</span>');
  if (f.vorgaengerId) t.push('<span>↪ Folgetarif</span>');
  return t.length ? '<div style="font-size:10px;color:var(--muted);margin-top:2px;white-space:nowrap">' + t.join(' · ') + '</div>' : '';
}
// ── Kündigen zum Datum (optional mit Folgetarif) ───────────────────────────
// Letzter Monat, in dem noch abgebucht wird: Liegt der Abbuchungstag nach dem
// Kündigungsdatum, ist der Vormonat der letzte.
function vkLetzterMonat(datum, tag) {
  const ym = datum.slice(0, 7);
  return (+tag || 1) <= +datum.slice(8, 10) ? ym : monthShift(ym, -1);
}
function vkMonatsende(ym) {
  const [y, m] = ym.split('-').map(Number);
  return ym + '-' + String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0');
}
// Setzt die Kündigung um (ohne UI) – testbar. o = { zum, ersetzen, name, anbieter, betrag, start }
function vertragKuendigungAnwenden(f, v, o) {
  const lm = vkLetzterMonat(o.zum, f ? f.day : 1);
  (v ? versFixAlle(v) : (f ? [f] : [])).forEach(fx => {
    fx.laufzeitEnde = lm; fx.gekuendigtZum = o.zum; fx.gekuendigtAm = today();
    if (!fx.end || lm < fx.end) fx.end = lm;
  });
  if (v) { v.end = lm; v.gekuendigtZum = o.zum; v.gekuendigtAm = today(); }
  if (!o.ersetzen) return { lm };
  const start = o.start, betrag = Math.round((+o.betrag || 0) * 100) / 100;
  let nv = null, nf = null;
  if (v) {
    nv = Object.assign({}, v, { id: uid(), name: o.name || v.name, anbieter: o.anbieter || '', police: '', amount: betrag, start, end: '',
      docName: '', docPath: '', fixId: '', note: 'Folgetarif von „' + (v.name || '') + '"', vorgaengerId: v.id });
    ['betraege', 'gekuendigtZum', 'gekuendigtAm', 'nachfolgerId', 'laufzeitBis', 'preisgarantieBis', 'kundennummer'].forEach(k => delete nv[k]);
    getVersicherungen().push(nv);
    v.nachfolgerId = nv.id;
  }
  if (f) {
    const sy = getSelectedYear(), yNeu = start.slice(0, 4);
    const zielJahr = (state.years[yNeu] && state.years[yNeu].status !== 'closed') ? yNeu : sy;
    nf = { id: uid(), name: o.name || f.name, category: f.category, cat: f.cat, interval: f.interval, day: f.day, kontoId: f.kontoId,
      start, end: (yNeu > zielJahr ? yNeu : zielJahr) + '-12', vorgaengerId: f.id };
    nf.amount = nv ? versZuFix(nv, nf, betrag) : betrag;
    if (nv) { nf.versId = nv.id; nv.fixId = nf.id; }
    state.years[zielJahr].fixkosten.push(nf);
    f.nachfolgerId = nf.id;
    // Bereits angelegte Folgejahre bekommen den neuen Tarif ebenfalls
    Object.keys(state.years).filter(y => y > zielJahr && state.years[y].status !== 'closed').forEach(y => {
      const c = Object.assign({}, nf, { id: uid(), start: jwNaechsteFaelligkeit(nf, y + '-01'), end: y + '-12' });
      state.years[y].fixkosten.push(c);
    });
  }
  return { lm, nv, nf };
}
function vertragKuendigen(art, id) {
  if (!requireUnlocked()) return;
  let v = null, f = null;
  if (art === 'vers') { v = getVersicherungen().find(x => String(x.id) === String(id)); if (!v) return; f = versFixLinked(v); }
  else { f = (state.fixkosten || []).find(x => String(x.id) === String(id)); if (!f) return; v = versFuerFix(f); }
  const name = (v && v.name) || (f && f.name) || 'Vertrag';
  const basisM = (f && f.laufzeitEnde) || (v && v.end) || monthShift(thisMonth(), 2);
  const fi = v ? vtFristInfo(v) : null;
  const st = { zum: fi ? (fi.ende || fi.fruehestesEnde) : vkMonatsende(basisM), ersetzen: false, name, anbieter: (v && v.anbieter) || '', betrag: '', start: '',
    schreiben: !!(v && v.name && v.anbieter && v.police) };
  const einheit = v ? 'je ' + (v.zahlweise || 'Zahlung') : (+(f && f.interval) || 1) === 1 ? 'pro Monat' : 'je Abbuchung';
  const feld = 'padding:8px 10px;border:1px solid var(--border);border-radius:8px;background:var(--surface-2);color:var(--text);font-size:14px;width:100%';
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  document.body.appendChild(overlay);
  const zu = () => { document.removeEventListener('keydown', kh); overlay.remove(); };
  function kh(e) { if (e.key === 'Escape') zu(); }
  document.addEventListener('keydown', kh);
  function render() {
    const lm = /^\d{4}-\d{2}-\d{2}$/.test(st.zum) ? vkLetzterMonat(st.zum, f ? f.day : 1) : '';
    if (lm && !st.startGesetzt) st.start = monthShift(lm, 1);
    const akt = v ? versBetrag(v, thisMonth()) : fixkostBetrag(f, vpBezugsMonat());
    overlay.innerHTML =
      '<div class="modal" style="max-width:540px;padding:0">' +
        '<div style="padding:18px 22px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:12px">' +
          '<div style="font-size:28px;line-height:1">🚫</div>' +
          '<div><h3 style="margin:0;font-size:16px;font-weight:600">Kündigen – ' + escapeHtml(name) + '</h3>' +
          '<div style="font-size:12px;color:var(--muted)">Aktuell ' + fmtEur(akt) + ' ' + einheit + (f && v ? ' · Versicherung und Fixkost werden gemeinsam beendet' : '') + '</div></div>' +
        '</div>' +
        '<div style="padding:18px 22px">' +
          '<label style="font-size:12px;display:block">Gekündigt zum<br><input id="_vk_zum" type="date" value="' + st.zum + '" style="' + feld + '"></label>' +
          (lm && f ? '<div style="font-size:12px;color:var(--muted);margin-top:6px">Letzte Abbuchung: <strong>' + monthLabel(lm) + '</strong> (fällig am ' + (+f.day || 1) + '.)</div>' : '') +
          '<label style="display:flex;align-items:center;gap:8px;margin-top:16px;font-size:13px;font-weight:600"><input id="_vk_ers" type="checkbox" style="width:16px;height:16px;margin:0"' + (st.ersetzen ? ' checked' : '') + '> Durch neuen Tarif ersetzen (z. B. Stromwechsel)</label>' +
          (st.ersetzen
            ? '<div style="display:flex;flex-wrap:wrap;gap:10px;margin-top:10px">' +
                '<label style="font-size:12px;flex:1 1 220px">Name<input id="_vk_name" type="text" value="' + escapeHtml(st.name) + '" style="' + feld + '"></label>' +
                (v ? '<label style="font-size:12px;flex:1 1 180px">Neuer Anbieter<input id="_vk_anb" type="text" value="' + escapeHtml(st.anbieter) + '" style="' + feld + '"></label>' : '') +
                '<label style="font-size:12px;flex:1 1 140px">Betrag ' + einheit + ' (' + currencySymbol() + ')<input id="_vk_betrag" type="number" step="0.01" min="0" value="' + escapeHtml(String(st.betrag)) + '" style="' + feld + '"></label>' +
                '<label style="font-size:12px;flex:1 1 140px">Beginn<input id="_vk_start" type="month" value="' + st.start + '" style="' + feld + '"></label>' +
              '</div>' +
              '<div style="font-size:11px;color:var(--muted);margin-top:6px">Kategorie, Konto, Rhythmus und Fälligkeitstag werden übernommen' + (v ? '; eine neue Versicherung wird angelegt und mit der neuen Fixkost verknüpft' : '') + '.</div>'
            : '') +
          (st.schreiben ? '<label style="display:flex;align-items:center;gap:8px;margin-top:14px;font-size:13px"><input id="_vk_brief" type="checkbox" style="width:16px;height:16px;margin:0" checked> Danach Kündigungsschreiben erstellen</label>' : '') +
        '</div>' +
        '<div style="padding:14px 22px;border-top:1px solid var(--border);display:flex;justify-content:flex-end;gap:8px;background:var(--surface);border-radius:0 0 14px 14px">' +
          '<button class="btn btn-ghost" data-vk="zu">Abbrechen</button><button class="btn btn-primary" data-vk="ok">Kündigung eintragen</button>' +
        '</div>' +
      '</div>';
  }
  const lesen = () => {
    const q = s => overlay.querySelector(s);
    if (q('#_vk_zum')) st.zum = q('#_vk_zum').value;
    if (q('#_vk_name')) st.name = q('#_vk_name').value;
    if (q('#_vk_anb')) st.anbieter = q('#_vk_anb').value;
    if (q('#_vk_betrag')) st.betrag = q('#_vk_betrag').value;
    if (q('#_vk_start')) { if (q('#_vk_start').value !== st.start) st.startGesetzt = true; st.start = q('#_vk_start').value; }
    if (q('#_vk_brief')) st.brief = q('#_vk_brief').checked;
  };
  overlay.addEventListener('change', e => {
    if (e.target.id === '_vk_ers') { lesen(); st.ersetzen = e.target.checked; render(); }
    else if (e.target.id === '_vk_zum') { lesen(); render(); }
  });
  overlay.addEventListener('click', e => {
    const b = e.target.closest && e.target.closest('[data-vk]');
    if (!b) return;
    if (b.dataset.vk === 'zu') { zu(); return; }
    lesen();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(st.zum)) { showToast('Bitte das Kündigungsdatum wählen', 'error'); return; }
    const betrag = parseFloat(String(st.betrag).replace(',', '.'));
    if (st.ersetzen && (!(betrag >= 0) || !/^\d{4}-\d{2}$/.test(st.start))) { showToast('Bitte Betrag und Beginn des neuen Tarifs eintragen', 'error'); return; }
    const r = vertragKuendigungAnwenden(f, v, { zum: st.zum, ersetzen: st.ersetzen, name: st.name.trim(), anbieter: st.anbieter.trim(), betrag, start: st.start });
    saveData();
    if (typeof updateBadges === 'function') updateBadges();
    zu();
    if (r.nv && currentPage === 'versicherungen') selectedVersId = r.nv.id;
    renderPage();
    showToast(name + ': gekündigt zum ' + datumDE(st.zum) + (r.nf || r.nv ? ' – neuer Tarif ab ' + monthLabel(st.start) : ''));
    if (st.schreiben && st.brief !== false && v) setTimeout(() => versKuendigen(v.id), 300);
  });
  render();
}
window.versBetragAendern = versBetragAendern;
window.versAngleichen    = versAngleichen;
window.vertragKuendigen  = vertragKuendigen;
window.setVtFilter       = setVtFilter;
window.fixVertragAnlegen = fixVertragAnlegen;
// Dialog „Betrag ändern" für einen Vertrag.
function openBetragModal(id) {
  if (!requireUnlocked()) return;
  const f = (state.fixkosten || []).find(x => String(x.id) === String(id));
  if (!f) return;
  const feld = 'padding:8px 10px;border:1px solid var(--border);border-radius:8px;background:var(--surface-2);color:var(--text);font-size:14px';
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  document.body.appendChild(overlay);
  const zu = () => { document.removeEventListener('keydown', kh); overlay.remove(); renderPage(); };
  function kh(e) { if (e.key === 'Escape') zu(); }
  document.addEventListener('keydown', kh);
  function render() {
    const m = vpBezugsMonat();
    const liste = (f.betraege || []).slice().sort((a, b) => b.ab.localeCompare(a.ab));
    overlay.innerHTML =
      '<div class="modal" style="max-width:480px;padding:0">' +
        '<div style="padding:18px 22px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:12px">' +
          '<div style="font-size:28px;line-height:1">✏️</div>' +
          '<div><h3 style="margin:0;font-size:16px;font-weight:600">Betrag ändern – ' + escapeHtml(f.name || 'Vertrag') + '</h3>' +
          '<div style="font-size:12px;color:var(--muted)">Aktuell ' + fmtEur(fixkostBetrag(f, m)) + ' (' + monthLabel(m) + '). Der Vertrag läuft weiter, nur der Betrag ändert sich ab dem gewählten Monat.' +
            (versFuerFix(f) ? ' Die verknüpfte Versicherung „' + escapeHtml(versFuerFix(f).name || '') + '" wird mit angepasst.' : '') + '</div></div>' +
        '</div>' +
        '<div style="padding:18px 22px">' +
          '<div style="display:flex;gap:10px;flex-wrap:wrap">' +
            '<label style="font-size:12px;flex:1 1 150px">Neuer Betrag (' + currencySymbol() + ')<br><input id="_vb_amt" type="number" step="0.01" min="0" style="' + feld + ';width:100%"></label>' +
            '<label style="font-size:12px;flex:1 1 150px">Gilt ab<br><input id="_vb_ab" type="month" value="' + m + '" style="' + feld + ';width:100%"></label>' +
          '</div>' +
          '<div style="font-size:11px;color:var(--muted);margin-top:6px">Frühere Monate behalten ihren alten Betrag – Kontostand und Auswertungen der Vergangenheit bleiben richtig.' +
            (hatAktiveDynamik(f) ? ' Die ⚡ Dynamik rechnet ab dem nächsten Termin auf den neuen Betrag auf.' : '') + '</div>' +
          '<div style="margin-top:14px;font-size:13px">' +
            '<div style="font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;margin-bottom:4px">Verlauf</div>' +
            liste.map(a => '<div style="display:flex;align-items:center;gap:8px;padding:4px 0;border-bottom:1px solid var(--border)"><span style="flex:1">ab ' + monthLabel(a.ab) + (a.am ? ' <span style="font-size:11px;color:var(--muted)">(geändert am ' + datumDE(a.am) + ')</span>' : '') + '</span><strong>' + fmtEur(a.amount) + '</strong>' +
              '<button class="btn-icon danger" data-vb-del="' + a.ab + '" title="Änderung entfernen">×</button></div>').join('') +
            '<div style="display:flex;gap:8px;padding:4px 0;color:var(--muted)"><span style="flex:1">Grundbetrag (ab ' + monthLabel(f.start || m) + ')</span><span>' + fmtEur(+f.amount || 0) + '</span></div>' +
          '</div>' +
        '</div>' +
        '<div style="padding:14px 22px;border-top:1px solid var(--border);display:flex;justify-content:flex-end;gap:8px;background:var(--surface);border-radius:0 0 14px 14px">' +
          '<button class="btn btn-ghost" data-vb="zu">Schließen</button><button class="btn btn-primary" data-vb="ok">Änderung speichern</button>' +
        '</div>' +
      '</div>';
    setTimeout(() => { const i = overlay.querySelector('#_vb_amt'); if (i) i.focus(); }, 50);
  }
  overlay.addEventListener('click', e => {
    const del = e.target.closest && e.target.closest('[data-vb-del]');
    if (del) { fixkostBetragLoeschen(f, del.dataset.vbDel); saveData(); render(); return; }
    const b = e.target.closest && e.target.closest('[data-vb]');
    if (!b) return;
    if (b.dataset.vb === 'zu') { zu(); return; }
    const n = parseFloat(String(overlay.querySelector('#_vb_amt').value).replace(',', '.'));
    const ab = overlay.querySelector('#_vb_ab').value;
    if (!(n >= 0)) { showToast('Bitte den neuen Betrag eingeben', 'error'); return; }
    if (!fixkostBetragSetzen(f, ab, n)) { showToast('Bitte einen Monat wählen', 'error'); return; }
    saveData();
    if (typeof updateBadges === 'function') updateBadges();
    showToast((f.name || 'Vertrag') + ': ' + fmtEur(n) + ' ab ' + monthLabel(ab));
    zu();
  });
  render();
}
// „Verträge prüfen": alle laufenden Verträge auf einen Blick, neue Beträge mit
// „gilt ab" eintragen. Jederzeit manuell (Fixkosten-Seite) und – wenn gewünscht –
// automatisch alle X Monate (state.config.vertragsCheck = { intervall, letzter }).
function vpCfg() {
  if (!state.config) state.config = {};
  const c = state.config.vertragsCheck || (state.config.vertragsCheck = {});
  c.intervall = [1, 3, 6, 12].includes(+c.intervall) ? +c.intervall : 0;
  return c;
}
function vpFaellig(heuteIso) {
  const c = vpCfg();
  if (!c.intervall) return false;
  if (!c.letzter) return true;
  return monthDiff(c.letzter.slice(0, 7), heuteIso.slice(0, 7)) >= c.intervall;
}
function vertraegePruefen() {
  if (!requireUnlocked()) return;
  const m = vpBezugsMonat(), c = vpCfg();
  const zeilen = (state.fixkosten || []).filter(f => !(f.end && f.end < m))
    .sort((a, b) => String(a.category || a.cat || '').localeCompare(String(b.category || b.cat || '')) || String(a.name || '').localeCompare(String(b.name || '')))
    .map(f => ({ f, neu: '', ab: m }));
  const num = 'style="width:110px;text-align:right;padding:5px 7px;border:1px solid var(--border);border-radius:6px;background:var(--surface-2);color:var(--text)"';
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  const rows = zeilen.map((z, i) => {
    const f = z.f, iv = +f.interval || 1, akt = fixkostBetrag(f, m);
    const hinweise = [];
    const zukunft = (f.betraege || []).filter(a => a.ab > m).sort((a, b) => a.ab.localeCompare(b.ab))[0];
    if (zukunft) hinweise.push('ab ' + monthLabel(zukunft.ab) + ': ' + fmtEur(zukunft.amount));
    if (versFuerFix(f)) hinweise.push('🛡️ mit Versicherung verknüpft');
    if (f.gekuendigtZum) hinweise.push('🚫 gekündigt zum ' + datumDE(f.gekuendigtZum));
    if (hatAktiveDynamik(f)) hinweise.push('⚡ Dynamik');
    if (f.laufzeitEnde) hinweise.push('endet ' + monthLabel(f.laufzeitEnde));
    if (f.sparenLink) hinweise.push('Sparplan');
    return '<tr><td><strong>' + escapeHtml(f.name || '–') + '</strong><div style="font-size:11px;color:var(--muted)">' + escapeHtml(f.category || f.cat || '') + ' · ' + (JW_RHYTHMUS[iv] || 'alle ' + iv + ' Monate') + '</div></td>' +
      '<td class="amount">' + fmtEur(akt) + '</td>' +
      '<td><input type="number" step="0.01" min="0" data-vp="neu" data-i="' + i + '" placeholder="' + akt.toFixed(2) + '" ' + num + '></td>' +
      '<td><input type="month" data-vp="ab" data-i="' + i + '" value="' + m + '" style="padding:5px 7px;border:1px solid var(--border);border-radius:6px;background:var(--surface-2);color:var(--text)"></td>' +
      '<td style="font-size:11px;color:var(--muted)">' + hinweise.join(' · ') + '</td></tr>';
  }).join('');
  const summe = zeilen.reduce((s, z) => s + fixkostBetrag(z.f, m) / (+z.f.interval || 1), 0);
  overlay.innerHTML =
    '<div class="modal" style="width:min(860px,96vw);max-width:860px;padding:0;max-height:92vh;display:flex;flex-direction:column">' +
      '<div style="padding:16px 22px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:12px">' +
        '<div style="font-size:28px;line-height:1">🔍</div>' +
        '<div><h3 style="margin:0;font-size:16px;font-weight:600">Verträge prüfen</h3>' +
        '<div style="font-size:12px;color:var(--muted)">Stimmen die Beträge noch? Trag nur dort einen neuen Betrag ein, wo sich etwas geändert hat – er gilt ab dem gewählten Monat.' +
          (c.letzter ? ' Zuletzt geprüft: ' + c.letzter.split('-').reverse().join('.') + '.' : '') + '</div></div>' +
      '</div>' +
      '<div style="padding:16px 22px;overflow:auto;flex:1">' +
        (zeilen.length
          ? '<div class="table-wrap"><table><thead><tr><th>Vertrag</th><th style="text-align:right">Aktuell (' + monthLabel(m) + ')</th><th>Neuer Betrag</th><th>Gilt ab</th><th>Hinweis</th></tr></thead><tbody>' + rows +
            '</tbody><tfoot><tr><td><strong>Pro Monat (umgerechnet)</strong></td><td class="amount"><strong>' + fmtEur(summe) + '</strong></td><td></td><td></td><td></td></tr></tfoot></table></div>'
          : '<div style="font-size:13px;color:var(--muted)">Keine laufenden Verträge in ' + getSelectedYear() + '.</div>') +
        '<div style="margin-top:14px;font-size:13px;display:flex;align-items:center;gap:8px;flex-wrap:wrap">🔔 Automatisch ans Prüfen erinnern: ' +
          '<select id="_vp_iv" style="padding:5px 7px;border:1px solid var(--border);border-radius:6px;background:var(--surface-2);color:var(--text)">' +
            [[0, 'nie'], [1, 'jeden Monat'], [3, 'alle 3 Monate'], [6, 'alle 6 Monate'], [12, 'einmal im Jahr']].map(o => '<option value="' + o[0] + '"' + (c.intervall === o[0] ? ' selected' : '') + '>' + o[1] + '</option>').join('') +
          '</select></div>' +
      '</div>' +
      '<div style="padding:12px 22px;border-top:1px solid var(--border);display:flex;justify-content:flex-end;gap:8px;background:var(--surface);border-radius:0 0 14px 14px">' +
        '<button class="btn btn-ghost" data-vp-btn="zu">Abbrechen</button><button class="btn btn-primary" data-vp-btn="ok">Geprüft – speichern</button>' +
      '</div>' +
    '</div>';
  document.body.appendChild(overlay);
  overlay.addEventListener('change', e => {
    const t = e.target;
    if (t.dataset && t.dataset.vp) zeilen[+t.dataset.i][t.dataset.vp] = t.value;
  });
  overlay.addEventListener('click', e => {
    const b = e.target.closest && e.target.closest('[data-vp-btn]');
    if (!b) return;
    if (b.dataset.vpBtn === 'zu') { overlay.remove(); return; }
    let geaendert = 0;
    for (const z of zeilen) {
      if (String(z.neu).trim() === '') continue;
      const n = parseFloat(String(z.neu).replace(',', '.'));
      if (!(n >= 0) || !/^\d{4}-\d{2}$/.test(z.ab)) { showToast('Bitte Betrag und Monat bei „' + (z.f.name || 'Vertrag') + '" prüfen', 'error'); return; }
      if (Math.abs(n - fixkostBetrag(z.f, z.ab)) < 0.01) continue;
      fixkostBetragSetzen(z.f, z.ab, n);
      geaendert++;
    }
    c.intervall = +overlay.querySelector('#_vp_iv').value || 0;
    c.letzter = azHeute();
    delete c.spaeterAm;
    saveData();
    if (typeof updateBadges === 'function') updateBadges();
    overlay.remove();
    renderPage();
    showToast('Verträge geprüft' + (geaendert ? ' – ' + geaendert + (geaendert === 1 ? ' Betrag' : ' Beträge') + ' geändert' : ' – keine Änderung'));
  });
}
// Beim Start: nach Ablauf des Intervalls ans Prüfen erinnern (nur im laufenden Jahr).
async function vertragsCheckPruefung() {
  const c = vpCfg(), heute = azHeute();
  if (!vpFaellig(heute) || c.spaeterAm === heute) return;
  if (getSelectedYear() !== heute.slice(0, 4) || isSelectedYearLocked()) return;
  if (document.querySelector('.modal-overlay:not(.hidden)')) return;
  const ok = await uiConfirm({ title: 'Verträge prüfen?', icon: '🔍',
    message: c.letzter ? 'Die letzte Prüfung war am ' + c.letzter.split('-').reverse().join('.') + '. Stimmen die Beträge deiner Verträge noch?'
                       : 'Stimmen die Beträge deiner Verträge noch?',
    okLabel: 'Jetzt prüfen', cancelLabel: 'Später' });
  if (!ok) { c.spaeterAm = heute; saveData(); return; }
  vertraegePruefen();
}
window.openBetragModal  = openBetragModal;
window.vertraegePruefen = vertraegePruefen;

// ════════════════════════════════════════════════════════════════════════════
// JAHRESWECHSEL-ASSISTENT
// ════════════════════════════════════════════════════════════════════════════
// Ab dem 01.01. fragt die App beim Start, ob das neue Jahr angelegt werden soll.
// Der Assistent geht in drei Schritten durch: (1) Verträge prüfen, (2) Kontostände,
// Depot und Zähler abgleichen, (3) Zusammenfassung des Vorjahres. Erst „Jahr
// anlegen" ändert Daten – Abbrechen lässt alles unverändert.
// jwPlan() sammelt die Übernahme ohne Seiteneffekte, jwAnwenden() setzt sie um.
const JW_RHYTHMUS = { 1: 'monatlich', 2: 'alle 2 Monate', 3: 'vierteljährlich', 6: 'halbjährlich', 12: 'jährlich' };
function jwRund(n) { return Math.round((+n || 0) * 100) / 100; }
// Führt fn mit temporär gewähltem Jahr aus (kontoSaldo/getKonten/state.* lesen
// immer das gewählte Jahr).
function jwMitJahr(yr, fn) {
  const orig = state.selectedYear;
  state.selectedYear = Number(yr);
  try { return fn(); } finally { state.selectedYear = orig; }
}
// Nächster Fälligkeitsmonat ≥ abM im Rhythmus der Fixkost. Der Rhythmus hängt am
// Startmonat (fixkostenAktivImMonat) – ein Vertrag „jährlich im Juni" muss auch
// im neuen Jahr im Juni fällig sein, nicht im Januar.
function jwNaechsteFaelligkeit(f, abM) {
  const iv = +f.interval || 1;
  if (iv <= 1 || !f.start) return abM;
  let d = monthDiff(f.start, abM) % iv;
  if (d < 0) d += iv;
  return d === 0 ? abM : monthShift(abM, iv - d);
}
function jwFixkostPlan(f, ny) {
  const prev = String(+ny - 1);
  let uebernehmen = true, grund = '';
  if (f.laufzeitEnde && f.laufzeitEnde < ny + '-01') { uebernehmen = false; grund = 'Vertrag endete ' + f.laufzeitEnde; }
  else if (f.end && f.end < prev + '-12') { uebernehmen = false; grund = 'lief nur bis ' + f.end; }
  const start = jwNaechsteFaelligkeit(f, ny + '-01');
  const end = (f.laufzeitEnde && f.laufzeitEnde >= ny + '-01' && f.laufzeitEnde <= ny + '-12') ? f.laufzeitEnde : ny + '-12';
  if (uebernehmen && start > end) { uebernehmen = false; grund = 'keine Fälligkeit mehr in ' + ny; }
  let betragAlt = null;
  for (let i = 12; i >= 1 && betragAlt === null; i--) {
    const m = prev + '-' + String(i).padStart(2, '0');
    if (fixkostenAktivImMonat(f, m)) betragAlt = fixkostBetrag(f, m);
  }
  // amount = Betrag bei der ersten Fälligkeit im neuen Jahr; ändert ihn der Nutzer
  // im Assistenten, wird daraus eine Betragsänderung ab diesem Monat.
  const amount = fixkostBetrag(f, start);
  return { src: f, uebernehmen, grund, start, end, betragAlt, amount, amountOrig: amount };
}
function jwBetraege(p) {
  const l = (p.src.betraege || []).map(a => Object.assign({}, a));
  if (Math.abs(p.amount - p.amountOrig) < 0.01) return l;
  return l.filter(a => a.ab !== p.start).concat([{ ab: p.start, amount: p.amount }]).sort((a, b) => a.ab.localeCompare(b.ab));
}
// Beträge im neuen Jahr (erste und letzte Fälligkeit) inkl. einer im Assistenten eingetragenen Änderung.
function jwFixkostBetraege(p) {
  const f = Object.assign({}, p.src, { betraege: jwBetraege(p), start: p.start, end: p.end });
  let letzte = p.start;
  const iv = +f.interval || 1;
  while (monthShift(letzte, iv) <= p.end) letzte = monthShift(letzte, iv);
  return { neu: fixkostBetrag(f, p.start), ende: fixkostBetrag(f, letzte) };
}
function jwStartstaendeBerechnen(ny) {
  const prev = String(+ny - 1);
  if (!state.years[prev]) return [];
  return jwMitJahr(prev, () => getKonten(prev).map(k => ({ id: k.id, name: k.name, cashflow: k.cashflow, start: kontoSaldo(k.id, prev + '-12') })));
}
function jwUeblichesGehalt(py) {
  const werte = Object.keys(py.incomeByMonth || {}).sort().map(m => +(py.incomeByMonth[m] || {}).gehalt || 0).filter(v => v > 0).slice(-6);
  let best = 0, n = 0;
  werte.forEach(v => { const c = werte.filter(x => x === v).length; if (c >= n) { n = c; best = v; } });
  return best;
}
// Was am Jahresende noch offen ist (Hinweis im Assistenten)
function jwOffenePosten(prev) {
  const py = state.years[prev] || {}, out = [];
  (py.spesen || []).filter(t => t.erhalten === false && +t.allowance > 0).forEach(t => out.push('Reisepauschale ' + fmtEur(+t.allowance) + ' (' + (t.month || '') + ') noch nicht „erhalten"'));
  ['einkaeufe', 'ausgaben'].forEach(c => (py[c] || []).filter(o => o.anteil && o.anteil.offen).forEach(o =>
    out.push('Geteilt: ' + fmtEur(+o.anteil.betrag) + (o.anteil.von ? ' von ' + o.anteil.von : '') + ' für ' + (o.store || o.desc || 'Buchung') + ' offen')));
  return out;
}
// Schlüssel einer Bestandsposition (Papier bzw. Bargeld-Art je Depot)
function jwDepotKey(e) {
  return (e.wertpapier ? e.wertpapier.symbol : 'bar:' + e.kategorie) + '|' + (e.depot || '');
}
// Tatsächliche Stückzahl / Betrag auf einen Bestandseintrag anwenden (Einstand bleibt)
function jwDepotSetzen(e, wert) {
  if (wert === null || wert === undefined || isNaN(wert) || wert < 0) return e;
  if (e.wertpapier) {
    if (typeof e.einstand !== 'number') e.einstand = e.amount;
    const preis = e.units ? e.amount / e.units : (+e.price || 0);
    e.units = Math.round(wert * 1e6) / 1e6; e.amount = jwRund(e.units * preis);
  } else e.amount = jwRund(wert);
  return e;
}
function jwPlan(ny) {
  ny = String(ny);
  const prev = String(+ny - 1);
  const py = state.years[prev] || {};
  const aktiv = (x, feld) => !(x[feld] && x[feld] < ny + '-01');
  let gehalt = 0, nebenjob = 0;
  Object.keys(py.incomeByMonth || {}).sort().forEach(m => {
    const inc = py.incomeByMonth[m] || {};
    if (+inc.nebenjob && !inc.nebenjobAusAz) nebenjob = +inc.nebenjob;
  });
  gehalt = jwUeblichesGehalt(py);
  const zByType = {};
  const zk = z => (z.date || '') + ' ' + (z.time || '');
  (py.zaehler || []).slice().sort((a, b) => zk(a).localeCompare(zk(b))).forEach(z => { zByType[z.type] = z; });
  return {
    ny, prev, prevClosed: py.status === 'closed',
    fixkosten: (py.fixkosten || []).map(f => jwFixkostPlan(f, ny)),
    regel: (py.regelEinnahmen || []).map(r => ({ src: r, uebernehmen: aktiv(r, 'endMonth'), grund: aktiv(r, 'endMonth') ? '' : 'endete ' + r.endMonth })),
    umb: (py.umbuchungen || []).filter(u => u.wiederkehrend).map(u => ({ src: u, uebernehmen: aktiv(u, 'endMonth'), grund: aktiv(u, 'endMonth') ? '' : 'endete ' + u.endMonth })),
    konten: jwStartstaendeBerechnen(ny).map(k => ({ id: k.id, name: k.name, cashflow: k.cashflow, berechnet: k.start, ist: null })),
    depot: buildDepotSnapshot(prev, ny),
    depotIst: {},
    offen: jwOffenePosten(prev),
    zaehler: Object.values(zByType).map(z => ({ src: z, neu: '' })),
    gehalt, nebenjob,
    offeneAuslagen: (py.erstattungen || []).filter(e => e.status !== 'erstattet').length,
    opt: { konten: true, depot: true, zaehler: true, finanzprodukte: true, tabellen: true, auslagen: true },
  };
}
// Tatsächlichen Kontostand zum 31.12. setzen: Korrekturbuchung im Dezember des
// Vorjahres – ersetzt eine bestehende Korrektur des Monats, stapelt nie.
function jwKorrektur(prev, kontoId, ziel) {
  jwMitJahr(prev, () => {
    const m = prev + '-12', yd = state.years[prev];
    yd.ausgaben  = (yd.ausgaben  || []).filter(a => !(a._korrektur && String(a.kontoId) === String(kontoId) && a.month === m));
    yd.einnahmen = (yd.einnahmen || []).filter(e => !(e._korrektur && String(e.kontoId) === String(kontoId) && e.month === m));
    const diff = jwRund(ziel - kontoSaldo(kontoId, m));
    if (Math.abs(diff) < 0.01) return;
    if (diff > 0) yd.einnahmen.push({ id: uid(), month: m, date: prev + '-12-31', source: 'Kontostand-Abgleich (Jahreswechsel)',
      type: 'Sonstiges', amount: diff, bar: false, kontoId, _korrektur: true });
    else yd.ausgaben.push({ id: uid(), month: m, date: prev + '-12-31', desc: 'Kontostand-Abgleich (Jahreswechsel)',
      category: 'Sonstige Ausgaben', amount: Math.abs(diff), kontoId, _korrektur: true });
  });
}
function jwAnwenden(plan) {
  const { ny, prev } = plan;
  const py = state.years[prev] || {};
  state.years[ny] = createEmptyYearData(Number(ny));
  const yd = state.years[ny];
  // 1) Tatsächliche Kontostände → Korrektur im Vorjahr, dann Endstände übernehmen
  if (!plan.prevClosed) plan.konten.forEach(k => { if (k.ist !== null && !isNaN(k.ist)) jwKorrektur(prev, k.id, k.ist); });
  if (plan.opt.konten) {
    const ks = jwStartstaendeBerechnen(ny);
    if (ks.length) {
      yd.konten = ks.map(k => ({ id: k.id, name: k.name, cashflow: k.cashflow, start: +k.start || 0, zinsSatz: +k.zinsSatz || 0 }));
      yd.startBalance = jwRund(ks.reduce((s, k) => s + (+k.start || 0), 0));
      yd.startAusVorjahr = true;
      if (state.config && state.config.incomeKonten && state.config.incomeKonten[prev]) {
        state.config.incomeKonten[ny] = Object.assign({}, state.config.incomeKonten[prev]);
      }
    }
  }
  // 2) Verträge (Fixkosten/Sparpläne) – Rhythmus bleibt am ursprünglichen Monat
  const idMap = {};
  yd.fixkosten = plan.fixkosten.filter(p => p.uebernehmen).map(p => {
    const copy = Object.assign({}, p.src, { id: uid(), start: p.start, end: p.end });
    const betraege = jwBetraege(p);
    if (betraege.length) copy.betraege = betraege; else delete copy.betraege;
    if (Math.abs(p.amount - p.amountOrig) >= 0.01) {
      const v = versFuerFix(copy);
      if (v) versBetragSetzen(v, p.start, fixZuVers(copy, v, p.amount), true);
    }
    if (p.src.dynamik) copy.dynamik = Object.assign({}, p.src.dynamik, { uebersprungen: (p.src.dynamik.uebersprungen || []).slice() });
    if (p.src.sparenLink) copy.sparenLink = Object.assign({}, p.src.sparenLink);
    idMap[String(p.src.id)] = copy.id;
    return copy;
  });
  yd.regelEinnahmen = plan.regel.filter(p => p.uebernehmen).map(p => {
    const r = Object.assign({}, p.src, { id: uid(),
      startMonth: (p.src.startMonth && p.src.startMonth > ny + '-01') ? p.src.startMonth : ny + '-01',
      endMonth: (p.src.endMonth && p.src.endMonth >= ny + '-01') ? p.src.endMonth : '' });
    delete r._eingangNotified;
    if (p.amount !== undefined && p.amount !== null && !isNaN(p.amount)) r.amount = jwRund(p.amount);
    return r;
  });
  yd.umbuchungen = plan.umb.filter(p => p.uebernehmen).map(p => Object.assign({}, p.src, { id: uid(), month: ny + '-01', date: ny + '-01-' + (String(p.src.date||'').slice(8,10) || '01'),
    endMonth: (p.src.endMonth && p.src.endMonth >= ny + '-01') ? p.src.endMonth : '' }));
  // 3) Zähler: letzter Stand als Übertrag + optional aktueller Stand
  if (plan.opt.zaehler) {
    plan.zaehler.forEach(p => {
      const z = p.src;
      // Abgelesener Stand zum Jahreswechsel: schließt das alte Jahr ab und ist der
      // Startwert des neuen – so zählt der Verbrauch ins richtige Jahr.
      const abgelesen = String(p.neu).trim() !== '' && !isNaN(+p.neu);
      const wert = abgelesen ? +p.neu : z.value;
      const basis = { type: z.type, value: wert, einheit: z.einheit, einheitCustom: z.einheitCustom };
      if (abgelesen && !plan.prevClosed) {
        py.zaehler = py.zaehler || [];
        py.zaehler.push(Object.assign({ id: uid(), date: prev + '-12-31', time: '23:59', note: 'Jahreswechsel' }, basis));
      }
      yd.zaehler.push(Object.assign({ id: uid(), date: ny + '-01-01', time: '', note: 'Übertrag ' + prev + (abgelesen ? '' : ' (abgelesen ' + (z.date || '?') + ')') }, basis));
    });
  }
  // 4) Depot/Sparen als Bestand (neu berechnet – die Kontokorrektur ändert daran nichts)
  if (plan.opt.depot) yd.sparen = buildDepotSnapshot(prev, ny)
    .map(e => jwDepotSetzen(e, (plan.depotIst || {})[jwDepotKey(e)]))
    .filter(e => Math.abs(e.wertpapier ? e.units : e.amount) > 1e-9);
  if (plan.konten.some(k => k.ist !== null) && azHeute() >= ny + '-01-01') yd.istAbgleichAm = azHeute();
  // 5) Feste Einnahmen
  Object.keys(yd.incomeByMonth).forEach(m => {
    if (plan.gehalt > 0) yd.incomeByMonth[m].gehalt = jwRund(plan.gehalt);
    if (plan.nebenjob > 0 && !azAktiv()) yd.incomeByMonth[m].nebenjob = jwRund(plan.nebenjob);
  });
  // 6) Finanzprodukte (Verknüpfung auf die neuen Fixkosten-IDs umhängen), Tabellen
  if (plan.opt.finanzprodukte) {
    yd.finanzprodukte = JSON.parse(JSON.stringify(py.finanzprodukte || [])).map(fp => {
      if (fp.fixkostenId != null) {
        const neu = idMap[String(fp.fixkostenId)];
        if (neu) fp.fixkostenId = neu; else delete fp.fixkostenId;
      }
      return fp;
    });
  }
  if (plan.opt.tabellen) yd.tabellen = JSON.parse(JSON.stringify(py.tabellen || []));
  // 7) Offene Auslagen: Erstattung kommt erst im neuen Jahr → dort weiterführen
  if (plan.opt.auslagen) {
    yd.erstattungen = (py.erstattungen || []).filter(e => e.status !== 'erstattet')
      .map(e => Object.assign({}, e, { id: uid(), uebertragAus: prev }));
  }
  if (typeof azSyncEinnahmen === 'function') azSyncEinnahmen();
  saveData();
}
// Zusammenfassung eines Jahres (für Schritt 3 und die Jahresübersicht).
function jwZusammenfassung(yr) {
  yr = String(yr);
  return jwMitJahr(yr, () => {
    const t = { gehalt: 0, nebenjob: 0, sonstige: 0, einnahmen: 0, fix: 0, eink: 0, ausg: 0, ausgaben: 0, spesen: 0, cashflow: 0 };
    monthsBetween(yr + '-01', yr + '-12').forEach(m => {
      const f = monthFinancials(m, false);
      t.gehalt += incomeReceived(m, 'gehalt') ? (+f.inc.gehalt || 0) : 0;
      t.nebenjob += incomeReceived(m, 'nebenjob') ? (+f.inc.nebenjob || 0) : 0;
      t.sonstige += f.extraIncome; t.einnahmen += f.totalIncome;
      t.fix += f.fixTotal; t.eink += f.einkTotal; t.ausg += f.ausgTotal; t.ausgaben += f.totalExpenses;
      t.spesen += f.spesenSaldo; t.cashflow += f.cashflow;
    });
    Object.keys(t).forEach(k => { t[k] = jwRund(t[k]); });
    const kats = {};
    (state.ausgaben || []).filter(a => !a._korrektur).forEach(a => { const k = a.category || 'Sonstige'; kats[k] = (kats[k] || 0) + (+a.amount || 0); });
    const top = Object.keys(kats).map(k => ({ name: k, summe: jwRund(kats[k]) })).sort((a, b) => b.summe - a.summe).slice(0, 5);
    const konten = getKonten(yr).map(k => ({ name: k.name, start: +k.start || 0, ende: kontoSaldo(k.id, yr + '-12') }));
    let depotEinstand = 0, depotWert = 0, kursFehlt = 0;
    buildDepotSnapshot(yr, String(+yr + 1)).forEach(s => {
      depotEinstand += (typeof s.einstand === 'number' ? s.einstand : s.amount) || 0;
      depotWert += +s.amount || 0;
      if (s.kursFehlt) kursFehlt++;
    });
    let azMinuten = 0;
    if (azAktiv()) azDokuZeilen(azListe()).forEach(z => { if (z.datum.slice(0, 4) === yr) azMinuten += z.minuten; });
    return { jahr: yr, t, top, konten, depotEinstand: jwRund(depotEinstand), depotWert: jwRund(depotWert), kursFehlt, azMinuten,
      sparquote: t.einnahmen > 0 ? t.cashflow / t.einnahmen : null };
  });
}
function jwZusammenfassungHtml(z) {
  const zeile = (l, v, fett, farbe) => '<div style="display:flex;justify-content:space-between;padding:3px 0;font-size:13px' + (fett ? ';font-weight:700;border-top:1px solid var(--border);margin-top:4px;padding-top:6px' : '') + '">' +
    '<span>' + l + '</span><span' + (farbe ? ' style="color:' + farbe + '"' : '') + '>' + v + '</span></div>';
  const box = (titel, inhalt) => '<div style="flex:1 1 240px;border:1px solid var(--border);border-radius:10px;padding:12px 14px">' +
    '<div style="font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;margin-bottom:6px">' + titel + '</div>' + inhalt + '</div>';
  const t = z.t;
  const kStart = jwRund(z.konten.reduce((s, k) => s + k.start, 0)), kEnde = jwRund(z.konten.reduce((s, k) => s + k.ende, 0));
  const gv = jwRund(z.depotWert - z.depotEinstand);
  return '<div style="display:flex;flex-wrap:wrap;gap:12px">' +
    box('Einnahmen ' + z.jahr, zeile('Gehalt', fmtEur(t.gehalt)) + zeile('Nebenjob', fmtEur(t.nebenjob)) + zeile('Sonstige / wiederkehrend', fmtEur(t.sonstige)) +
      zeile('Gesamt', fmtEur(t.einnahmen), true)) +
    box('Ausgaben ' + z.jahr, zeile('Fixkosten', fmtEur(t.fix)) + zeile('Einkäufe', fmtEur(t.eink)) + zeile('Ausgaben', fmtEur(t.ausg)) +
      zeile('Gesamt', fmtEur(t.ausgaben), true)) +
    box('Ergebnis', zeile('Spesen-Saldo', fmtEur(t.spesen)) +
      zeile('Überschuss (Cashflow)', (t.cashflow >= 0 ? '+' : '') + fmtEur(t.cashflow), true, t.cashflow >= 0 ? 'var(--green)' : 'var(--red)') +
      (z.sparquote !== null ? zeile('Anteil der Einnahmen', (z.sparquote * 100).toFixed(1).replace('.', ',') + ' %') : '') +
      (z.azMinuten ? zeile('Nebenjob-Stunden', azDauerText(z.azMinuten)) : '')) +
    box('Konten', z.konten.map(k => zeile(escapeHtml(k.name || 'Konto'), fmtEur(k.start) + ' → <strong>' + fmtEur(k.ende) + '</strong>')).join('') +
      zeile('Gesamt', fmtEur(kStart) + ' → ' + fmtEur(kEnde), true)) +
    (z.depotWert || z.depotEinstand ? box('Depot & Sparen', zeile('Eingesetzt', fmtEur(z.depotEinstand)) + zeile('Wert zum Jahresende', fmtEur(z.depotWert)) +
      zeile('Gewinn / Verlust', (gv >= 0 ? '+' : '') + fmtEur(gv), true, gv >= 0 ? 'var(--green)' : 'var(--red)') +
      (z.kursFehlt ? '<div style="font-size:11px;color:#a86b00">' + z.kursFehlt + ' Position(en) ohne aktuellen Kurs – mit Kaufpreis bewertet</div>' : '')) : '') +
    (z.top.length ? box('Größte Ausgaben-Kategorien', z.top.map(k => zeile(escapeHtml(k.name), fmtEur(k.summe))).join('')) : '') +
  '</div>';
}
async function jwPdf(yr) {
  yr = String(yr);
  try {
    const savedSel = state.selectedYear, savedMonths = allMonths2026.slice();
    let html;
    try {
      state.selectedYear = Number(yr);
      allMonths2026.splice(0, allMonths2026.length, ...monthsBetween(yr + '-01', yr + '-12'));
      const { rows, totals } = berichtDatenSammeln(yr);
      html = buildJahresberichtHTML(yr, state.meta.userName || 'Nutzer', totals, rows, { typ: 'jahresabschluss' });
    } finally {
      state.selectedYear = savedSel;
      allMonths2026.splice(0, allMonths2026.length, ...savedMonths);
    }
    if (window.EA && window.EA.printToPdf) { await window.EA.printToPdf({ html, filename: 'Jahresuebersicht_' + yr + '.pdf' }); showToast('PDF erstellt', 'info'); }
    else await uiAlert({ title: 'Nicht verfügbar', icon: '⚠', message: 'Der PDF-Export benötigt die Desktop-App.' });
  } catch (e) { console.error('Jahres-PDF:', e); showToast('PDF konnte nicht erstellt werden', 'error'); }
}
// Der Assistent selbst (dynamisches Overlay, Schritte 1–3).
async function jahreswechselAssistent(ny) {
  ny = String(ny);
  versLinksMigrieren();
  await jwSparenNachtragen(String(+ny - 1));
  const plan = jwPlan(ny);
  const prev = plan.prev;
  let schritt = 1, fertig = null;
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  document.body.appendChild(overlay);
  const zu = () => { overlay.remove(); };
  const cb = (typ, i, an, aus) => '<input type="checkbox" data-jw="' + typ + '" data-i="' + i + '" style="width:16px;height:16px"' + (an ? ' checked' : '') + (aus ? ' disabled' : '') + '>';
  const num = 'style="width:110px;text-align:right;padding:5px 7px;border:1px solid var(--border);border-radius:6px;background:var(--surface-2);color:var(--text)"';
  const monat = m => monthLabel(m);

  function schritt1() {
    let sumAlt = 0, sumNeu = 0;
    const rows = plan.fixkosten.map((p, i) => {
      const f = p.src, iv = +f.interval || 1, b = jwFixkostBetraege(p), dyn = hatAktiveDynamik(f);
      if (p.betragAlt !== null) sumAlt += p.betragAlt / iv;
      if (p.uebernehmen) sumNeu += b.neu / iv;
      const diff = p.betragAlt !== null ? jwRund(b.neu - p.betragAlt) : 0;
      const hinweise = [];
      if (p.grund) hinweise.push(p.grund);
      if (f.sparenLink) hinweise.push('Sparplan');
      if (f.laufzeitEnde && f.laufzeitEnde >= ny + '-01') hinweise.push('endet ' + monat(f.laufzeitEnde));
      if (dyn && b.ende !== b.neu) hinweise.push('⚡ steigt bis ' + monat(p.end) + ' auf ' + fmtEur(b.ende));
      else if (dyn) hinweise.push('⚡ Dynamik');
      if (iv > 1) hinweise.push('fällig ab ' + monat(p.start));
      return '<tr' + (p.uebernehmen ? '' : ' style="opacity:.55"') + '>' +
        '<td>' + cb('fix', i, p.uebernehmen) + '</td>' +
        '<td><strong>' + escapeHtml(f.name || '–') + '</strong><div style="font-size:11px;color:var(--muted)">' + escapeHtml(f.category || f.cat || '') + ' · ' + (JW_RHYTHMUS[iv] || 'alle ' + iv + ' Monate') + '</div></td>' +
        '<td class="amount">' + (p.betragAlt !== null ? fmtEur(p.betragAlt) : '–') + '</td>' +
        '<td class="amount">' + fmtEur(b.neu) + (Math.abs(diff) >= 0.01 ? '<div style="font-size:11px;color:' + (diff > 0 ? 'var(--red)' : 'var(--green)') + '">' + (diff > 0 ? '+' : '') + fmtEur(diff) + '</div>' : '') + '</td>' +
        '<td><input type="number" step="0.01" data-jw="fixamt" data-i="' + i + '" value="' + p.amount.toFixed(2) + '" ' + num + ' title="Neuer Betrag ab ' + monat(p.start) + '"></td>' +
        '<td style="font-size:11px;color:var(--muted)">' + hinweise.join(' · ') + '</td></tr>';
    }).join('');
    const liste = (titel, arr, typ, text) => arr.length
      ? '<div style="font-weight:600;font-size:13px;margin:16px 0 6px">' + titel + '</div><div class="table-wrap"><table><tbody>' +
        arr.map((p, i) => '<tr' + (p.uebernehmen ? '' : ' style="opacity:.55"') + '><td style="width:30px">' + cb(typ, i, p.uebernehmen) + '</td><td>' + text(p.src) + '</td>' +
          (typ === 'regel' ? '<td class="amount" style="white-space:nowrap"><input type="number" step="0.01" data-jw="regelamt" data-i="' + i + '" value="' + (+(p.amount !== undefined ? p.amount : p.src.amount) || 0).toFixed(2) + '" ' + num + ' title="Betrag pro Monat in ' + ny + '"> / Monat</td>' : '<td class="amount">' + fmtEur(+p.src.amount || 0) + ' / Monat</td>') + '<td style="font-size:11px;color:var(--muted)">' + (p.grund || '') + '</td></tr>').join('') +
        '</tbody></table></div>' : '';
    return '<p style="font-size:13px;margin:0 0 10px">Diese Verträge laufen in <strong>' + prev + '</strong>. Haken = wird nach ' + ny + ' übernommen. Stimmt ein Betrag nicht mehr (z. B. Beitragserhöhung), trag den neuen Betrag ein – er gilt ab der ersten Fälligkeit in ' + ny + '.</p>' +
      (plan.fixkosten.length
        ? '<div class="table-wrap"><table><thead><tr><th></th><th>Vertrag</th><th style="text-align:right">Zuletzt ' + prev + '</th><th style="text-align:right">Ab ' + ny + '</th><th>Neuer Betrag</th><th>Hinweis</th></tr></thead><tbody>' + rows +
          '</tbody><tfoot><tr><td></td><td><strong>Pro Monat (umgerechnet)</strong></td><td class="amount"><strong>' + fmtEur(sumAlt) + '</strong></td><td class="amount"><strong>' + fmtEur(sumNeu) + '</strong></td><td></td><td></td></tr></tfoot></table></div>'
        : '<div style="font-size:13px;color:var(--muted)">Keine Fixkosten in ' + prev + '.</div>') +
      liste('Wiederkehrende Einnahmen', plan.regel, 'regel', r => escapeHtml(r.source || 'Einnahme')) +
      liste('Wiederkehrende Umbuchungen', plan.umb, 'umb', u => escapeHtml((kontoById(u.vonKonto, prev) || {}).name || '?') + ' → ' + escapeHtml((kontoById(u.nachKonto, prev) || {}).name || '?') + (u.note ? ' · ' + escapeHtml(u.note) : ''));
  }
  function schritt2() {
    const opt = (key, text) => '<label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;margin-right:14px"><input type="checkbox" data-jw="opt" data-i="' + key + '" style="width:15px;height:15px"' + (plan.opt[key] ? ' checked' : '') + '> ' + text + '</label>';
    const kRows = plan.konten.map((k, i) => '<tr><td>' + escapeHtml(k.name || 'Konto') + (k.cashflow ? '' : ' <span style="font-size:11px;color:var(--muted)">(Reserve)</span>') + '</td>' +
      '<td class="amount">' + fmtEur(k.berechnet) + '</td>' +
      '<td><input type="number" step="0.01" data-jw="ist" data-i="' + i + '" value="' + (k.ist !== null ? k.ist : '') + '" placeholder="' + k.berechnet.toFixed(2) + '" ' + num + (plan.prevClosed ? ' disabled' : '') + '></td>' +
      '<td class="amount" style="font-size:12px">' + (k.ist !== null && Math.abs(k.ist - k.berechnet) >= 0.01 ? (k.ist > k.berechnet ? '+' : '') + fmtEur(jwRund(k.ist - k.berechnet)) + ' Korrektur' : '') + '</td></tr>').join('');
    plan.depotKeys = plan.depot.map(jwDepotKey);
    const dRows = plan.depot.map((orig, i) => {
      const ist = plan.depotIst[plan.depotKeys[i]];
      const s = jwDepotSetzen(Object.assign({}, orig), ist);
      const wp = s.wertpapier;
      const einstand = typeof s.einstand === 'number' ? s.einstand : s.amount;
      const gv = jwRund(s.amount - einstand);
      return '<tr><td>' + escapeHtml(wp ? wp.name : s.kategorie) + (s.depot ? '<div style="font-size:11px;color:var(--muted)">' + escapeHtml(s.depot) + '</div>' : '') + '</td>' +
        '<td class="amount">' + (wp ? String(s.units).replace('.', ',') + ' Stk.' : '') + '</td>' +
        '<td class="amount">' + fmtEur(einstand) + '</td>' +
        '<td class="amount">' + fmtEur(s.amount) + (s.kursFehlt ? ' <span title="Kein aktueller Kurs – mit Kaufpreis bewertet">⚠</span>' : '') + '</td>' +
        '<td class="amount" style="color:' + (gv >= 0 ? 'var(--green)' : 'var(--red)') + '">' + (wp ? (gv >= 0 ? '+' : '') + fmtEur(gv) : '') + '</td>' +
        '<td><input type="number" step="any" min="0" data-jw="depot" data-i="' + i + '" value="' + (ist !== undefined && ist !== null ? ist : '') + '" placeholder="' + (wp ? orig.units : orig.amount.toFixed(2)) + '" ' + num + ' title="' + (wp ? 'Tatsächliche Stückzahl laut Depot' : 'Tatsächlicher Betrag') + '"></td></tr>';
    }).join('');
    const fehlt = plan.depot.filter(s => s.kursFehlt).length;
    const zRows = plan.zaehler.map((p, i) => '<tr><td>' + escapeHtml(p.src.type || '') + '</td><td class="amount">' + p.src.value + ' ' + escapeHtml(p.src.einheitCustom || p.src.einheit || '') + '</td>' +
      '<td><input type="number" step="any" data-jw="zaehler" data-i="' + i + '" value="' + escapeHtml(String(p.neu)) + '" placeholder="aktueller Stand" ' + num + '></td></tr>').join('');
    return (plan.offen.length ? '<div style="font-size:12px;margin:0 0 12px;padding:8px 12px;border:1px solid #a86b00;border-radius:8px"><strong>Noch offen aus ' + prev + ':</strong><br>' + plan.offen.map(escapeHtml).join('<br>') + '</div>' : '') +
      '<div style="font-weight:600;font-size:13px;margin-bottom:6px">Kontostände zum 31.12.' + prev + '</div>' +
      '<p style="font-size:12px;color:var(--muted);margin:0 0 8px">Vergleiche mit deinem Online-Banking. Weicht ein Konto ab, trag den echten Stand ein – die App bucht die Differenz als Abgleich in den Dezember ' + prev + ' und startet ' + ny + ' mit dem richtigen Wert.' +
        (plan.prevClosed ? ' <strong>' + prev + ' ist abgeschlossen</strong> – Korrekturen sind dort nicht möglich.' : '') + '</p>' +
      '<div class="table-wrap"><table><thead><tr><th>Konto</th><th style="text-align:right">Laut App</th><th>Tatsächlich</th><th></th></tr></thead><tbody>' + kRows + '</tbody></table></div>' +
      '<div style="display:flex;gap:16px;flex-wrap:wrap;margin:14px 0 4px;font-size:13px;align-items:center">' +
        '<label>Gehalt pro Monat in ' + ny + ' <input type="number" step="0.01" data-jw="gehalt" value="' + (plan.gehalt || '') + '" ' + num + '></label>' +
        (azAktiv() ? '<span style="font-size:12px;color:var(--muted)">Nebenjob: wird aus der Arbeitszeit berechnet</span>'
          : '<label>Nebenjob pro Monat <input type="number" step="0.01" data-jw="nebenjob" value="' + (plan.nebenjob || '') + '" ' + num + '></label>') +
      '</div>' +
      (plan.depot.length
        ? '<div style="font-weight:600;font-size:13px;margin:16px 0 6px;display:flex;align-items:center;gap:10px">Depot & Sparen – Bestand für ' + ny +
            '<button class="btn btn-ghost btn-sm" data-jw-btn="kurse">🔄 Kurse aktualisieren</button></div>' +
          '<div class="table-wrap"><table><thead><tr><th>Position</th><th style="text-align:right">Stück</th><th style="text-align:right">Eingesetzt</th><th style="text-align:right">Wert</th><th style="text-align:right">Gewinn/Verlust</th><th>Tatsächlich (Stück / €)</th></tr></thead><tbody>' + dRows + '</tbody></table></div>' +
          (fehlt ? '<div style="font-size:11px;color:#a86b00;margin-top:4px">⚠ ' + fehlt + ' Position(en) ohne aktuellen Kurs – sie würden mit dem Kaufpreis übernommen. Bitte erst Kurse aktualisieren.</div>' : '')
        : '') +
      (plan.zaehler.length
        ? '<div style="font-weight:600;font-size:13px;margin:16px 0 6px">Zählerstände</div>' +
          '<div class="table-wrap"><table><thead><tr><th>Zähler</th><th style="text-align:right">Letzter Stand</th><th>Stand zum Jahreswechsel (optional)</th></tr></thead><tbody>' + zRows + '</tbody></table></div>'
        : '') +
      '<div style="margin-top:16px;padding-top:12px;border-top:1px solid var(--border)"><div style="font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;margin-bottom:6px">Außerdem übernehmen</div>' +
        opt('konten', 'Konten & Endstände') + opt('depot', 'Depot-Bestand') + opt('zaehler', 'Zählerstände') + opt('finanzprodukte', 'Finanzprodukte') +
        opt('tabellen', 'Eigene Tabellen') + opt('auslagen', 'Offene Auslagen (' + plan.offeneAuslagen + ')') + '</div>';
  }
  function schritt3() {
    return '<p style="font-size:13px;margin:0 0 12px">✅ <strong>' + ny + ' ist angelegt</strong> – ' + fertig.vertraege + ' Verträge übernommen. So lief ' + prev + ':</p>' +
      jwZusammenfassungHtml(jwZusammenfassung(prev));
  }
  function render() {
    const titel = ['Verträge prüfen', 'Kontostände, Depot & Zähler', 'Zusammenfassung ' + prev][schritt - 1];
    overlay.innerHTML =
      '<div class="modal" style="width:min(900px,96vw);max-width:900px;padding:0;max-height:92vh;display:flex;flex-direction:column">' +
        '<div style="padding:16px 22px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:12px">' +
          '<div style="font-size:28px;line-height:1">🎆</div>' +
          '<div style="flex:1"><h3 style="margin:0;font-size:16px;font-weight:600">Jahreswechsel ' + prev + ' → ' + ny + '</h3>' +
          '<div style="font-size:12px;color:var(--muted)">Schritt ' + schritt + ' von 3 · ' + titel + '</div></div>' +
        '</div>' +
        '<div style="padding:16px 22px;overflow:auto;flex:1">' + (schritt === 1 ? schritt1() : schritt === 2 ? schritt2() : schritt3()) + '</div>' +
        '<div style="padding:12px 22px;border-top:1px solid var(--border);display:flex;justify-content:flex-end;gap:8px;background:var(--surface);border-radius:0 0 14px 14px">' +
          (schritt === 3
            ? '<button class="btn btn-ghost" data-jw-btn="pdf">📄 Als PDF speichern</button><button class="btn btn-primary" data-jw-btn="zu">Fertig</button>'
            : '<button class="btn btn-ghost" data-jw-btn="zu">Abbrechen</button>' +
              (schritt === 2 ? '<button class="btn btn-ghost" data-jw-btn="zurueck">Zurück</button><button class="btn btn-primary" data-jw-btn="anlegen">Jahr ' + ny + ' anlegen</button>'
                             : '<button class="btn btn-primary" data-jw-btn="weiter">Weiter</button>')) +
        '</div>' +
      '</div>';
  }
  overlay.addEventListener('change', e => {
    const t = e.target, typ = t.dataset && t.dataset.jw, i = t.dataset && t.dataset.i;
    if (!typ) return;
    const zahl = () => { const n = parseFloat(String(t.value).replace(',', '.')); return isNaN(n) ? null : n; };
    if (typ === 'fix') plan.fixkosten[+i].uebernehmen = t.checked;
    else if (typ === 'regel') plan.regel[+i].uebernehmen = t.checked;
    else if (typ === 'regelamt') { const n = zahl(); if (n !== null && n >= 0) plan.regel[+i].amount = jwRund(n); return; }
    else if (typ === 'depot') plan.depotIst[plan.depotKeys[+i]] = zahl();
    else if (typ === 'umb') plan.umb[+i].uebernehmen = t.checked;
    else if (typ === 'fixamt') { const n = zahl(); if (n !== null && n >= 0) plan.fixkosten[+i].amount = jwRund(n); }
    else if (typ === 'ist') plan.konten[+i].ist = zahl();
    else if (typ === 'zaehler') plan.zaehler[+i].neu = t.value;
    else if (typ === 'gehalt') plan.gehalt = zahl() || 0;
    else if (typ === 'nebenjob') plan.nebenjob = zahl() || 0;
    else if (typ === 'opt') plan.opt[i] = t.checked;
    if (typ !== 'zaehler' && typ !== 'gehalt' && typ !== 'nebenjob') render();
  });
  overlay.addEventListener('click', async e => {
    const b = e.target.closest && e.target.closest('[data-jw-btn]');
    if (!b) return;
    const a = b.dataset.jwBtn;
    if (a === 'zu') { zu(); if (fertig) renderPage(); }
    else if (a === 'weiter') { schritt = 2; render(); }
    else if (a === 'zurueck') { schritt = 1; render(); }
    else if (a === 'pdf') jwPdf(prev);
    else if (a === 'kurse') {
      b.disabled = true; b.textContent = '⏳ lädt …';
      try { if (typeof refreshAllWertpapierKurseSilent === 'function') await refreshAllWertpapierKurseSilent(); } catch (err) { console.error(err); }
      plan.depot = buildDepotSnapshot(prev, ny);
      render();
    }
    else if (a === 'anlegen') {
      if (state.years[ny]) { showToast('Jahr ' + ny + ' existiert bereits', 'error'); return; }
      jwAnwenden(plan);
      fertig = { vertraege: (state.years[ny].fixkosten || []).length };
      setSelectedYear(ny);
      schritt = 3; render();
      showToast('Jahr ' + ny + ' angelegt');
    }
  });
  render();
}
// Beim Start: ab dem 01.01. den Jahreswechsel anbieten; besteht das Jahr schon,
// prüfen, ob sich das Vorjahr nachträglich geändert hat (Startstände anpassen).
async function jwSparenNachtragen(prev) {
  const yd = state.years[prev];
  if (!yd || yd.status === 'closed') return;
  const orig = state.selectedYear;
  state.selectedYear = Number(prev);
  try { await runSparenAutoEintragung(); } catch (e) { console.error('Sparen-Nachtrag:', e); }
  finally { state.selectedYear = orig; }
}
// Ist-Stände zum 01.01. setzen, auch wenn das neue Jahr schon angelegt ist:
// Konten → Abgleich im Dezember des Vorjahres + Startstand; Depot → Bestand.
function jwIstPlan(ny) {
  ny = String(ny);
  const prev = String(+ny - 1), yd = state.years[ny];
  const berechnet = jwStartstaendeBerechnen(ny);
  const konten = jwMitJahr(ny, () => getKonten(ny)).map(k => {
    const b = berechnet.find(x => String(x.id) === String(k.id));
    return { id: k.id, name: k.name, start: b ? b.start : (+k.start || 0), ausVorjahr: !!b, ist: null };
  });
  const depot = (yd.sparen || []).filter(e => e.txType === 'bestand').map(e => ({ id: e.id, e, ist: null }));
  return { ny, prev, prevClosed: !state.years[prev] || state.years[prev].status === 'closed', konten, depot };
}
function jwIstAnwenden(plan) {
  const yd = state.years[plan.ny];
  plan.konten.forEach(k => {
    const ziel = (yd.konten || []).find(x => String(x.id) === String(k.id));
    if (!ziel) return;
    if (k.ist !== null && !isNaN(k.ist)) {
      if (k.ausVorjahr && !plan.prevClosed) jwKorrektur(plan.prev, k.id, k.ist);
      ziel.start = jwRund(k.ist);
    } else if (k.ausVorjahr) ziel.start = jwRund(k.start);
  });
  yd.startBalance = jwRund((yd.konten || []).reduce((s, k) => s + (+k.start || 0), 0));
  plan.depot.forEach(d => {
    const e = (yd.sparen || []).find(x => String(x.id) === String(d.id));
    if (e && d.ist !== null && !isNaN(d.ist)) jwDepotSetzen(e, d.ist);
  });
  yd.istAbgleichAm = azHeute();
  delete yd.startHinweisSig;
  saveData();
}
function jwIstAbgleich(ny) {
  ny = String(ny || getSelectedYear());
  const yd = state.years[ny];
  if (!yd) { showToast('Jahr ' + ny + ' ist noch nicht angelegt', 'error'); return; }
  if (yd.status === 'closed') { showToast(ny + ' ist abgeschlossen', 'error'); return; }
  getKonten(ny);
  const plan = jwIstPlan(ny);
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  const num = 'style="width:130px;text-align:right;padding:5px 7px;border:1px solid var(--border);border-radius:6px;background:var(--surface-2);color:var(--text)"';
  const kRows = plan.konten.map((k, i) => '<tr><td>' + escapeHtml(k.name || 'Konto') + '</td><td class="amount">' + fmtEur(k.start) + '</td>' +
    '<td><input type="number" step="0.01" data-ist="konto" data-i="' + i + '" placeholder="' + k.start.toFixed(2) + '" ' + num + '></td></tr>').join('');
  const dRows = plan.depot.map((d, i) => { const e = d.e, wp = e.wertpapier;
    return '<tr><td>' + escapeHtml(wp ? wp.name : e.kategorie) + (e.depot ? '<div style="font-size:11px;color:var(--muted)">' + escapeHtml(e.depot) + '</div>' : '') + '</td>' +
      '<td class="amount">' + (wp ? String(e.units).replace('.', ',') + ' Stk.' : fmtEur(e.amount)) + '</td>' +
      '<td><input type="number" step="any" min="0" data-ist="depot" data-i="' + i + '" placeholder="' + (wp ? e.units : e.amount.toFixed(2)) + '" ' + num + '></td></tr>'; }).join('');
  overlay.innerHTML = '<div class="modal" style="width:min(720px,96vw);max-width:720px;padding:0;max-height:92vh;display:flex;flex-direction:column">' +
    '<div style="padding:16px 22px;border-bottom:1px solid var(--border)"><h3 style="margin:0;font-size:16px;font-weight:600">🎯 Ist-Stände zum 01.01.' + ny + '</h3>' +
    '<div style="font-size:12px;color:var(--muted)">Nur ausfüllen, was abweicht. Konten laut Online-Banking zum 31.12., Depot laut Broker (Stückzahl).</div></div>' +
    '<div style="padding:16px 22px;overflow:auto;flex:1"><div class="table-wrap"><table><thead><tr><th>Konto</th><th style="text-align:right">Laut App</th><th>Tatsächlich (€)</th></tr></thead><tbody>' + kRows + '</tbody></table></div>' +
    (plan.depot.length ? '<div style="font-weight:600;font-size:13px;margin:16px 0 6px">Depot &amp; Sparen</div><div class="table-wrap"><table><thead><tr><th>Position</th><th style="text-align:right">Laut App</th><th>Tatsächlich</th></tr></thead><tbody>' + dRows + '</tbody></table></div>' : '') + '</div>' +
    '<div style="padding:12px 22px;border-top:1px solid var(--border);display:flex;justify-content:flex-end;gap:8px">' +
    '<button class="btn btn-ghost" data-ist-btn="zu">Abbrechen</button><button class="btn btn-primary" data-ist-btn="ok">Stände übernehmen</button></div></div>';
  document.body.appendChild(overlay);
  overlay.addEventListener('change', ev => {
    const t = ev.target; if (!t.dataset || !t.dataset.ist) return;
    const n = parseFloat(String(t.value).replace(',', '.'));
    (t.dataset.ist === 'konto' ? plan.konten : plan.depot)[+t.dataset.i].ist = isNaN(n) ? null : n;
  });
  overlay.addEventListener('click', ev => {
    const b = ev.target.closest && ev.target.closest('[data-ist-btn]');
    if (!b) return;
    if (b.dataset.istBtn === 'ok') { jwIstAnwenden(plan); showToast('Stände übernommen'); }
    overlay.remove(); renderPage();
  });
}
async function jwPruefung() {
  const cy = String(new Date().getFullYear()), prev = String(+cy - 1);
  if (state.years[cy]) {
    if (!state.config) state.config = {};
    // Einmal pro Jahr automatisch auf das neue Jahr wechseln
    if (state.config.jwGewechselt !== cy && state.years[prev]) {
      state.config.jwGewechselt = cy;
      if (String(getSelectedYear()) === prev) { setSelectedYear(cy); renderPage(); }
      saveData();
    }
    const yd = state.years[cy];
    // Im Januar die Ist-Stände abfragen, falls noch nicht geschehen
    if (yd.startAusVorjahr && !yd.istAbgleichAm && yd.status !== 'closed' && new Date().getMonth() === 0 && state.config.istSpaeterAm !== azHeute()) {
      await jwSparenNachtragen(prev);
      const ok = await uiConfirm({ title: 'Ist-Stände zum 01.01.', icon: '🎯',
        message: 'Willkommen in ' + cy + '! Jetzt Konten und Depot mit den tatsächlichen Ständen abgleichen?',
        okLabel: 'Abgleichen', cancelLabel: 'Später' });
      if (ok) { jwIstAbgleich(cy); return; }
      state.config.istSpaeterAm = azHeute(); saveData();
    }
    return jwStartstandPruefung(cy);
  }
  if (!state.years[prev]) return;
  if (!state.config) state.config = {};
  if (state.config.jwSpaeterAm === azHeute()) return;
  const ok = await uiConfirm({ title: 'Jahreswechsel', icon: '🎆',
    message: 'Willkommen in ' + cy + '! Soll das neue Jahr jetzt angelegt werden?',
    details: ['Du gehst alle Verträge durch und siehst, welche Beträge sich ändern.',
              'Kontostände, Depot und Zähler werden abgeglichen.',
              'Am Ende bekommst du eine Zusammenfassung für ' + prev + '.'],
    okLabel: 'Jahreswechsel starten', cancelLabel: 'Später' });
  if (!ok) { state.config.jwSpaeterAm = azHeute(); saveData(); return; }
  jahreswechselAssistent(cy);
}
async function jwStartstandPruefung(ny) {
  const yd = state.years[ny];
  if (!yd || !yd.startAusVorjahr || yd.status === 'closed' || !Array.isArray(yd.konten)) return;
  const diffs = jwStartstaendeBerechnen(ny).map(k => {
    const ziel = yd.konten.find(x => String(x.id) === String(k.id));
    return ziel ? { k, ziel, diff: jwRund(k.start - (+ziel.start || 0)) } : null;
  }).filter(d => d && Math.abs(d.diff) >= 0.01);
  if (!diffs.length) return;
  const sig = diffs.map(d => d.k.id + ':' + d.k.start).join('|');
  if (yd.startHinweisSig === sig) return;
  const ok = await uiConfirm({ title: 'Startstände ' + ny + ' anpassen?', icon: '🏦',
    message: 'Im Vorjahr ' + (+ny - 1) + ' hat sich nachträglich etwas geändert. Die Startstände von ' + ny + ' passen nicht mehr zum Jahresende:',
    details: diffs.map(d => (d.k.name || 'Konto') + ': ' + fmtEur(+d.ziel.start || 0) + ' → ' + fmtEur(d.k.start) + ' (' + (d.diff > 0 ? '+' : '') + fmtEur(d.diff) + ')'),
    okLabel: 'Startstände anpassen', cancelLabel: 'So lassen' });
  if (ok) {
    diffs.forEach(d => { d.ziel.start = d.k.start; });
    yd.startBalance = jwRund(yd.konten.reduce((s, k) => s + (+k.start || 0), 0));
    delete yd.startHinweisSig;
    showToast('Startstände ' + ny + ' aktualisiert');
  } else yd.startHinweisSig = sig;
  saveData(); renderPage();
}
window.jahreswechselAssistent = jahreswechselAssistent;
window.jwIstAbgleich = jwIstAbgleich;

// ════════════════════════════════════════════════════════════════════════════
// ARBEITSZEIT NEBENJOB (optional aktivierbar wie PV, Menüpunkt erst nach Aktivierung)
// ════════════════════════════════════════════════════════════════════════════
// Bildet die DATEV-Stundenliste des Minijobs ab. Datenmodell BEWUSST außerhalb
// der Jahresstruktur (Muster pvConfig); beide Felder stehen in der loadData-Allowlist:
//   state.arbeitszeit       = [{ id, datum:'YYYY-MM-DD', von:'HH:MM', bis:'HH:MM',
//                                kuerzel, notiz, erfasstAm:'YYYY-MM-DD' }]
//   state.arbeitszeitConfig = { loehne:[{ab,satz}], empfaenger, cc, betreff, text,
//                                vorlage, ordner, stichtag:'20'|'sonntag', autoExport,
//                                einfuehrungDone, letzterAutoExport, letzterExport }
// Abrechnungsregel: pro Tag max. 6 h dokumentieren. Der Überhang wandert auf den
// Vortag – auf einen leeren Vortag mit Ende 20:00, sonst an dessen eigene Zeiten
// angehängt (nie nach 20:00). Einnahme = dokumentierte Stunden × Stundenlohn
// (netto, Minijob) je LOHNZEITRAUM (20. Vormonat bis 19., siehe azLohnMonat) und
// ersetzt incomeByMonth[m].nebenjob (Flag nebenjobAusAz), sobald Einträge da
// sind. Die DATEV-Listen bleiben je Kalendermonat. „erhalten"-Gate unverändert.
// Excel: die DATEV-Vorlage wählt der Nutzer selbst (enthält Name/Firma, gehört
// nicht ins öffentliche Repo); gefüllt wird sie in main.js (arbeitszeit-xlsx.js).
const AZ_MAX_MIN = 360;
const AZ_SPAET_MIN = 20 * 60;
const AZ_PAUSE_MIN = 30;   // Pausenregel: über 6 h kommen 30 min Pause dazu
const AZ_KUERZEL = [['', '–'], ['K', 'K – Krank'], ['U', 'U – Urlaub'], ['UU', 'UU – Unbezahlter Urlaub'],
  ['F', 'F – Feiertag'], ['SA', 'SA – Stundenweise abwesend'], ['SU', 'SU – Stundenweise Urlaub']];
const AZ_WOCHENTAGE = ['Sonntag','Montag','Dienstag','Mittwoch','Donnerstag','Freitag','Samstag'];
const AZ_STANDARD_BETREFF = 'Arbeitszeitdokumentation {zeitraum}';
const AZ_STANDARD_TEXT = 'Hallo,\n\nanbei meine Arbeitszeitdokumentation für {zeitraum}.\n\nViele Grüße\n{name}';
let _azEditId = null;
let _azAutoLaeuft = false;
let _azHinweisGezeigt = false;

function azAktiv() { return !!(state.config && state.config.arbeitszeitAktiv); }
function azListe() {
  if (!Array.isArray(state.arbeitszeit)) state.arbeitszeit = [];
  return state.arbeitszeit;
}
function azCfg() {
  if (!state.arbeitszeitConfig || typeof state.arbeitszeitConfig !== 'object') state.arbeitszeitConfig = {};
  const c = state.arbeitszeitConfig;
  if (!Array.isArray(c.loehne)) c.loehne = [];
  if (typeof c.empfaenger !== 'string') c.empfaenger = '';
  if (typeof c.cc !== 'string') c.cc = '';
  if (typeof c.betreff !== 'string') c.betreff = AZ_STANDARD_BETREFF;
  if (typeof c.text !== 'string') c.text = AZ_STANDARD_TEXT;
  if (typeof c.vorlage !== 'string') c.vorlage = '';
  if (typeof c.ordner !== 'string') c.ordner = '';
  if (c.stichtag !== 'sonntag') c.stichtag = '20';
  if (c.autoExport === undefined) c.autoExport = true;
  // Pausenregel ab Datum (YYYY-MM-DD): ab dann keine Verschiebung auf den Vortag mehr,
  // sondern über 6 h 30 min Pause (Ende + 30 min). Leer = alte 6-h-Verschieberegel.
  if (typeof c.pausenRegelAb !== 'string' || !/^(\d{4}-\d{2}-\d{2})?$/.test(c.pausenRegelAb)) c.pausenRegelAb = '';
  const ls = parseInt(c.lohnStart, 10);
  c.lohnStart = ls >= 1 && ls <= 28 ? ls : 20;   // max. 28, damit jeder Monat den Tag hat
  ['zuschlagSonntag', 'zuschlagFeiertag'].forEach(k => {
    const n = parseFloat(c[k]);
    c[k] = n >= 0 && n <= 300 ? n : 0;            // Prozent auf den Stundenlohn
  });
  // Erinnerung „Zeiten eintragen": an diesen Wochentagen (0 = So … 6 = Sa) ab Uhrzeit
  if (c.erinnerungAktiv === undefined) c.erinnerungAktiv = true;
  if (!Array.isArray(c.erinnerungTage)) c.erinnerungTage = [6];
  if (azMin(c.erinnerungZeit) === null) c.erinnerungZeit = '18:00';
  return c;
}

// ── Zeit-/Datumshelfer ─────────────────────────────────────────────────────
function azMin(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
  return m && +m[1] < 24 && +m[2] < 60 ? (+m[1]) * 60 + (+m[2]) : null;
}
function azZeit(min) { return String(Math.floor(min / 60)).padStart(2, '0') + ':' + String(min % 60).padStart(2, '0'); }
function azHHMM(min) { return Math.floor(min / 60) * 100 + (min % 60); }   // DATEV-Format: 08:40 → 840
function azDauerText(min) { return Math.floor(min / 60) + ':' + String(min % 60).padStart(2, '0') + ' h'; }
function azDauer(e) {
  const v = azMin(e && e.von), b = azMin(e && e.bis);
  return (v != null && b != null && b > v) ? b - v : 0;
}
function azDatumPlus(iso, tage) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + tage)).toISOString().slice(0, 10);
}
function azWochentag(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
function azHeute() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function azVormonat(ym) {
  const [y, m] = ym.split('-').map(Number);
  return m === 1 ? (y - 1) + '-12' : y + '-' + String(m - 1).padStart(2, '0');
}
function azMonatName(ym) { const [y, m] = ym.split('-'); return PV_MONATE[+m - 1] + ' ' + y; }

// ── Kernlogik: dokumentierte Tageszeilen (6-h-Regel) ───────────────────────
// Liefert je Kalendertag eine Zeile, wie sie in die DATEV-Liste kommt:
// { datum, eintragId, beginn, ende (Minuten), minuten, echt, kuerzel, bemerkung,
//   aufgezeichnet, verschobenRaus, verschobenRein, warnung }
function azPausenRegelAb() { return azCfg().pausenRegelAb || ''; }
function azDokuZeilen(liste) {
  const tage = {};
  const ueberhang = [];
  const leer = (datum, aufgezeichnet) => ({ datum, eintragId: null, beginn: null, ende: null, minuten: 0, echt: 0,
    kuerzel: '', bemerkung: '', aufgezeichnet, verschobenRaus: 0, verschobenRein: 0, warnung: '' });
  const pausenAb = azPausenRegelAb();
  (liste || []).filter(e => e && /^\d{4}-\d{2}-\d{2}$/.test(e.datum || ''))
    .sort((a, b) => a.datum.localeCompare(b.datum))
    .forEach(e => {
      const t = leer(e.datum, e.erfasstAm || e.datum);
      const dauer = azDauer(e);
      t.eintragId = e.id; t.echt = dauer;
      t.kuerzel = e.kuerzel || ''; t.bemerkung = e.notiz || '';
      t.pause = 0;
      if (dauer > 0 && pausenAb && e.datum >= pausenAb) {
        // Pausenregel: nichts verschieben. Über 6 h kommen 30 min Pause dazu –
        // dokumentiertes Ende = echtes Ende + Pause, bezahlt wird die echte Zeit.
        t.beginn = azMin(e.von);
        t.minuten = dauer;
        if (dauer > AZ_MAX_MIN) {
          t.pause = AZ_PAUSE_MIN;
          if (!/30 min Pause/.test(t.bemerkung)) t.bemerkung = (t.bemerkung ? t.bemerkung + '; ' : '') + '30 min Pause';
        }
        t.ende = t.beginn + dauer + t.pause;
      } else if (dauer > 0) {
        t.beginn = azMin(e.von);
        t.minuten = Math.min(dauer, AZ_MAX_MIN);
        t.ende = t.beginn + t.minuten;
        if (dauer > AZ_MAX_MIN) {
          t.verschobenRaus = dauer - AZ_MAX_MIN;
          ueberhang.push({ ziel: azDatumPlus(e.datum, -1), min: t.verschobenRaus, quelle: e.datum, aufgezeichnet: t.aufgezeichnet });
        }
      }
      tage[e.datum] = t;
    });
  ueberhang.forEach(u => {
    const von = 'Mehrstunden von ' + AZ_WOCHENTAGE[azWochentag(u.quelle)];
    const t = tage[u.ziel] || (tage[u.ziel] = leer(u.ziel, u.aufgezeichnet));
    if (t.beginn == null) {
      t.ende = AZ_SPAET_MIN; t.beginn = AZ_SPAET_MIN - u.min; t.minuten = u.min;
      t.bemerkung = (t.bemerkung ? t.bemerkung + '; ' : '') + von;
      if (t.kuerzel) t.warnung = 'Überhang auf einen Tag mit Kürzel ' + t.kuerzel + ' verschoben – bitte prüfen';
    } else {
      t.ende += u.min; t.minuten += u.min;
      if (t.ende > AZ_SPAET_MIN) { t.beginn -= t.ende - AZ_SPAET_MIN; t.ende = AZ_SPAET_MIN; }
      t.bemerkung = (t.bemerkung ? t.bemerkung + '; ' : '') + 'inkl. ' + von;
      if (t.minuten > AZ_MAX_MIN) t.warnung = 'Mit dem Überhang mehr als 6 h – bitte Zeiten prüfen';
    }
    if (t.beginn < 0) { t.beginn = 0; t.minuten = t.ende; t.warnung = 'Überhang passt nicht vor 20:00 – bitte Zeiten prüfen'; }
    t.verschobenRein += u.min;
  });
  return Object.values(tage).sort((a, b) => a.datum.localeCompare(b.datum));
}
// Stundenlohn, der an einem Datum gilt (Historie mit „gültig ab").
function azLohnSatz(datum) {
  const l = azCfg().loehne.filter(x => x && x.ab && x.ab <= datum).sort((a, b) => a.ab.localeCompare(b.ab));
  return l.length ? (+l[l.length - 1].satz || 0) : 0;
}
function azMonatsZeilen(ym, zeilen) {
  return (zeilen || azDokuZeilen(azListe())).filter(z => z.datum.slice(0, 7) === ym);
}
// Zuschlag in % für einen Tag: Sonntag bzw. gesetzlicher Feiertag (BW, Helfer
// aus den Spesen). Fällt beides zusammen, gilt der höhere Satz (nicht addiert).
// Maßgeblich ist der dokumentierte Tag (wie in der DATEV-Liste).
function azZuschlagProzent(datum) {
  const c = azCfg();
  let p = 0;
  if (azWochentag(datum) === 0) p = Math.max(p, c.zuschlagSonntag);
  if (c.zuschlagFeiertag && bwFeiertageSet(+datum.slice(0, 4)).has(datum)) p = Math.max(p, c.zuschlagFeiertag);
  return p;
}
function azZeilenBetrag(z) { return z.minuten / 60 * azLohnSatz(z.datum) * (1 + azZuschlagProzent(z.datum) / 100); }
function azSumme(zeilen) {
  let minuten = 0, betrag = 0;
  zeilen.forEach(z => { minuten += z.minuten; betrag += azZeilenBetrag(z); });
  return { minuten, betrag: Math.round(betrag * 100) / 100 };
}
// Kalendermonat (DATEV-Liste, Mail)
function azMonatsSumme(ym, zeilen) { return azSumme(azMonatsZeilen(ym, zeilen)); }
// Lohnzeitraum: der Lohn eines Monats deckt den Starttag (Einstellung lohnStart,
// Standard 20) des Vormonats bis zum Vortag im Monat – z.B. November =
// 20.10.–19.11. Starttag 1 = Kalendermonat. azLohnMonat liefert den Monat, in
// dem ein Arbeitstag bezahlt wird.
function azLohnStart() { return azCfg().lohnStart; }
function azLohnMonat(datum, start) {
  const s = start || azLohnStart();
  const ym = datum.slice(0, 7);
  if (s === 1 || +datum.slice(8) < s) return ym;
  const [y, m] = ym.split('-').map(Number);
  return m === 12 ? (y + 1) + '-01' : y + '-' + String(m + 1).padStart(2, '0');
}
function azLohnZeitraum(ym, start) {
  const s = start || azLohnStart();
  if (s === 1) {
    const [y, m] = ym.split('-').map(Number);
    return { von: ym + '-01', bis: ym + '-' + String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0') };
  }
  return { von: azVormonat(ym) + '-' + String(s).padStart(2, '0'), bis: ym + '-' + String(s - 1).padStart(2, '0') };
}
// Beispieltext für Einführung/Einstellungen, z.B. „Lohn November = 20.10.–19.11."
function azLohnBeispiel(start) {
  const ym = azHeute().slice(0, 7);
  const z = azLohnZeitraum(ym, start);
  const kurz = iso => iso.slice(8) + '.' + iso.slice(5, 7) + '.';
  return 'Lohn ' + PV_MONATE[+ym.slice(5) - 1] + ' = ' + kurz(z.von) + '–' + kurz(z.bis);
}
function azLohnSumme(ym, zeilen) {
  return azSumme((zeilen || azDokuZeilen(azListe())).filter(z => azLohnMonat(z.datum) === ym));
}
// Lohnsumme → incomeByMonth[m].nebenjob aller (nicht archivierten) Jahre.
// Monate ohne Arbeitszeit im Lohnzeitraum behalten ihren manuell erfassten Wert,
// ebenso Monate mit Flag nebenjobFix (fester Wert, Sync überspringt sie).
function azIncome(m) {
  const yd = state.years && state.years[m.slice(0, 4)];
  return yd && yd.incomeByMonth ? yd.incomeByMonth[m] || null : null;
}
function azFixSetzen(m) {
  const inc = azIncome(m);
  if (!inc || !requireUnlocked()) return;
  inc.nebenjobFix = true; delete inc.nebenjobAusAz;
  saveData(); renderPage();
  showToast('Nebenjob ' + monthLabel(m) + ': fester Wert – wird nicht mehr aus der Arbeitszeit berechnet', 'info');
}
function azFixAufheben(m) {
  const inc = azIncome(m);
  if (!inc || !requireUnlocked()) return;
  delete inc.nebenjobFix;
  azSyncEinnahmen(); saveData(); renderPage();
  showToast('Nebenjob ' + monthLabel(m) + ': wird wieder aus der Arbeitszeit berechnet', 'info');
}
function azSyncEinnahmen() {
  if (!azAktiv() || !state.years) return false;
  const zeilen = azDokuZeilen(azListe());
  const monate = new Set(zeilen.filter(z => z.minuten > 0).map(z => azLohnMonat(z.datum)));
  let geaendert = false;
  Object.keys(state.years).forEach(y => {
    const yd = state.years[y];
    if (!yd || yd.status === 'closed' || !yd.incomeByMonth) return;
    Object.keys(yd.incomeByMonth).forEach(m => {
      const inc = yd.incomeByMonth[m];
      if (!inc || inc.nebenjobFix) return;   // fester Wert (z.B. unvollständiger Zeitraum beim Import)
      if (monate.has(m)) {
        const b = azLohnSumme(m, zeilen).betrag;
        if (inc.nebenjob !== b || !inc.nebenjobAusAz) { inc.nebenjob = b; inc.nebenjobAusAz = true; geaendert = true; }
      } else if (inc.nebenjobAusAz) {
        inc.nebenjob = 0; delete inc.nebenjobAusAz; geaendert = true;
      }
    });
  });
  return geaendert;
}

// ── Export: Excel + Mail-Entwurf ───────────────────────────────────────────
// Stichtag eines Monats: der 20. oder – wählbar – der Sonntag nach dem letzten
// Samstag vor dem 20.
function azStichtag(ym) {
  if (azCfg().stichtag !== 'sonntag') return ym + '-20';
  let d = 19;
  while (azWochentag(ym + '-' + String(d).padStart(2, '0')) !== 6) d--;
  return ym + '-' + String(d + 1).padStart(2, '0');
}
function azExportDaten(ym, zeilen) {
  const [jahr, monat] = ym.split('-').map(Number);
  return { jahr, monat, zeilen: azMonatsZeilen(ym, zeilen).map(z => ({
    tag: +z.datum.slice(8),
    beginn: z.beginn != null ? azHHMM(z.beginn) : null,
    ende: z.ende != null ? azHHMM(z.ende) : null,
    pause: z.pause ? azHHMM(z.pause) : null,
    kuerzel: z.kuerzel, aufgezeichnet: z.aufgezeichnet, bemerkung: z.bemerkung,
  })) };
}
function azZeitraum(monate) {
  const jahre = new Set(monate.map(ym => ym.slice(0, 4)));
  if (jahre.size === 1 && monate.length > 1) {
    return monate.map(ym => PV_MONATE[+ym.slice(5) - 1]).join(' und ') + ' ' + monate[0].slice(0, 4);
  }
  return monate.map(azMonatName).join(' und ');
}
function azPlatzhalter(text, werte) {
  return String(text || '').replace(/\{(\w+)\}/g, (m, k) => werte[k] != null ? werte[k] : m);
}
// Platzhalter-Werte für Betreff/Text – werden bei jedem Versand neu aus den
// exportierten Monaten berechnet, der Text passt sich also jeden Monat an.
// {monat} = laufender (letzter) Monat, {vormonat} = Monat davor.
function azMailWerte(monate, dateien) {
  const zeilen = azDokuZeilen(azListe());
  const minuten = monate.reduce((s, ym) => s + azMonatsSumme(ym, zeilen).minuten, 0);
  const letzter = monate[monate.length - 1];
  return {
    zeitraum: azZeitraum(monate),
    monat: azMonatName(letzter),
    vormonat: azMonatName(azVormonat(letzter)),
    name: (state.meta && state.meta.userName) || '',
    stunden: azDauerText(minuten),
    dateien: (dateien || []).map(d => d.name).join('\n'),
  };
}
const AZ_PLATZHALTER_INFO = 'Platzhalter: {zeitraum} (z.B. „Oktober und November 2026"), {monat}, {vormonat}, {name}, {stunden}, {dateien}';
function azMailtoUrl(monate, dateien) {
  const c = azCfg();
  const werte = azMailWerte(monate, dateien);
  const enc = s => encodeURIComponent(String(s).replace(/\r?\n/g, '\r\n'));
  const adr = s => String(s || '').split(/[;,\s]+/).filter(Boolean).join(',');
  const teile = [];
  if (adr(c.cc)) teile.push('cc=' + adr(c.cc));
  teile.push('subject=' + enc(azPlatzhalter(c.betreff, werte)));
  teile.push('body=' + enc(azPlatzhalter(c.text, werte)));
  return 'mailto:' + adr(c.empfaenger) + '?' + teile.join('&');
}
// Excel je Monat erzeugen (Monate ohne Einträge werden übersprungen, damit
// bestehende Dateien im Ordner nicht leer überschrieben werden).
async function azExportieren(monate, mitMail, auto) {
  const c = azCfg();
  if (!window.EA || !window.EA.arbeitszeitExport) {
    if (!auto) showToast('Excel-Export ist nur in der Desktop-App verfügbar', 'error');
    return false;
  }
  if (!c.vorlage || !c.ordner) {
    if (!auto) await uiAlert({ title: 'Export noch nicht eingerichtet', icon: '📄',
      message: 'Bitte zuerst die DATEV-Vorlage und den Zielordner unter „Export & Mail" auswählen.' });
    return false;
  }
  const zeilen = azDokuZeilen(azListe());
  const daten = monate.map(ym => azExportDaten(ym, zeilen)).filter(d => d.zeilen.length);
  const leer = monate.filter(ym => !azMonatsZeilen(ym, zeilen).length);
  if (!daten.length) {
    if (!auto) await uiAlert({ title: 'Nichts zu exportieren', icon: '📄',
      message: 'Für ' + monate.map(azMonatName).join(' und ') + ' sind keine Arbeitstage erfasst.' });
    return false;
  }
  const r = await window.EA.arbeitszeitExport({ vorlage: c.vorlage, ordner: c.ordner, monate: daten });
  if (!r || !r.ok) {
    await uiAlert({ title: 'Export fehlgeschlagen', icon: '⚠', message: escapeHtml((r && r.error) || 'Unbekannter Fehler') });
    return false;
  }
  const exportiert = daten.map(d => d.jahr + '-' + String(d.monat).padStart(2, '0'));
  c.letzterExport = { am: new Date().toISOString(), monate: exportiert };
  saveData();
  try { await window.EA.openFolder(c.ordner); } catch {}
  let mailHinweis = '';
  if (mitMail) {
    if (c.empfaenger.trim()) {
      try { await window.EA.openExternal(azMailtoUrl(exportiert, r.dateien)); mailHinweis = ' – Mail-Entwurf geöffnet, Dateien bitte anhängen'; } catch {}
    } else mailHinweis = ' – kein Empfänger eingetragen, kein Mail-Entwurf';
  }
  const namen = r.dateien.map(d => d.name).join(', ');
  if (auto && window.EA.notify) window.EA.notify({ title: 'Arbeitszeit: Liste vorbereitet', body: namen + mailHinweis });
  showToast('Excel erstellt: ' + namen + mailHinweis +
    (leer.length ? ' (ohne Einträge: ' + leer.map(azMonatName).join(', ') + ')' : ''), 'success');
  if (currentPage === 'arbeitszeit') renderPage();
  return true;
}
// Button „Excel + Mail vorbereiten": Vormonat komplett + laufender Monat.
function azVorbereiten() {
  const ym = azHeute().slice(0, 7);
  return azExportieren([azVormonat(ym), ym], true, false);
}
function azMonatExportieren() { return azExportieren([currentMonth], false, false); }
function azOrdnerOeffnen() {
  const c = azCfg();
  if (c.ordner && window.EA && window.EA.openFolder) window.EA.openFolder(c.ordner);
}
// Automatik: ab dem Stichtag einmal je Monat (beim Start + alle 30 Min.).
async function azAutoPruefung() {
  if (!azAktiv() || _azAutoLaeuft) return;
  const c = azCfg();
  const heute = azHeute(), ym = heute.slice(0, 7);
  if (!c.autoExport || c.letzterAutoExport === ym || heute < azStichtag(ym)) return;
  if (!c.vorlage || !c.ordner) {
    if (!_azHinweisGezeigt) {
      _azHinweisGezeigt = true;
      showToast('Arbeitszeit: Stichtag erreicht, aber Vorlage/Zielordner fehlen', 'error');
    }
    return;
  }
  _azAutoLaeuft = true;
  try {
    if (await azExportieren([azVormonat(ym), ym], true, true)) { c.letzterAutoExport = ym; saveData(); }
  } catch (e) { console.error('azAutoPruefung:', e); }
  finally { _azAutoLaeuft = false; }
}

// ── Einträge erfassen / bearbeiten ─────────────────────────────────────────
async function azSpeichern() {
  const datum = (el('az_datum') || {}).value || '';
  const von = (el('az_von') || {}).value || '';
  const bis = (el('az_bis') || {}).value || '';
  const kuerzel = (el('az_kuerzel') || {}).value || '';
  const notiz = ((el('az_notiz') || {}).value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(datum)) { showToast('Bitte ein Datum wählen', 'error'); return; }
  const hatZeit = von || bis;
  if (hatZeit && azDauer({ von, bis }) <= 0) { showToast('„Bis" muss nach „Von" liegen', 'error'); return; }
  if (!hatZeit && !kuerzel) { showToast('Bitte Von/Bis oder ein Kürzel angeben', 'error'); return; }
  const liste = azListe();
  const alt = _azEditId ? liste.find(e => String(e.id) === String(_azEditId)) : null;
  const doppelt = liste.find(e => e.datum === datum && (!alt || String(e.id) !== String(alt.id)));
  if (doppelt) {
    const ok = await uiConfirm({ title: 'Tag schon erfasst', icon: '⏱️',
      message: 'Für den ' + datum.split('-').reverse().join('.') + ' gibt es bereits einen Eintrag (' +
        (doppelt.von ? doppelt.von + '–' + doppelt.bis : doppelt.kuerzel) + '). Die DATEV-Liste hat nur eine Zeile pro Tag.',
      okLabel: 'Ersetzen', cancelLabel: 'Abbrechen' });
    if (!ok) return;
    state.arbeitszeit = liste.filter(e => e !== doppelt);
  }
  const werte = { datum, von: hatZeit ? von : '', bis: hatZeit ? bis : '', kuerzel, notiz };
  if (alt) Object.assign(alt, werte);
  else azListe().push(Object.assign({ id: uid(), erfasstAm: azHeute() }, werte));
  _azEditId = null;
  azSyncEinnahmen();
  saveData();
  if (typeof updateBadges === 'function') updateBadges();
  if (datum.slice(0, 7) !== currentMonth && allMonths2026.includes(datum.slice(0, 7))) {
    currentMonth = datum.slice(0, 7);
    if (el('monthSelector')) el('monthSelector').value = currentMonth;
  }
  renderPage();
  const d = azDauer(werte);
  showToast(alt ? 'Eintrag aktualisiert' : 'Arbeitstag gespeichert' + (d > AZ_MAX_MIN ? ' – ' + azDauerText(d - AZ_MAX_MIN) + ' gehen auf den Vortag' : ''));
}
// ── Schnell erfassen + Erinnerung ──────────────────────────────────────────
// Übliche Arbeitszeit = häufigstes Von/Bis der bisherigen Einträge (ab 3 h, damit
// verschobene Reststunden wie 19:40–20:00 nicht zählen).
function azStandardZeit() {
  const zaehl = {};
  azListe().forEach(e => { if (e.von && e.bis && azDauer(e) >= 180) { const k = e.von + '|' + e.bis; zaehl[k] = (zaehl[k] || 0) + 1; } });
  const top = Object.keys(zaehl).sort((a, b) => zaehl[b] - zaehl[a])[0];
  if (!top) return { von: '08:00', bis: '14:00' };
  const [von, bis] = top.split('|');
  return { von, bis };
}
function azHatEintrag(datum) { return azListe().some(e => e.datum === datum); }
// Jüngster Erinnerungstag (heute erst ab der Uhrzeit) ohne Eintrag, für den noch
// nicht gefragt wurde. Ist der jüngste Tag schon erfasst, wird nicht weiter zurück gefragt.
function azOffenerTag(jetzt) {
  const c = azCfg();
  const d0 = jetzt || new Date();
  const heute = d0.getFullYear() + '-' + String(d0.getMonth() + 1).padStart(2, '0') + '-' + String(d0.getDate()).padStart(2, '0');
  const jetztMin = d0.getHours() * 60 + d0.getMinutes();
  for (let i = 0; i <= 7; i++) {
    const d = azDatumPlus(heute, -i);
    if (!c.erinnerungTage.includes(azWochentag(d))) continue;
    if (i === 0 && jetztMin < azMin(c.erinnerungZeit)) continue;
    if (azHatEintrag(d) || (c.erinnertFuer && c.erinnertFuer >= d)) return null;
    return d;
  }
  return null;
}
// Ein-Klick-Eintrag mit der üblichen Zeit (nur wenn der Tag noch frei ist).
function azSchnell(datum, von, bis, notiz) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(datum || '')) return false;
  if (azHatEintrag(datum)) { showToast('Für den ' + datum.split('-').reverse().join('.') + ' gibt es schon einen Eintrag', 'error'); return false; }
  const std = azStandardZeit();
  const e = { id: uid(), erfasstAm: azHeute(), datum, von: von || std.von, bis: bis || std.bis, kuerzel: '', notiz: notiz || '' };
  if (azDauer(e) <= 0) { showToast('„Bis" muss nach „Von" liegen', 'error'); return false; }
  azListe().push(e);
  const c = azCfg();
  if (!c.erinnertFuer || c.erinnertFuer < datum) c.erinnertFuer = datum;
  azSyncEinnahmen();
  saveData();
  if (typeof updateBadges === 'function') updateBadges();
  renderPage();
  const d = azDauer(e);
  showToast('Eingetragen: ' + datum.split('-').reverse().join('.') + ' ' + e.von + '–' + e.bis +
    (d > AZ_MAX_MIN ? ' – ' + azDauerText(d - AZ_MAX_MIN) + ' gehen auf den Vortag' : ''));
  return true;
}
let _azDialogOffen = false, _azSpaeterBis = 0;
function azSchnellDialog(datum, ausErinnerung) {
  if (_azDialogOffen) return;
  _azDialogOffen = true;
  const std = azStandardZeit();
  const tag = datum || azHeute();
  const feld = 'padding:8px 10px;border:1px solid var(--border);border-radius:8px;background:var(--surface-2);color:var(--text);font-size:14px';
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML =
    '<div class="modal" style="max-width:460px;padding:0" onclick="event.stopPropagation()">' +
      '<div style="padding:18px 22px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:12px">' +
        '<div style="font-size:28px;line-height:1">⏱️</div>' +
        '<div><h3 style="margin:0;font-size:16px;font-weight:600">' + (ausErinnerung ? 'Arbeitszeit eintragen?' : 'Arbeitszeit schnell erfassen') + '</h3>' +
        '<div style="font-size:12px;color:var(--muted)">' + (ausErinnerung ? 'Für ' + AZ_WOCHENTAGE[azWochentag(tag)] + ', ' + tag.split('-').reverse().join('.') + ' ist noch nichts erfasst.' : 'Übliche Zeit ist vorausgefüllt.') + '</div></div>' +
      '</div>' +
      '<div style="padding:18px 22px;display:flex;gap:10px;flex-wrap:wrap">' +
        '<label style="font-size:12px;flex:1 1 150px">Datum<br><input id="_azS_d" type="date" value="' + tag + '" style="' + feld + ';width:100%"></label>' +
        '<label style="font-size:12px;flex:1 1 100px">Von<br><input id="_azS_v" type="time" value="' + std.von + '" style="' + feld + ';width:100%"></label>' +
        '<label style="font-size:12px;flex:1 1 100px">Bis<br><input id="_azS_b" type="time" value="' + std.bis + '" style="' + feld + ';width:100%"></label>' +
        '<label style="font-size:12px;flex:1 1 100%">Notiz (optional)<br><input id="_azS_n" type="text" style="' + feld + ';width:100%"></label>' +
      '</div>' +
      '<div style="padding:14px 22px;border-top:1px solid var(--border);display:flex;justify-content:flex-end;gap:8px;background:var(--surface);border-radius:0 0 14px 14px">' +
        '<button class="btn btn-ghost" data-az="spaeter">' + (ausErinnerung ? 'Später' : 'Abbrechen') + '</button>' +
        (ausErinnerung ? '<button class="btn btn-ghost" data-az="nein">Nicht gearbeitet</button>' : '') +
        '<button class="btn btn-primary" data-az="ok">Eintragen</button>' +
      '</div>' +
    '</div>';
  document.body.appendChild(overlay);
  const q = s => overlay.querySelector(s);
  const zu = () => { document.removeEventListener('keydown', kh); overlay.remove(); _azDialogOffen = false; };
  function kh(e) { if (e.key === 'Escape') { _azSpaeterBis = Date.now() + 2 * 3600 * 1000; zu(); } else if (e.key === 'Enter') { e.preventDefault(); q('[data-az="ok"]').click(); } }
  document.addEventListener('keydown', kh);
  q('[data-az="spaeter"]').addEventListener('click', () => { _azSpaeterBis = Date.now() + 2 * 3600 * 1000; zu(); });
  if (ausErinnerung) q('[data-az="nein"]').addEventListener('click', () => {
    azCfg().erinnertFuer = tag; saveData(); zu();
    showToast('Okay – für diesen Tag frage ich nicht mehr', 'info');
  });
  q('[data-az="ok"]').addEventListener('click', () => {
    if (azSchnell(q('#_azS_d').value, q('#_azS_v').value, q('#_azS_b').value, q('#_azS_n').value.trim())) zu();
  });
  setTimeout(() => { const b = q('[data-az="ok"]'); if (b) b.focus(); }, 50);
}
async function azErinnerungPruefung() {
  if (!azAktiv() || !azCfg().erinnerungAktiv || _azDialogOffen || Date.now() < _azSpaeterBis) return;
  if (document.querySelector('.modal-overlay:not(.hidden)')) return;   // kein Dialog über einem anderen
  const tag = azOffenerTag();
  if (!tag) return;
  try {
    if (window.EA && window.EA.notify) window.EA.notify({ title: '⏱️ Arbeitszeit eintragen?',
      body: AZ_WOCHENTAGE[azWochentag(tag)] + ', ' + tag.split('-').reverse().join('.') + ' ist noch nicht erfasst.' });
  } catch (e) { /* ignore */ }
  azSchnellDialog(tag, true);
}
function azErinnerungTag(wd, an) {
  const c = azCfg();
  c.erinnerungTage = c.erinnerungTage.filter(x => x !== wd);
  if (an) c.erinnerungTage.push(wd);
  c.erinnerungTage.sort();
  saveData(); renderPage();
}

// ── Import früherer Monate aus ausgefüllten DATEV-Listen ───────────────────
// Plan (ohne Seiteneffekte): neue Einträge, Konflikte und je Lohnmonat der
// Vergleich „aus Stunden berechnet" ↔ „bisher in der App".
function azImportPlan(monate, liste) {
  const bestehend = {};
  (liste || []).forEach(e => { bestehend[e.datum] = e; });
  const neu = [], konflikte = [], dateien = [];
  let gleich = 0;
  (monate || []).forEach(mo => {
    if (mo.fehler) { dateien.push({ datei: mo.datei, fehler: mo.fehler }); return; }
    let anz = 0, min = 0;
    mo.zeilen.forEach(z => {
      // Liste mit Pause: echte Arbeitszeit = Ende − Pause; der Pausenhinweis kommt aus der Regel wieder dazu
      const bis = z.pause && z.ende ? azZeit(azMin(z.ende) - azMin(z.pause)) : z.ende;
      const notiz = String(z.bemerkung || '').replace(/;?\s*30 min Pause/, '').trim();
      const e = { datum: z.datum, von: z.beginn, bis, kuerzel: z.kuerzel || '', notiz };
      min += azDauer(e);
      const alt = bestehend[z.datum];
      if (alt) {
        if (alt.von === e.von && alt.bis === e.bis && (alt.kuerzel || '') === e.kuerzel) gleich++;
        else konflikte.push({ datum: z.datum, app: alt.von ? alt.von + '–' + alt.bis : alt.kuerzel, excel: e.von ? e.von + '–' + e.bis : e.kuerzel });
        return;
      }
      bestehend[z.datum] = e;
      neu.push(Object.assign({ id: uid(), erfasstAm: z.aufgezeichnet || z.datum, importiert: true }, e));
      anz++;
    });
    dateien.push({ datei: mo.datei, ym: mo.jahr + '-' + String(mo.monat).padStart(2, '0'), tage: mo.zeilen.length, neu: anz, minuten: min });
  });
  const zeilen = azDokuZeilen((liste || []).concat(neu));
  const abgedeckt = new Set(dateien.filter(d => d.ym).map(d => d.ym).concat((liste || []).map(e => e.datum.slice(0, 7))));
  const heute = azHeute();
  const lohnMonate = [...new Set(azDokuZeilen(neu).map(z => azLohnMonat(z.datum)))].sort().map(m => {
    const s = azLohnSumme(m, zeilen);
    const zr = azLohnZeitraum(m);
    const inc = azIncome(m);
    const vollstaendig = abgedeckt.has(zr.von.slice(0, 7)) && abgedeckt.has(zr.bis.slice(0, 7));
    const laufend = heute <= zr.bis;
    const ohneLohn = azLohnSatz(zr.von) === 0 || azLohnSatz(zr.bis) === 0;
    // Nie vorab anhaken, wenn ein Stundenlohn fehlt – sonst würde ein bisheriger
    // Wert durch 0 € bzw. einen Teilbetrag ersetzt.
    return { m, von: zr.von, bis: zr.bis, minuten: s.minuten, betrag: s.betrag,
      bisher: inc ? (+inc.nebenjob || 0) : null, bisherAusAz: !!(inc && inc.nebenjobAusAz), jahrFehlt: !inc,
      vollstaendig, laufend, ohneLohn,
      uebernehmen: (vollstaendig || laufend) && !ohneLohn };
  });
  return { neu, konflikte, gleich, dateien, lohnMonate };
}
async function azImportStarten() {
  if (!window.EA || !window.EA.arbeitszeitImport) { showToast('Import ist nur in der Desktop-App verfügbar', 'error'); return; }
  const r = await window.EA.arbeitszeitImport(azCfg().ordner);
  if (!r || !r.ok) { await uiAlert({ title: 'Import fehlgeschlagen', icon: '⚠', message: escapeHtml((r && r.error) || 'Unbekannter Fehler') }); return; }
  if (!r.monate.length) return;
  azImportVorschau(azImportPlan(r.monate, azListe()));
}
function azImportVorschau(plan) {
  const datumDe = iso => iso.split('-').reverse().join('.');
  const kurz = iso => iso.slice(8) + '.' + iso.slice(5, 7) + '.';
  const dateiRows = plan.dateien.map(d => d.fehler
    ? '<tr><td>' + escapeHtml(d.datei) + '</td><td colspan="3" style="color:var(--red)">⚠ ' + escapeHtml(d.fehler) + '</td></tr>'
    : '<tr><td>' + escapeHtml(d.datei) + '</td><td>' + d.tage + '</td><td>' + azDauerText(d.minuten) + '</td><td>' + d.neu + ' neu</td></tr>').join('');
  const lohnRows = plan.lohnMonate.map((l, i) => {
    const diff = l.bisher != null ? Math.round((l.betrag - l.bisher) * 100) / 100 : null;
    const satzBisher = l.bisher && l.minuten ? l.bisher / (l.minuten / 60) : null;
    const hinweise = [];
    if (!l.vollstaendig && !l.laufend) hinweise.push('Zeitraum nur teilweise in den Listen');
    if (l.laufend) hinweise.push('laufender Zeitraum – wächst mit jedem Tag');
    if (l.ohneLohn) hinweise.push('kein Stundenlohn für diesen Zeitraum hinterlegt');
    if (l.jahrFehlt) hinweise.push('Jahr ' + l.m.slice(0, 4) + ' ist in der App nicht angelegt');
    return '<tr>' +
      '<td><strong>' + monthLabel(l.m) + '</strong><div style="font-size:11px;color:var(--muted)">' + kurz(l.von) + '–' + kurz(l.bis) + '</div></td>' +
      '<td>' + azDauerOderStrich(l.minuten) + '</td>' +
      '<td class="amount">' + fmtEur(l.betrag) + '</td>' +
      '<td class="amount">' + (l.bisher != null ? fmtEur(l.bisher) + (l.bisherAusAz ? ' <span title="bereits aus der Arbeitszeit">⏱️</span>' : '') : '–') +
        (satzBisher ? '<div style="font-size:11px;color:var(--muted)">≙ ' + fmtEur(satzBisher) + ' / h</div>' : '') + '</td>' +
      '<td class="amount" style="color:' + (diff == null || Math.abs(diff) < 0.01 ? 'var(--muted)' : (diff > 0 ? 'var(--green)' : 'var(--red)')) + '">' +
        (diff == null ? '' : (diff > 0 ? '+' : '') + fmtEur(diff)) + '</td>' +
      '<td style="text-align:center"><input type="checkbox" data-az-lm="' + i + '" style="width:16px;height:16px"' + (l.uebernehmen ? ' checked' : '') + (l.jahrFehlt ? ' disabled' : '') + '></td>' +
    '</tr>' + (hinweise.length ? '<tr><td colspan="6" style="font-size:11px;color:#a86b00;padding-top:0">' + hinweise.join(' · ') + '</td></tr>' : '');
  }).join('');
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML =
    '<div class="modal" style="width:min(820px,95vw);max-width:820px;padding:0;max-height:90vh;overflow:auto" onclick="event.stopPropagation()">' +
      '<div style="padding:18px 22px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:12px">' +
        '<div style="font-size:28px;line-height:1">📥</div>' +
        '<div><h3 style="margin:0;font-size:16px;font-weight:600">Frühere Arbeitszeitlisten importieren</h3>' +
        '<div style="font-size:12px;color:var(--muted)">Die Tage werden so übernommen, wie sie in den Listen dokumentiert sind. Bereits erfasste Tage bleiben unverändert.</div></div>' +
      '</div>' +
      '<div style="padding:16px 22px">' +
        '<div class="table-wrap"><table><thead><tr><th>Datei</th><th>Tage</th><th>Stunden</th><th>Übernahme</th></tr></thead><tbody>' + dateiRows + '</tbody></table></div>' +
        '<div style="font-size:12px;color:var(--muted);margin:8px 0 16px">' + plan.neu.length + (plan.neu.length === 1 ? ' Tag wird' : ' Tage werden') + ' neu übernommen' +
          (plan.gleich ? ', ' + plan.gleich + (plan.gleich === 1 ? ' ist' : ' sind') + ' schon identisch erfasst' : '') +
          (plan.konflikte.length ? '. <span style="color:#a86b00">' + (plan.konflikte.length === 1 ? '1 Tag weicht' : plan.konflikte.length + ' Tage weichen') + ' von der App ab und ' + (plan.konflikte.length === 1 ? 'bleibt' : 'bleiben') + ' wie in der App: ' +
            plan.konflikte.map(k => datumDe(k.datum).slice(0, 6) + ' (App ' + escapeHtml(k.app) + ', Liste ' + escapeHtml(k.excel) + ')').join(', ') + '</span>' : '') + '.</div>' +
        (plan.lohnMonate.length
          ? '<div style="font-weight:600;font-size:13px;margin-bottom:6px">Vergleich Nebenjob-Lohn je Monat</div>' +
            '<div class="table-wrap"><table><thead><tr><th>Lohn</th><th>Stunden</th><th style="text-align:right">Aus Stunden</th><th style="text-align:right">Bisher in der App</th><th style="text-align:right">Differenz</th><th title="Nebenjob-Wert künftig aus den Stunden berechnen">Berechnen</th></tr></thead><tbody>' +
              lohnRows + '</tbody></table></div>' +
            '<div style="font-size:11px;color:var(--muted);margin-top:6px">✔ = der Nebenjob-Wert des Monats wird aus den Stunden × Stundenlohn berechnet. Ohne Haken bleibt der bisherige Wert fest stehen (änderbar unter Einnahmen). Stimmt der Stundenlohn früherer Monate nicht, trag ihn unter „Stundenlohn" mit „gültig ab" nach – berechnete Monate passen sich automatisch an.</div>'
          : '') +
      '</div>' +
      '<div style="padding:14px 22px;border-top:1px solid var(--border);display:flex;justify-content:flex-end;gap:8px;background:var(--surface);border-radius:0 0 14px 14px">' +
        '<button class="btn btn-ghost" data-az="abbrechen">Abbrechen</button>' +
        '<button class="btn btn-primary" data-az="ok"' + (plan.neu.length ? '' : ' disabled') + '>' + plan.neu.length + ' Tage importieren</button>' +
      '</div>' +
    '</div>';
  document.body.appendChild(overlay);
  const zu = () => { document.removeEventListener('keydown', kh); overlay.remove(); };
  function kh(e) { if (e.key === 'Escape') zu(); }
  document.addEventListener('keydown', kh);
  overlay.querySelector('[data-az="abbrechen"]').addEventListener('click', zu);
  overlay.querySelector('[data-az="ok"]').addEventListener('click', async () => {
    overlay.querySelectorAll('[data-az-lm]').forEach(cb => { plan.lohnMonate[+cb.dataset.azLm].uebernehmen = cb.checked; });
    const riskant = plan.lohnMonate.filter(l => l.uebernehmen && l.ohneLohn && (l.bisher || 0) > 0);
    if (riskant.length) {
      const ok = await uiConfirm({ title: 'Stundenlohn fehlt', icon: '⚠', danger: true,
        message: 'Für ' + riskant.map(l => monthLabel(l.m)).join(', ') + ' ist kein Stundenlohn hinterlegt. ' +
          'Mit Haken würde der bisherige Nebenjob-Wert durch ' + riskant.map(l => fmtEur(l.betrag)).join(' / ') + ' ersetzt.',
        details: ['Besser: Abbrechen, unter „Stundenlohn" den Satz mit „gültig ab" nachtragen und den Import erneut öffnen.'],
        okLabel: 'Trotzdem übernehmen', cancelLabel: 'Zurück' });
      if (!ok) return;
    }
    zu();
    azImportAnwenden(plan);
  });
}
function azDauerOderStrich(min) { return min ? azDauerText(min) : '–'; }
function azImportAnwenden(plan) {
  azListe().push(...plan.neu);
  plan.lohnMonate.forEach(l => {
    const inc = azIncome(l.m);
    if (!inc) return;
    if (l.uebernehmen) delete inc.nebenjobFix;
    else { inc.nebenjobFix = true; delete inc.nebenjobAusAz; }
  });
  azSyncEinnahmen();
  saveData();
  if (typeof updateBadges === 'function') updateBadges();
  renderPage();
  showToast(plan.neu.length + ' Arbeitstage importiert');
}
// ── Pausenregel: früher verschobene Stunden wieder zusammenführen ─────────
// Unter der alten Regel stehen Überhänge als eigener Vortag-Eintrag bis 20:00
// vor einem Tag mit genau 6 h. Ab dem Stichtag der Pausenregel werden sie
// wieder mit dem eigentlichen Arbeitstag zusammengeführt (Vorschau, abwählbar).
function azUeberhangPlan(liste, ab) {
  if (!ab) return [];
  const nachDatum = {};
  (liste || []).forEach(e => { if (e && e.datum) nachDatum[e.datum] = e; });
  const out = [];
  Object.values(nachDatum).sort((a, b) => a.datum.localeCompare(b.datum)).forEach(e2 => {
    if (e2.datum < ab || azDauer(e2) !== AZ_MAX_MIN) return;
    const e1 = nachDatum[azDatumPlus(e2.datum, -1)];
    if (!e1 || e1.datum < ab || e1.bis !== azZeit(AZ_SPAET_MIN) || !(azDauer(e1) > 0) || e1.kuerzel) return;
    const neuBis = azMin(e2.bis) + azDauer(e1);
    if (neuBis >= 24 * 60) return;
    out.push({ vortag: e1, tag: e2, neuBis: azZeit(neuBis), dauer: AZ_MAX_MIN + azDauer(e1),
      sicher: /Mehrstunden/i.test(e1.notiz || '') || azDauer(e1) <= 4 * 60, an: true });
  });
  return out;
}
function azUeberhangAnwenden(plan) {
  let n = 0;
  plan.filter(p => p.an).forEach(p => {
    p.tag.bis = p.neuBis;
    state.arbeitszeit = azListe().filter(x => x !== p.vortag);
    n++;
  });
  return n;
}
function azUeberhangDialog() {
  const plan = azUeberhangPlan(azListe(), azPausenRegelAb());
  if (!plan.length) { showToast('Keine verschobenen Stunden ab ' + datumDE(azPausenRegelAb()) + ' gefunden', 'info'); return; }
  const wt = d => AZ_WOCHENTAGE[azWochentag(d)].slice(0, 2) + ' ' + datumDE(d).slice(0, 6);
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML =
    '<div class="modal" style="width:min(760px,95vw);max-width:760px;padding:0;max-height:90vh;display:flex;flex-direction:column">' +
      '<div style="padding:16px 22px;border-bottom:1px solid var(--border)"><h3 style="margin:0;font-size:16px">Verschobene Stunden zusammenführen</h3>' +
        '<div style="font-size:12px;color:var(--muted)">Ab ' + datumDE(azPausenRegelAb()) + ' gilt die Pausenregel – die früher auf den Vortag verschobenen Stunden kommen zurück an den eigentlichen Arbeitstag. Bitte prüfen, ob der Vortag wirklich nur Überhang war.</div></div>' +
      '<div style="padding:14px 22px;overflow:auto"><div class="table-wrap"><table><thead><tr><th></th><th>Vortag (wird entfernt)</th><th>Arbeitstag bisher</th><th>Arbeitstag neu</th><th>Liste neu</th></tr></thead><tbody>' +
        plan.map((p, i) => '<tr' + (p.sicher ? '' : ' style="background:rgba(234,179,8,.12)" title="Vortag ist länger als 4 h – evtl. eigene Arbeit, bitte prüfen"') + '>' +
          '<td><input type="checkbox" data-i="' + i + '" style="width:16px;height:16px"' + (p.an ? ' checked' : '') + '></td>' +
          '<td>' + wt(p.vortag.datum) + ' ' + p.vortag.von + '–' + p.vortag.bis + ' <span style="color:var(--muted)">(' + azDauerText(azDauer(p.vortag)) + ')</span></td>' +
          '<td>' + wt(p.tag.datum) + ' ' + p.tag.von + '–' + p.tag.bis + '</td>' +
          '<td><strong>' + p.tag.von + '–' + p.neuBis + '</strong> <span style="color:var(--muted)">(' + azDauerText(p.dauer) + ')</span></td>' +
          '<td style="font-size:12px">' + p.tag.von + '–' + azZeit(azMin(p.neuBis) + (p.dauer > AZ_MAX_MIN ? AZ_PAUSE_MIN : 0)) + (p.dauer > AZ_MAX_MIN ? ', Pause 0:30' : '') + '</td></tr>').join('') +
      '</tbody></table></div><div style="font-size:11px;color:var(--muted);margin-top:8px">Die bezahlten Stunden bleiben gleich, nur die Verteilung auf die Tage ändert sich. Danach die Monate über „Nur … als Excel" neu erzeugen.</div></div>' +
      '<div style="padding:12px 22px;border-top:1px solid var(--border);display:flex;justify-content:flex-end;gap:8px;background:var(--surface);border-radius:0 0 14px 14px">' +
        '<button class="btn btn-ghost" data-az="zu">Abbrechen</button><button class="btn btn-primary" data-az="ok">Zusammenführen</button></div>' +
    '</div>';
  document.body.appendChild(overlay);
  overlay.addEventListener('change', e => { if (e.target.dataset && e.target.dataset.i != null) plan[+e.target.dataset.i].an = e.target.checked; });
  overlay.addEventListener('click', e => {
    const b = e.target.closest && e.target.closest('[data-az]');
    if (!b) return;
    if (b.dataset.az === 'ok') {
      const n = azUeberhangAnwenden(plan);
      azSyncEinnahmen(); saveData(); renderPage();
      showToast(n + (n === 1 ? ' Tag' : ' Tage') + ' zusammengeführt');
    }
    overlay.remove();
  });
}
function azBearbeiten(id) { _azEditId = id; renderPage(); }
function azAbbrechen() { _azEditId = null; renderPage(); }
async function azLoeschen(id) {
  const e = azListe().find(x => String(x.id) === String(id));
  if (!e) return;
  const ok = await uiConfirm({ title: 'Eintrag löschen', icon: '🗑', danger: true,
    message: 'Arbeitstag ' + e.datum.split('-').reverse().join('.') + (e.von ? ' (' + e.von + '–' + e.bis + ')' : '') + ' löschen?',
    okLabel: 'Löschen', cancelLabel: 'Abbrechen' });
  if (!ok) return;
  state.arbeitszeit = azListe().filter(x => x !== e);
  if (String(_azEditId) === String(id)) _azEditId = null;
  azSyncEinnahmen();
  saveData();
  if (typeof updateBadges === 'function') updateBadges();
  renderPage();
  showToast('Eintrag gelöscht', 'info');
}

// ── Einstellungen ──────────────────────────────────────────────────────────
function azEmailsOk(s) {
  return String(s || '').split(/[;,\s]+/).filter(Boolean).every(a => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a));
}
function azCfgSetzen(feld, wert) {
  const c = azCfg();
  if ((feld === 'empfaenger' || feld === 'cc') && !azEmailsOk(wert)) {
    showToast('Ungültige E-Mail-Adresse', 'error'); renderPage(); return;
  }
  if (feld === 'zuschlagSonntag' || feld === 'zuschlagFeiertag') {
    const n = parseFloat(String(wert).replace(',', '.'));
    if (!(n >= 0 && n <= 300)) { showToast('Bitte einen Zuschlag zwischen 0 und 300 % eingeben', 'error'); renderPage(); return; }
    c[feld] = n;
    azSyncEinnahmen();
    if (typeof updateBadges === 'function') updateBadges();
  } else if (feld === 'lohnStart') {
    const n = parseInt(wert, 10);
    if (!(n >= 1 && n <= 28)) { showToast('Bitte einen Tag zwischen 1 und 28 eingeben', 'error'); renderPage(); return; }
    c.lohnStart = n;
    azSyncEinnahmen();
    if (typeof updateBadges === 'function') updateBadges();
    showToast('Lohnzeitraum: ' + azLohnBeispiel(n), 'info');
  } else if (feld === 'pausenRegelAb') {
    c.pausenRegelAb = /^\d{4}-\d{2}-\d{2}$/.test(wert || '') ? wert : '';
    azSyncEinnahmen();
    if (typeof updateBadges === 'function') updateBadges();
    saveData(); renderPage();
    if (c.pausenRegelAb && azUeberhangPlan(azListe(), c.pausenRegelAb).length) azUeberhangDialog();
    return;
  } else {
    c[feld] = typeof c[feld] === 'boolean' ? !!wert : wert;
  }
  saveData();
  renderPage();
}
async function azVorlageWaehlen() {
  if (!window.EA || !window.EA.selectFile) return;
  const r = await window.EA.selectFile({ title: 'DATEV-Vorlage „Arbeitszeitdokumentation" wählen',
    filters: [{ name: 'Excel', extensions: ['xlsx'] }] });
  if (!r || !r.path) return;
  azCfg().vorlage = r.path; saveData(); renderPage();
}
async function azOrdnerWaehlen() {
  if (!window.EA || !window.EA.selectFolder) return;
  const r = await window.EA.selectFolder('Zielordner für die Arbeitszeit-Listen wählen');
  if (!r || !r.path) return;
  azCfg().ordner = r.path; saveData(); renderPage();
}
async function azLohnHinzufuegen() {
  const satz = await uiPrompt({ title: 'Stundenlohn', icon: '💶', type: 'number',
    message: 'Stundenlohn in ' + currencySymbol() + ' (netto, Minijob):', value: azLohnSatz(azHeute()) || '', okLabel: 'Weiter' });
  if (satz === null) return;
  const n = parseFloat(String(satz).replace(',', '.'));
  if (!(n > 0)) { showToast('Bitte einen gültigen Betrag eingeben', 'error'); return; }
  const ab = await uiPrompt({ title: 'Gültig ab', icon: '📅', type: 'date',
    message: 'Ab welchem Tag gilt ' + fmtEur(n) + ' pro Stunde?', value: azHeute().slice(0, 8) + '01', okLabel: 'Speichern' });
  if (ab === null) return;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ab)) { showToast('Bitte ein Datum wählen', 'error'); return; }
  const c = azCfg();
  c.loehne = c.loehne.filter(l => l.ab !== ab);
  c.loehne.push({ ab, satz: Math.round(n * 100) / 100 });
  c.loehne.sort((a, b) => a.ab.localeCompare(b.ab));
  azSyncEinnahmen(); saveData(); renderPage();
  showToast('Stundenlohn gespeichert');
}
async function azLohnLoeschen(ab) {
  const ok = await uiConfirm({ title: 'Stundenlohn entfernen', icon: '💶', danger: true,
    message: 'Den Stundenlohn gültig ab ' + String(ab).split('-').reverse().join('.') + ' entfernen?', okLabel: 'Entfernen' });
  if (!ok) return;
  const c = azCfg();
  c.loehne = c.loehne.filter(l => l.ab !== ab);
  azSyncEinnahmen(); saveData(); renderPage();
}

// ── Aktivierung + Einführung ───────────────────────────────────────────────
async function azAktivieren() {
  if (!state.config) state.config = {};
  state.config.arbeitszeitAktiv = true;
  azCfg();
  saveData();
  azNavSichtbarkeit();
  if (!azCfg().einfuehrungDone) await azEinfuehrung();
  azSyncEinnahmen();
  saveData();
  navigate('arbeitszeit');
  showToast('Arbeitszeit-Bereich aktiviert', 'info');
}
async function azDeaktivieren() {
  const ok = await uiConfirm({
    title: 'Arbeitszeit ausblenden', icon: '⏱️',
    message: 'Den Menüpunkt „Arbeitszeit" ausblenden?',
    details: ['Alle erfassten Arbeitstage und Einstellungen bleiben erhalten.',
              'Die Nebenjob-Einnahmen werden nicht mehr automatisch aus den Stunden berechnet.',
              'Der automatische Export am Stichtag pausiert.'],
    okLabel: 'Ausblenden', cancelLabel: 'Abbrechen',
  });
  if (!ok) return;
  state.config.arbeitszeitAktiv = false;
  saveData();
  azNavSichtbarkeit();
  navigate('einstellungen');
  showToast('Arbeitszeit ausgeblendet – Daten bleiben gespeichert', 'info');
}
function azNavSichtbarkeit() {
  const btn = document.getElementById('navAz');
  if (btn) btn.style.display = azAktiv() ? '' : 'none';
}
// Kurze Einführung beim ersten Aktivieren: Empfänger, CC, Mailtext, Stundenlohn,
// Vorlage + Zielordner. Alles ist später auf der Seite änderbar.
function azEinfuehrung() {
  return new Promise(resolve => {
    const c = azCfg();
    const lohn = azLohnSatz(azHeute());
    const feld = 'width:100%;padding:8px 10px;border:1px solid var(--border);border-radius:8px;background:var(--surface-2);color:var(--text);font-size:13px';
    const schritt = (nr, titel, inhalt) =>
      '<div style="display:flex;gap:12px;margin-bottom:14px">' +
        '<div style="flex:0 0 24px;height:24px;border-radius:50%;background:var(--accent,#0f766e);color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center">' + nr + '</div>' +
        '<div style="flex:1"><div style="font-weight:600;font-size:13px;margin-bottom:6px">' + titel + '</div>' + inhalt + '</div>' +
      '</div>';
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML =
      '<div class="modal" style="max-width:560px;padding:0;max-height:90vh;overflow:auto" onclick="event.stopPropagation()">' +
        '<div style="padding:18px 22px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:12px">' +
          '<div style="font-size:28px;line-height:1">⏱️</div>' +
          '<div><h3 style="margin:0;font-size:16px;font-weight:600">Arbeitszeit einrichten</h3>' +
          '<div style="font-size:12px;color:var(--muted)">Du erfasst deine Arbeitstage, die App rechnet die Einnahme aus und bereitet am Stichtag Excel-Liste und Mail vor. Gesendet wird nie automatisch.</div></div>' +
        '</div>' +
        '<div style="padding:18px 22px">' +
          schritt(1, 'Empfänger der Stundenliste', '<input id="_azE_to" type="email" style="' + feld + '" placeholder="z. B. lohn@firma.de" value="' + escapeHtml(c.empfaenger) + '">') +
          schritt(2, 'CC <span style="font-weight:400;color:var(--muted)">(optional)</span>', '<input id="_azE_cc" type="text" style="' + feld + '" placeholder="mehrere mit Komma trennen" value="' + escapeHtml(c.cc) + '">') +
          schritt(3, 'Mailtext',
            '<label style="font-size:12px;margin-right:14px;display:inline-flex;align-items:center;gap:5px"><input type="radio" name="_azE_tm" value="std" checked style="width:auto;margin:0"> Vorgegebene Vorlage</label>' +
            '<label style="font-size:12px;display:inline-flex;align-items:center;gap:5px"><input type="radio" name="_azE_tm" value="eigen" style="width:auto;margin:0"> Eigener Text</label>' +
            '<input id="_azE_sub" type="text" style="' + feld + ';margin-top:8px" value="' + escapeHtml(c.betreff) + '" readonly>' +
            '<textarea id="_azE_txt" rows="6" style="' + feld + ';margin-top:6px;font-family:inherit" readonly>' + escapeHtml(c.text) + '</textarea>' +
            '<div style="font-size:11px;color:var(--muted);margin-top:4px">' + escapeHtml(AZ_PLATZHALTER_INFO) + ' – sie werden bei jedem Versand automatisch ersetzt.</div>') +
          schritt(4, 'Stundenlohn <span style="font-weight:400;color:var(--muted)">(netto)</span>',
            '<div style="display:flex;gap:8px"><input id="_azE_lohn" type="number" step="0.01" min="0" style="' + feld + '" placeholder="z. B. 13,90" value="' + (lohn || '') + '">' +
            '<input id="_azE_ab" type="date" style="' + feld + '" value="' + azHeute().slice(0, 8) + '01" title="gültig ab"></div>') +
          schritt(5, 'Lohnzeitraum',
            '<div style="display:flex;align-items:center;gap:8px;font-size:13px">beginnt am Tag' +
            '<input id="_azE_ls" type="number" min="1" max="28" step="1" style="' + feld + ';width:70px" value="' + c.lohnStart + '">' +
            '<span id="_azE_lsb" style="color:var(--muted);font-size:12px">' + azLohnBeispiel(c.lohnStart) + '</span></div>' +
            '<div style="font-size:11px;color:var(--muted);margin-top:4px">Welche Tage dein Arbeitgeber mit einem Monatslohn bezahlt. 1 = Kalendermonat.</div>') +
          schritt(6, 'DATEV-Vorlage & Zielordner <span style="font-weight:400;color:var(--muted)">(auch später möglich)</span>',
            '<div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn btn-ghost btn-sm" data-az="vorlage">📄 Vorlage wählen</button>' +
            '<button class="btn btn-ghost btn-sm" data-az="ordner">📂 Ordner wählen</button></div>' +
            '<div id="_azE_pf" style="font-size:11px;color:var(--muted);margin-top:6px;word-break:break-all"></div>') +
        '</div>' +
        '<div style="padding:14px 22px;border-top:1px solid var(--border);display:flex;justify-content:flex-end;gap:8px;background:var(--surface);border-radius:0 0 14px 14px">' +
          '<button class="btn btn-ghost" data-az="spaeter">Später</button>' +
          '<button class="btn btn-primary" data-az="ok">Speichern & loslegen</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(overlay);
    const q = s => overlay.querySelector(s);
    let vorlage = c.vorlage, ordner = c.ordner;
    const pfade = () => { q('#_azE_pf').innerHTML = (vorlage ? '📄 ' + escapeHtml(vorlage) + '<br>' : '') + (ordner ? '📂 ' + escapeHtml(ordner) : ''); };
    pfade();
    overlay.querySelectorAll('input[name="_azE_tm"]').forEach(r => r.addEventListener('change', () => {
      const eigen = r.value === 'eigen' && r.checked;
      q('#_azE_txt').readOnly = !eigen; q('#_azE_sub').readOnly = !eigen;
      if (!eigen) { q('#_azE_txt').value = AZ_STANDARD_TEXT; q('#_azE_sub').value = AZ_STANDARD_BETREFF; }
      else q('#_azE_txt').focus();
    }));
    q('[data-az="vorlage"]').addEventListener('click', async () => {
      const r = window.EA && window.EA.selectFile ? await window.EA.selectFile({ title: 'DATEV-Vorlage wählen', filters: [{ name: 'Excel', extensions: ['xlsx'] }] }) : null;
      if (r && r.path) { vorlage = r.path; pfade(); }
    });
    q('[data-az="ordner"]').addEventListener('click', async () => {
      const r = window.EA && window.EA.selectFolder ? await window.EA.selectFolder('Zielordner für die Arbeitszeit-Listen wählen') : null;
      if (r && r.path) { ordner = r.path; pfade(); }
    });
    const lsWert = () => { const n = parseInt(q('#_azE_ls').value, 10); return n >= 1 && n <= 28 ? n : null; };
    q('#_azE_ls').addEventListener('input', () => {
      const n = lsWert();
      q('#_azE_lsb').textContent = n ? azLohnBeispiel(n) : 'bitte 1–28';
    });
    const fertig = () => { document.removeEventListener('keydown', kh); overlay.remove(); resolve(); };
    function kh(e) { if (e.key === 'Escape') fertig(); }
    document.addEventListener('keydown', kh);
    q('[data-az="spaeter"]').addEventListener('click', fertig);
    q('[data-az="ok"]').addEventListener('click', () => {
      const to = q('#_azE_to').value.trim(), cc = q('#_azE_cc').value.trim();
      if (!to || !azEmailsOk(to)) { showToast('Bitte eine gültige Empfänger-Adresse eingeben', 'error'); return; }
      if (!azEmailsOk(cc)) { showToast('Ungültige CC-Adresse', 'error'); return; }
      if (!lsWert()) { showToast('Lohnzeitraum: bitte einen Tag zwischen 1 und 28 eingeben', 'error'); return; }
      c.empfaenger = to; c.cc = cc;
      c.lohnStart = lsWert();
      c.betreff = q('#_azE_sub').value; c.text = q('#_azE_txt').value;
      c.vorlage = vorlage; c.ordner = ordner;
      const n = parseFloat(String(q('#_azE_lohn').value).replace(',', '.'));
      const ab = q('#_azE_ab').value;
      if (n > 0 && /^\d{4}-\d{2}-\d{2}$/.test(ab) && Math.round(n * 100) / 100 !== azLohnSatz(ab)) {
        c.loehne = c.loehne.filter(l => l.ab !== ab);
        c.loehne.push({ ab, satz: Math.round(n * 100) / 100 });
        c.loehne.sort((a, b) => a.ab.localeCompare(b.ab));
      }
      c.einfuehrungDone = true;
      saveData();
      fertig();
    });
  });
}
async function azEinfuehrungZeigen() { await azEinfuehrung(); azSyncEinnahmen(); saveData(); renderPage(); }

// ── Seite ──────────────────────────────────────────────────────────────────
function arbeitszeit() {
  if (!azAktiv()) {
    return '<div class="empty-state"><div class="empty-icon">⏱️</div>' +
      '<p>Der Arbeitszeit-Bereich ist nicht aktiviert.</p>' +
      '<button class="btn btn-primary" onclick="azAktivieren()" style="margin-top:10px">Arbeitszeit aktivieren</button></div>';
  }
  const c = azCfg();
  const ym = currentMonth;
  const heute = azHeute();
  const alle = azDokuZeilen(azListe());
  const zeilen = azMonatsZeilen(ym, alle);
  const sum = azMonatsSumme(ym, alle);
  const lohn = azLohnSumme(ym, alle);
  const lz = azLohnZeitraum(ym);
  const echtMin = azListe().filter(e => (e.datum || '').slice(0, 7) === ym).reduce((s, e) => s + azDauer(e), 0);
  const satzAktuell = azLohnSatz(ym === heute.slice(0, 7) ? heute : ym + '-31');
  const edit = _azEditId ? azListe().find(e => String(e.id) === String(_azEditId)) : null;
  const erhalten = incomeReceived(ym, 'nebenjob');
  const fehlt = [];
  if (!c.loehne.length) fehlt.push('Stundenlohn');
  if (!c.empfaenger) fehlt.push('Mail-Empfänger');
  if (!c.vorlage) fehlt.push('DATEV-Vorlage');
  if (!c.ordner) fehlt.push('Zielordner');
  const stichtag = azStichtag(heute.slice(0, 7));
  // Vorschau für den nächsten Versand (nach dem Stichtag: Folgemonat)
  const vsYm = heute > stichtag ? azDatumPlus(heute.slice(0, 7) + '-28', 7).slice(0, 7) : heute.slice(0, 7);
  const vsTag = vsYm === heute.slice(0, 7) ? stichtag : azStichtag(vsYm);
  const vorschauMonate = [azVormonat(vsYm), vsYm];
  const vorschauWerte = azMailWerte(vorschauMonate, vorschauMonate.map(m => ({ name: 'Arbeitszeitdokumentation ' + azMonatName(m) + '.xlsx' })));
  const datumDe = iso => iso.split('-').reverse().join('.');

  const formWerte = edit || { datum: heute.slice(0, 7) === ym ? heute : ym + '-01', von: '', bis: '', kuerzel: '', notiz: '' };
  // Schnell-Knöpfe: heute und der letzte übliche Arbeitstag, sofern noch frei
  const stdZeit = azStandardZeit();
  const schnellTage = [];
  for (let i = 0; i < 8 && schnellTage.length < 2; i++) {
    const d = azDatumPlus(heute, -i);
    if (!azHatEintrag(d) && (i === 0 || c.erinnerungTage.includes(azWochentag(d)))) schnellTage.push(d);
  }
  const formHtml =
    '<div class="card mb-2">' +
      '<div class="card-header"><h3>' + (edit ? '✏️ Arbeitstag bearbeiten' : '➕ Arbeitstag erfassen') + '</h3></div>' +
      (edit ? '' : '<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:12px">' +
        '<span style="font-size:12px;color:var(--muted)">Schnell erfassen:</span>' +
        schnellTage.map(d => '<button class="btn btn-ghost btn-sm" onclick="azSchnell(\'' + d + '\')" title="Ein Klick – mit deiner üblichen Zeit">⚡ ' +
          (d === heute ? 'Heute' : AZ_WOCHENTAGE[azWochentag(d)].slice(0, 2) + ', ' + datumDe(d).slice(0, 6)) + ' ' + stdZeit.von + '–' + stdZeit.bis + '</button>').join('') +
        '<button class="btn btn-ghost btn-sm" onclick="azSchnellDialog()">Andere Zeit …</button></div>') +
      '<div style="display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end">' +
        '<label class="field" style="flex:0 0 150px">Datum<input id="az_datum" type="date" value="' + formWerte.datum + '"></label>' +
        '<label class="field" style="flex:0 0 110px">Von<input id="az_von" type="time" value="' + escapeHtml(formWerte.von) + '"></label>' +
        '<label class="field" style="flex:0 0 110px">Bis<input id="az_bis" type="time" value="' + escapeHtml(formWerte.bis) + '"></label>' +
        '<label class="field" style="flex:0 0 190px">Kürzel<select id="az_kuerzel">' +
          AZ_KUERZEL.map(k => '<option value="' + k[0] + '"' + (formWerte.kuerzel === k[0] ? ' selected' : '') + '>' + k[1] + '</option>').join('') +
        '</select></label>' +
        '<label class="field" style="flex:1 1 180px">Notiz<input id="az_notiz" type="text" placeholder="z. B. verkaufsoffen" value="' + escapeHtml(formWerte.notiz) + '"></label>' +
        '<div style="display:flex;gap:6px;padding-bottom:2px">' +
          (edit ? '<button class="btn btn-ghost" onclick="azAbbrechen()">Abbrechen</button>' : '') +
          '<button class="btn btn-primary" onclick="azSpeichern()">' + (edit ? 'Speichern' : 'Hinzufügen') + '</button>' +
        '</div>' +
      '</div>' +
      '<div style="font-size:11px;color:var(--muted);margin-top:8px">Trag die echten Zeiten ein. ' +
        (c.pausenRegelAb && formWerte.datum >= c.pausenRegelAb
          ? 'Über 6 h setzt die App in der Liste 30 min Pause dazu (Ende + 30 min); bezahlt wird die echte Zeit.'
          : 'Über 6 h pro Tag verschiebt die App den Rest automatisch auf den Vortag (Ende 20:00).') + '</div>' +
    '</div>';

  let trenner = false;
  const rowsHtml = zeilen.map(z => {
    let vorspann = '';
    if (!trenner && azLohnMonat(z.datum) !== ym) {
      trenner = true;
      vorspann = '<tr><td colspan="7" style="font-size:11px;color:var(--muted);border-top:2px dashed var(--border);padding-top:6px">' +
        'ab ' + azLohnStart() + '. → zählt zum Lohn ' + azMonatName(azLohnMonat(z.datum)) + '</td></tr>';
    }
    const e = z.eintragId != null ? azListe().find(x => String(x.id) === String(z.eintragId)) : null;
    const wt = AZ_WOCHENTAGE[azWochentag(z.datum)].slice(0, 2);
    const betrag = azZeilenBetrag(z);
    const zuschlag = z.minuten ? azZuschlagProzent(z.datum) : 0;
    const hinweise = [];
    if (zuschlag) hinweise.push('+' + String(zuschlag).replace('.', ',') + ' % Zuschlag');
    if (z.verschobenRaus) hinweise.push('→ ' + azDauerText(z.verschobenRaus) + ' auf Vortag');
    if (z.verschobenRein) hinweise.push('← ' + azDauerText(z.verschobenRein) + ' vom Folgetag');
    return vorspann + '<tr' + (z.warnung ? ' style="background:rgba(234,179,8,.12)" title="' + escapeHtml(z.warnung) + '"' : '') + '>' +
      '<td style="white-space:nowrap">' + wt + ', ' + datumDe(z.datum).slice(0, 6) + (z.warnung ? ' ⚠' : '') + '</td>' +
      '<td style="white-space:nowrap">' + (e && e.von ? escapeHtml(e.von) + '–' + escapeHtml(e.bis) + ' <span style="color:var(--muted)">(' + azDauerText(z.echt) + ')</span>' : '<span style="color:var(--muted)">–</span>') + '</td>' +
      '<td style="white-space:nowrap">' + (z.beginn != null ? azZeit(z.beginn) + '–' + azZeit(z.ende) + ' <span style="color:var(--muted)">(' + azDauerText(z.minuten) + (z.pause ? ', Pause 0:30' : '') + ')</span>' : '–') +
        (hinweise.length ? '<div style="font-size:11px;color:var(--muted)">' + hinweise.join(' · ') + '</div>' : '') + '</td>' +
      '<td>' + escapeHtml(z.kuerzel) + '</td>' +
      '<td style="font-size:12px">' + escapeHtml(z.bemerkung) + (z.warnung ? '<div style="font-size:11px;color:#a86b00">' + escapeHtml(z.warnung) + '</div>' : '') + '</td>' +
      '<td class="amount">' + (z.minuten ? fmtEur(betrag) : '') + '</td>' +
      '<td style="white-space:nowrap">' + (e
        ? '<button class="btn-icon" title="Bearbeiten" onclick="azBearbeiten(\'' + e.id + '\')">✏️</button>' +
          '<button class="btn-icon danger" title="Löschen" onclick="azLoeschen(\'' + e.id + '\')">×</button>'
        : '') + '</td>' +
    '</tr>';
  }).join('');
  const tabelleHtml = zeilen.length
    ? '<div class="table-wrap"><table><thead><tr><th>Tag</th><th>Erfasst</th><th>Für DATEV dokumentiert</th><th>*</th><th>Bemerkung</th><th style="text-align:right">Betrag</th><th></th></tr></thead><tbody>' +
        rowsHtml + '</tbody><tfoot><tr>' +
        '<td><strong>Summe Monat</strong></td><td><strong>' + azDauerText(echtMin) + '</strong></td><td><strong>' + azDauerText(sum.minuten) + '</strong></td><td></td><td></td>' +
        '<td class="amount"><strong>' + fmtEur(sum.betrag) + '</strong></td><td></td></tr></tfoot></table></div>'
    : '<div class="empty-state" style="padding:20px"><div class="empty-icon">⏱️</div><p>Für ' + azMonatName(ym) + ' sind noch keine Arbeitstage erfasst.</p></div>';

  const lohnHtml = c.loehne.length
    ? c.loehne.slice().reverse().map(l =>
        '<div style="display:flex;align-items:center;gap:8px;padding:5px 0;border-bottom:1px solid var(--border);font-size:13px">' +
          '<span style="flex:1">ab ' + datumDe(l.ab) + '</span><strong>' + fmtEur(l.satz) + ' / h</strong>' +
          '<button class="btn-icon danger" title="Entfernen" onclick="azLohnLoeschen(\'' + l.ab + '\')">×</button></div>').join('')
    : '<div style="font-size:12px;color:var(--muted)">Noch kein Stundenlohn hinterlegt – Einnahmen werden mit 0 berechnet.</div>';

  const letzter = c.letzterExport && c.letzterExport.am
    ? new Date(c.letzterExport.am).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) + ' (' + (c.letzterExport.monate || []).map(azMonatName).join(', ') + ')'
    : 'noch nie';
  const exportHtml =
    '<div class="card mb-2">' +
      '<div class="card-header"><h3>📤 Export & Mail</h3></div>' +
      '<div style="font-size:13px;line-height:1.7">' +
        'Stichtag diesen Monat: <strong>' + datumDe(stichtag) + '</strong>' +
        (c.autoExport ? (c.letzterAutoExport === heute.slice(0, 7) ? ' <span style="color:var(--green)">✓ erledigt</span>' : ' <span style="color:var(--muted)">(automatisch, wenn die App läuft)</span>') : ' <span style="color:var(--muted)">(Automatik aus)</span>') +
        '<br>Letzter Export: ' + letzter +
      '</div>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">' +
        '<button class="btn btn-primary btn-sm" onclick="azVorbereiten()">📤 Excel + Mail jetzt vorbereiten</button>' +
        '<button class="btn btn-ghost btn-sm" onclick="azMonatExportieren()">📄 Nur ' + azMonatName(ym) + ' als Excel</button>' +
        (c.ordner ? '<button class="btn btn-ghost btn-sm" onclick="azOrdnerOeffnen()">📂 Ordner öffnen</button>' : '') +
        '<button class="btn btn-ghost btn-sm" onclick="azImportStarten()" title="Bereits verschickte Listen einlesen">📥 Frühere Listen importieren</button>' +
      '</div>' +
      '<div style="font-size:11px;color:var(--muted);margin-top:8px">„Vorbereiten" erstellt je eine DATEV-Datei für ' + azMonatName(azVormonat(heute.slice(0, 7))) + ' und ' + azMonatName(heute.slice(0, 7)) +
        ', öffnet den Ordner und einen Mail-Entwurf. Die Dateien ziehst du selbst in die Mail – die App sendet nichts.</div>' +
    '</div>';

  const einstHtml =
    '<div class="card mb-2">' +
      '<div class="card-header"><h3>⚙️ Einstellungen</h3><button class="btn btn-ghost btn-sm" onclick="azEinfuehrungZeigen()">Einführung</button></div>' +
      '<div class="form-grid form-grid-2">' +
        '<label class="field">Empfänger<input type="text" value="' + escapeHtml(c.empfaenger) + '" placeholder="lohn@firma.de" onchange="azCfgSetzen(\'empfaenger\',this.value.trim())"></label>' +
        '<label class="field">CC (optional)<input type="text" value="' + escapeHtml(c.cc) + '" placeholder="mehrere mit Komma" onchange="azCfgSetzen(\'cc\',this.value.trim())"></label>' +
        '<label class="field" style="grid-column:1/-1">Betreff<input type="text" value="' + escapeHtml(c.betreff) + '" onchange="azCfgSetzen(\'betreff\',this.value)"></label>' +
        '<label class="field" style="grid-column:1/-1">Mailtext<textarea rows="6" style="font-family:inherit" onchange="azCfgSetzen(\'text\',this.value)">' + escapeHtml(c.text) + '</textarea>' +
          '<span style="font-size:11px;color:var(--muted)">' + escapeHtml(AZ_PLATZHALTER_INFO) + ' · <a href="#" onclick="azCfgSetzen(\'text\',AZ_STANDARD_TEXT);return false">Vorlage wiederherstellen</a></span></label>' +
        '<div style="grid-column:1/-1;background:var(--surface-2,var(--surface));border:1px dashed var(--border);border-radius:8px;padding:10px 12px;font-size:12px">' +
          '<div style="color:var(--muted);margin-bottom:6px">👁 Vorschau für den Versand am ' + datumDe(vsTag) + ' – passt sich jeden Monat automatisch an:</div>' +
          '<div><strong>Betreff:</strong> ' + escapeHtml(azPlatzhalter(c.betreff, vorschauWerte)) + '</div>' +
          '<div style="white-space:pre-wrap;margin-top:6px">' + escapeHtml(azPlatzhalter(c.text, vorschauWerte)) + '</div>' +
        '</div>' +
        '<label class="field">Pausenregel ab<input type="date" value="' + (c.pausenRegelAb || '') + '" onchange="azCfgSetzen(\'pausenRegelAb\',this.value)">' +
          '<span style="font-size:11px;color:var(--muted)">' + (c.pausenRegelAb ? 'Ab ' + datumDE(c.pausenRegelAb) + ': über 6 h 30 min Pause (Ende + 30 min), keine Verschiebung auf den Vortag.' +
            (azUeberhangPlan(azListe(), c.pausenRegelAb).length ? ' · <a href="#" onclick="azUeberhangDialog();return false">Verschobene Stunden zusammenführen …</a>' : '')
            : 'Leer = alte Regel (über 6 h auf den Vortag verschieben).') + '</span></label>' +
        '<label class="field">Lohnzeitraum beginnt am Tag<input type="number" min="1" max="28" step="1" value="' + c.lohnStart + '" onchange="azCfgSetzen(\'lohnStart\',this.value)">' +
          '<span style="font-size:11px;color:var(--muted)">' + azLohnBeispiel(c.lohnStart) + ' · 1 = Kalendermonat</span></label>' +
        '<label class="field">Versand-Stichtag<select onchange="azCfgSetzen(\'stichtag\',this.value)">' +
          '<option value="20"' + (c.stichtag === '20' ? ' selected' : '') + '>am 20. des Monats</option>' +
          '<option value="sonntag"' + (c.stichtag === 'sonntag' ? ' selected' : '') + '>Sonntag nach dem letzten Samstag vor dem 20.</option>' +
        '</select></label>' +
        '<div style="display:flex;align-items:center;gap:8px;padding-top:18px;font-size:13px"><input type="checkbox" id="az_auto" style="width:16px;height:16px;margin:0"' + (c.autoExport ? ' checked' : '') + ' onchange="azCfgSetzen(\'autoExport\',this.checked)"><label for="az_auto">Am Stichtag automatisch vorbereiten (wenn die App läuft)</label></div>' +
        '<div style="grid-column:1/-1;border-top:1px solid var(--border);padding-top:12px;font-size:13px">' +
          '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
            '<input type="checkbox" id="az_erin" style="width:16px;height:16px;margin:0"' + (c.erinnerungAktiv ? ' checked' : '') + ' onchange="azCfgSetzen(\'erinnerungAktiv\',this.checked)">' +
            '<label for="az_erin">🔔 Ans Eintragen erinnern, ab</label>' +
            '<input type="time" value="' + c.erinnerungZeit + '" onchange="azCfgSetzen(\'erinnerungZeit\',this.value)" style="width:110px;padding:5px 7px;border:1px solid var(--border);border-radius:6px;background:var(--surface-2);color:var(--text)">' +
            '<span>Uhr an:</span>' +
            [1, 2, 3, 4, 5, 6, 0].map(wd => '<label style="display:inline-flex;align-items:center;gap:3px;font-size:12px"><input type="checkbox" style="width:14px;height:14px;margin:0"' +
              (c.erinnerungTage.includes(wd) ? ' checked' : '') + ' onchange="azErinnerungTag(' + wd + ',this.checked)">' + AZ_WOCHENTAGE[wd].slice(0, 2) + '</label>').join('') +
          '</div>' +
          '<div style="font-size:11px;color:var(--muted);margin-top:4px">Ist an einem dieser Tage nach der Uhrzeit noch nichts erfasst, fragt die App nach (auch beim nächsten Start) und trägt die übliche Zeit mit einem Klick ein.</div>' +
        '</div>' +
      '</div>' +
      '<div style="margin-top:12px;font-size:13px">' +
        '<div style="display:flex;align-items:center;gap:8px;margin-bottom:6px"><span style="flex:0 0 110px;color:var(--muted)">DATEV-Vorlage</span>' +
          '<span style="flex:1;word-break:break-all;font-size:12px">' + (c.vorlage ? escapeHtml(c.vorlage) : '<span style="color:var(--red)">nicht gewählt</span>') + '</span>' +
          '<button class="btn btn-ghost btn-sm" onclick="azVorlageWaehlen()">Wählen</button></div>' +
        '<div style="display:flex;align-items:center;gap:8px"><span style="flex:0 0 110px;color:var(--muted)">Zielordner</span>' +
          '<span style="flex:1;word-break:break-all;font-size:12px">' + (c.ordner ? escapeHtml(c.ordner) : '<span style="color:var(--red)">nicht gewählt</span>') + '</span>' +
          '<button class="btn btn-ghost btn-sm" onclick="azOrdnerWaehlen()">Wählen</button></div>' +
      '</div>' +
    '</div>';

  return `
    ${fehlt.length ? '<div class="card mb-2" style="border-left:4px solid #d97706"><strong>Noch einzurichten:</strong> ' + fehlt.join(', ') +
      ' <button class="btn btn-ghost btn-sm" style="margin-left:8px" onclick="azEinfuehrungZeigen()">Jetzt einrichten</button></div>' : ''}
    <div class="kpi-grid kpi-grid-4 mb-2">
      <div class="kpi"><div class="kpi-label">⏱️ Stunden ${monthLabel(ym)}</div>
        <div class="kpi-value">${azDauerText(sum.minuten)}</div>
        <div class="kpi-sub">${zeilen.filter(z => z.minuten).length} Arbeitstage dokumentiert</div></div>
      <div class="kpi"><div class="kpi-label">💶 Stundenlohn</div>
        <div class="kpi-value">${fmtEur(satzAktuell)}</div>
        <div class="kpi-sub">netto (Minijob)</div></div>
      <div class="kpi"><div class="kpi-label">💰 Lohn ${monthLabel(ym)}</div>
        <div class="kpi-value positive">${fmtEur(lohn.betrag)}</div>
        <div class="kpi-sub">${datumDe(lz.von).slice(0, 6)}–${datumDe(lz.bis).slice(0, 6)} · ${azDauerText(lohn.minuten)}</div></div>
      <div class="kpi"><div class="kpi-label">Auszahlung</div>
        <div class="kpi-value" style="font-size:18px">${erhalten ? '<span style="color:var(--green)">✓ erhalten</span>' : '<span style="color:#d97706">⏳ offen</span>'}</div>
        <div class="kpi-sub"><a href="#" onclick="toggleIncomeReceived('${ym}','nebenjob');return false">umschalten</a></div></div>
    </div>
    ${formHtml}
    <div class="card mb-2">
      <div class="card-header"><h3>📋 ${azMonatName(ym)}</h3></div>
      ${tabelleHtml}
    </div>
    ${exportHtml}
    <div class="card mb-2">
      <div class="card-header"><h3>💶 Stundenlohn</h3><button class="btn btn-primary btn-sm" onclick="azLohnHinzufuegen()">+ Neuer Satz</button></div>
      ${lohnHtml}
      <div class="form-grid form-grid-2" style="margin-top:12px">
        <label class="field">Sonntagszuschlag (%)<input type="number" min="0" max="300" step="1" value="${c.zuschlagSonntag}" onchange="azCfgSetzen('zuschlagSonntag',this.value)"></label>
        <label class="field">Feiertagszuschlag (%)<input type="number" min="0" max="300" step="1" value="${c.zuschlagFeiertag}" onchange="azCfgSetzen('zuschlagFeiertag',this.value)"></label>
      </div>
      <div style="font-size:11px;color:var(--muted);margin-top:4px">Aufschlag auf den Stundenlohn für Stunden an Sonntagen bzw. gesetzlichen Feiertagen (Baden-Württemberg). Fällt beides zusammen, gilt der höhere Satz. 0 = kein Zuschlag.</div>
    </div>
    ${einstHtml}`;
}

window.azAktivieren       = azAktivieren;
window.azDeaktivieren     = azDeaktivieren;
window.azSpeichern        = azSpeichern;
window.azBearbeiten       = azBearbeiten;
window.azAbbrechen        = azAbbrechen;
window.azLoeschen         = azLoeschen;
window.azCfgSetzen        = azCfgSetzen;
window.azVorlageWaehlen   = azVorlageWaehlen;
window.azOrdnerWaehlen    = azOrdnerWaehlen;
window.azLohnHinzufuegen  = azLohnHinzufuegen;
window.azLohnLoeschen     = azLohnLoeschen;
window.azVorbereiten      = azVorbereiten;
window.azMonatExportieren = azMonatExportieren;
window.azOrdnerOeffnen    = azOrdnerOeffnen;
window.azEinfuehrungZeigen = azEinfuehrungZeigen;
window.azImportStarten    = azImportStarten;
window.azSchnell          = azSchnell;
window.azSchnellDialog    = azSchnellDialog;
window.azErinnerungTag    = azErinnerungTag;
window.azUeberhangDialog  = azUeberhangDialog;
window.teilDialog = teilDialog;
window.teilErhalten = teilErhalten;
window.azFixSetzen        = azFixSetzen;
window.azFixAufheben      = azFixAufheben;
window.AZ_STANDARD_TEXT   = AZ_STANDARD_TEXT;

(async () => {
  await loadData();
  try { versLinksMigrieren(); } catch (e) { console.error('versLinksMigrieren:', e); }
  try { vtMigrieren(); } catch (e) { console.error('vtMigrieren:', e); }
  try { gemeinsamMigrieren(); } catch (e) { console.error('gemeinsamMigrieren:', e); }
  // Apply selected year's months to allMonths2026
  const yr = getSelectedYear();
  const newMonths = monthsBetween(yr + '-01', yr + '-12');
  allMonths2026 = newMonths;
  // Sync currentMonth to selected year
  currentMonth = startMonat(yr, thisMonth());
  if (window.EA) { try { const v = await window.EA.getVersion(); if(el('appVersion')) el('appVersion').textContent = 'v' + v; } catch {} }
  // Load saved username
  if (state.meta.userName) {
    const un = document.getElementById('userName');
    if (un) un.textContent = state.meta.userName;
  }

  applySettings();
  pvNavSichtbarkeit();
  azNavSichtbarkeit();
  try { applyNavOrder(); } catch (e) { console.error('applyNavOrder:', e); }
  cleanOldTrash();
  checkAutoBackup();
  // Auto-create sparen entries from linked fixkosten (silent)
  setTimeout(() => runSparenAutoEintragung().catch(e => console.error('autoEintragung:', e)), 1000);
  // ── Ablaufende Verträge prüfen und Erinnerungen anlegen (vor initReminders) ──
  try { checkAblaufReminders(); } catch (e) { console.error('checkAblaufReminders:', e); }
  // ── Erinnerungen: Tray-Betrieb + System-Benachrichtigungen ──────────────
  setTimeout(() => initReminders(), 1500);
  // ── "Was ist neu" nach einem Update anzeigen ────────────────────────────
  setTimeout(() => checkWhatsNew(), 2000);
  // ── Wiederkehrende Einnahmen: „Geld ist eingegangen" am Stichtag ────────
  setTimeout(() => { checkGeldEingang().catch(e => console.error('checkGeldEingang:', e)); }, 2600);
  // ── Arbeitszeit: Excel + Mail-Entwurf am Stichtag (beim Start + alle 30 Min.) ──
  setTimeout(() => { azAutoPruefung().catch(e => console.error('azAutoPruefung:', e)); }, 3500);
  setInterval(() => {
    azAutoPruefung().catch(e => console.error('azAutoPruefung:', e));
    azErinnerungPruefung().catch(e => console.error('azErinnerungPruefung:', e));
  }, 10 * 60 * 1000);
  // ── Jahreswechsel (ab 01.01.) bzw. Startstände prüfen; danach Nebenjob-Erinnerung ──
  setTimeout(() => {
    jwPruefung().catch(e => console.error('jwPruefung:', e))
      .then(() => vertragsCheckPruefung()).catch(e => console.error('vertragsCheckPruefung:', e))
      .then(() => azErinnerungPruefung()).catch(e => console.error('azErinnerungPruefung:', e));
  }, 5000);
  // ── Robustheit: Backup-Ordner an Hauptprozess melden (für Backup beim Beenden)
  if (window.EA && window.EA.setBackupDir && state.config && state.config.backupPath) {
    try { window.EA.setBackupDir(state.config.backupPath); } catch {}
  }
  // ── Robustheit: Hinweis, falls Daten aus einer Sicherung wiederhergestellt wurden
  if (window.EA && window.EA.onDataRecovered) {
    window.EA.onDataRecovered(() => {
      setTimeout(() => {
        uiAlert({ title: 'Daten wiederhergestellt', icon: '🛟',
          message: 'Die Hauptdatei war beschädigt und wurde automatisch aus der letzten gültigen Sicherung wiederhergestellt. Bitte prüfe kurz, ob alle Einträge vorhanden sind.' });
      }, 1500);
    });
  }
  // Tägliches Auto-Refresh der Wertpapier-Kurse beim App-Start
  setTimeout(() => maybeAutoRefreshKurse().catch(e => console.error('autoRefreshKurse:', e)), 2500);
  // ── Erststart-Erkennung ─────────────────────────────────────────────────
  if (!state.meta.setupDone || !state.meta.userName) {
    buildMonthSelector();
    // Erst Nutzungsbedingungen (falls noch nicht in aktueller Version akzeptiert), dann Willkommen.
    if (!termsAcceptedCurrent()) {
      showTermsModal(() => showSetupScreen());
    } else {
      showSetupScreen();
    }
    // Wire ESC and events even during setup
    document.addEventListener('click', e => {
    const sr = document.getElementById('searchResults');
    const gs = document.getElementById('globalSearch');
    if (sr && !sr.contains(e.target) && e.target !== gs) sr.classList.add('hidden');
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      document.getElementById('searchResults')?.classList.add('hidden');
      closeQuickAdd();
      closeRegelEinnahmeModal();
      closeSpeseModal();
      closeZaehlerModal();
      closeSparenModal();
      closeFinanzproduktModal();
    }
  });
    return;
  }

  buildMonthSelector();
  updateBadges();
  // Bestehende Nutzer: falls neue Bedingungs-Version, erneut bestätigen lassen.
  if (!termsAcceptedCurrent()) {
    showTermsModal(() => {});
  }
  // Apply saved startPage from settings
  const validPages = ['umbuchungen','gemeinsam','dashboard','jahresuebersicht','buchungen','einkaeufe','ausgaben','einnahmen','arbeitszeit','spesen','fixkosten','sparen','zaehler','pv','analyse','finanzprodukte','versicherungen','tabellen','einstellungen'];
  const savedStart = state.config?.startPage;
  const startPage = (savedStart && validPages.includes(savedStart)) ? savedStart : 'dashboard';
  navigate(startPage);

  // ESC closes modal
  document.addEventListener('click', e => {
    const sr = document.getElementById('searchResults');
    const gs = document.getElementById('globalSearch');
    if (sr && !sr.contains(e.target) && e.target !== gs) sr.classList.add('hidden');
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      document.getElementById('searchResults')?.classList.add('hidden');
      closeQuickAdd();
      closeRegelEinnahmeModal();
      closeSpeseModal();
      closeZaehlerModal();
      closeSparenModal();
      closeFinanzproduktModal();
    }
  });
  // Populate supermarkt datalist
  const dl = document.getElementById('supermaerkte_list');
  if (dl) dl.innerHTML = SUPERMAERKTE.map(s => '<option value="' + s.name + '">' + s.emoji + ' ' + s.name + '</option>').join('');

  // Show quick-add on start (only if enabled in settings)
  if (state.config?.showStartupModal !== false) openQuickAdd();

  // Drag & drop for import page
  document.addEventListener('dragover', e => e.preventDefault());
  document.addEventListener('drop', async e => {
    e.preventDefault();
    if (currentPage !== 'import') return;
    const files = [...e.dataTransfer.files].filter(f => /\.(pdf|csv|txt)$/i.test(f.name));
    // browser drop not easily handled in Electron, navigate user
  });

  // Auto-save every 30s
  setInterval(saveData, 30000);
})();
// ── EINGEBAUTE WERTPAPIER-DATENBANK ───────────────────────────────────────
const WERTPAPIER_DB = [
  // === ETFs - S&P 500 ===
  { symbol: 'SXR8.DE',  name: 'iShares Core S&P 500 UCITS ETF USD (Acc)',  isin: 'IE00B5BMR087', wkn: 'A0YEDG', typ: 'etf', tags: ['S&P 500','sp500','usa','ishares'] },
  { symbol: 'VUAA.DE',  name: 'Vanguard S&P 500 UCITS ETF USD (Acc)',      isin: 'IE00BFMXXD54', wkn: 'A2PKXG', typ: 'etf', tags: ['S&P 500','sp500','usa','vanguard'] },
  { symbol: 'XDPP.DE',  name: 'Xtrackers S&P 500 UCITS ETF 1C',             isin: 'IE00BM67HT60', wkn: 'A1XEY2', typ: 'etf', tags: ['S&P 500','sp500','usa','xtrackers'] },
  { symbol: 'IUSA.DE',  name: 'iShares S&P 500 UCITS ETF (Dist)',           isin: 'IE0031442068', wkn: '622391', typ: 'etf', tags: ['S&P 500','sp500','usa','ishares'] },
  // === ETFs - MSCI World ===
  { symbol: 'EUNL.DE',  name: 'iShares Core MSCI World UCITS ETF USD (Acc)', isin: 'IE00B4L5Y983', wkn: 'A0RPWH', typ: 'etf', tags: ['MSCI World','world','global','ishares'] },
  { symbol: 'XDWD.DE',  name: 'Xtrackers MSCI World UCITS ETF 1C',           isin: 'IE00BJ0KDQ92', wkn: 'A1XB5U', typ: 'etf', tags: ['MSCI World','world','xtrackers'] },
  { symbol: 'IWDA.AS',  name: 'iShares Core MSCI World UCITS ETF',           isin: 'IE00B4L5Y983', wkn: 'A0RPWH', typ: 'etf', tags: ['MSCI World','world'] },
  // === ETFs - All-World ===
  { symbol: 'VWCE.DE',  name: 'Vanguard FTSE All-World UCITS ETF USD (Acc)', isin: 'IE00BK5BQT80', wkn: 'A2PKXG', typ: 'etf', tags: ['All-World','FTSE','vanguard','acwi'] },
  { symbol: 'VWRL.AS',  name: 'Vanguard FTSE All-World UCITS ETF (Dist)',    isin: 'IE00B3RBWM25', wkn: 'A1JX52', typ: 'etf', tags: ['All-World','FTSE','vanguard'] },
  { symbol: 'IS3R.DE',  name: 'iShares MSCI ACWI UCITS ETF (Acc)',           isin: 'IE00B6R52259', wkn: 'A1JMDF', typ: 'etf', tags: ['ACWI','world','ishares'] },
  // === ETFs - Nasdaq ===
  { symbol: 'EQQQ.DE',  name: 'Invesco EQQQ Nasdaq-100 UCITS ETF',           isin: 'IE0032077012', wkn: '801498', typ: 'etf', tags: ['Nasdaq','tech','invesco'] },
  { symbol: 'SXRV.DE',  name: 'iShares Nasdaq 100 UCITS ETF (Acc)',          isin: 'IE00B53SZB19', wkn: 'A0YEDL', typ: 'etf', tags: ['Nasdaq','tech','ishares'] },
  // === ETFs - Emerging Markets ===
  { symbol: 'IS3N.DE',  name: 'iShares Core MSCI EM IMI UCITS ETF',          isin: 'IE00BKM4GZ66', wkn: 'A111X9', typ: 'etf', tags: ['emerging','markets','EM','ishares'] },
  // === ETFs - Europa ===
  { symbol: 'EXS1.DE',  name: 'iShares Core DAX UCITS ETF (DE)',             isin: 'DE0005933931', wkn: '593393', typ: 'etf', tags: ['DAX','deutschland','ishares'] },
  { symbol: 'DBXD.DE',  name: 'Xtrackers DAX UCITS ETF 1C',                  isin: 'LU0274211480', wkn: 'DBX1DA', typ: 'etf', tags: ['DAX','deutschland','xtrackers'] },
  { symbol: 'EXW1.DE',  name: 'iShares EURO STOXX 50 UCITS ETF (DE)',        isin: 'DE0005933956', wkn: '593395', typ: 'etf', tags: ['STOXX','europa','eurozone'] },
  // === ETFs - Small Cap / Gold ===
  { symbol: 'IUSN.DE',  name: 'iShares MSCI World Small Cap UCITS ETF',      isin: 'IE00BF4RFH31', wkn: 'A2DWBY', typ: 'etf', tags: ['small cap','small','world'] },
  { symbol: '4GLD.DE',  name: 'Xetra-Gold',                                  isin: 'DE000A0S9GB0', wkn: 'A0S9GB', typ: 'etf', tags: ['gold','rohstoff','commodity'] },
  // === Aktien USA ===
  { symbol: 'AAPL',     name: 'Apple Inc.',                                  isin: 'US0378331005', wkn: '865985', typ: 'aktie', tags: ['apple','tech','usa'] },
  { symbol: 'MSFT',     name: 'Microsoft Corporation',                       isin: 'US5949181045', wkn: '870747', typ: 'aktie', tags: ['microsoft','tech','usa'] },
  { symbol: 'GOOGL',    name: 'Alphabet Inc. (Google) Class A',              isin: 'US02079K3059', wkn: 'A14Y6F', typ: 'aktie', tags: ['google','alphabet','tech'] },
  { symbol: 'AMZN',     name: 'Amazon.com Inc.',                             isin: 'US0231351067', wkn: '906866', typ: 'aktie', tags: ['amazon','tech','usa'] },
  { symbol: 'META',     name: 'Meta Platforms Inc. (Facebook)',              isin: 'US30303M1027', wkn: 'A1JWVX', typ: 'aktie', tags: ['meta','facebook','tech'] },
  { symbol: 'TSLA',     name: 'Tesla Inc.',                                  isin: 'US88160R1014', wkn: 'A1CX3T', typ: 'aktie', tags: ['tesla','auto','usa'] },
  { symbol: 'NVDA',     name: 'NVIDIA Corporation',                          isin: 'US67066G1040', wkn: '918422', typ: 'aktie', tags: ['nvidia','tech','chip'] },
  { symbol: 'NFLX',     name: 'Netflix Inc.',                                isin: 'US64110L1061', wkn: '552484', typ: 'aktie', tags: ['netflix','streaming'] },
  { symbol: 'BRK-B',    name: 'Berkshire Hathaway Inc. Class B',             isin: 'US0846707026', wkn: 'A0YJQ2', typ: 'aktie', tags: ['berkshire','buffett'] },
  { symbol: 'JPM',      name: 'JPMorgan Chase & Co.',                        isin: 'US46625H1005', wkn: '850628', typ: 'aktie', tags: ['jpmorgan','bank'] },
  { symbol: 'V',        name: 'Visa Inc.',                                   isin: 'US92826C8394', wkn: 'A0NC7B', typ: 'aktie', tags: ['visa','finanz','payment'] },
  { symbol: 'MA',       name: 'Mastercard Incorporated',                     isin: 'US57636Q1040', wkn: 'A0F602', typ: 'aktie', tags: ['mastercard','finanz','payment'] },
  { symbol: 'DIS',      name: 'The Walt Disney Company',                     isin: 'US2546871060', wkn: '855686', typ: 'aktie', tags: ['disney','medien'] },
  { symbol: 'KO',       name: 'The Coca-Cola Company',                       isin: 'US1912161007', wkn: '850663', typ: 'aktie', tags: ['cocacola','getränke'] },
  { symbol: 'MCD',      name: 'McDonald\'s Corporation',                     isin: 'US5801351017', wkn: '856958', typ: 'aktie', tags: ['mcdonalds','food'] },
  { symbol: 'JNJ',      name: 'Johnson & Johnson',                           isin: 'US4781601046', wkn: '853260', typ: 'aktie', tags: ['johnson','pharma'] },
  { symbol: 'PG',       name: 'Procter & Gamble Co.',                        isin: 'US7427181091', wkn: '852062', typ: 'aktie', tags: ['procter','gamble'] },
  { symbol: 'WMT',      name: 'Walmart Inc.',                                isin: 'US9311421039', wkn: '860853', typ: 'aktie', tags: ['walmart','retail'] },
  { symbol: 'XOM',      name: 'Exxon Mobil Corporation',                     isin: 'US30231G1022', wkn: '852549', typ: 'aktie', tags: ['exxon','oil','energie'] },
  { symbol: 'AMD',      name: 'Advanced Micro Devices Inc.',                 isin: 'US0079031078', wkn: '863186', typ: 'aktie', tags: ['amd','chip','tech'] },
  { symbol: 'INTC',     name: 'Intel Corporation',                           isin: 'US4581401001', wkn: '855681', typ: 'aktie', tags: ['intel','chip','tech'] },
  { symbol: 'PYPL',     name: 'PayPal Holdings Inc.',                        isin: 'US70450Y1038', wkn: 'A14R7U', typ: 'aktie', tags: ['paypal','fintech'] },
  { symbol: 'CRM',      name: 'Salesforce Inc.',                             isin: 'US79466L3024', wkn: 'A0B87V', typ: 'aktie', tags: ['salesforce','crm','tech'] },
  { symbol: 'BA',       name: 'The Boeing Company',                          isin: 'US0970231058', wkn: '850471', typ: 'aktie', tags: ['boeing','aviation'] },
  // === DAX 40 ===
  { symbol: 'SAP.DE',   name: 'SAP SE',                                      isin: 'DE0007164600', wkn: '716460', typ: 'aktie', tags: ['sap','software','dax'] },
  { symbol: 'SIE.DE',   name: 'Siemens AG',                                  isin: 'DE0007236101', wkn: '723610', typ: 'aktie', tags: ['siemens','dax'] },
  { symbol: 'ALV.DE',   name: 'Allianz SE',                                  isin: 'DE0008404005', wkn: '840400', typ: 'aktie', tags: ['allianz','versicherung','dax'] },
  { symbol: 'DTE.DE',   name: 'Deutsche Telekom AG',                         isin: 'DE0005557508', wkn: '555750', typ: 'aktie', tags: ['telekom','dax'] },
  { symbol: 'BAS.DE',   name: 'BASF SE',                                     isin: 'DE000BASF111', wkn: 'BASF11', typ: 'aktie', tags: ['basf','chemie','dax'] },
  { symbol: 'BMW.DE',   name: 'Bayerische Motoren Werke AG (BMW)',           isin: 'DE0005190003', wkn: '519000', typ: 'aktie', tags: ['bmw','auto','dax'] },
  { symbol: 'MBG.DE',   name: 'Mercedes-Benz Group AG',                      isin: 'DE0007100000', wkn: '710000', typ: 'aktie', tags: ['mercedes','auto','dax'] },
  { symbol: 'VOW3.DE',  name: 'Volkswagen AG VZ',                            isin: 'DE0007664039', wkn: '766403', typ: 'aktie', tags: ['volkswagen','vw','auto','dax'] },
  { symbol: 'DBK.DE',   name: 'Deutsche Bank AG',                            isin: 'DE0005140008', wkn: '514000', typ: 'aktie', tags: ['deutsche bank','bank','dax'] },
  { symbol: 'CBK.DE',   name: 'Commerzbank AG',                              isin: 'DE000CBK1001', wkn: 'CBK100', typ: 'aktie', tags: ['commerzbank','bank','dax'] },
  { symbol: 'BAY.DE',   name: 'Bayer AG',                                    isin: 'DE000BAY0017', wkn: 'BAY001', typ: 'aktie', tags: ['bayer','pharma','dax'] },
  { symbol: 'ADS.DE',   name: 'adidas AG',                                   isin: 'DE000A1EWWW0', wkn: 'A1EWWW', typ: 'aktie', tags: ['adidas','sport','dax'] },
  { symbol: 'PUM.DE',   name: 'PUMA SE',                                     isin: 'DE0006969603', wkn: '696960', typ: 'aktie', tags: ['puma','sport'] },
  { symbol: 'P911.DE',  name: 'Dr. Ing. h.c. F. Porsche AG',                 isin: 'DE000PAG9113', wkn: 'PAG911', typ: 'aktie', tags: ['porsche','auto','dax'] },
  { symbol: 'IFX.DE',   name: 'Infineon Technologies AG',                    isin: 'DE0006231004', wkn: '623100', typ: 'aktie', tags: ['infineon','chip','dax'] },
  { symbol: 'AIR.DE',   name: 'Airbus SE',                                   isin: 'NL0000235190', wkn: '938914', typ: 'aktie', tags: ['airbus','aviation','dax'] },
  { symbol: 'RWE.DE',   name: 'RWE AG',                                      isin: 'DE0007037129', wkn: '703712', typ: 'aktie', tags: ['rwe','energie','dax'] },
  { symbol: 'MUV2.DE',  name: 'Münchener Rückversicherungs-Gesellschaft AG', isin: 'DE0008430026', wkn: '843002', typ: 'aktie', tags: ['munich re','versicherung','dax'] },
  { symbol: 'EOAN.DE',  name: 'E.ON SE',                                     isin: 'DE000ENAG999', wkn: 'ENAG99', typ: 'aktie', tags: ['eon','energie','dax'] },
  // === Krypto ===
  { symbol: 'BTC-EUR',  name: 'Bitcoin / Euro',                              isin: '', wkn: '', typ: 'krypto', tags: ['bitcoin','btc','krypto'] },
  { symbol: 'ETH-EUR',  name: 'Ethereum / Euro',                             isin: '', wkn: '', typ: 'krypto', tags: ['ethereum','eth','krypto'] },
  { symbol: 'BTC-USD',  name: 'Bitcoin / US Dollar',                         isin: '', wkn: '', typ: 'krypto', tags: ['bitcoin','btc','krypto'] },
  { symbol: 'ETH-USD',  name: 'Ethereum / US Dollar',                        isin: '', wkn: '', typ: 'krypto', tags: ['ethereum','eth','krypto'] },
];

function searchWertpapierLocal(query) {
  if (!query || query.length < 1) return [];
  const q = query.toLowerCase().trim();
  const results = [];
  for (const wp of WERTPAPIER_DB) {
    let score = 0;
    if (wp.symbol.toLowerCase() === q) score += 100;
    else if (wp.symbol.toLowerCase().startsWith(q)) score += 50;
    else if (wp.symbol.toLowerCase().includes(q)) score += 30;
    if (wp.isin.toLowerCase() === q) score += 100;
    else if (wp.isin.toLowerCase().includes(q)) score += 40;
    if (wp.wkn.toLowerCase() === q) score += 80;
    else if (wp.wkn.toLowerCase().includes(q)) score += 30;
    if (wp.name.toLowerCase().includes(q)) score += 30;
    for (const tag of wp.tags) {
      const tl = tag.toLowerCase();
      if (tl === q) score += 50;
      else if (tl.includes(q)) score += 15;
    }
    if (score > 0) results.push({ wp, score });
  }
  results.sort((a, b) => b.score - a.score);
  return results.slice(0, 12).map(r => r.wp);
}

// ── WERTPAPIER-SUCHE (lokale DB + Yahoo Fallback) ────────────────────────
async function searchWertpapier(query, callback) {
  if (!query || query.length < 1) { callback([]); return; }
  // PRIMARY: lokale DB (offline-fähig)
  const localResults = searchWertpapierLocal(query).map(wp => ({
    symbol: wp.symbol,
    shortname: wp.name,
    longname: wp.name,
    quoteType: wp.typ === 'aktie' ? 'EQUITY' : wp.typ === 'etf' ? 'ETF' : wp.typ === 'fonds' ? 'MUTUALFUND' : wp.typ === 'krypto' ? 'CRYPTOCURRENCY' : 'EQUITY',
    isin: wp.isin,
    wkn:  wp.wkn,
    exchange: wp.symbol.includes('.') ? wp.symbol.split('.')[1] : 'NMS',
    _local: true,
  }));
  // Sofort lokale Treffer anzeigen
  callback(localResults);
  // SECONDARY: Yahoo via Electron Main (residential IP - geht meist durch)
  if (query.length >= 2 && window.EA?.fetchSearch) {
    try {
      const yahooQuotes = await window.EA.fetchSearch(query);
      if (yahooQuotes && yahooQuotes.length) {
        const seen = new Set(localResults.map(r => r.symbol));
        const merged = [...localResults, ...yahooQuotes.filter(q => !seen.has(q.symbol))];
        callback(merged);
      }
    } catch (e) { /* fallback to proxy */ }
  }
}

// Tries multiple sources to fetch a live price for a symbol
async function fetchWertpapierKurs(symbol) {
  if (!symbol) return null;
  const yahooUrl = 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(symbol);

  // PRIMARY: Direkt via Electron Main Process (kein CORS, Browser-Headers)
  if (window.EA && window.EA.fetchUrl) {
    try {
      const result = await window.EA.fetchUrl(yahooUrl);
      if (result && result.ok && result.body) {
        const data = JSON.parse(result.body);
        const meta = data?.chart?.result?.[0]?.meta;
        if (meta && typeof meta.regularMarketPrice === 'number') {
          return {
            symbol: meta.symbol,
            kurs: meta.regularMarketPrice,
            vortag: meta.chartPreviousClose || meta.previousClose,
            waehrung: meta.currency,
            aktualisiert: new Date().toISOString(),
            name: meta.longName || meta.shortName || meta.symbol,
            _source: 'yahoo-direct',
          };
        }
      }
    } catch (e) { /* fall through to proxy attempts */ }
  }

  // SECONDARY: CORS-Proxies
  const proxies = [
    'https://corsproxy.io/?',
    'https://api.allorigins.win/raw?url=',
    'https://api.codetabs.com/v1/proxy?quest=',
  ];
  for (const proxy of proxies) {
    try {
      const fullUrl = proxy + encodeURIComponent(yahooUrl);
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 5000);
      const resp = await fetch(fullUrl, { signal: ctrl.signal, headers: { 'Accept': 'application/json' } });
      clearTimeout(timer);
      if (!resp.ok) continue;
      const data = await resp.json();
      const meta = data?.chart?.result?.[0]?.meta;
      if (meta && typeof meta.regularMarketPrice === 'number') {
        return {
          symbol: meta.symbol,
          kurs: meta.regularMarketPrice,
          vortag: meta.chartPreviousClose || meta.previousClose,
          waehrung: meta.currency,
          aktualisiert: new Date().toISOString(),
          name: meta.longName || meta.shortName || meta.symbol,
          _source: 'yahoo-proxy',
        };
      }
    } catch (e) { /* try next */ }
  }

  // TERTIARY: Stooq als Alternative (für US-Aktien)
  if (window.EA && window.EA.fetchUrl) {
    try {
      // Stooq verwendet andere Symbol-Notation: AAPL → aapl.us, SAP.DE → sap.de
      let stooqSym = symbol.toLowerCase();
      if (!stooqSym.includes('.')) stooqSym += '.us';
      else stooqSym = stooqSym.replace('-', '.');
      const stooqUrl = 'https://stooq.com/q/l/?s=' + encodeURIComponent(stooqSym) + '&f=sd2t2ohlcv&h&e=csv';
      const result = await window.EA.fetchUrl(stooqUrl);
      if (result && result.ok && result.body) {
        // CSV: Symbol,Date,Time,Open,High,Low,Close,Volume
        const lines = result.body.trim().split('\n');
        if (lines.length >= 2) {
          const cols = lines[1].split(',');
          const close = parseFloat(cols[6]);
          const open = parseFloat(cols[3]);
          if (close && !isNaN(close)) {
            return {
              symbol: symbol,
              kurs: close,
              vortag: open || close,
              waehrung: 'USD',
              aktualisiert: new Date().toISOString(),
              name: symbol,
              _source: 'stooq',
            };
          }
        }
      }
    } catch (e) { /* fall through */ }
  }

  return null;
}

async function fetchWertpapierKursAtDate(symbol, dateStr) {
  if (!symbol || !dateStr) return null;
  // Try via Electron Main-Process first
  if (window.EA?.fetchQuoteAtDate) {
    try {
      const result = await window.EA.fetchQuoteAtDate(symbol, dateStr);
      if (typeof result === 'number' && result > 0) return result;
    } catch (e) { /* fall through */ }
  }
  try {
    const date = new Date(dateStr);
    const start = Math.floor(date.getTime() / 1000);
    const end = start + 86400 * 7;
    const url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(symbol) +
                '?period1=' + start + '&period2=' + end + '&interval=1d';
    // Primary: direct via Electron
    if (window.EA && window.EA.fetchUrl) {
      const result = await window.EA.fetchUrl(url);
      if (result && result.ok && result.body) {
        try {
          const data = JSON.parse(result.body);
          const prices = data?.chart?.result?.[0]?.indicators?.quote?.[0]?.close;
          const found = prices?.find(p => p !== null && p !== undefined);
          if (found) return found;
        } catch {}
      }
    }
    // Fallback: proxy
    const proxyUrl = 'https://api.allorigins.win/raw?url=' + encodeURIComponent(url);
    const resp = await fetch(proxyUrl);
    if (!resp.ok) return null;
    const data = await resp.json();
    const prices = data?.chart?.result?.[0]?.indicators?.quote?.[0]?.close;
    return prices?.find(p => p !== null && p !== undefined) ?? null;
  } catch (e) {
    console.error('fetchWertpapierKursAtDate:', e);
    return null;
  }
}

async function refreshAllWertpapierKurse() {
  state.etfKurse = state.etfKurse || {};
  // Collect symbol + ISIN pairs (ISIN as fallback if symbol fails)
  const entries = new Map(); // symbol → isin
  (state.sparen||[]).forEach(s => {
    const sym = s.wertpapier?.symbol || s.etf?.ticker;
    const isin = s.wertpapier?.isin || s.etf?.isin || '';
    if (sym) {
      if (!entries.has(sym) || (!entries.get(sym) && isin)) entries.set(sym, isin);
    }
  });
  const symbols = entries;
  if (entries.size === 0) {
    showToast('Keine Wertpapiere zum Aktualisieren', 'info');
    return;
  }
  showToast('Aktualisiere ' + symbols.size + ' Kurs(e)…', 'info');
  let ok = 0;
  const failed = [];
  // Parallel mit Promise.all begrenzen auf 4 gleichzeitig (zu schnell hintereinander → Rate-Limit)
  const symArray = Array.from(symbols.entries()); // [[sym, isin], ...]
  const batchSize = 3;
  for (let i = 0; i < symArray.length; i += batchSize) {
    const batch = symArray.slice(i, i + batchSize);
    const results = await Promise.all(batch.map(([sym, isin]) => fetchWertpapierKurs(sym, isin).catch(() => null).then(k => ({ sym, k }))));
    for (const { sym, k } of results) {
      if (k) { state.etfKurse[sym] = k; ok++; }
      else failed.push(sym);
    }
    if (i + batchSize < symArray.length) await new Promise(r => setTimeout(r, 300)); // small delay between batches
  }
  saveData();
  if (currentPage === 'sparen') renderPage();
  if (ok > 0 && failed.length === 0) {
    showToast(ok + ' Kurs(e) aktualisiert');
  } else if (ok > 0) {
    showToast(ok + ' aktualisiert · ' + failed.length + ' fehlgeschlagen', 'info');
    console.warn('Kurs-Fehler bei:', failed);
  } else {
    console.warn('Alle Kurs-Anfragen fehlgeschlagen für:', failed);
    await uiAlert({
      title: 'Kurse nicht abrufbar',
      icon: '🌐',
      message: 'Die Live-Kurs-API ist aktuell <strong>blockiert oder nicht erreichbar</strong>.<br><br>Yahoo Finance und alle Fallback-Proxies haben den Zugriff verweigert.<br><br>Du kannst Kurse manuell über den <strong>✎ Kurs</strong>-Button pro Position eintragen.',
    });
  }
}

window.searchWertpapier = searchWertpapier;
window.fetchWertpapierKurs = fetchWertpapierKurs;
window.fetchWertpapierKursAtDate = fetchWertpapierKursAtDate;
window.refreshAllWertpapierKurse = refreshAllWertpapierKurse;

// ── DAILY AUTO-REFRESH der Wertpapier-Kurse ───────────────────────────
async function maybeAutoRefreshKurse() {
  // Skip wenn keine Wertpapiere im Depot
  const hasWp = (state.sparen||[]).some(s => s.wertpapier?.symbol || s.etf?.ticker);
  if (!hasWp) return;
  // Wechselkurse mindestens einmal beschaffen (auch wenn Kurs-Refresh noch aussteht)
  if (!state.fxKurse || !Object.keys(state.fxKurse).some(k => k !== '_stand')) {
    await refreshFxKurse(true);
  }
  // Nur einmal pro 8 Stunden (verhindert Spam bei häufigem Start)
  const last = state.meta?._lastKursRefresh || 0;
  const now = Date.now();
  if ((now - last) < 8 * 60 * 60 * 1000) {
    console.log('Auto-Refresh: skipped (last refresh <8h ago)');
    return;
  }
  state.meta = state.meta || {};
  state.meta._lastKursRefresh = now;
  saveData();
  // Silent refresh (kein Toast für leere Liste)
  await refreshAllWertpapierKurseSilent();
  await refreshFxKurse(true);
}

async function refreshAllWertpapierKurseSilent() {
  state.etfKurse = state.etfKurse || {};
  const entries = new Map();
  (state.sparen||[]).forEach(s => {
    const sym = s.wertpapier?.symbol || s.etf?.ticker;
    const isin = s.wertpapier?.isin || s.etf?.isin || '';
    if (sym && (!entries.has(sym) || (!entries.get(sym) && isin))) entries.set(sym, isin);
  });
  if (entries.size === 0) return;
  console.log('Auto-Refresh: Updating', entries.size, 'symbols...');
  let ok = 0;
  const symArray = Array.from(entries.entries());
  const batchSize = 3;
  for (let i = 0; i < symArray.length; i += batchSize) {
    const batch = symArray.slice(i, i + batchSize);
    const results = await Promise.all(batch.map(([sym, isin]) =>
      fetchWertpapierKurs(sym, isin).catch(() => null).then(k => ({ sym, k }))
    ));
    for (const { sym, k } of results) {
      if (k) { state.etfKurse[sym] = k; ok++; }
    }
    if (i + batchSize < symArray.length) await new Promise(r => setTimeout(r, 300));
  }
  if (ok > 0) {
    saveData();
    if (currentPage === 'sparen') renderPage();
    console.log('Auto-Refresh: ' + ok + '/' + entries.size + ' Kurse aktualisiert');
  }
}

window.maybeAutoRefreshKurse = maybeAutoRefreshKurse;
window.refreshAllWertpapierKurseSilent = refreshAllWertpapierKurseSilent;

// Manuelles Setzen eines Kurses (falls Live-API blockiert)
async function setManualPrice(symbol, currentPriceCached) {
  const wp = WERTPAPIER_DB.find(w => w.symbol === symbol);
  const name = wp?.name || symbol;
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML =
    '<div class="modal" style="max-width:420px;padding:0" onclick="event.stopPropagation()">' +
      '<div style="padding:18px 22px;border-bottom:1px solid var(--border)">' +
        '<h3 style="margin:0;font-size:16px;font-weight:600;color:var(--text)">📈 Aktueller Kurs</h3>' +
        '<div style="font-size:12px;color:var(--muted);margin-top:4px">' + name + ' (' + symbol + ')</div>' +
      '</div>' +
      '<div style="padding:18px 22px">' +
        '<label class="field" style="display:block">Kurs heute' +
          '<input type="number" step="0.0001" id="_manual_price_inp" value="' + (currentPriceCached||'') + '" autofocus />' +
        '</label>' +
        '<p style="font-size:11px;color:var(--muted);margin-top:8px">Wird zur Berechnung von G/V verwendet.</p>' +
      '</div>' +
      '<div style="padding:14px 22px;border-top:1px solid var(--border);display:flex;justify-content:flex-end;gap:8px;background:var(--surface);border-radius:0 0 14px 14px">' +
        '<button class="btn btn-ghost" data-action="cancel">Abbrechen</button>' +
        '<button class="btn btn-primary" data-action="ok">Speichern</button>' +
      '</div>' +
    '</div>';
  document.body.appendChild(overlay);
  return new Promise((resolve) => {
    function cleanup(price) {
      document.removeEventListener('keydown', kh);
      overlay.remove();
      resolve(price);
    }
    function kh(e) {
      if (e.key === 'Escape') { e.preventDefault(); cleanup(null); }
      else if (e.key === 'Enter') {
        e.preventDefault();
        const v = +document.getElementById('_manual_price_inp').value;
        cleanup(v > 0 ? v : null);
      }
    }
    overlay.querySelector('[data-action="cancel"]').addEventListener('click', () => cleanup(null));
    overlay.querySelector('[data-action="ok"]').addEventListener('click', () => {
      const v = +document.getElementById('_manual_price_inp').value;
      cleanup(v > 0 ? v : null);
    });
    document.addEventListener('keydown', kh);
    setTimeout(() => document.getElementById('_manual_price_inp')?.focus(), 50);
  }).then(price => {
    if (price && price > 0) {
      state.etfKurse = state.etfKurse || {};
      state.etfKurse[symbol] = {
        symbol, kurs: price,
        vortag: state.etfKurse[symbol]?.vortag || price,
        waehrung: state.etfKurse[symbol]?.waehrung || 'EUR',
        aktualisiert: new Date().toISOString(),
        name: name,
        _manual: true,
      };
      saveData();
      renderPage();
      showToast('Kurs gespeichert: ' + fmtEur(price));
    }
  });
}

window.setManualPrice = setManualPrice;





// Datums-, Monats- und Zeitfelder melden beim Tippen schon nach jeder Ziffer eine
// Änderung. Die Liste wurde dann sofort neu aufgebaut: das Feld verlor den Fokus,
// es blieb ein halbes Datum (z. B. Jahr 0002) stehen und die Zeile sprang weg.
// Deshalb wird Getipptes erst beim Verlassen des Feldes oder mit Enter übernommen.
(function datumErstFertigTippen() {
  const istFeld = (t) => !!(t && t.matches && t.matches('input[type="date"],input[type="month"],input[type="time"]'));
  const uebernehmen = (t) => {
    delete t.dataset.tippt;
    if (t.dataset.offen !== '1') return;
    delete t.dataset.offen;
    t.dispatchEvent(new Event('change', { bubbles: true }));
  };
  document.addEventListener('keydown', (e) => {
    if (!istFeld(e.target)) return;
    if (e.key === 'Enter') uebernehmen(e.target);
    else if (/^(\d|ArrowUp|ArrowDown|Backspace|Delete)$/.test(e.key)) e.target.dataset.tippt = '1';
  }, true);
  // Auswahl mit der Maus (Kalender) wird weiterhin sofort übernommen
  document.addEventListener('mousedown', (e) => { if (istFeld(e.target)) delete e.target.dataset.tippt; }, true);
  document.addEventListener('change', (e) => {
    if (!istFeld(e.target) || e.target.dataset.tippt !== '1') return;
    e.stopImmediatePropagation();
    e.target.dataset.offen = '1';
  }, true);
  document.addEventListener('focusout', (e) => { if (istFeld(e.target)) uebernehmen(e.target); }, true);
})();
