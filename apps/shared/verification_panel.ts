/**
 * Panneau de vérification « pour physicien » d'un phénomène du catalogue.
 *
 * Données : `catalogue/verifications/<id>.json` (structure en 9 blocs) + `_sources.json`.
 * Calculs : `VERIFICATION_RUNNERS` (packages/analysis) exécutés ICI, dans le navigateur, avec le noyau du dépôt,
 * face à des références écrites sans importer le noyau. Rien n'est précalculé : le bouton « Recalculer ici » refait tout.
 */
import katex from 'katex';
import { mountEngineSandbox } from './engine_sandbox.js';
import { VERIFICATION_RUNNERS, registerAtmosphereSeries, registerEngineData, registerNasaEnvelope, setMicroReturnSpec, setMonteCarloFalcon9, setReturnSpec, setVentFlightData, type VerifChart, type VerifResult } from '@projetfusee/analysis';

interface SourceEntry {
  id: string;
  titre: string;
  reference: string;
  url?: string;
  statut: string;
  lue_le: string;
  localisation: string;
  valeurs?: string;
  reserve?: string;
  preuves?: { fichier: string; octets: number; sha256: string; url_origine: string; locale?: boolean }[];
}
interface SourcesFile {
  statuts: Record<string, string>;
  sources: SourceEntry[];
}
interface VerificationDoc {
  id: string;
  titre: string;
  verifie_le: string;
  verifie_par: string;
  statut_global: string;
  identite: { resume: string; code: { fichier: string; symboles: string[] }[]; drapeaux: string[] };
  hypotheses: string[];
  equations: { latex: string; lecture: string; sources: string[] }[];
  sources: string[];
  calcul_main: string;
  epreuves: { id: string; runner: string; titre: string; niveau: string; niveau_texte: string; objectif: string }[];
  interrupteurs: { flag: string; attendu: string; epreuve: string }[];
  non_verifie: string[];
  pieges: string[];
  historique: { date: string; texte: string }[];
}

// Enveloppes NASA (niveau C) : reconstruites depuis les CSV officiels par data/reference/nasa/build_envelopes.py
const nasaEnvelopes = import.meta.glob('../../data/reference/nasa/atmos_{01,09,10}_envelope.json', { eager: true }) as Record<string, { default: unknown }>;
for (const [path, mod] of Object.entries(nasaEnvelopes)) {
  const m = /atmos_(\d+)_envelope\.json$/.exec(path);
  if (m) registerNasaEnvelope(`atmos_${m[1]}`, mod.default as never);
}

// Séries d'atmosphère vues par chaque outil NASA (cas 6, 9, 10 et 17), reconstruites par build_atmosphere_series.py
const nasaAtmos = import.meta.glob('../../data/reference/nasa/atmos_{06,09,10,17}_atmosphere.json', { eager: true }) as Record<string, { default: unknown }>;
for (const [path, mod] of Object.entries(nasaAtmos)) {
  const m = /atmos_(\d+)_atmosphere\.json$/.exec(path);
  if (m) registerAtmosphereSeries(`atmos_${m[1]}`, mod.default as never);
}

// Moteur 0D : table thermochimique saisie à la main, table de poussée exportée, et mesures précalculées par audit_moteur_0d.py
import engineTablesJson from '../../prototypes/launchsim-vv-n2/data/manual/engine_tables.json';
import engineAuditJson from '../../data/reference/engine0d_audit.json';
import enginePropJson from '../../data/tables/propulsion_0d_generique.json';
registerEngineData({ tables: engineTablesJson as never, audit: engineAuditJson as never, propTable: enginePropJson as never });
import generiqueJson from '../../data/vehicles/generique.json';
import { parseFirstStageReturnSpec, parsePropulsionTableSpec, parseVehicleSpec } from '@projetfusee/specs';
setVentFlightData(parseVehicleSpec(generiqueJson), parsePropulsionTableSpec(enginePropJson));
import falcon9Json from '../../data/vehicles/falcon9.json';
setReturnSpec(parseVehicleSpec(falcon9Json).firstStageReturn!);
import generiqueRetourJson from '../../data/vehicles/generique_retour.json';
setMicroReturnSpec(parseFirstStageReturnSpec((generiqueRetourJson as unknown as Record<string, unknown>)['retour_premier_etage'] as Record<string, unknown>));
setMonteCarloFalcon9(parseVehicleSpec(falcon9Json));

const modules = import.meta.glob('../../catalogue/verifications/*.json', { eager: true }) as Record<string, { default: unknown }>;
const docs = new Map<string, VerificationDoc>();
let sourcesFile: SourcesFile = { statuts: {}, sources: [] };
for (const [path, mod] of Object.entries(modules)) {
  if (path.endsWith('/_sources.json')) sourcesFile = mod.default as SourcesFile;
  else {
    const d = mod.default as VerificationDoc;
    docs.set(d.id, d);
  }
}

export function hasVerification(phenomenonId: string): boolean {
  return docs.has(phenomenonId);
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const tex = (latex: string, display = false) => katex.renderToString(latex, { displayMode: display, throwOnError: false, strict: 'ignore' });

const PALETTE = ['#38bdf8', '#fbbf24', '#34d399', '#f87171', '#c084fc', '#fb923c'];

/** Graphique SVG autonome (axes linéaires ou logarithmiques, séries pleines ou pointillées, marqueurs). */
export function svgChart(c: VerifChart): string {
  const W = 620;
  const H = 280;
  const m = { l: 62, r: 14, t: 28, b: 44 };
  const tx = (v: number) => (c.xLog ? Math.log10(Math.max(v, 1e-300)) : v);
  const ty = (v: number) => (c.yLog ? Math.log10(Math.max(v, 1e-300)) : v);
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (const s of c.series) {
    for (let i = 0; i < s.x.length; i += 1) {
      const px = tx(s.x[i]!);
      const py = ty(s.y[i]!);
      if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
      x0 = Math.min(x0, px);
      x1 = Math.max(x1, px);
      y0 = Math.min(y0, py);
      y1 = Math.max(y1, py);
    }
  }
  if (!Number.isFinite(x0)) return '<div class="muted">aucune donnée</div>';
  if (x1 === x0) { x0 -= 0.5; x1 += 0.5; }
  if (y1 === y0) { y0 -= 0.5; y1 += 0.5; }
  const padY = (y1 - y0) * 0.06;
  y0 -= padY;
  y1 += padY;
  const sx = (v: number) => m.l + ((tx(v) - x0) / (x1 - x0)) * (W - m.l - m.r);
  const sy = (v: number) => H - m.b - ((ty(v) - y0) / (y1 - y0)) * (H - m.t - m.b);
  const fmt = (v: number, log: boolean) => {
    const real = log ? 10 ** v : v;
    const a = Math.abs(real);
    return a !== 0 && (a < 1e-2 || a >= 1e5) ? String(+real.toPrecision(1)).includes('e') ? String(+real.toPrecision(1)) : real.toExponential(0) : String(+real.toPrecision(3));
  };
  const ticks = (lo: number, hi: number, log: boolean): number[] => {
    if (log) {
      // graduations 1 – 2 – 5 par décade : lisibles même quand l'axe couvre moins de deux décades
      const out: number[] = [];
      const span = hi - lo;
      const mult = span > 8 ? [1] : span > 3 ? [1, 3] : [1, 2, 5];
      for (let d = Math.floor(lo) - 1; d <= Math.ceil(hi) + 1; d += span > 14 ? 2 : 1) {
        for (const m of mult) {
          const v = d + Math.log10(m);
          if (v >= lo - 1e-9 && v <= hi + 1e-9) out.push(v);
        }
      }
      return out.length ? out : [lo, hi];
    }
    return Array.from({ length: 6 }, (_, i) => lo + ((hi - lo) * i) / 5);
  };
  const xt = ticks(x0, x1, !!c.xLog);
  const yt = ticks(y0, y1, !!c.yLog);
  const grid =
    xt.map((v) => `<line x1="${sx(c.xLog ? 10 ** v : v)}" y1="${m.t}" x2="${sx(c.xLog ? 10 ** v : v)}" y2="${H - m.b}" stroke="#25344f" stroke-width="0.6"/><text x="${sx(c.xLog ? 10 ** v : v)}" y="${H - m.b + 15}" fill="#8ea1be" font-size="10" text-anchor="middle">${fmt(v, !!c.xLog)}</text>`).join('') +
    yt.map((v) => `<line x1="${m.l}" y1="${sy(c.yLog ? 10 ** v : v)}" x2="${W - m.r}" y2="${sy(c.yLog ? 10 ** v : v)}" stroke="#25344f" stroke-width="0.6"/><text x="${m.l - 6}" y="${sy(c.yLog ? 10 ** v : v) + 3}" fill="#8ea1be" font-size="10" text-anchor="end">${fmt(v, !!c.yLog)}</text>`).join('');
  const lines = c.series
    .map((s, k) => {
      const col = PALETTE[k % PALETTE.length]!;
      const pts = s.x.map((xv, i) => [sx(xv), sy(s.y[i]!)] as const).filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b));
      const path = pts.map(([a, b], i) => `${i === 0 ? 'M' : 'L'}${a.toFixed(1)},${b.toFixed(1)}`).join(' ');
      const marks = s.markers ? pts.map(([a, b], i) => `<circle cx="${a}" cy="${b}" r="3.2" fill="${col}"><title>${esc(s.name)} : (${s.x[i]}, ${s.y[i]})</title></circle>`).join('') : '';
      return `<path d="${path}" fill="none" stroke="${col}" stroke-width="1.7" ${s.dashed ? 'stroke-dasharray="6 4"' : ''}/>${marks}`;
    })
    .join('');
  const legend = c.series.map((s, k) => `<span style="display:inline-flex;align-items:center;gap:0.3rem;margin-right:0.9rem;"><svg width="22" height="8"><line x1="0" y1="4" x2="22" y2="4" stroke="${PALETTE[k % PALETTE.length]}" stroke-width="2" ${s.dashed ? 'stroke-dasharray="5 3"' : ''}/></svg>${esc(s.name)}</span>`).join('');
  return `<figure style="margin:0.5rem 0 0.9rem;"><svg viewBox="0 0 ${W} ${H}" style="width:100%;max-width:${W}px;background:#0e1626;border:1px solid var(--border);border-radius:6px;">
    <text x="${W / 2}" y="16" fill="#e6edf7" font-size="12" text-anchor="middle">${esc(c.title)}</text>
    ${grid}<rect x="${m.l}" y="${m.t}" width="${W - m.l - m.r}" height="${H - m.t - m.b}" fill="none" stroke="#3a4d70"/>
    ${lines}
    <text x="${W / 2}" y="${H - 6}" fill="#8ea1be" font-size="11" text-anchor="middle">${esc(c.xLabel)}${c.xLog ? ' (échelle log)' : ''}</text>
    <text transform="translate(13 ${H / 2}) rotate(-90)" fill="#8ea1be" font-size="11" text-anchor="middle">${esc(c.yLabel)}${c.yLog ? ' (échelle log)' : ''}</text>
  </svg><figcaption class="muted" style="font-size:0.78rem;">${legend}${c.note ? `<div style="margin-top:0.25rem;">${esc(c.note)}</div>` : ''}</figcaption></figure>`;
}

const mo = (o: number) => (o >= 1e6 ? `${(o / 1e6).toFixed(1)} Mo` : `${Math.max(1, Math.round(o / 1e3))} ko`);
/** Copies de preuves conservées dans le dépôt (apps/public/preuves) ou en local (non versionnées), avec empreinte sha256. */
function preuvesHtml(s: SourceEntry): string {
  if (!s.preuves?.length) return '<div class="muted" style="margin-top:0.2rem;font-size:0.74rem;">Aucune copie conservée.</div>';
  const items = s.preuves.map((p) => {
    const name = p.fichier.split('/').pop() ?? p.fichier;
    const link = p.locale
      ? `<span class="mono">${esc(p.fichier)}</span> <span class="badge warn">copie locale, non versionnée</span>`
      : `<a href="${esc(new URL('../preuves/' + p.fichier, document.baseURI).href)}" target="_blank" rel="noopener">${esc(name)}</a>`;
    return `<li>${link} — ${mo(p.octets)} — sha256 <span class="mono" title="${p.sha256}">${p.sha256.slice(0, 12)}…</span> — <a href="${esc(p.url_origine)}" target="_blank" rel="noopener">origine</a></li>`;
  });
  return `<details style="margin-top:0.3rem;"><summary class="muted" style="font-size:0.76rem;cursor:pointer;">Preuves conservées (${s.preuves.length})</summary><ul style="margin:0.2rem 0 0 1rem;padding:0;font-size:0.74rem;">${items.join('')}</ul></details>`;
}

function verdictBadge(v: string): string {
  const cls = v === 'pass' ? 'ok' : v === 'fail' ? 'err' : 'warn';
  const txt = v === 'pass' ? 'PASS' : v === 'fail' ? 'ÉCHEC' : 'INFO';
  return `<span class="badge ${cls}">${txt}</span>`;
}

function resultHtml(r: VerifResult): string {
  const rows = r.rows
    .map(
      (x) => `<tr><td>${verdictBadge(x.verdict)}</td><td>${esc(x.label)}</td><td class="mono">${esc(x.value)}</td><td class="mono">${esc(x.tolerance ?? '—')}</td><td class="mono">${esc(x.margin ?? '—')}</td><td class="muted">${esc(x.reference ?? '')}</td></tr>`,
    )
    .join('');
  return `<table class="verif-table"><thead><tr><th></th><th>Critère</th><th>Mesure</th><th>Tolérance</th><th>Marge</th><th>Référence / remarque</th></tr></thead><tbody>${rows}</tbody></table>
    ${r.charts.map(svgChart).join('')}
    <div class="muted" style="font-size:0.76rem;">Calculé dans ce navigateur en ${r.ms} ms.</div>`;
}

const STATUT_BADGE: Record<string, string> = {
  'ouverte-primaire': 'ok',
  'ouverte-secondaire': 'warn',
  'primaire-non-atteinte': 'err',
  'memoire-non-ouverte': 'err',
  depot: 'ok',
  'derivee-ici': 'ok',
};

export function mountVerification(root: HTMLElement, phenomenonId: string): void {
  const doc = docs.get(phenomenonId);
  if (!doc) return;
  const src = (id: string) => sourcesFile.sources.find((s) => s.id === id);
  const sec = (title: string, body: string, open = false) =>
    `<details class="verif-sec" ${open ? 'open' : ''} style="margin:0.35rem 0;border:1px solid var(--border);border-radius:6px;padding:0.35rem 0.7rem;background:var(--surface-2);"><summary style="cursor:pointer;font-weight:600;">${title}</summary><div style="margin-top:0.5rem;">${body}</div></details>`;
  const list = (items: string[]) => `<ul style="margin:0.2rem 0 0.2rem 1.1rem;padding:0;font-size:0.86rem;">${items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>`;

  const sourcesHtml =
    '<table class="verif-table"><thead><tr><th>Id</th><th>Source</th><th>Statut</th><th>Localisation et valeurs lues</th></tr></thead><tbody>' +
    doc.sources
      .map((id) => src(id))
      .filter((s): s is SourceEntry => Boolean(s))
      .map(
        (s) => `<tr><td class="mono">${s.id}</td><td>${esc(s.titre)}<div class="muted" style="font-size:0.75rem;">${esc(s.reference)}${s.url ? ` — <a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.url)}</a>` : ''}</div></td>
        <td><span class="badge ${STATUT_BADGE[s.statut] ?? 'warn'}">${esc(s.statut)}</span><div class="muted" style="font-size:0.72rem;">${esc(sourcesFile.statuts[s.statut] ?? '')}${s.lue_le && s.lue_le !== '—' ? ` — lue le ${esc(s.lue_le)}` : ''}</div></td>
        <td style="font-size:0.8rem;">${esc(s.localisation)}${s.valeurs ? `<div class="mono" style="margin-top:0.2rem;">${esc(s.valeurs)}</div>` : ''}${s.reserve ? `<div class="muted" style="margin-top:0.2rem;"><strong>Réserve :</strong> ${esc(s.reserve)}</div>` : ''}${preuvesHtml(s)}</td></tr>`,
      )
      .join('') +
    '</tbody></table>';

  const eqHtml = doc.equations
    .map((e) => `<div class="eq-box"><div class="eq-math">${tex(e.latex, true)}</div><div class="muted" style="font-size:0.8rem;">${esc(e.lecture)}${e.sources.length ? ` — sources : ${e.sources.join(', ')}` : ' — résultat exact, non sourcé'}</div></div>`)
    .join('');

  const codeHtml = doc.identite.code
    .map((c) => `<li><code class="mono">${esc(c.fichier)}</code> : ${c.symboles.map((s) => `<code class="mono">${esc(s)}</code>`).join(', ')}</li>`)
    .join('');

  const epreuvesHtml = doc.epreuves
    .map(
      (e) => `<div class="verif-epreuve" data-runner="${e.runner}" style="margin:0.6rem 0;padding:0.55rem 0.7rem;border:1px solid var(--border);border-radius:6px;background:var(--surface);">
        <div style="display:flex;flex-wrap:wrap;gap:0.5rem;align-items:center;justify-content:space-between;">
          <strong style="font-size:0.9rem;">${esc(e.titre)}</strong>
          <span><span class="badge" title="${esc(e.niveau_texte)}">niveau ${esc(e.niveau)}</span>
          <button class="verif-run primary" style="font-size:0.78rem;">Recalculer ici</button>
          <button class="verif-csv" style="font-size:0.78rem;" disabled>Exporter CSV</button></span>
        </div>
        <div class="muted" style="font-size:0.8rem;margin:0.25rem 0;">${esc(e.objectif)} <em>(niveau de preuve : ${esc(e.niveau_texte)})</em></div>
        <div class="verif-out"></div>
      </div>`,
    )
    .join('');

  const interrupteursHtml = doc.interrupteurs.length
    ? `<table class="verif-table"><thead><tr><th>Drapeau</th><th>Effet attendu</th><th>Mesuré dans</th></tr></thead><tbody>${doc.interrupteurs
        .map((i) => `<tr><td class="mono">${esc(i.flag)}</td><td>${esc(i.attendu)}</td><td class="mono">${esc(i.epreuve)}</td></tr>`)
        .join('')}</tbody></table>`
    : '<p class="muted" style="font-size:0.85rem;">Aucun interrupteur propre à cette physique.</p>';

  root.innerHTML = `
    <style>.verif-table{width:100%;border-collapse:collapse;font-size:0.78rem;table-layout:auto}.verif-table th,.verif-table td{border:1px solid var(--border);padding:0.28rem 0.42rem;text-align:left;vertical-align:top;width:auto!important;word-break:break-word}.verif-table th{background:var(--surface);}</style>
    <div style="margin-top:1rem;padding:0.6rem 0.8rem;border:1px solid rgba(56,189,248,0.4);border-radius:8px;background:rgba(56,189,248,0.05);">
      <h3 style="margin:0 0 0.2rem;">Page de vérification <span class="badge warn">prototype</span></h3>
      <div class="muted" style="font-size:0.8rem;">Vérifié le ${esc(doc.verifie_le)} par ${esc(doc.verifie_par)}.</div>
      <p style="font-size:0.86rem;margin:0.4rem 0;"><strong>Statut :</strong> ${esc(doc.statut_global)}</p>
      <p class="muted" style="font-size:0.78rem;margin:0.2rem 0 0.5rem;">Niveaux de preuve : <strong>A</strong> solution exacte ou identité · <strong>B</strong> second calcul, formulation différente · <strong>C</strong> donnée publiée par un tiers. Un « PASS » n'est jamais donné sans tolérance affichée.</p>
      ${sec('1. Identité et code', `<p style="font-size:0.86rem;">${esc(doc.identite.resume)}</p><ul style="font-size:0.84rem;margin:0.2rem 0 0.2rem 1.1rem;padding:0;">${codeHtml}</ul>${doc.identite.drapeaux.length ? `<p class="muted" style="font-size:0.8rem;">Drapeaux : ${doc.identite.drapeaux.map((d) => `<code class="mono">${d}</code>`).join(', ')}</p>` : ''}`)}
      ${sec('2. Hypothèses et domaine de validité', list(doc.hypotheses))}
      ${sec('3. Équations', eqHtml)}
      ${sec('4. Sources, avec leur statut réel', sourcesHtml)}
      ${sec('5. Calcul à la main', `<div class="verif-hand muted">calcul en cours…</div>`, true)}
      ${sec('6. Épreuves (à recalculer ici)', `<div style="margin-bottom:0.4rem;"><button class="verif-run-all primary" style="font-size:0.8rem;">Tout recalculer</button></div>${epreuvesHtml}`, true)}
      ${sec('7. Interrupteurs ON/OFF', interrupteursHtml)}
      ${phenomenonId === 'moteur-chambre' ? sec('7 bis. Et si… (bac à sable du démarrage, calculé ici)', '<div class="verif-sandbox muted">ouvrir cette section lance la simulation…</div>') : ''}
      ${sec('8. Ce qui n\'est pas vérifié, et pièges de lecture', `<h4 style="margin:0.2rem 0;">Non vérifié</h4>${list(doc.non_verifie)}<h4 style="margin:0.5rem 0 0.2rem;">Pièges de lecture</h4>${list(doc.pieges)}`)}
      ${sec('9. Historique des erreurs (les miennes comprises)', `<ul style="font-size:0.84rem;margin:0.2rem 0 0.2rem 1.1rem;padding:0;">${doc.historique.map((h) => `<li><span class="mono">${esc(h.date)}</span> — ${esc(h.texte)}</li>`).join('')}</ul>`)}
      <p class="muted" style="font-size:0.76rem;margin-top:0.5rem;">Rejouer en ligne de commande : <code class="mono">bash prototypes/audit-independant-12-12/rejouer.sh</code> et <code class="mono">npx vitest run packages/analysis/tests/verification_runs.test.ts</code>.</p>
    </div>`;

  // Bac à sable du moteur : monté à la première ouverture de la section (la simulation de référence coûte ~0,5 s)
  const sandboxDetails = root.querySelector<HTMLElement>('.verif-sandbox')?.closest('details');
  if (sandboxDetails) {
    sandboxDetails.addEventListener('toggle', () => {
      const el = root.querySelector<HTMLElement>('.verif-sandbox');
      if (sandboxDetails.hasAttribute('open') && el && !el.dataset.mounted) {
        el.dataset.mounted = '1';
        el.classList.remove('muted');
        setTimeout(() => mountEngineSandbox(el, engineTablesJson as never, svgChart), 10);
      }
    });
  }

  // Calcul à la main : exécuté tout de suite (rapide)
  const handRunner = VERIFICATION_RUNNERS[doc.calcul_main];
  const handEl = root.querySelector<HTMLElement>('.verif-hand');
  if (handRunner && handEl) {
    const r = handRunner();
    handEl.classList.remove('muted');
    handEl.innerHTML =
      r.steps.map((s) => `<div class="eq-box"><div class="eq-math">${tex(s, true)}</div></div>`).join('') +
      `<table class="verif-table" style="margin-top:0.4rem;"><tbody>${r.rows.map((x) => `<tr><td>${verdictBadge(x.verdict)}</td><td>${esc(x.label)}</td><td class="mono">${esc(x.value)}</td><td class="mono">${esc(x.tolerance ?? '')}</td><td class="muted">${esc(x.reference ?? '')}</td></tr>`).join('')}</tbody></table>`;
  }

  const runOne = (card: HTMLElement): void => {
    const runner = VERIFICATION_RUNNERS[card.dataset.runner ?? ''];
    const out = card.querySelector<HTMLElement>('.verif-out')!;
    const csvBtn = card.querySelector<HTMLButtonElement>('.verif-csv')!;
    if (!runner) {
      out.innerHTML = '<span class="badge err">ÉCHEC</span> épreuve introuvable';
      return;
    }
    out.innerHTML = '<span class="muted">calcul en cours…</span>';
    setTimeout(() => {
      try {
        const r = runner();
        const head = r.pass
          ? '<span class="badge ok">ÉPREUVE RÉUSSIE</span>'
          : r.echecDocumente
            ? `<span class="badge err">DÉFAUT CONNU</span> <span style="font-size:0.82rem;">${esc(r.echecDocumente)}</span>`
            : '<span class="badge err">ÉPREUVE ÉCHOUÉE</span>';
        out.innerHTML = `<div style="margin:0.3rem 0;">${head}</div>` + resultHtml(r);
        csvBtn.disabled = false;
        csvBtn.onclick = () => {
          const blob = new Blob([r.csv], { type: 'text/csv;charset=utf-8' });
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = `verification-${r.id}.csv`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 2000);
        };
      } catch (err) {
        out.innerHTML = `<span class="badge err">ERREUR</span> <span class="mono">${esc(String(err))}</span>`;
      }
    }, 10);
  };
  root.querySelectorAll<HTMLElement>('.verif-epreuve').forEach((card) => {
    card.querySelector('.verif-run')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      runOne(card);
    });
  });
  root.querySelector('.verif-run-all')?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    root.querySelectorAll<HTMLElement>('.verif-epreuve').forEach(runOne);
  });
}
